"""The daily report of one airport and one Grenada day (#1873).

It gathers what the system knows (log entries by category, handovers, actions,
weather, projects, and the sections other modules register in
``src/organisations/day_sections.py``) and adds four short fields the duty manager
writes. Until it is sent it is read live; sending keeps a copy as version 1, and a
later change is a new version with a reason. A version is never rewritten.

Two rules of honesty. A part with nothing in it reads "not reported", because an
empty log does not prove a quiet day. And the sender vouches for what is sent, so a
part the sender may not read is left out and says so; a part with another module's
free text is also hidden from a reader who lacks that module's read key.

Private entries never enter a report. People are stored as ids and named at read.
Service functions flush; routers commit.
"""

import uuid
from collections.abc import Iterable, Sequence
from datetime import date, datetime, time, timedelta
from typing import Any, NamedTuple

import sqlalchemy as sa
from pydantic import Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute, defer

from src import aerodrome_reports
from src.auth.models import User
from src.exceptions import AppValidationError
from src.models import BaseModel, UtcDateTime
from src.organisations import day_sections, grants
from src.organisations.models import Membership
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA, local_to_utc, local_today, utc_to_local

from . import actions, handover, projects, service
from .exceptions import OpsLogConflictError, OpsLogReportNotFoundError
from .models import (
    OpsLog,
    OpsLogCategory,
    OpsLogDailyReport,
    OpsLogDailyReportVersion,
    OpsLogEntry,
    OpsLogHandover,
    OpsLogProject,
    ProjectState,
)
from .report_schemas import (
    OpsLogReportContent,
    OpsLogReportDraft,
    OpsLogReportLine,
    OpsLogReportList,
    OpsLogReportOwn,
    OpsLogReportPart,
    OpsLogReportPublic,
    OpsLogReportSummary,
    OpsLogReportUpdate,
    OpsLogReportVersionSummary,
    ReportPartState,
)

OWN_FIELDS = ("staffing", "equipment", "works", "remark")
MAX_ENTRIES = 300
MAX_ACTIONS = 100
MAX_HANDOVERS = 20
#: Grenada hours whose weather report stands in the daily report.
WEATHER_HOURS = (6, 12, 18)
#: A weekly note still counts for the week after its own.
NOTE_LASTS = timedelta(days=7)

_STATE_WORDS = {
    ProjectState.ON_TRACK: "On track",
    ProjectState.AT_RISK: "At risk",
    ProjectState.DELAYED: "Delayed",
    ProjectState.FINISHED: "Finished",
}


class StoredLine(BaseModel):
    text: str
    at: UtcDateTime | None = None
    group: str | None = None
    details: list[str] = Field(default_factory=list)
    person_id: uuid.UUID | None = None
    late: bool = False
    kind: str | None = None
    id: str | None = None


class StoredPart(BaseModel):
    key: str
    title: str
    #: Why nothing is reported; null when there is something.
    note: str | None = None
    total: int = 0
    lines: list[StoredLine] = Field(default_factory=list)
    #: The key a reader needs besides ``opslog.reports.read``.
    read_key: str | None = None


class StoredContent(BaseModel):
    """``daily_report_version.content``."""

    parts: list[StoredPart]
    own: OpsLogReportOwn
    covers_until: UtcDateTime
    whole_day: bool


class Day(NamedTuple):
    """What a report is about. Times are naive UTC, ``stop`` excluded."""

    organisation_id: str
    airport: str | None
    day: date
    start: datetime
    stop: datetime


def _day_of(report: OpsLogDailyReport) -> Day:
    return Day(
        report.organisation_id,
        report.airport,
        report.day,
        local_to_utc(report.day, time.min, GRENADA),
        local_to_utc(report.day + timedelta(days=1), time.min, GRENADA),
    )


def _clock(moment: datetime, day: date) -> str:
    """The Grenada time, with the date when it is another day."""
    local = utc_to_local(moment, GRENADA)
    return f"{local:%H:%M}" if local.date() == day else f"{local:%d %b %H:%M}"


def _same_airport(
    column: InstrumentedAttribute[str | None], airport: str | None
) -> sa.ColumnElement[bool]:
    return column.is_(None) if airport is None else column == airport


# --- gathering ----------------------------------------------------------------------


def _day_entries(at: Day) -> tuple[sa.ColumnElement[bool], ...]:
    return (
        OpsLogEntry.organisation_id == at.organisation_id,
        OpsLogEntry.private.is_(False),
        OpsLogEntry.occurred_at >= at.start,
        OpsLogEntry.occurred_at < at.stop,
        _same_airport(OpsLog.airport, at.airport),
    )


async def _log_part(session: AsyncSession, at: Day) -> StoredPart:
    rows = (
        (
            await session.execute(
                select(
                    OpsLogEntry, OpsLog.name, OpsLogCategory.name, func.count().over()
                )
                .join(OpsLog, OpsLog.id == OpsLogEntry.log_id)
                .outerjoin(OpsLogCategory, OpsLogCategory.id == OpsLogEntry.category_id)
                .where(*_day_entries(at))
                .order_by(
                    OpsLog.name,
                    OpsLogCategory.name.asc().nulls_last(),
                    OpsLogEntry.occurred_at,
                    OpsLogEntry.id,
                )
                .limit(MAX_ENTRIES)
            )
        )
        .tuples()
        .all()
    )
    several = len({log for _, log, _, _ in rows}) > 1
    return StoredPart(
        key="log",
        title="Operations log",
        note=None if rows else "Nothing was written in the log for this day.",
        total=rows[0][3] if rows else 0,
        lines=[
            StoredLine(
                text=entry.text,
                at=entry.occurred_at,
                group=f"{log}: {category or 'No category'}"
                if several
                else category or "No category",
                details=[entry.location] if entry.location else [],
                kind="opslog.entry",
                id=entry.id,
            )
            for entry, log, category, _ in rows
        ],
    )


async def _handover_part(session: AsyncSession, at: Day) -> StoredPart:
    rows = (
        await session.scalars(
            select(OpsLogHandover)
            .options(defer(OpsLogHandover.items))
            .join(OpsLog, OpsLog.id == OpsLogHandover.log_id)
            .where(
                OpsLogHandover.organisation_id == at.organisation_id,
                OpsLogHandover.withdrawn_at.is_(None),
                OpsLogHandover.period_from < at.stop,
                OpsLogHandover.period_to > at.start,
                _same_airport(OpsLog.airport, at.airport),
            )
            .order_by(OpsLogHandover.period_from, OpsLogHandover.id)
            .limit(MAX_HANDOVERS)
        )
    ).all()
    lines = []
    for row in rows:
        counts = handover.Counts.model_validate(row.counts)
        lines.append(
            StoredLine(
                text=f"{row.log_name}: {_clock(row.period_from, at.day)} to "
                f"{_clock(row.period_to, at.day)}",
                details=[
                    f"{counts.open - counts.private_open} open, "
                    f"{counts.closed - counts.private_closed} closed in the shift",
                    "Taken over" if row.acknowledged_at else "Not taken over yet",
                    *([row.note] if row.note else []),
                ],
                kind="opslog.handover",
                id=row.id,
            )
        )
    return StoredPart(
        key="handovers",
        title="Shift handovers",
        note=None if lines else "No shift was handed over on this day.",
        total=len(lines),
        lines=lines,
    )


def _action_line(entry: OpsLogEntry, today: date) -> StoredLine:
    details = [actions.state_of(entry).value.replace("_", " ").capitalize()]
    if entry.follow_up_due_on is not None:
        details.append(f"By {entry.follow_up_due_on:%d %b %Y}")
    if entry.follow_up_team:
        details.append(entry.follow_up_team)
    if entry.follow_up_dropped_reason:
        details.append(f"Reason: {entry.follow_up_dropped_reason}")
    return StoredLine(
        text=entry.text,
        details=details,
        person_id=entry.follow_up_owner_id,
        late=actions.is_late(entry, today),
        kind="opslog.entry",
        id=entry.id,
    )


async def _action_lines(
    session: AsyncSession,
    at: Day,
    where: Sequence[sa.ColumnElement[bool]],
    order: Sequence[Any],
) -> tuple[int, list[StoredLine]]:
    rows = (
        (
            await session.execute(
                select(OpsLogEntry, func.count().over())
                .join(OpsLog, OpsLog.id == OpsLogEntry.log_id)
                .where(
                    OpsLogEntry.organisation_id == at.organisation_id,
                    OpsLogEntry.private.is_(False),
                    _same_airport(OpsLog.airport, at.airport),
                    *where,
                )
                .order_by(*order)
                .limit(MAX_ACTIONS)
            )
        )
        .tuples()
        .all()
    )
    today = local_today()
    return rows[0][1] if rows else 0, [_action_line(row, today) for row, _ in rows]


async def _action_parts(session: AsyncSession, at: Day) -> list[StoredPart]:
    open_total, open_lines = await _action_lines(
        session,
        at,
        (
            OpsLogEntry.follow_up_at.is_not(None),
            OpsLogEntry.follow_up_closed_at.is_(None),
        ),
        actions.UNFINISHED_ORDER,
    )
    closed_total, closed_lines = await _action_lines(
        session,
        at,
        (
            OpsLogEntry.follow_up_closed_at >= at.start,
            OpsLogEntry.follow_up_closed_at < at.stop,
        ),
        (OpsLogEntry.follow_up_closed_at, OpsLogEntry.id),
    )
    return [
        StoredPart(
            key="actions",
            title="Actions still to do",
            note=None if open_lines else "No action is open in the list.",
            total=open_total,
            lines=open_lines,
        ),
        StoredPart(
            key="actions_closed",
            title="Actions done or dropped this day",
            note=None if closed_lines else "No action was closed on this day.",
            total=closed_total,
            lines=closed_lines,
        ),
    ]


async def _weather_part(at: Day, now: datetime) -> StoredPart:
    part = StoredPart(key="weather", title="Weather of the day")
    if at.airport is None:
        part.note = "The log names no airport, so no weather report can be looked up."
        return part
    missing = []
    for hour in WEATHER_HOURS:
        moment = local_to_utc(at.day, time(hour), GRENADA)
        if moment > now:
            continue
        report = await aerodrome_reports.nearest(at.airport, moment)
        if report is None:
            missing.append(f"{hour:02d}:00")
        else:
            part.lines.append(StoredLine(text=report.text, at=report.observed_at))
    part.total = len(part.lines)
    if not part.lines:
        part.note = f"No weather report of {at.airport} was found for this day."
    elif missing:
        part.total += 1
        part.lines.append(StoredLine(text=f"Not reported at {', '.join(missing)}"))
    return part


async def _project_part(session: AsyncSession, at: Day) -> StoredPart:
    rows = [
        project
        for project in await projects.active_projects(
            session, organisation_id=at.organisation_id
        )
        if project.airport == at.airport
    ]
    notes = await projects.latest_notes(session, [r.id for r in rows], until=at.day)
    oldest = projects.monday_of(at.day) - NOTE_LASTS
    lines = []
    for row in rows:
        note = notes.get(row.id)
        if note is None:
            details = ["Not reported yet"]
        elif note.week_of < oldest:
            details = [f"Not reported since the week of {note.week_of:%d %b %Y}"]
        else:
            details = [
                f"{_STATE_WORDS[ProjectState(note.state)]}, {note.percent}%",
                f"Next: {note.next_step}",
                *([f"Risk: {note.risk}"] if note.risk else []),
                f"Week of {note.week_of:%d %b %Y}",
            ]
        lines.append(StoredLine(text=row.name, details=details))
    return StoredPart(
        key="projects",
        title="Projects",
        note=None if lines else "No project is in the list.",
        total=len(lines),
        lines=lines,
    )


async def _module_parts(
    session: AsyncSession, at: Day, held: frozenset[str]
) -> list[StoredPart]:
    entitled = await grants.entitled_products(session, at.organisation_id)
    parts = []
    for section in day_sections.sections():
        part = StoredPart(key=section.product, title=section.title)
        if section.product not in entitled:
            if not section.expected:
                continue
            part.note = "This is not switched on for the organisation."
        elif section.read_key is not None and section.read_key not in held:
            part.note = "The person who prepares the report may not read this part."
        else:
            found = await section.source(
                session, at.organisation_id, at.airport, at.start, at.stop
            )
            part.read_key = section.read_key
            part.total = found.total
            part.lines = [
                StoredLine(
                    text=line.text,
                    at=line.at,
                    group=line.group,
                    details=list(line.details),
                    kind=line.kind,
                    id=line.id,
                )
                for line in found.lines
            ]
            if not part.lines:
                part.note = "Nothing is recorded for this day."
        parts.append(part)
    return parts


async def _gather(
    session: AsyncSession, report: OpsLogDailyReport, membership: Membership
) -> StoredContent:
    """The report as this person would send it now."""
    at = _day_of(report)
    now = utc_now()
    held = await grants.effective_keys(session, membership=membership)
    return StoredContent(
        parts=[
            await _log_part(session, at),
            *await _module_parts(session, at, held),
            await _weather_part(at, now),
            await _handover_part(session, at),
            *await _action_parts(session, at),
            await _project_part(session, at),
        ],
        own=OpsLogReportOwn(**{name: getattr(report, name) for name in OWN_FIELDS}),
        covers_until=min(now, at.stop),
        whole_day=now >= at.stop,
    )


# --- reading ------------------------------------------------------------------------


def _part_state(part: StoredPart, held: frozenset[str]) -> ReportPartState:
    if part.read_key is not None and part.read_key not in held:
        return ReportPartState.HIDDEN
    if part.note is not None:
        return ReportPartState.NOT_REPORTED
    return ReportPartState.REPORTED


async def _content(
    session: AsyncSession, stored: StoredContent, membership: Membership
) -> OpsLogReportContent:
    """What this reader is given: names looked up, parts they may not read emptied."""
    held = await grants.effective_keys(session, membership=membership)
    names = await service.user_names(
        session,
        {
            line.person_id
            for part in stored.parts
            for line in part.lines
            if line.person_id
        },
    )
    parts = []
    for part in stored.parts:
        state = _part_state(part, held)
        if state is ReportPartState.HIDDEN:
            parts.append(
                OpsLogReportPart(
                    key=part.key,
                    title=part.title,
                    state=state,
                    note="Your role does not include this part.",
                    total=0,
                    lines=[],
                )
            )
            continue
        parts.append(
            OpsLogReportPart(
                key=part.key,
                title=part.title,
                state=state,
                note=part.note,
                total=part.total,
                lines=[
                    OpsLogReportLine(
                        **line.model_dump(exclude={"person_id"}),
                        person_name=names.get(line.person_id)
                        if line.person_id
                        else None,
                    )
                    for line in part.lines
                ],
            )
        )
    return OpsLogReportContent(
        parts=parts,
        own=stored.own,
        covers_until=stored.covers_until,
        whole_day=stored.whole_day,
    )


async def _get(
    session: AsyncSession,
    *,
    organisation_id: str,
    report_id: str,
    lock: bool = False,
) -> OpsLogDailyReport:
    query = select(OpsLogDailyReport).where(
        OpsLogDailyReport.id == report_id,
        OpsLogDailyReport.organisation_id == organisation_id,
    )
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    report = await session.scalar(query)
    if report is None:
        raise OpsLogReportNotFoundError()
    return report


async def _versions(
    session: AsyncSession, report_ids: Iterable[str]
) -> dict[str, list[OpsLogReportVersionSummary]]:
    """Each report's versions, the newest first, without their content."""
    version = OpsLogDailyReportVersion
    rows = (
        (
            await session.execute(
                select(
                    version.report_id,
                    version.number,
                    version.submitted_at,
                    version.submitted_by,
                    version.reason,
                )
                .where(version.report_id.in_(list(report_ids)))
                .order_by(version.number.desc())
            )
        )
        .tuples()
        .all()
    )
    names = await service.user_names(session, {row[3] for row in rows})
    found: dict[str, list[OpsLogReportVersionSummary]] = {}
    for report_id, number, submitted_at, submitted_by, reason in rows:
        found.setdefault(report_id, []).append(
            OpsLogReportVersionSummary(
                number=number,
                submitted_at=submitted_at,
                submitted_by_name=names.get(submitted_by),
                reason=reason,
            )
        )
    return found


def _summary(
    report: OpsLogDailyReport, versions: list[OpsLogReportVersionSummary]
) -> OpsLogReportSummary:
    return OpsLogReportSummary(
        id=report.id,
        day=report.day,
        airport=report.airport,
        latest=versions[0] if versions else None,
    )


async def _airports(session: AsyncSession, organisation_id: str) -> list[str | None]:
    logs = await session.scalars(
        select(OpsLog.airport)
        .where(OpsLog.organisation_id == organisation_id, OpsLog.archived_at.is_(None))
        .distinct()
    )
    named = await session.scalars(
        select(OpsLogProject.airport)
        .where(
            OpsLogProject.organisation_id == organisation_id,
            OpsLogProject.archived_at.is_(None),
        )
        .distinct()
    )
    return sorted({*logs, *named}, key=lambda airport: (airport is None, airport or ""))


async def list_reports(
    session: AsyncSession,
    *,
    organisation_id: str,
    airport: str | None,
    skip: int,
    limit: int,
) -> OpsLogReportList:
    query = select(OpsLogDailyReport).where(
        OpsLogDailyReport.organisation_id == organisation_id
    )
    if airport is not None:
        query = query.where(OpsLogDailyReport.airport == airport)
    rows = (
        await session.scalars(
            query.order_by(
                OpsLogDailyReport.day.desc(),
                OpsLogDailyReport.airport.asc().nulls_last(),
            )
            .offset(skip)
            .limit(limit + 1)
        )
    ).all()
    page = rows[:limit]
    versions = await _versions(session, [r.id for r in page])
    return OpsLogReportList(
        data=[_summary(r, versions.get(r.id, [])) for r in page],
        airports=await _airports(session, organisation_id),
        today=local_today(),
        skip=skip,
        limit=limit,
        has_more=len(rows) > limit,
    )


async def _entries_since(session: AsyncSession, at: Day, since: datetime) -> int:
    changed = sa.or_(OpsLogEntry.created_at > since, OpsLogEntry.edited_at > since)
    found = await session.scalar(
        select(func.count())
        .select_from(OpsLogEntry)
        .join(OpsLog, OpsLog.id == OpsLogEntry.log_id)
        .where(*_day_entries(at), changed)
    )
    return found or 0


async def get_report(
    session: AsyncSession,
    *,
    membership: Membership,
    report_id: str,
    number: int | None = None,
) -> OpsLogReportPublic:
    """A report as it was sent: the newest version, or the one asked for."""
    report = await _get(
        session, organisation_id=membership.organisation_id, report_id=report_id
    )
    versions = (await _versions(session, [report.id])).get(report.id, [])
    summary = _summary(report, versions)
    if number is None:
        if not versions:
            return OpsLogReportPublic(
                **summary.model_dump(),
                version=None,
                content=None,
                versions=[],
                entries_since=0,
            )
        number = versions[0].number
    row = await session.scalar(
        select(OpsLogDailyReportVersion).where(
            OpsLogDailyReportVersion.report_id == report.id,
            OpsLogDailyReportVersion.number == number,
        )
    )
    if row is None:
        raise OpsLogReportNotFoundError()
    return OpsLogReportPublic(
        **summary.model_dump(),
        version=next(v for v in versions if v.number == number),
        content=await _content(
            session, StoredContent.model_validate(row.content), membership
        ),
        versions=versions,
        entries_since=await _entries_since(session, _day_of(report), row.submitted_at),
    )


async def _draft(
    session: AsyncSession, report: OpsLogDailyReport, membership: Membership
) -> OpsLogReportDraft:
    versions = (await _versions(session, [report.id])).get(report.id, [])
    editor = report.updated_by or report.created_by
    names = await service.user_names(session, {editor})
    gathered = await _gather(session, report, membership)
    return OpsLogReportDraft(
        **_summary(report, versions).model_dump(),
        revision=report.revision,
        updated_at=report.updated_at,
        updated_by_name=names.get(editor),
        content=await _content(session, gathered, membership),
    )


async def get_draft(
    session: AsyncSession, *, membership: Membership, report_id: str
) -> OpsLogReportDraft:
    report = await _get(
        session, organisation_id=membership.organisation_id, report_id=report_id
    )
    return await _draft(session, report, membership)


# --- writing ------------------------------------------------------------------------


async def create_report(
    session: AsyncSession,
    *,
    membership: Membership,
    author: User,
    day: date,
    airport: str | None,
) -> OpsLogReportDraft:
    """Start the day's report, or open the one a colleague started."""
    organisation_id = membership.organisation_id
    if day > local_today():
        raise AppValidationError("The day has not begun yet")
    if airport not in await _airports(session, organisation_id):
        raise AppValidationError("No log or project is set to this airport")
    same_day = select(OpsLogDailyReport).where(
        OpsLogDailyReport.organisation_id == organisation_id,
        _same_airport(OpsLogDailyReport.airport, airport),
        OpsLogDailyReport.day == day,
    )
    report = await session.scalar(same_day)
    if report is None:
        report = OpsLogDailyReport(
            organisation_id=organisation_id,
            airport=airport,
            day=day,
            created_by=author.id,
        )
        try:
            async with session.begin_nested():
                session.add(report)
        except IntegrityError:
            # Two people pressed the button at once: both get the same report.
            report = (await session.scalars(same_day)).one()
    return await _draft(session, report, membership)


def _require_revision(report: OpsLogDailyReport, revision: int) -> None:
    if report.revision != revision:
        raise OpsLogConflictError(
            "Someone else changed this report. Read it again before you save."
        )


async def update_report(
    session: AsyncSession,
    *,
    membership: Membership,
    report_id: str,
    author: User,
    payload: OpsLogReportUpdate,
) -> OpsLogReportDraft:
    report = await _get(
        session,
        organisation_id=membership.organisation_id,
        report_id=report_id,
        lock=True,
    )
    _require_revision(report, payload.revision)
    for name in OWN_FIELDS:
        if name in payload.model_fields_set:
            setattr(report, name, (getattr(payload, name) or "").strip() or None)
    if session.is_modified(report):
        report.revision += 1
        report.updated_by = author.id
    await session.flush()
    return await _draft(session, report, membership)


async def submit_report(
    session: AsyncSession,
    *,
    membership: Membership,
    report_id: str,
    author: User,
    revision: int,
    reason: str | None,
) -> OpsLogReportPublic:
    """Keep the report as it stands now. The row lock numbers the versions."""
    report = await _get(
        session,
        organisation_id=membership.organisation_id,
        report_id=report_id,
        lock=True,
    )
    _require_revision(report, revision)
    last = await session.scalar(
        select(func.max(OpsLogDailyReportVersion.number)).where(
            OpsLogDailyReportVersion.report_id == report.id
        )
    )
    if last is not None and reason is None:
        raise AppValidationError("Say why the report changes: it was sent already")
    # Taken before the gathering, so an entry written meanwhile counts as "since".
    now = utc_now()
    content = await _gather(session, report, membership)
    session.add(
        OpsLogDailyReportVersion(
            report_id=report.id,
            organisation_id=report.organisation_id,
            number=(last or 0) + 1,
            reason=reason if last is not None else None,
            content=content.model_dump(mode="json"),
            submitted_by=author.id,
            submitted_at=now,
        )
    )
    # A page opened before this send must be read again before the next one.
    report.revision += 1
    await session.flush()
    return await get_report(session, membership=membership, report_id=report.id)
