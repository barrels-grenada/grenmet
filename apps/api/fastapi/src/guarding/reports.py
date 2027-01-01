"""Security reports: written once, added to with notes, closed with an outcome."""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta

from sqlalchemy import ColumnElement, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppValidationError, AuthorizationError
from src.organisations import record_links
from src.organisations.dependencies import OrgContext
from src.pagination import PaginationParams
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA, utc_to_local

from . import people, places
from . import schemas as s
from .exceptions import GuardingConflictError, GuardingNotFoundError
from .models import GuardReportKind, Report, ReportCounter, ReportNote

INCIDENT = "incidents.incident"
#: Allowance for a phone clock that runs a little ahead.
CLOCK_SKEW = timedelta(minutes=5)
#: An earlier year is a slip of the pen. The first and last hours of the calendar cannot
#: change their time zone at all.
EARLIEST_YEAR = 2000


async def _visible(
    session: AsyncSession, org: OrgContext
) -> tuple[ColumnElement[bool], ...]:
    """All reports of a reader's airports, and always the person's own."""
    here = Report.organisation_id == org.organisation_id
    own = Report.reported_by == org.user.id
    if "guarding.reports.read" in await people.rights(session, org):
        may = await places.mine(session, org)
        return (here, may.only(Report.airport) | own)
    return (here, own)


async def _find(
    session: AsyncSession, org: OrgContext, report_id: uuid.UUID, *, lock: bool = False
) -> Report:
    query = select(Report).where(*await _visible(session, org), Report.id == report_id)
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    row = await session.scalar(query)
    if row is None:
        raise GuardingNotFoundError("Report")
    return row


async def _in_charge(
    session: AsyncSession, org: OrgContext, report_id: uuid.UUID
) -> Report:
    """Closing and linking belong to the airport, also for the person's own report."""
    await people.hold(session, org)
    row = await _find(session, org, report_id, lock=True)
    if not (await places.mine(session, org)).has(row.airport):
        raise AuthorizationError("Only a supervisor of that airport does this.")
    return row


async def _reference(session: AsyncSession, organisation_id: str, now: datetime) -> str:
    year = utc_to_local(now, GRENADA).year
    number = await session.scalar(
        insert(ReportCounter)
        .values(organisation_id=organisation_id, year=year, last_number=1)
        .on_conflict_do_update(
            index_elements=[ReportCounter.organisation_id, ReportCounter.year],
            set_={"last_number": ReportCounter.last_number + 1},
        )
        .returning(ReportCounter.last_number)
    )
    return f"SEC-{year}-{number:04d}"


async def write(
    session: AsyncSession,
    org: OrgContext,
    payload: s.GuardReportCreate,
    *,
    round_point_id: uuid.UUID | None = None,
) -> uuid.UUID:
    now = utc_now()
    happened = payload.happened_at
    if not EARLIEST_YEAR <= happened.year <= now.year + 1:
        raise AppValidationError("Check the year of the date.")
    if happened.tzinfo is not None:
        happened = happened.astimezone(UTC).replace(tzinfo=None)
    if happened > now + CLOCK_SKEW:
        raise AppValidationError("The time cannot be in the future.")
    row = Report(
        organisation_id=org.organisation_id,
        reference=await _reference(session, org.organisation_id, now),
        reported_by=org.user.id,
        round_point_id=round_point_id,
        **payload.model_dump(exclude={"happened_at", "kind"}),
        kind=payload.kind.value,
        happened_at=min(happened, now),
    )
    session.add(row)
    await session.flush()
    return row.id


def _public(row: Report, named: people.Names) -> s.GuardReportPublic:
    return s.GuardReportPublic(
        id=row.id,
        airport=row.airport,
        reference=row.reference,
        kind=GuardReportKind(row.kind),
        happened_at=row.happened_at,
        place=row.place,
        reported_by=named.of(row.reported_by),
        created_at=row.created_at,
        closed_at=row.closed_at,
    )


async def page(
    session: AsyncSession,
    org: OrgContext,
    paging: PaginationParams,
    *,
    airport: str | None,
    kind: GuardReportKind | None,
    is_open: bool | None,
) -> s.GuardReportPage:
    where = [*await _visible(session, org)]
    if airport is not None:
        where.append(Report.airport == airport)
    if kind is not None:
        where.append(Report.kind == kind.value)
    if is_open is not None:
        where.append(
            Report.closed_at.is_(None) if is_open else Report.closed_at.is_not(None)
        )
    count = await session.scalar(select(func.count(Report.id)).where(*where))
    rows: Sequence[Report] = (
        await session.scalars(
            select(Report)
            .where(*where)
            .order_by(Report.happened_at.desc(), Report.id)
            .offset(paging.skip)
            .limit(paging.size)
        )
    ).all()
    named = await people.names(session, [row.reported_by for row in rows])
    return s.GuardReportPage(
        data=[_public(row, named) for row in rows],
        count=count or 0,
        page=paging.page,
        size=paging.size,
    )


async def _incident_title(
    session: AsyncSession,
    org: OrgContext,
    incident_id: str,
    *,
    airport: str | None = None,
) -> str | None:
    """Resolve a visible title, with airport eligibility for a new link."""
    ref = (INCIDENT, incident_id)
    if airport is not None:
        link = await record_links.resolve_new_link(
            session,
            organisation_id=org.organisation_id,
            membership=org.membership,
            ref=ref,
        )
        return link.title if link and link.airport in (None, airport) else None
    found = await record_links.resolve(
        session,
        organisation_id=org.organisation_id,
        membership=org.membership,
        refs=[ref],
    )
    return found[ref].title if ref in found else None


async def detail(
    session: AsyncSession, org: OrgContext, report_id: uuid.UUID
) -> s.GuardReportDetail:
    row = await _find(session, org, report_id)
    notes = (
        await session.scalars(
            select(ReportNote)
            .where(ReportNote.report_id == row.id)
            .order_by(ReportNote.created_at, ReportNote.id)
        )
    ).all()
    named = await people.names(
        session, [row.reported_by, row.closed_by, *(n.author_id for n in notes)]
    )
    title = (
        await _incident_title(session, org, row.incident_id)
        if row.incident_id
        else None
    )
    return s.GuardReportDetail(
        **_public(row, named).model_dump(),
        text=row.text,
        action_taken=row.action_taken,
        closed_by=named.maybe(row.closed_by),
        outcome=row.outcome,
        closed_alone=row.closed_alone,
        notes=[
            s.GuardReportNotePublic(
                id=note.id,
                author=named.of(note.author_id),
                text=note.text,
                created_at=note.created_at,
            )
            for note in notes
        ],
        incident_id=row.incident_id if title else None,
        incident_title=title,
        in_charge=(await places.mine(session, org)).has(row.airport),
    )


async def add_note(
    session: AsyncSession, org: OrgContext, report_id: uuid.UUID, text: str
) -> uuid.UUID:
    """Also on a closed report: a late fact belongs to the record."""
    row = await _find(session, org, report_id)
    note = ReportNote(
        organisation_id=org.organisation_id,
        report_id=row.id,
        author_id=org.user.id,
        text=text,
    )
    session.add(note)
    await session.flush()
    return note.id


async def link(
    session: AsyncSession, org: OrgContext, report_id: uuid.UUID, incident_id: str
) -> None:
    row = await _in_charge(session, org, report_id)
    if row.incident_id not in (None, incident_id):
        raise GuardingConflictError("This report is linked to another incident.")
    if (
        await _incident_title(
            session,
            org,
            incident_id,
            airport=row.airport if row.incident_id is None else None,
        )
        is None
    ):
        raise AppValidationError(
            "Choose an open incident you can read at this airport or with no airport recorded."
        )
    if row.incident_id == incident_id:
        return
    row.incident_id = incident_id
    await session.flush()


async def close(
    session: AsyncSession,
    org: OrgContext,
    report_id: uuid.UUID,
    payload: s.GuardReportClose,
) -> None:
    row = await _in_charge(session, org, report_id)
    own = row.reported_by == org.user.id
    if row.closed_at is not None:
        if (
            row.closed_by == org.user.id
            and row.outcome == payload.outcome
            and row.closed_alone == (payload.alone_reason if own else None)
        ):
            return  # pressed twice
        raise GuardingConflictError(
            "This report is closed already. Add a note if something is missing."
        )
    if own and payload.alone_reason is None:
        raise GuardingConflictError(
            "You wrote this report, so somebody else closes it. If nobody else is on duty, say so in the form."
        )
    row.closed_at = utc_now()
    row.closed_by = org.user.id
    row.outcome = payload.outcome
    row.closed_alone = payload.alone_reason if own else None
    await session.flush()
