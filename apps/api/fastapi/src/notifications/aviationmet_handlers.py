import uuid
from collections import defaultdict
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import Select, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.integration_events import IntegrationEvent
from src.organisations.models import Membership, MembershipStatus
from src.utils.timezones import GRENADA

from . import events, service
from .models import Notification, NotificationDelivery

EXPIRED = "Warning expired before delivery"
CANCELLED = "Warning cancelled before delivery"
REPLACED = "Warning replaced before delivery"
TOO_OLD = "Warning notice too old before delivery"
INELIGIBLE = "Warning recipient no longer eligible"
EVENT_KEY = "aviationmet.warning_changed"
CANCELLATION_USEFUL_FOR = timedelta(days=1)
# The service's own target for telling agencies, from the issue of the warning
# (``docs/operations/quality-verification-framework.md``, "Agency notification lag").
TOLD_WITHIN = timedelta(minutes=15)
WARNING = "aviation_warning"
_EXPIRY = "aviation_warning_expiry"
CANCELLATION = "aviation_warning_cancellation"
_KINDS = {"aerodrome": "Aerodrome warning", "wind_shear": "Wind-shear warning"}
_PREFIXES = {
    "issued": "",
    "amended": "Amended: ",
    "cancelled": "Cancelled: ",
    "expired": "Ended: ",
}


@dataclass(frozen=True)
class WarningDetails:
    reference: str
    conditions: str
    aerodrome: str
    kind: str
    valid_from: datetime
    valid_to: datetime
    cancelled_at: datetime | None
    previous: dict[str, str]
    superseded: bool
    cancelled: bool
    ended: bool
    #: A cancellation or end that is too old to announce.
    stale: bool
    link_path: str


WarningSource = Callable[
    [AsyncSession, str, str, str], Awaitable[WarningDetails | None]
]
_source: WarningSource | None = None


ReplacementQuery = Callable[[], Select[tuple[str | None, str]]]
IssueQuery = Callable[[], Select[tuple[str, datetime | None]]]
replacements: ReplacementQuery | None = None
issues: IssueQuery | None = None


def set_warning_source(
    source: WarningSource, replaced: ReplacementQuery, issued: IssueQuery
) -> None:
    global _source, replacements, issues
    _source = source
    replacements = replaced
    issues = issued


def register() -> None:
    events.register(
        events.EventDef(
            key=EVENT_KEY,
            label="Aerodrome and wind-shear warnings",
            description="An aerodrome or wind-shear warning was issued, changed, cancelled or ended.",
            audience="People with the chosen roles get new warnings. Active members who got a warning still hear when it changes or ends, even without the role.",
            title="{{ title }}",
            body="{{ summary }}",
            variables=("title", "summary"),
            receivers=events.ORGANISATION_MEMBERS,
            urgent=True,
            email_mutable=False,
            fixed_text=True,
        )
    )


async def _recipients(
    session: AsyncSession,
    organisation_id: str,
    warning_id: str,
    details: WarningDetails,
    recipient_id: uuid.UUID | None = None,
) -> tuple[set[uuid.UUID], dict[uuid.UUID, set[str]]]:
    known: dict[uuid.UUID, set[str]] = defaultdict(set)
    ids = set(details.previous)
    if details.cancelled_at is not None:
        ids.add(warning_id)
    if ids:
        history = select(Notification.recipient_user_id, Notification.entity_id).where(
            Notification.organisation_id == organisation_id,
            Notification.event_key == EVENT_KEY,
            Notification.entity_type == WARNING,
            Notification.entity_id.in_(ids),
            Notification.in_bell.is_(True),
        )
        if recipient_id is not None:
            history = history.where(Notification.recipient_user_id == recipient_id)
        for user_id, prior_id in await session.execute(history):
            if prior_id:
                known[user_id].add(prior_id)
    holders = await service.effective_recipients(
        session,
        event_key=EVENT_KEY,
        organisation_id=organisation_id,
        recipients=known,
        among=(recipient_id,) if recipient_id is not None else None,
    )
    if not holders:
        return set(), known
    members = set(
        await session.scalars(
            select(Membership.user_id).where(
                Membership.organisation_id == organisation_id,
                Membership.user_id.in_(holders),
                Membership.status == MembershipStatus.ACTIVE.value,
            )
        )
    )
    return members, known


def _time(moment: datetime) -> str:
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    utc = moment.astimezone(UTC)
    local = moment.astimezone(GRENADA)
    return f"{utc:%d %b %Y %H:%M} UTC ({local:%d %b %Y %H:%M} Grenada)"


async def on_warning(session: AsyncSession, event: IntegrationEvent) -> None:
    organisation_id = event.organisation_id
    if not organisation_id or _source is None:
        return
    step = event.name.rsplit("_", 1)[-1]
    warning_id = event.data.model_dump()["warning_id"]
    details = await _source(session, organisation_id, warning_id, step)
    if details is None or details.stale:
        return
    recipients, known = await _recipients(session, organisation_id, warning_id, details)
    if not recipients:
        return
    label = f"{details.aerodrome} {_KINDS[details.kind]} {details.reference}"
    validity = f"{_time(details.valid_from)} to {_time(details.valid_to)}"
    entity_type = WARNING
    if details.cancelled_at is not None:
        entity_type = CANCELLATION
        summary = (
            f"This warning was cancelled at {_time(details.cancelled_at)}. "
            f"Original validity {validity}."
        )
    elif details.ended:
        step = "expired"
        entity_type = _EXPIRY
        summary = f"The replacement warning ended at {_time(details.valid_to)}. Original validity {validity}."
    else:
        summary = f"Valid {validity}. {details.conditions}."

    # Urgent notices always reach the bell. Different people may have joined
    # between amendments, so group only those with the same notice history.
    if step == "expired":
        # A delivered amendment already gave its recipients the new end time.
        sent = await session.scalars(
            select(Notification.recipient_user_id)
            .join(NotificationDelivery)
            .where(
                Notification.organisation_id == organisation_id,
                Notification.event_key == EVENT_KEY,
                Notification.entity_type == WARNING,
                Notification.entity_id == warning_id,
                NotificationDelivery.sent_at.is_not(None),
            )
        )
        recipients.difference_update(sent)
    groups: dict[str, set[uuid.UUID]] = defaultdict(set)
    for user_id in recipients:
        refs = [ref for key, ref in details.previous.items() if key in known[user_id]]
        if step == "expired" and not refs:
            continue
        message = summary
        if step == "amended" and details.previous:
            refs = refs or [next(iter(details.previous.values()))]
            message = f"{summary} Replaces warning {', '.join(refs)}."
        elif refs:
            message += f" Earlier warnings no longer in effect: {', '.join(refs)}."
        groups[message].add(user_id)

    for message, group in groups.items():
        await service.notify(
            session,
            event_key=EVENT_KEY,
            organisation_id=organisation_id,
            recipients=group,
            recipients_only=True,
            context={"title": f"{_PREFIXES[step]}{label}", "summary": message},
            link_path=details.link_path,
            entity_type=entity_type,
            entity_id=warning_id,
            dedupe_key=f"aviationmet.{step}:{warning_id}",
        )


async def email_skip_reason(session: AsyncSession, notice: Notification) -> str | None:
    if not notice.organisation_id or not notice.entity_id or _source is None:
        return INELIGIBLE
    step = {CANCELLATION: "cancelled", _EXPIRY: "expired"}.get(
        notice.entity_type or "", "delivery"
    )
    details = await _source(session, notice.organisation_id, notice.entity_id, step)
    if details is None:
        return INELIGIBLE
    recipients, _ = await _recipients(
        session,
        notice.organisation_id,
        notice.entity_id,
        details,
        notice.recipient_user_id,
    )
    if notice.recipient_user_id not in recipients:
        return INELIGIBLE
    if details.stale:
        return TOO_OLD
    if step == "delivery":
        if details.superseded:
            return REPLACED
        if details.cancelled:
            return CANCELLED
        if details.ended:
            return EXPIRED
    return None
