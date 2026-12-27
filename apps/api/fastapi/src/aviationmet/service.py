"""Aviation met business logic (ADR-0079). Routers commit; these functions flush.

Issue (or the issue of an amendment) and cancel write, in the caller's transaction, the transmission-log row and
the integration event, so the record, its log and its event commit or roll back
together.
"""

from collections.abc import Sequence
from datetime import UTC, date, datetime
from typing import Any

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.exceptions import AppValidationError
from src.pagination import PaginationParams
from src.utils.datetime import utc_now

from . import events, rendering, transitions
from .exceptions import SecondPersonError, WarningConflictError, WarningNotFoundError
from .models import (
    AviationSettings,
    AviationWarning,
    Transmission,
    TransmissionAction,
    TransmissionChannel,
    TransmissionResult,
    WarningKind,
    WarningStatus,
)
from .schemas import (
    MAX_LEAD,
    PAST_TOLERANCE,
    AviationSettingsUpdate,
    ShiftDuty,
    WarningCreate,
    WarningUpdate,
    zoned,
)
from .taf_schedule import TafIssueTime


def naive_utc(moment: datetime) -> datetime:
    """Convert a zoned time to UTC and drop the zone: the columns hold naive UTC.

    A time without a zone is refused (the schema does too), never read as UTC."""
    try:
        return zoned(moment).astimezone(UTC).replace(tzinfo=None)
    except ValueError as exc:
        raise AppValidationError(str(exc)) from exc


def _require_window(warning: AviationWarning) -> None:
    """A new or edited warning must not have ended and must not start too far ahead."""
    now = utc_now()
    if warning.valid_to <= now:
        raise AppValidationError("The validity period has already ended")
    if warning.valid_from < now - PAST_TOLERANCE:
        raise AppValidationError(
            "Validity cannot have started more than 10 minutes ago"
        )
    if warning.valid_from > now + MAX_LEAD:
        raise AppValidationError("Validity cannot start more than 24 hours ahead")


def _require_not_ended(warning: AviationWarning) -> None:
    if warning.valid_to <= utc_now():
        raise WarningConflictError("The validity period has ended")


def _apply(warning: AviationWarning, payload: WarningCreate | WarningUpdate) -> None:
    warning.kind = payload.kind.value
    warning.aerodrome = payload.aerodrome
    warning.phenomenon = payload.phenomenon.value
    warning.observed = payload.observed
    warning.trend = payload.trend.value
    warning.wind_speed_kt = payload.wind_speed_kt
    warning.gust_kt = payload.gust_kt
    warning.wind_direction_deg = payload.wind_direction_deg
    warning.runway = payload.runway
    warning.remarks = payload.remarks
    warning.valid_from = naive_utc(payload.valid_from)
    warning.valid_to = naive_utc(payload.valid_to)


async def get_warning(
    session: AsyncSession,
    *,
    organisation_id: str,
    warning_id: str,
    lock: bool = False,
) -> AviationWarning:
    query = select(AviationWarning).where(
        AviationWarning.id == warning_id,
        AviationWarning.organisation_id == organisation_id,
    )
    if lock:
        query = query.with_for_update()
    warning = await session.scalar(query)
    if warning is None:
        raise WarningNotFoundError()
    return warning


async def transmissions_of(
    session: AsyncSession, warning_ids: Sequence[str]
) -> dict[str, list[Transmission]]:
    found: dict[str, list[Transmission]] = {}
    if not warning_ids:
        return found
    rows = await session.scalars(
        select(Transmission)
        .where(Transmission.warning_id.in_(warning_ids))
        .order_by(Transmission.sent_at, Transmission.id)
    )
    for row in rows:
        found.setdefault(row.warning_id, []).append(row)
    return found


async def list_warnings(
    session: AsyncSession,
    *,
    organisation_id: str,
    status: WarningStatus | None,
    kind: WarningKind | None,
    aerodrome: str | None,
    active_only: bool,
    pagination: PaginationParams,
) -> tuple[Sequence[AviationWarning], int]:
    query = select(AviationWarning).where(
        AviationWarning.organisation_id == organisation_id
    )
    if active_only:
        now = utc_now()
        query = query.where(
            AviationWarning.status == WarningStatus.ISSUED.value,
            AviationWarning.valid_from <= now,
            AviationWarning.valid_to > now,
        )
    elif status is not None:
        query = query.where(AviationWarning.status == status.value)
    if kind is not None:
        query = query.where(AviationWarning.kind == kind.value)
    if aerodrome:
        query = query.where(AviationWarning.aerodrome == aerodrome.upper())
    count = await session.scalar(select(func.count()).select_from(query.subquery()))
    rows = await session.scalars(
        query.order_by(AviationWarning.created_at.desc(), AviationWarning.id.desc())
        .offset(pagination.skip)
        .limit(pagination.limit)
    )
    return rows.all(), int(count or 0)


async def create_warning(
    session: AsyncSession,
    *,
    organisation_id: str,
    author: User,
    payload: WarningCreate,
) -> AviationWarning:
    warning = AviationWarning(
        organisation_id=organisation_id,
        status=WarningStatus.DRAFT.value,
        drafted_by=author.id,
    )
    _apply(warning, payload)
    _require_window(warning)
    session.add(warning)
    await session.flush()
    return warning


async def update_warning(
    session: AsyncSession,
    *,
    organisation_id: str,
    warning_id: str,
    actor: User,
    payload: WarningUpdate,
) -> AviationWarning:
    warning = await get_warning(
        session, organisation_id=organisation_id, warning_id=warning_id, lock=True
    )
    if warning.status != WarningStatus.DRAFT.value:
        raise WarningConflictError("Only a draft can be edited")
    if actor.id != warning.drafted_by:
        # The check must be independent of whoever wrote the content, so a draft
        # is never rewritten by someone else; they draft their own.
        raise SecondPersonError("Only the person who drafted a warning can edit it")
    if warning.supersedes_id and (
        payload.kind.value != warning.kind or payload.aerodrome != warning.aerodrome
    ):
        raise AppValidationError(
            "An amendment keeps the kind and aerodrome of the warning it amends"
        )
    _apply(warning, payload)
    _require_window(warning)
    warning.revision += 1
    await session.flush()
    return warning


async def discard_warning(
    session: AsyncSession, *, organisation_id: str, warning_id: str, actor: User
) -> AviationWarning:
    """Set a draft aside (its row is kept). An abandoned amendment draft stops
    blocking a new amendment of the same warning."""
    warning = await get_warning(
        session, organisation_id=organisation_id, warning_id=warning_id, lock=True
    )
    transitions.discard_warning(warning, actor_id=actor.id)
    await session.flush()
    return warning


async def second_person_required(session: AsyncSession, organisation_id: str) -> bool:
    """The organisation's two-person setting; off until it turns it on (#4115)."""
    value = await session.scalar(
        select(AviationSettings.require_second_person).where(
            AviationSettings.organisation_id == organisation_id
        )
    )
    return bool(value)


async def taf_issue_time(session: AsyncSession, organisation_id: str) -> TafIssueTime:
    """When the organisation's routine TAFs go out; both are accepted until it chooses."""
    value = await session.scalar(
        select(AviationSettings.taf_issue_time).where(
            AviationSettings.organisation_id == organisation_id
        )
    )
    return TafIssueTime(value or TafIssueTime.UNDECIDED)


async def get_settings(session: AsyncSession, organisation_id: str) -> AviationSettings:
    found = await session.get(AviationSettings, organisation_id)
    if found is not None:
        return found
    return AviationSettings(
        organisation_id=organisation_id,
        require_second_person=False,
        taf_issue_time=TafIssueTime.UNDECIDED.value,
        shift_duties=None,
        updated_by=None,
    )


def _duties(duties: list[ShiftDuty] | None) -> list[dict[str, Any]] | None:
    return None if duties is None else [duty.model_dump() for duty in duties]


async def update_settings(
    session: AsyncSession,
    *,
    organisation_id: str,
    changes: AviationSettingsUpdate,
    actor: User,
) -> AviationSettings:
    """Change what was sent. The row is locked so two changes settle in order; the
    change history records who made it (``audit.py``)."""
    row = await session.scalar(
        select(AviationSettings)
        .where(AviationSettings.organisation_id == organisation_id)
        .with_for_update()
    )
    if row is None:
        row = AviationSettings(organisation_id=organisation_id)
        session.add(row)
    if changes.require_second_person is not None:
        row.require_second_person = changes.require_second_person
    if changes.taf_issue_time is not None:
        row.taf_issue_time = changes.taf_issue_time.value
    if "shift_duties" in changes.model_fields_set:
        if "shift_duties_before" in changes.model_fields_set and (
            _duties(changes.shift_duties_before) != row.shift_duties
        ):
            raise WarningConflictError("Somebody changed what the shifts owe meanwhile")
        row.shift_duties = _duties(changes.shift_duties)
    row.updated_by = actor.id
    row.updated_at = utc_now()
    await session.flush()
    return row


async def check_warning(
    session: AsyncSession,
    *,
    organisation_id: str,
    warning_id: str,
    actor: User,
    revision: int,
) -> AviationWarning:
    warning = await get_warning(
        session, organisation_id=organisation_id, warning_id=warning_id, lock=True
    )
    if warning.status == WarningStatus.DRAFT.value:
        _require_not_ended(warning)
        if revision != warning.revision:
            # The drafter edited after the checker read it: the check would
            # approve content nobody else reviewed.
            raise WarningConflictError("The draft changed since you read it")
    transitions.check_warning(
        warning,
        actor_id=actor.id,
        require_second_person=await second_person_required(session, organisation_id),
    )
    await session.flush()
    return warning


async def _next_sequence(
    session: AsyncSession, warning: AviationWarning, day: date
) -> int:
    """The next message number for this aerodrome and kind on ``day``.

    Issues and cancellations share one count; an advisory lock for the
    (organisation, aerodrome, kind) serialises concurrent numbering."""
    await session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {
            "key": f"aviationmet:{warning.organisation_id}:{warning.aerodrome}:{warning.kind}"
        },
    )
    base = (
        AviationWarning.organisation_id == warning.organisation_id,
        AviationWarning.aerodrome == warning.aerodrome,
        AviationWarning.kind == warning.kind,
    )
    issued = await session.scalar(
        select(func.max(AviationWarning.sequence)).where(
            *base, AviationWarning.issue_day == day
        )
    )
    cancelled = await session.scalar(
        select(func.max(AviationWarning.cancel_sequence)).where(
            *base, func.date(AviationWarning.cancelled_at) == day
        )
    )
    return max(issued or 0, cancelled or 0) + 1


async def _transmit(
    session: AsyncSession,
    warning: AviationWarning,
    action: TransmissionAction,
    *,
    event_step: str | None = None,
) -> None:
    """One log row and one integration event, in the caller's transaction."""
    row = Transmission(
        warning_id=warning.id,
        organisation_id=warning.organisation_id,
        action=action.value,
        channel=TransmissionChannel.OPS_FEED.value,
        sent_at=utc_now(),
        result=TransmissionResult.QUEUED.value,
    )
    session.add(row)
    await session.flush()
    await events.publish_warning(
        session, warning, event_step or action, transmission_id=row.id
    )


async def issue_warning(
    session: AsyncSession, *, organisation_id: str, warning_id: str, actor: User
) -> AviationWarning:
    warning = await get_warning(
        session, organisation_id=organisation_id, warning_id=warning_id, lock=True
    )
    superseded: AviationWarning | None = None
    if warning.status == WarningStatus.CHECKED.value:
        _require_not_ended(warning)
        if warning.supersedes_id:
            # Lock order: the amendment first (above), then the warning it replaces.
            superseded = await get_warning(
                session,
                organisation_id=organisation_id,
                warning_id=warning.supersedes_id,
                lock=True,
            )
            if superseded.status != WarningStatus.ISSUED.value:
                raise WarningConflictError(
                    "The warning this amends is no longer issued"
                )
            _require_not_ended(superseded)
    transitions.issue_warning(
        warning,
        actor_id=actor.id,
        require_second_person=await second_person_required(session, organisation_id),
    )
    if superseded is not None:
        transitions.supersede_warning(superseded)
    warning.issue_day = (warning.issued_at or utc_now()).date()
    warning.sequence = await _next_sequence(session, warning, warning.issue_day)
    warning.issued_text = rendering.render_warning(warning)
    await session.flush()
    await _transmit(
        session,
        warning,
        TransmissionAction.ISSUE,
        event_step="amend" if superseded is not None else None,
    )
    return warning


async def amend_warning(
    session: AsyncSession, *, organisation_id: str, warning_id: str, actor: User
) -> AviationWarning:
    """Draft an amendment of an issued warning: a copy that supersedes it once issued.

    The copy goes through the check and issue like any draft, so the two-person
    rule is unchanged. One open amendment per issued warning."""
    old = await get_warning(
        session, organisation_id=organisation_id, warning_id=warning_id, lock=True
    )
    if old.status != WarningStatus.ISSUED.value:
        raise WarningConflictError("Only an issued warning can be amended")
    _require_not_ended(old)
    open_one = await session.scalar(
        select(AviationWarning.id).where(
            AviationWarning.supersedes_id == old.id,
            AviationWarning.status.in_(
                (WarningStatus.DRAFT.value, WarningStatus.CHECKED.value)
            ),
        )
    )
    if open_one is not None:
        raise WarningConflictError("This warning already has an amendment in progress")
    # The copy starts now when the original began earlier (a draft may start at most
    # 10 minutes ago, and the original may have run for hours); the end is kept.
    # A start still in the future is kept as it is.
    start = max(old.valid_from, utc_now())
    warning = AviationWarning(
        organisation_id=organisation_id,
        status=WarningStatus.DRAFT.value,
        drafted_by=actor.id,
        supersedes_id=old.id,
        kind=old.kind,
        aerodrome=old.aerodrome,
        phenomenon=old.phenomenon,
        observed=old.observed,
        trend=old.trend,
        wind_speed_kt=old.wind_speed_kt,
        gust_kt=old.gust_kt,
        wind_direction_deg=old.wind_direction_deg,
        runway=old.runway,
        remarks=old.remarks,
        valid_from=start,
        valid_to=old.valid_to,
    )
    _require_window(warning)
    session.add(warning)
    await session.flush()
    return warning


async def cancel_warning(
    session: AsyncSession,
    *,
    organisation_id: str,
    warning_id: str,
    actor: User,
    reason: str | None,
) -> AviationWarning:
    warning = await get_warning(
        session, organisation_id=organisation_id, warning_id=warning_id, lock=True
    )
    if warning.status == WarningStatus.ISSUED.value:
        # An ended warning is withdrawn by expiry, not by a cancellation message.
        _require_not_ended(warning)
    transitions.cancel_warning(warning, actor_id=actor.id, reason=reason)
    warning.cancel_sequence = await _next_sequence(
        session, warning, (warning.cancelled_at or utc_now()).date()
    )
    warning.cancel_text = rendering.render_cancellation(warning)
    await session.flush()
    await _transmit(session, warning, TransmissionAction.CANCEL)
    return warning


async def expire_overdue(session: AsyncSession, *, now: datetime | None = None) -> int:
    """Move issued warnings past ``valid_to`` to expired. Returns how many."""
    moment = now or utc_now()
    rows = await session.scalars(
        select(AviationWarning)
        .where(
            AviationWarning.status == WarningStatus.ISSUED.value,
            AviationWarning.valid_to <= moment,
        )
        .with_for_update(skip_locked=True)
    )
    expired = 0
    for warning in rows:
        transitions.expire_warning(warning)
        await events.publish_warning(session, warning, "expire")
        expired += 1
    await session.flush()
    return expired
