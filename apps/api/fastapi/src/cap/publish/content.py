"""Plain-language view of a published CAP alert, shared by the email and push channels."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime
from urllib.parse import quote
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.cap.common import _as_naive
from src.cap.leading import (
    has_ended,
    has_started,
    is_all_clear,
    note_on_other_parts,
    part_to_tell,
    part_withdrawn,
)
from src.cap.models import (
    CapAlert,
    CapInfo,
    CapLifecycleState,
    CapMessageType,
    CapReference,
    CapScope,
)
from src.cap.transitions import EVER_PUBLISHED_STATES
from src.config import settings
from src.subscriptions.constants import CAP_ALERTS_LIST_KEY
from src.subscriptions.service import site_url
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA

_GRENADA = GRENADA

_LABELS = {
    CapMessageType.ALERT: "Weather alert",
    CapMessageType.UPDATE: "Updated weather alert",
    CapMessageType.CANCEL: "Weather alert cancelled",
}


@dataclass(frozen=True)
class AlertContent:
    identifier: str
    msg_type: str
    label: str
    headline: str
    event: str
    severity: str
    urgency: str
    certainty: str
    areas: str
    effective: str | None
    # The start, only when it is still to come.
    starts_later: str | None
    expires: str | None
    # Its time is over, or the desk ended it.
    ended: bool
    # That the warning has more parts than the one told here; None when it has not.
    other_parts: str | None
    instruction: str | None
    # The words before the instruction: whether, and from and until when, it counts.
    advice: str
    # Why a warning was cancelled; None for every other message.
    reason: str | None
    alert_link: str
    cap_link: str


def format_time(value: datetime | None) -> str | None:
    """Naive-UTC database time as Grenada local time."""
    if value is None:
        return None
    local = value.replace(tzinfo=ZoneInfo("UTC")).astimezone(_GRENADA)
    return local.strftime("%-d %b %Y, %H:%M AST")


def alert_link(identifier: str) -> str:
    return f"{site_url(CAP_ALERTS_LIST_KEY)}/alerts/{quote(identifier, safe='')}"


def cap_link(identifier: str) -> str:
    base = str(settings.API_BASE_URL or "").rstrip("/")
    return f"{base}/api/cap/{quote(identifier, safe='')}.xml"


async def infos_of(session: AsyncSession, alert_id: uuid.UUID) -> list[CapInfo]:
    infos = await session.scalars(
        select(CapInfo)
        .where(CapInfo.alert_id == alert_id)
        .options(selectinload(CapInfo.areas))
    )
    return list(infos.all())


async def cancelled_warning(session: AsyncSession, alert: CapAlert) -> CapAlert | None:
    """The warning that a Cancel ended (its first reference); None for other messages.

    A Cancel without a text may borrow that of its warning, so this answers only with a
    warning that the public could read: Public, published, and practice only for
    practice.
    """
    if alert.msg_type != CapMessageType.CANCEL:
        return None
    reference = (
        await session.scalars(
            select(CapReference)
            .where(CapReference.alert_id == alert.id)
            .order_by(CapReference.sequence)
        )
    ).first()
    if reference is None:
        return None
    warning: CapAlert | None = await session.scalar(
        select(CapAlert).where(
            CapAlert.identifier == reference.identifier,
            CapAlert.scope == CapScope.PUBLIC,
            CapAlert.status == alert.status,
            CapAlert.lifecycle_state.in_(EVER_PUBLISHED_STATES),
        )
    )
    return warning


async def cancelled_warnings(session: AsyncSession, alert: CapAlert) -> list[CapAlert]:
    """Every warning that a Cancel ended, as ``cancelled_warning`` reads one.

    A Cancel also refers to the earlier messages of its warning. One that another of
    them had replaced was over before, so it is left out.
    """
    if alert.msg_type != CapMessageType.CANCEL:
        return []
    order = list(
        await session.scalars(
            select(CapReference.identifier)
            .where(CapReference.alert_id == alert.id)
            .order_by(CapReference.sequence)
        )
    )
    found = await session.scalars(
        select(CapAlert).where(
            CapAlert.identifier.in_(order),
            CapAlert.sender == alert.sender,
            CapAlert.scope == CapScope.PUBLIC,
            CapAlert.status == alert.status,
            CapAlert.lifecycle_state.in_(EVER_PUBLISHED_STATES),
        )
    )
    warnings = {warning.identifier: warning for warning in found}
    # Only an Update replaces; a plain Alert can carry references that nobody checked.
    updates = [w.id for w in warnings.values() if w.msg_type == CapMessageType.UPDATE]
    replaced = set(
        await session.scalars(
            select(CapReference.identifier).where(CapReference.alert_id.in_(updates))
        )
    )
    return [
        warnings[identifier]
        for identifier in dict.fromkeys(order)
        if identifier in warnings and identifier not in replaced
    ]


def _advice(alert: CapAlert, info: CapInfo, now: datetime, *, ended: bool) -> str:
    """An email can go out late, so advice that is over is told as past: by its time, or
    because the desk ended the message. A Cancel gives no other times, so its advice
    carries them."""
    cancelled = alert.msg_type == CapMessageType.CANCEL
    if ended:
        return f"What the {'message' if cancelled else 'warning'} said to do"
    words = "What to do"
    if cancelled and not has_started(info, now):
        words += f" from {format_time(info.effective)}"
    if cancelled and info.expires:
        words += f" until {format_time(info.expires)}"
    return words


async def load_content(
    *, session: AsyncSession, alert: CapAlert
) -> AlertContent | None:
    """Content for an alert; None for a message without a text for people.

    The message is sent once, so it tells the strongest part that is not over, also when
    that part starts later, and says when there are other parts. A Cancel with a text of
    its own is sent with that text, and its link opens its own page. A Cancel without one
    borrows the headline, hazard and areas of what it ended, as at the moment of the
    Cancel, never the instructions; its link opens the page of that warning, which says
    that it was cancelled and why.
    """
    cancelled = alert.msg_type == CapMessageType.CANCEL
    now = utc_now()
    infos = await infos_of(session, alert.id)
    info = part_to_tell(infos, now)
    page = alert.identifier
    warning = None if infos else await cancelled_warning(session, alert)
    if warning is not None:
        page = warning.identifier
        # A job can run late: what the warning says by then is not what was cancelled.
        now = _as_naive(warning.expired_at or alert.sent)
        infos = await infos_of(session, warning.id)
        info = part_withdrawn(infos, now)
    if info is None:
        return None
    areas = sorted(info.areas, key=lambda area: area.sequence)
    later = not cancelled and not has_started(info, now)
    # Over by its time, or cancelled, expired or replaced by the desk.
    ended = has_ended(info, now) or alert.lifecycle_state in (
        CapLifecycleState.CANCELLED,
        CapLifecycleState.EXPIRED,
    )
    return AlertContent(
        identifier=alert.identifier,
        msg_type=alert.msg_type.value,
        label=_LABELS.get(alert.msg_type, "Weather alert"),
        headline=info.headline,
        event=info.event,
        # Whatever severity it was written with, an All Clear warns of nothing.
        severity="All clear" if is_all_clear(info) else info.severity.value,
        urgency=info.urgency.value,
        certainty=info.certainty.value,
        areas="; ".join(area.area_desc for area in areas),
        effective=None if cancelled else format_time(info.effective or alert.sent),
        starts_later=format_time(info.effective) if later else None,
        expires=None if cancelled else format_time(info.expires),
        ended=ended,
        other_parts=note_on_other_parts(infos, info, now, cancelled=cancelled),
        instruction=None if warning else info.instruction,
        advice=_advice(alert, info, now, ended=ended),
        reason=alert.note if cancelled else None,
        alert_link=alert_link(page),
        cap_link=cap_link(alert.identifier),
    )


def nothing_to_tell(alert: CapAlert) -> bool:
    """An Ack or Error without a text is traffic between systems, not a failed alert."""
    return alert.msg_type not in _LABELS
