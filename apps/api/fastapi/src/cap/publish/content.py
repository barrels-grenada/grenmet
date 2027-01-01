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

from src import warning_sheets as words
from src.cap.common import _as_naive
from src.cap.leading import (
    ALL_AREAS_CANCELLED,
    expected_from,
    has_ended,
    has_started,
    is_all_clear,
    note_on_other_parts,
    other_parts,
    part_to_tell,
    part_withdrawn,
    strongest_first,
)
from src.cap.models import (
    CapAlert,
    CapInfo,
    CapLifecycleState,
    CapMessageType,
    CapReference,
    CapScope,
)
from src.cap.schemas import CapAlertPublic
from src.cap.transitions import EVER_PUBLISHED_STATES
from src.config import settings
from src.subscriptions.constants import CAP_ALERTS_LIST_KEY
from src.subscriptions.service import site_url
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA

_GRENADA = GRENADA

EVERY_AREA_CANCELLED = "Each of these warnings is cancelled for all its areas."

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
    # Hazard and areas of each warning, only for a Cancel that ended more than one.
    ended_warnings: tuple[str, ...] = ()
    ended_events: tuple[str, ...] = ()
    withdrawal_action: str = ""
    expected_from: str | None = None


@dataclass(frozen=True)
class Withdrawn:
    """A warning that a Cancel ended, told by the part that warned at that moment."""

    warning: CapAlert
    infos: list[CapInfo]
    info: CapInfo
    # The moment of the Cancel: a job can run late, and what the warning says by then
    # is not what was cancelled.
    at: datetime

    @property
    def event(self) -> str:
        event = self.info.event
        return words.withdrawn_headline(event) if is_all_clear(self.info) else event

    @property
    def hazard(self) -> str:
        areas = _area_names(self.info)
        return f"{self.event} for {areas}" if areas else self.event


def format_time(value: datetime | None) -> str | None:
    """Naive-UTC database time as Grenada local time."""
    if value is None:
        return None
    local = value.replace(tzinfo=ZoneInfo("UTC")).astimezone(_GRENADA)
    return local.strftime("%-d %b %Y, %H:%M AST")


def alert_link(identifier: str) -> str:
    return f"{site_url(CAP_ALERTS_LIST_KEY)}/alerts/{quote(identifier, safe='')}"


def past_warnings_link() -> str:
    return f"{site_url(CAP_ALERTS_LIST_KEY)}/alerts/past"


def cap_link(identifier: str) -> str:
    base = str(settings.API_BASE_URL or "").rstrip("/")
    return f"{base}/api/cap/{quote(identifier, safe='')}.xml"


async def infos_of(session: AsyncSession, alert_id: uuid.UUID) -> list[CapInfo]:
    infos = await session.scalars(
        select(CapInfo)
        .where(CapInfo.alert_id == alert_id)
        .order_by(CapInfo.sequence)
        .options(selectinload(CapInfo.areas))
    )
    return list(infos.all())


async def cancelled_warning(
    session: AsyncSession, alert: CapAlert | CapAlertPublic
) -> CapAlert | None:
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


async def cancelled_warnings(
    session: AsyncSession, alert: CapAlert | CapAlertPublic
) -> list[CapAlert]:
    """Every warning that a Cancel ended, in the order it names them.

    A Cancel also refers to the earlier messages of its warning (#913). An Update had
    ended those, so only a warning that was itself cancelled counts. When the state of
    none tells, the first one, as ``cancelled_warning`` answers.
    """
    if alert.msg_type != CapMessageType.CANCEL:
        return []
    first = await cancelled_warning(session, alert)
    found = await session.scalars(
        select(CapAlert)
        .join(CapReference, CapReference.identifier == CapAlert.identifier)
        .where(
            CapReference.alert_id == alert.id,
            CapAlert.sender == alert.sender,
            CapAlert.scope == CapScope.PUBLIC,
            CapAlert.status == alert.status,
            CapAlert.lifecycle_state == CapLifecycleState.CANCELLED,
        )
        .order_by(CapReference.sequence)
    )
    return list(dict.fromkeys(found.all())) or ([first] if first else [])


def cancelled_parts(
    parts: list[CapInfo], at: datetime, *, sent: datetime, warns: bool = False
) -> list[CapInfo]:
    """Omit expired parts unless the whole reference expired. Then keep its lead."""
    left = [part for part in parts if not has_ended(part, at)]
    if not left:
        return strongest_first(parts)[:1]
    if not warns and all(is_all_clear(part) for part in left):
        return left
    return [
        part
        for part in left
        if not is_all_clear(part)
        or _as_naive(part.onset or part.effective or sent) <= at
    ]


async def cancellation_groups(
    session: AsyncSession,
    alert: CapAlert | CapAlertPublic,
    about: CapAlert | None = None,
) -> list[tuple[CapAlert, list[CapInfo], datetime]]:
    """Parts in reference order, before choosing one headline per warning."""
    sources = [about] if about is not None else await cancelled_warnings(session, alert)
    groups = [(warning, await infos_of(session, warning.id)) for warning in sources]
    parts = [part for _, infos in groups for part in infos]
    if not any(map(is_all_clear, parts)):
        return [
            (warning, infos, _as_naive(warning.expired_at or alert.sent))
            for warning, infos in groups
        ]
    at = _as_naive(alert.sent)
    warns = any(not is_all_clear(part) and not has_ended(part, at) for part in parts)
    return [
        (warning, cancelled_parts(infos, at, sent=warning.sent, warns=warns), at)
        for warning, infos in groups
    ]


async def withdrawn_by(
    session: AsyncSession,
    alert: CapAlert | CapAlertPublic,
    *,
    about: CapAlert | None = None,
) -> list[Withdrawn]:
    """What a Cancel without a text tells: every warning it ended, the strongest first."""
    told: dict[uuid.UUID, Withdrawn] = {}
    for warning, infos, at in await cancellation_groups(session, alert, about):
        if info := part_withdrawn(infos, at):
            told[info.id] = Withdrawn(warning, infos, info, at)
            if not is_all_clear(info):
                clears = [part for part in infos if is_all_clear(part)]
                for part in other_parts(clears, None, at):
                    told[part.id] = Withdrawn(warning, infos, part, at)
    return [told[info.id] for info in strongest_first(w.info for w in told.values())]


def withdrawal(ended: list[Withdrawn]) -> str:
    return words.withdrawal_label(is_all_clear(one.info) for one in ended)


def joined_headlines(ended: list[Withdrawn]) -> str:
    return "; ".join(
        dict.fromkeys(
            one.hazard if is_all_clear(one.info) else one.info.headline for one in ended
        )
    )


def note_on_ended(ended: list[Withdrawn]) -> str | None:
    """What a text about the first warning says of its other parts and of the others."""
    others = [
        f"{one.hazard}." if is_all_clear(one.info) else f"Also cancelled: {one.hazard}."
        for one in ended[1:]
    ]
    notes = (
        note_on_other_parts(one.infos, one.info, one.at, cancelled=True)
        for one in ended
    )
    if any(notes):
        areas = EVERY_AREA_CANCELLED if len(ended) > 1 else ALL_AREAS_CANCELLED
        if withdrawal(ended):
            areas = "This applies to all areas of the original messages."
        others.append(areas)
    return " ".join(others) or None


def _area_names(info: CapInfo) -> str:
    areas = sorted(info.areas, key=lambda area: area.sequence)
    return "; ".join(area.area_desc for area in areas)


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
    that it was cancelled and why. When it ended more than one warning, it names them
    all, and links to the list of past warnings.
    """
    cancelled = alert.msg_type == CapMessageType.CANCEL
    now = utc_now()
    infos = await infos_of(session, alert.id)
    info = part_to_tell(infos, now)
    link = alert_link(alert.identifier)
    references = await withdrawn_by(session, alert) if cancelled else []
    label = withdrawal(references)
    ended_here = [] if infos else references
    check = bool(label and ended_here)
    if ended_here:
        first = ended_here[0]
        infos, info, now = first.infos, first.info, first.at
        link = alert_link(first.warning.identifier)
    if info is None:
        return None
    several = len(ended_here) > 1
    later = not cancelled and not has_started(info, now)
    # Over by its time, or cancelled, expired or replaced by the desk.
    ended = has_ended(info, now) or alert.lifecycle_state in (
        CapLifecycleState.CANCELLED,
        CapLifecycleState.EXPIRED,
    )
    return AlertContent(
        identifier=alert.identifier,
        msg_type=alert.msg_type.value,
        withdrawal_action=words.CHECK if check else label,
        label=label
        or (
            f"{len(ended_here)} weather alerts cancelled"
            if several
            else _LABELS.get(alert.msg_type, "Weather alert")
        ),
        headline=joined_headlines(ended_here) if several or check else info.headline,
        event=info.event,
        # Whatever severity it was written with, an All Clear warns of nothing.
        severity=(words.WITHDRAWN if label else "All clear")
        if is_all_clear(info)
        else info.severity.value,
        urgency=info.urgency.value,
        certainty=info.certainty.value,
        areas=_area_names(info),
        effective=None if cancelled else format_time(info.effective or alert.sent),
        starts_later=format_time(info.effective) if later else None,
        expected_from=(
            None if cancelled or ended else format_time(expected_from(info, alert.sent))
        ),
        expires=None if cancelled else format_time(info.expires),
        ended=ended,
        other_parts=note_on_ended(ended_here)
        if ended_here
        else note_on_other_parts(infos, info, now, cancelled=cancelled),
        instruction=words.CHECK if check else None if ended_here else info.instruction,
        advice="What to do" if check else _advice(alert, info, now, ended=ended),
        reason=alert.note if cancelled else None,
        alert_link=past_warnings_link() if several else link,
        cap_link=cap_link(alert.identifier),
        ended_warnings=tuple(
            f"Cancelled: {one.hazard}"
            if label and not is_all_clear(one.info)
            else one.hazard
            for one in ended_here
        )
        if several
        else (),
        ended_events=tuple(
            f"{words.WITHDRAWN if is_all_clear(one.info) else 'Cancelled'}: {_area_names(one.info) or one.info.event}"
            if label == words.MIXED
            else one.event
            for one in ended_here
        )
        if several
        else (),
    )


def nothing_to_tell(alert: CapAlert) -> bool:
    """An Ack or Error without a text is traffic between systems, not a failed alert."""
    return alert.msg_type not in _LABELS
