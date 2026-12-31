import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.integration_events import IntegrationEvent
from src.organisations.models import Membership, MembershipStatus
from src.utils.timezones import GRENADA

from . import events, service
from .models import Notification

EVENT_KEY = "aviationmet.warning_changed"
_WARNING = "aviation_warning"
_CANCELLATION = "aviation_warning_cancellation"
_KINDS = {"aerodrome": "Aerodrome warning", "wind_shear": "Wind-shear warning"}
_PREFIXES = {"issued": "", "amended": "Amended: ", "cancelled": "Cancelled: "}


@dataclass(frozen=True)
class WarningDetails:
    reference: str
    conditions: str
    replaces: str | None
    link_path: str


WarningSource = Callable[
    [AsyncSession, str, str, bool], Awaitable[WarningDetails | None]
]
_source: WarningSource | None = None


def set_warning_source(source: WarningSource) -> None:
    global _source
    _source = source


def register() -> None:
    events.register(
        events.EventDef(
            key=EVENT_KEY,
            label="Aviation warning changed",
            description="An aerodrome or wind-shear warning was issued, amended or cancelled.",
            audience="Your organisation's notification administrators choose which roles receive this.",
            title="{{ heading }}",
            body="{{ summary }}",
            variables=("heading", "summary"),
            receivers=events.ORGANISATION_MEMBERS,
            urgent=True,
        )
    )


async def _recipients(session: AsyncSession, organisation_id: str) -> set[uuid.UUID]:
    holders = await service.effective_recipients(
        session, event_key=EVENT_KEY, organisation_id=organisation_id, recipients=()
    )
    if not holders:
        return set()
    return set(
        await session.scalars(
            select(Membership.user_id).where(
                Membership.organisation_id == organisation_id,
                Membership.user_id.in_(holders),
                Membership.status == MembershipStatus.ACTIVE.value,
            )
        )
    )


def _time(moment: datetime) -> str:
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    utc = moment.astimezone(UTC)
    local = moment.astimezone(GRENADA)
    return f"{utc:%d %b %Y %H:%M} UTC ({local:%d %b %H:%M} Grenada)"


async def on_warning(session: AsyncSession, event: IntegrationEvent) -> None:
    data = event.data.model_dump()
    organisation_id = event.organisation_id
    if not organisation_id or _source is None:
        return
    step = event.name.rsplit("_", 1)[-1]
    warning_id = data["warning_id"]
    cancelled = step == "cancelled"
    details = await _source(session, organisation_id, warning_id, cancelled)
    if details is None:
        return
    recipients = await _recipients(session, organisation_id)
    if not recipients:
        return
    label = f"{data['aerodrome']} {_KINDS[data['kind']]} {details.reference}"
    validity = f"{_time(data['valid_from'])} to {_time(data['valid_to'])}"
    window = "Original validity" if cancelled else "Valid"
    summary = f"{details.conditions}. {window} {validity}."
    if step == "amended" and details.replaces:
        summary = f"Replaces warning {details.replaces}. {summary}"
    await service.notify(
        session,
        event_key=EVENT_KEY,
        organisation_id=organisation_id,
        recipients=recipients,
        recipients_only=True,
        context={"heading": f"{_PREFIXES[step]}{label}", "summary": summary},
        link_path=details.link_path,
        entity_type=_CANCELLATION if cancelled else _WARNING,
        entity_id=warning_id,
        dedupe_key=f"aviationmet.{step}:{warning_id}",
    )


async def email_still_wanted(session: AsyncSession, notice: Notification) -> bool:
    if not notice.organisation_id or not notice.entity_id or _source is None:
        return False
    details = await _source(
        session,
        notice.organisation_id,
        notice.entity_id,
        notice.entity_type == _CANCELLATION,
    )
    return details is not None and notice.recipient_user_id in await _recipients(
        session, notice.organisation_id
    )
