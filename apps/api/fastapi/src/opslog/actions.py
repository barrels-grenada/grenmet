"""The action list (#1873): the log's open items with an owner and a last day.

There is no second list. An action **is** an entry marked for follow-up
(``handover.set_follow_up``), so every handover and daily report already carries it
until it is closed. This module adds who does it, by when, that someone started,
and dropping it with a reason. Its state is read from those columns, never stored:

    open         marked, not started, not closed
    in progress  ``follow_up_started_at`` set, not closed
    done         closed without a reason
    dropped      closed with ``follow_up_dropped_reason``

An action that comes from an incident, a handover or a daily report is an entry
about that record, linked by kind and id (ADR-0067). Corrective actions of a safety
case stay in ``cases``: they are protected and have their own verification.
Service functions flush; routers commit.
"""

import uuid
from collections.abc import Sequence
from datetime import date, datetime

import sqlalchemy as sa
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.exceptions import AppValidationError
from src.organisations import grants, record_links
from src.organisations.models import Membership, MembershipStatus
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

from . import report_scope, service
from .events import publish_entry_posted
from .exceptions import OpsLogConflictError
from .models import OpsLog, OpsLogEntry, OpsLogEntrySource
from .report_schemas import (
    ActionFilter,
    ActionState,
    OpsLogActionCreate,
    OpsLogActionPage,
    OpsLogActionPublic,
    OpsLogActionUpdate,
    OpsLogPeople,
    OpsLogPerson,
)
from .schemas import OpsLogRecordRef

LOG_READ_KEY = "opslog.entries.read"
PRIVATE_KEY = "opslog.entries.private"
MAX_PEOPLE = 500


def state_of(entry: OpsLogEntry) -> ActionState:
    if entry.follow_up_closed_at is not None:
        return (
            ActionState.DONE
            if entry.follow_up_dropped_reason is None
            else ActionState.DROPPED
        )
    if entry.follow_up_started_at is not None:
        return ActionState.IN_PROGRESS
    return ActionState.OPEN


def is_late(entry: OpsLogEntry, today: date) -> bool:
    return (
        entry.follow_up_closed_at is None
        and entry.follow_up_due_on is not None
        and entry.follow_up_due_on < today
    )


#: Late ones first, then the next due; without a last day the oldest first.
UNFINISHED_ORDER = (
    OpsLogEntry.follow_up_due_on.asc().nulls_last(),
    OpsLogEntry.follow_up_at.asc(),
    OpsLogEntry.id.asc(),
)


async def list_people(session: AsyncSession, *, organisation_id: str) -> OpsLogPeople:
    """The active members who may read the log, so an owner can see the action."""
    held = await grants.holders(
        session,
        organisation_id=organisation_id,
        permission_keys=(LOG_READ_KEY, PRIVATE_KEY),
    )
    readers = {user_id: keys for user_id, keys in held.items() if LOG_READ_KEY in keys}
    names = await service.user_names(session, set(readers))
    people = sorted(
        (
            OpsLogPerson(
                id=user_id, name=names.get(user_id), sees_private=PRIVATE_KEY in keys
            )
            for user_id, keys in readers.items()
        ),
        key=lambda p: (p.name is None, (p.name or "").casefold(), str(p.id)),
    )
    return OpsLogPeople(
        data=people[:MAX_PEOPLE], left_out=max(0, len(people) - MAX_PEOPLE)
    )


async def _require_owner(
    session: AsyncSession, *, organisation_id: str, owner_id: uuid.UUID, private: bool
) -> None:
    """Whoever is named must be able to see what they are named for."""
    membership = await session.scalar(
        select(Membership).where(
            Membership.organisation_id == organisation_id,
            Membership.user_id == owner_id,
            Membership.status == MembershipStatus.ACTIVE.value,
        )
    )
    held = (
        await grants.effective_keys(session, membership=membership)
        if membership is not None
        else frozenset()
    )
    if LOG_READ_KEY not in held:
        raise AppValidationError(
            "The person must be an active member who may read the log"
        )
    if private and PRIVATE_KEY not in held:
        raise AppValidationError(
            "This action is private. Name somebody who may see private entries."
        )


async def _public(
    session: AsyncSession,
    rows: Sequence[tuple[OpsLogEntry, OpsLog]],
    *,
    membership: Membership,
) -> list[OpsLogActionPublic]:
    names = await service.user_names(
        session,
        {
            user_id
            for entry, _ in rows
            for user_id in (entry.follow_up_owner_id, entry.follow_up_closed_by)
            if user_id
        },
    )
    links = await record_links.resolve(
        session,
        organisation_id=membership.organisation_id,
        membership=membership,
        refs=[
            (entry.source_kind, entry.source_id)
            for entry, _ in rows
            if entry.source_kind and entry.source_id
        ],
    )
    airports = await report_scope.airports_of(session, membership.organisation_id, rows)
    today = local_today()
    found = []
    for entry, log in rows:
        if entry.follow_up_at is None:
            continue
        record = None
        if entry.source_kind and entry.source_id:
            link = links.get((entry.source_kind, entry.source_id))
            record = OpsLogRecordRef(
                kind=entry.source_kind,
                id=entry.source_id,
                title=link.title if link else None,
                available=link is not None,
            )
        owner, closer = entry.follow_up_owner_id, entry.follow_up_closed_by
        found.append(
            OpsLogActionPublic(
                id=entry.id,
                log_id=log.id,
                log_name=log.name,
                airport=airports[entry.id],
                text=entry.text,
                location=entry.location,
                private=entry.private,
                state=state_of(entry),
                owner_id=owner,
                owner_name=names.get(owner) if owner else None,
                team=entry.follow_up_team,
                due_on=entry.follow_up_due_on,
                late=is_late(entry, today),
                record=record,
                opened_at=entry.follow_up_at,
                started_at=entry.follow_up_started_at,
                closed_at=entry.follow_up_closed_at,
                closed_by_name=names.get(closer) if closer else None,
                dropped_reason=entry.follow_up_dropped_reason,
                updated_at=entry.updated_at,
            )
        )
    return found


async def _one(
    session: AsyncSession, entry: OpsLogEntry, *, membership: Membership
) -> OpsLogActionPublic:
    log = await service.get_log(
        session, organisation_id=entry.organisation_id, log_id=entry.log_id
    )
    [public] = await _public(session, [(entry, log)], membership=membership)
    return public


async def get_action(
    session: AsyncSession, *, membership: Membership, entry_id: str
) -> OpsLogActionPublic:
    """An action its writer just made; those are never private."""
    entry = await service.visible_entry(
        session,
        organisation_id=membership.organisation_id,
        entry_id=entry_id,
        can_read_private=False,
    )
    return await _one(session, entry, membership=membership)


async def list_actions(
    session: AsyncSession,
    *,
    membership: Membership,
    can_read_private: bool,
    show: ActionFilter,
    airport: str | None,
    owner_id: uuid.UUID | None,
    skip: int,
    limit: int,
) -> OpsLogActionPage:
    scope = [
        OpsLogEntry.organisation_id == membership.organisation_id,
        OpsLogEntry.follow_up_at.is_not(None),
    ]
    if not can_read_private:
        scope.append(OpsLogEntry.private.is_(False))
    if owner_id is not None:
        scope.append(OpsLogEntry.follow_up_owner_id == owner_id)
    if airport is not None:
        scope.append(
            await report_scope.about_airport(
                session, membership.organisation_id, airport, scope
            )
        )
    is_open = OpsLogEntry.follow_up_closed_at.is_(None)
    unfinished, late, finished = (
        (
            await session.execute(
                select(
                    func.count().filter(is_open),
                    func.count().filter(
                        is_open, OpsLogEntry.follow_up_due_on < local_today()
                    ),
                    func.count().filter(sa.not_(is_open)),
                )
                .select_from(OpsLogEntry)
                .join(OpsLog, OpsLog.id == OpsLogEntry.log_id)
                .where(*scope)
            )
        )
        .tuples()
        .one()
    )
    query = (
        select(OpsLogEntry, OpsLog)
        .join(OpsLog, OpsLog.id == OpsLogEntry.log_id)
        .where(*scope)
    )
    if show is ActionFilter.UNFINISHED:
        query = query.where(is_open).order_by(*UNFINISHED_ORDER)
    else:
        query = query.where(sa.not_(is_open)).order_by(
            OpsLogEntry.follow_up_closed_at.desc(), OpsLogEntry.id
        )
    rows = (await session.execute(query.offset(skip).limit(limit))).tuples().all()
    return OpsLogActionPage(
        data=await _public(session, rows, membership=membership),
        count=unfinished if show is ActionFilter.UNFINISHED else finished,
        unfinished=unfinished,
        late=late,
        skip=skip,
        limit=limit,
    )


async def create_action(
    session: AsyncSession,
    *,
    membership: Membership,
    log_id: str,
    author: User,
    payload: OpsLogActionCreate,
) -> OpsLogActionPublic:
    """Write the entry and mark it, in one step."""
    organisation_id = membership.organisation_id
    log = await service.active_log(
        session, organisation_id=organisation_id, log_id=log_id
    )
    if payload.owner_id is not None:
        await _require_owner(
            session,
            organisation_id=organisation_id,
            owner_id=payload.owner_id,
            private=False,
        )
    source = payload.source
    if source is not None:
        ref = (source.kind, source.id)
        found = await record_links.resolve(
            session, organisation_id=organisation_id, membership=membership, refs=[ref]
        )
        if ref not in found:
            raise AppValidationError("The record it comes from is not available")
    now = utc_now()
    entry = OpsLogEntry(
        log_id=log.id,
        organisation_id=organisation_id,
        occurred_at=now,
        author_id=author.id,
        text=payload.text,
        source=OpsLogEntrySource.MANUAL.value,
        source_kind=source.kind if source else None,
        source_id=source.id if source else None,
        follow_up_at=now,
        follow_up_by=author.id,
        follow_up_owner_id=payload.owner_id,
        follow_up_team=payload.team,
        follow_up_due_on=payload.due_on,
    )
    session.add(entry)
    await session.flush()
    await publish_entry_posted(session, entry)
    return await _one(session, entry, membership=membership)


async def _locked(
    session: AsyncSession,
    *,
    organisation_id: str,
    entry_id: str,
    can_read_private: bool,
    expected_updated_at: datetime | None = None,
) -> OpsLogEntry:
    entry = await service.locked_entry(
        session,
        organisation_id=organisation_id,
        entry_id=entry_id,
        can_read_private=can_read_private,
    )
    await service.active_log(
        session, organisation_id=organisation_id, log_id=entry.log_id
    )
    if entry.follow_up_closed_at is not None:
        raise OpsLogConflictError("This action is closed. Open it again first.")
    service.require_version(entry, expected_updated_at)
    return entry


async def update_action(
    session: AsyncSession,
    *,
    membership: Membership,
    entry_id: str,
    user: User,
    can_read_private: bool,
    payload: OpsLogActionUpdate,
) -> OpsLogActionPublic:
    """Say who does it and by when. An entry that is not an action becomes one."""
    organisation_id = membership.organisation_id
    entry = await _locked(
        session,
        organisation_id=organisation_id,
        entry_id=entry_id,
        can_read_private=can_read_private,
        expected_updated_at=payload.expected_updated_at,
    )
    sent = payload.model_fields_set
    if "owner_id" in sent and payload.owner_id != entry.follow_up_owner_id:
        if payload.owner_id is not None:
            await _require_owner(
                session,
                organisation_id=organisation_id,
                owner_id=payload.owner_id,
                private=entry.private,
            )
        entry.follow_up_owner_id = payload.owner_id
    if "team" in sent:
        entry.follow_up_team = payload.team
    if "due_on" in sent:
        entry.follow_up_due_on = payload.due_on
    if entry.follow_up_at is None:
        entry.follow_up_at = utc_now()
        entry.follow_up_by = user.id
    await session.flush()
    return await _one(session, entry, membership=membership)


def _require_action(entry: OpsLogEntry) -> None:
    if entry.follow_up_at is None:
        raise OpsLogConflictError("This entry is not an action")


async def set_started(
    session: AsyncSession,
    *,
    membership: Membership,
    entry_id: str,
    can_read_private: bool,
    expected_updated_at: datetime | None = None,
) -> OpsLogActionPublic:
    entry = await _locked(
        session,
        organisation_id=membership.organisation_id,
        entry_id=entry_id,
        can_read_private=can_read_private,
    )
    _require_action(entry)
    # A repeat finds it started and changes nothing, whatever version it names.
    if entry.follow_up_started_at is None:
        service.require_version(entry, expected_updated_at)
        entry.follow_up_started_at = utc_now()
    await session.flush()
    return await _one(session, entry, membership=membership)


async def set_dropped(
    session: AsyncSession,
    *,
    membership: Membership,
    entry_id: str,
    user: User,
    can_read_private: bool,
    reason: str,
    expected_updated_at: datetime | None = None,
) -> OpsLogActionPublic:
    """It will not be done. The reason stays on the entry and in its history."""
    entry = await _locked(
        session,
        organisation_id=membership.organisation_id,
        entry_id=entry_id,
        can_read_private=can_read_private,
        expected_updated_at=expected_updated_at,
    )
    _require_action(entry)
    entry.follow_up_dropped_reason = reason
    entry.follow_up_closed_at = utc_now()
    entry.follow_up_closed_by = user.id
    await session.flush()
    return await _one(session, entry, membership=membership)
