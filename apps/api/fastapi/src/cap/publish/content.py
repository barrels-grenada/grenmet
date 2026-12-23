"""Plain-language view of a published CAP alert, shared by the email and push channels."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime
from urllib.parse import quote
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.leading import leading_info
from src.cap.models import (
    CapAlert,
    CapArea,
    CapInfo,
    CapMessageType,
    CapReference,
)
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
    expires: str | None
    instruction: str | None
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


async def _info_for(session: AsyncSession, alert_id: uuid.UUID) -> CapInfo | None:
    infos = await session.scalars(select(CapInfo).where(CapInfo.alert_id == alert_id))
    return leading_info(infos.all(), utc_now())


async def referenced_alert(session: AsyncSession, alert: CapAlert) -> CapAlert | None:
    """The warning a message refers to (its first reference)."""
    reference = (
        await session.scalars(
            select(CapReference)
            .where(CapReference.alert_id == alert.id)
            .order_by(CapReference.sequence)
        )
    ).first()
    if reference is None:
        return None
    referenced: CapAlert | None = await session.scalar(
        select(CapAlert).where(CapAlert.identifier == reference.identifier)
    )
    return referenced


async def load_content(
    *, session: AsyncSession, alert: CapAlert
) -> AlertContent | None:
    """Content for an alert.

    A Cancel with a text of its own is sent with that text, and its link opens its own
    page. A Cancel without one borrows the headline, hazard and areas of the warning it
    cancels, never its instructions, and its link opens the page of that warning, which
    says that it was cancelled and why.
    """
    info = await _info_for(session, alert.id)
    page = alert.identifier
    borrowed = False
    if info is None:
        referenced = await referenced_alert(session, alert)
        if referenced is not None:
            info = await _info_for(session, referenced.id)
            page = referenced.identifier
            borrowed = True
    if info is None:
        return None
    areas = (
        await session.scalars(
            select(CapArea).where(CapArea.info_id == info.id).order_by(CapArea.sequence)
        )
    ).all()
    cancelled = alert.msg_type == CapMessageType.CANCEL
    return AlertContent(
        identifier=alert.identifier,
        msg_type=alert.msg_type.value,
        label=_LABELS.get(alert.msg_type, "Weather alert"),
        headline=info.headline,
        event=info.event,
        severity=info.severity.value,
        urgency=info.urgency.value,
        certainty=info.certainty.value,
        areas="; ".join(area.area_desc for area in areas),
        effective=None if cancelled else format_time(info.effective or alert.sent),
        expires=None if cancelled else format_time(info.expires),
        instruction=None if borrowed else info.instruction,
        reason=alert.note if cancelled else None,
        alert_link=alert_link(page),
        cap_link=cap_link(alert.identifier),
    )
