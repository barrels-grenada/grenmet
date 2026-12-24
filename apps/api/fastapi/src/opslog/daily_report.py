"""The daily report of one airport and one Grenada day (#1873).

It gathers what the system knows (log entries by category, handovers, actions,
weather, projects, and the sections other modules register in
``src/organisations/day_sections.py``) and adds four short fields the duty manager
writes. Until it is sent it is read live; sending keeps a copy as version 1, and a
later change is a new version with a reason. A version is never rewritten.

It shows how things stood at the end of that day, also when it is sent or corrected
later: what was open then, what was late then. (Who does an action and by when are
as they are now; earlier values are only in the history.)

Two rules of honesty. A part with nothing in it reads "not reported", because an
empty log does not prove a quiet day, and a part says what it could not place because
no airport is stated (``report_scope.not_placed``). And the sender vouches for what is sent, so a
part the sender may not read is left out and says so; a part with another module's
free text is also hidden from a reader who lacks that module's read key, and so is
an automatic log entry with that module's words (``report_scope.py``). A new version
is refused when its sender may not read a part that the last one holds, and when a
log it was made from was set to another airport since: both would lose lines unseen.

Private entries never enter a report. People are stored as ids and named at read.
Service functions flush; routers commit.
"""

import hashlib
import uuid
from collections.abc import Collection, Iterable, Sequence
from datetime import date, datetime, time, timedelta
from typing import NamedTuple

import sqlalchemy as sa
from pydantic import Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased, defer

from src import aerodrome_reports
from src.auth.models import User
from src.exceptions import AppValidationError
from src.models import BaseModel, UtcDateTime
from src.organisations import day_sections, grants, role_bundles
from src.organisations.models import Membership
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA, local_to_utc, local_today, utc_to_local

from . import handover, projects, report_scope, service
from .exceptions import (
    OpsLogConflictError,
    OpsLogForbiddenError,
    OpsLogReportNotFoundError,
)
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
from .schemas import OpsLogVersion, version_stamp

OWN_FIELDS = ("staffing", "equipment", "works", "remark")
#: Older days have no records here, and arithmetic on them can fail.
EARLIEST_DAY = date(2000, 1, 1)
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
    #: On an automatic log entry: the key of the module whose words it holds.
    read_key: str | None = None


class StoredPart(BaseModel):
    key: str
    title: str
    #: Why nothing is reported; null when there is something.
    note: str | None = None
    #: What is missing from the part, in words.
    gaps: list[str] = Field(default_factory=list)
    total: int = 0
    lines: list[StoredLine] = Field(default_factory=list)
    #: The key a reader needs besides ``opslog.reports.read``.
    read_key: str | None = None


class StoredEntry(BaseModel):
    id: str
    edited_at: OpsLogVersion | None = None


class StoredContent(BaseModel):
    """``daily_report_version.content``."""

    parts: list[StoredPart]
    #: Every entry of the day that was looked at, also those over the cap or left out
    #: for want of a key. What is not here came later: a time cannot tell, because an
    #: entry can be written before the report is sent and saved after it.
    entries: list[StoredEntry]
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
    #: The end of the day, or now while the day is not over: what "open" means.
    moment: datetime


def _day_of(report: OpsLogDailyReport, now: datetime) -> Day:
    stop = local_to_utc(report.day + timedelta(days=1), time.min, GRENADA)
    return Day(
        report.organisation_id,
        report.airport,
        report.day,
        local_to_utc(report.day, time.min, GRENADA),
        stop,
        min(now, stop),
    )


def _clock(moment: datetime, day: date) -> str:
    """The Grenada time, with the date when it is another day."""
    local = utc_to_local(moment, GRENADA)
    return f"{local:%H:%M}" if local.date() == day else f"{local:%d %b %H:%M}"


# --- gathering ----------------------------------------------------------------------


def _day_entries(at: Day) -> tuple[sa.ColumnElement[bool], ...]:
    return (
        OpsLogEntry.occurred_at >= at.start,
        # Not one dated later than the report goes, such as this evening's.
        OpsLogEntry.occurred_at < at.moment,
    )


async def _scope(
    session: AsyncSession,
    at: Day,
    held: frozenset[str],
    where: Sequence[sa.ColumnElement[bool]],
) -> report_scope.Scope:
    return await report_scope.entries_in_scope(
        session,
        organisation_id=at.organisation_id,
        airport=at.airport,
        held=held,
        where=where,
    )


async def _log_part(
    session: AsyncSession, at: Day, held: frozenset[str]
) -> tuple[StoredPart, list[StoredEntry]]:
    scope = await _scope(session, at, held, _day_entries(at))
    # The whole path: "Lights" can stand under Airside and under Landside. There are
    # at most MAX_CATEGORY_DEPTH levels.
    parent, top = aliased(OpsLogCategory), aliased(OpsLogCategory)
    category_path = func.nullif(
        func.concat_ws(" / ", top.name, parent.name, OpsLogCategory.name), ""
    )
    rows = (
        (
            await session.execute(
                select(OpsLogEntry, OpsLog.name, category_path)
                .join(OpsLog, OpsLog.id == OpsLogEntry.log_id)
                .outerjoin(OpsLogCategory, OpsLogCategory.id == OpsLogEntry.category_id)
                .outerjoin(parent, parent.id == OpsLogCategory.parent_id)
                .outerjoin(top, top.id == parent.parent_id)
                .where(scope.condition, *_day_entries(at))
                .order_by(
                    OpsLog.name,
                    category_path.asc().nulls_last(),
                    OpsLogEntry.occurred_at,
                    OpsLogEntry.id,
                )
            )
        )
        .tuples()
        .all()
    )
    unplaced = await report_scope.unplaced_entries(
        session,
        organisation_id=at.organisation_id,
        airport=at.airport,
        where=_day_entries(at),
    )
    several = len({log for _, log, _ in rows[:MAX_ENTRIES]}) > 1
    part = StoredPart(
        key="log",
        title="Operations log",
        note=_empty(rows, unplaced, "Nothing was written in the log for this day."),
        gaps=[
            *scope.gaps,
            *report_scope.not_placed("entry", "entries", unplaced),
            *await report_scope.logs_without_airport(
                session, organisation_id=at.organisation_id, airport=at.airport
            ),
        ],
        total=len(rows),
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
                read_key=scope.read_keys.get(entry.id),
            )
            for entry, log, category in rows[:MAX_ENTRIES]
        ],
    )
    return part, [
        *(StoredEntry(id=entry.id, edited_at=entry.edited_at) for entry, _, _ in rows),
        *(StoredEntry(id=entry_id) for entry_id in scope.withheld),
    ]


def _empty(
    lines: Sequence[object], unplaced: Collection[object], nothing: str
) -> str | None:
    """The note of a part without lines. ``nothing`` may be said only when there is
    nothing that names no airport."""
    if lines:
        return None
    return report_scope.UNPLACED if unplaced else nothing


async def _handover_part(session: AsyncSession, at: Day) -> StoredPart:
    of_the_day = (
        OpsLogHandover.organisation_id == at.organisation_id,
        OpsLogHandover.withdrawn_at.is_(None),
        OpsLogHandover.period_from < at.stop,
        OpsLogHandover.period_to > at.start,
    )
    unplaced: dict[str, int] = {}
    if at.airport is not None:
        found = await session.execute(
            select(OpsLog.name, func.count())
            .join(OpsLogHandover, OpsLogHandover.log_id == OpsLog.id)
            .where(*of_the_day, OpsLog.airport.is_(None))
            .group_by(OpsLog.name)
        )
        unplaced = dict(found.tuples().all())
    rows = (
        await session.execute(
            select(OpsLogHandover, func.count().over())
            .options(defer(OpsLogHandover.items))
            .join(OpsLog, OpsLog.id == OpsLogHandover.log_id)
            .where(*of_the_day, report_scope.same_airport(at.airport))
            .order_by(OpsLogHandover.period_from, OpsLogHandover.id)
            .limit(MAX_HANDOVERS)
        )
    ).all()
    lines = []
    for row, _ in rows:
        counts = handover.Counts.model_validate(row.counts)
        lines.append(
            StoredLine(
                text=f"{row.log_name}: {_clock(row.period_from, at.day)} to "
                f"{_clock(row.period_to, at.day)}",
                details=[
                    f"{counts.open - counts.private_open} open, "
                    f"{counts.closed - counts.private_closed} closed in the shift",
                    f"Taken over {_clock(row.acknowledged_at, at.day)}"
                    if row.acknowledged_at
                    else "Not taken over yet",
                    *([row.note] if row.note else []),
                ],
                kind="opslog.handover",
                id=row.id,
            )
        )
    return StoredPart(
        key="handovers",
        title="Shift handovers",
        note=_empty(lines, unplaced, "No shift was handed over on this day."),
        gaps=report_scope.not_placed("handover", "handovers", unplaced),
        total=rows[0][1] if rows else 0,
        lines=lines,
    )


class _Standing(NamedTuple):
    """How one action stood at the end of the day."""

    entry: OpsLogEntry
    started_at: datetime | None
    #: Set only when it was closed by then.
    closed_at: datetime | None
    dropped_reason: str | None


def _action_line(action: _Standing, at: Day, read_key: str | None) -> StoredLine:
    entry = action.entry
    closed = action.closed_at is not None
    if closed:
        state = "Dropped" if action.dropped_reason else "Done"
    elif action.started_at is not None and action.started_at < at.moment:
        state = "In progress"
    else:
        state = "Open"
    details = [state]
    if entry.follow_up_due_on is not None:
        details.append(f"By {entry.follow_up_due_on:%d %b %Y}")
    if entry.follow_up_team:
        details.append(entry.follow_up_team)
    if closed and action.dropped_reason:
        details.append(f"Reason: {action.dropped_reason}")
    return StoredLine(
        text=entry.text,
        details=details,
        person_id=entry.follow_up_owner_id,
        # Due on the day itself is not late: the day was not over.
        late=not closed
        and entry.follow_up_due_on is not None
        and entry.follow_up_due_on < at.day,
        kind="opslog.entry",
        id=entry.id,
        read_key=read_key,
    )


async def _action_parts(
    session: AsyncSession, at: Day, held: frozenset[str]
) -> list[StoredPart]:
    """What was still to do at the end of the day, and what was closed on it.

    One statement for both, so an action closed or opened again meanwhile cannot
    stand in both or in neither, and the database applies the caps."""
    states = report_scope.action_states(at.organisation_id, at.moment)
    # NULL (never closed) must count as "not closed", not as unknown.
    is_closed = func.coalesce(states.closed_at < at.moment, sa.false())
    of_the_day = sa.or_(sa.not_(is_closed), states.closed_at >= at.start)
    scope = await _scope(
        session,
        at,
        held,
        (OpsLogEntry.id.in_(select(states.entry_id).where(of_the_day)),),
    )
    unplaced = {
        closed: await report_scope.unplaced_entries(
            session,
            organisation_id=at.organisation_id,
            airport=at.airport,
            where=(
                OpsLogEntry.id.in_(
                    select(states.entry_id).where(
                        of_the_day, is_closed if closed else sa.not_(is_closed)
                    )
                ),
            ),
        )
        for closed in (False, True)
    }
    ranked = (
        select(
            states.entry_id.label("entry_id"),
            states.started_at.label("started_at"),
            states.closed_at.label("closed_at"),
            states.dropped_reason.label("dropped_reason"),
            is_closed.label("closed"),
            func.row_number()
            .over(
                partition_by=is_closed,
                order_by=(
                    # Late and next due first; closed ones as they were closed.
                    sa.case((sa.not_(is_closed), OpsLogEntry.follow_up_due_on))
                    .asc()
                    .nulls_last(),
                    sa.case((is_closed, states.closed_at), else_=states.opened_at),
                    states.entry_id,
                ),
            )
            .label("rank"),
            func.count().over(partition_by=is_closed).label("total"),
        )
        .join(OpsLogEntry, OpsLogEntry.id == states.entry_id)
        .join(OpsLog, OpsLog.id == OpsLogEntry.log_id)
        .where(of_the_day, scope.condition)
        .subquery()
    )
    rows = (
        await session.execute(
            select(
                OpsLogEntry,
                ranked.c.started_at,
                ranked.c.closed_at,
                ranked.c.dropped_reason,
                ranked.c.closed,
                ranked.c.total,
            )
            .join(ranked, ranked.c.entry_id == OpsLogEntry.id)
            .where(ranked.c.rank <= MAX_ACTIONS)
            .order_by(ranked.c.closed, ranked.c.rank)
        )
    ).all()
    lines: dict[bool, list[StoredLine]] = {False: [], True: []}
    totals = {False: 0, True: 0}
    for entry, started_at, closed_at, reason, closed, total in rows:
        standing = _Standing(entry, started_at, closed_at if closed else None, reason)
        lines[closed].append(_action_line(standing, at, scope.read_keys.get(entry.id)))
        totals[closed] = total
    return [
        StoredPart(
            key="actions",
            title="Actions still to do",
            note=_empty(
                lines[False], unplaced[False], "No action was open at the end."
            ),
            gaps=[
                *scope.gaps,
                *report_scope.not_placed("action", "actions", unplaced[False]),
            ],
            total=totals[False],
            lines=lines[False],
        ),
        StoredPart(
            key="actions_closed",
            title="Actions done or dropped this day",
            note=_empty(
                lines[True], unplaced[True], "No action was closed on this day."
            ),
            gaps=report_scope.not_placed("action", "actions", unplaced[True]),
            total=totals[True],
            lines=lines[True],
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
        # The lookup does not tell "there was none" from "it could not be read".
        part.note = (
            f"No weather report of {at.airport} could be found or read for this day."
        )
    elif missing:
        part.total += 1
        part.lines.append(
            StoredLine(text=f"No report found or read for {', '.join(missing)}")
        )
    return part


async def _project_part(session: AsyncSession, at: Day) -> StoredPart:
    listed = await projects.active_projects(
        session, organisation_id=at.organisation_id, at=at.moment
    )
    rows = [project for project in listed if project.airport == at.airport]
    unplaced = [
        project.name
        for project in listed
        if at.airport is not None and project.airport is None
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
        note=_empty(lines, unplaced, "No project is in the list."),
        gaps=[f"Not shown, because they name no airport: {', '.join(unplaced)}."]
        if unplaced
        else [],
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
            stop = at.moment if section.until_now else at.stop
            found = await section.source(
                session, at.organisation_id, at.airport, at.start, stop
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
    now = utc_now()
    at = _day_of(report, now)
    held = await grants.effective_keys(session, membership=membership)
    log, entries = await _log_part(session, at, held)
    return StoredContent(
        entries=entries,
        parts=[
            log,
            *await _module_parts(session, at, held),
            await _weather_part(at, now),
            await _handover_part(session, at),
            *await _action_parts(session, at, held),
            await _project_part(session, at),
        ],
        own=OpsLogReportOwn(**{name: getattr(report, name) for name in OWN_FIELDS}),
        covers_until=at.moment,
        whole_day=now >= at.stop,
    )


def _seen_key(content: StoredContent) -> str:
    """The same for as long as the gathered parts stay the same."""
    return hashlib.sha256(
        content.model_dump_json(include={"parts"}).encode()
    ).hexdigest()


# --- reading ------------------------------------------------------------------------


def _part_state(part: StoredPart, held: frozenset[str]) -> ReportPartState:
    if part.read_key is not None and part.read_key not in held:
        return ReportPartState.HIDDEN
    if part.note is not None:
        return ReportPartState.NOT_REPORTED
    return ReportPartState.REPORTED


def _shown_part(
    part: StoredPart, held: frozenset[str], names: dict[uuid.UUID, str | None]
) -> OpsLogReportPart:
    state = _part_state(part, held)
    lines = [
        line for line in part.lines if line.read_key is None or line.read_key in held
    ]
    unseen = len(part.lines) - len(lines)
    if state is ReportPartState.HIDDEN or (unseen and part.total == unseen):
        return OpsLogReportPart(
            key=part.key,
            title=part.title,
            state=ReportPartState.HIDDEN,
            note="Your role does not include this part.",
            gaps=[],
            total=0,
            lines=[],
        )
    gaps = list(part.gaps)
    if unseen:
        gaps.append(
            f"{unseen} {'line is' if unseen == 1 else 'lines are'} not shown: your "
            "role does not include the part it comes from."
        )
    return OpsLogReportPart(
        key=part.key,
        title=part.title,
        state=state,
        note=part.note,
        gaps=gaps,
        total=part.total - unseen,
        lines=[
            OpsLogReportLine(
                **line.model_dump(exclude={"person_id", "read_key"}),
                person_name=names.get(line.person_id) if line.person_id else None,
            )
            for line in lines
        ],
    )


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
    parts = [_shown_part(part, held, names) for part in stored.parts]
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
    found: set[str | None] = {*logs, *named}
    # An incident at an airport that no log is set to would stand in no report at all.
    entitled = await grants.entitled_products(session, organisation_id)
    recorded: set[str | None] = set()
    for section in day_sections.sections():
        if section.named_airports is not None and section.product in entitled:
            recorded |= await section.named_airports(session, organisation_id)
    found |= recorded - {None}
    # A record without an airport stands in the report of every airport.
    if not found:
        found = recorded
    return sorted(found, key=lambda airport: (airport is None, airport or ""))


async def _past_airports(
    session: AsyncSession, organisation_id: str, current: Collection[str | None]
) -> list[str | None]:
    """The airports only archived logs and projects name. Their earlier days can still
    be reported, but no new day waits for a report of them."""
    logs = await session.scalars(
        select(OpsLog.airport)
        .where(OpsLog.organisation_id == organisation_id)
        .distinct()
    )
    named = await session.scalars(
        select(OpsLogProject.airport)
        .where(OpsLogProject.organisation_id == organisation_id)
        .distinct()
    )
    past = {*logs, *named}.difference(current)
    return sorted(past, key=lambda airport: (airport is None, airport or ""))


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
    airports = await _airports(session, organisation_id)
    return OpsLogReportList(
        data=[_summary(r, versions.get(r.id, [])) for r in page],
        airports=airports,
        past_airports=await _past_airports(session, organisation_id, airports),
        today=local_today(),
        skip=skip,
        limit=limit,
        has_more=len(rows) > limit,
    )


def _edit_stamp(edited_at: datetime | None) -> str | None:
    return None if edited_at is None else version_stamp(edited_at)


async def _entries_since(
    session: AsyncSession,
    at: Day,
    membership: Membership,
    sent: StoredContent,
) -> int:
    """How many entries of the day, of those this reader may see, the version does not
    hold as they are now, and how many in it were moved to another day since."""
    held = await grants.effective_keys(session, membership=membership)
    seen = {entry.id: _edit_stamp(entry.edited_at) for entry in sent.entries}
    of_the_day = sa.and_(*_day_entries(at))
    where = (sa.or_(of_the_day, OpsLogEntry.id.in_(seen)),)
    scope = await _scope(session, at, held, where)
    rows = await session.execute(
        select(OpsLogEntry.id, OpsLogEntry.edited_at, of_the_day)
        .join(OpsLog, OpsLog.id == OpsLogEntry.log_id)
        .where(scope.condition, *where)
    )
    return sum(
        not on_the_day
        or entry_id not in seen
        or seen[entry_id] != _edit_stamp(edited_at)
        for entry_id, edited_at, on_the_day in rows.tuples()
    )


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
    # Looked up in the list first: a version sent between the two reads is not in it.
    version = next((v for v in versions if v.number == number), None)
    row = await session.scalar(
        select(OpsLogDailyReportVersion).where(
            OpsLogDailyReportVersion.report_id == report.id,
            OpsLogDailyReportVersion.number == number,
        )
    )
    if version is None or row is None:
        raise OpsLogReportNotFoundError()
    stored = StoredContent.model_validate(row.content)
    return OpsLogReportPublic(
        **summary.model_dump(),
        version=version,
        content=await _content(session, stored, membership),
        versions=versions,
        entries_since=await _entries_since(
            session, _day_of(report, utc_now()), membership, stored
        ),
    )


async def _last_content(
    session: AsyncSession, report_id: str
) -> tuple[int, StoredContent] | None:
    version = OpsLogDailyReportVersion
    row = await session.scalar(
        select(version)
        .where(version.report_id == report_id)
        .order_by(version.number.desc())
        .limit(1)
    )
    if row is None:
        return None
    return row.number, StoredContent.model_validate(row.content)


async def _would_lose(
    session: AsyncSession, membership: Membership, number: int, last: StoredContent
) -> str | None:
    """Why this person cannot send the next version: it would drop, unseen, what they
    may not read. A product switched off since is no reason; nobody could send then."""
    held = await grants.effective_keys(session, membership=membership)
    entitled = await grants.entitled_products(session, membership.organisation_id)
    needed = {part.read_key for part in last.parts} | {
        line.read_key for part in last.parts for line in part.lines
    }
    missing = sorted(
        key
        for key in needed
        if key is not None
        and key not in held
        and role_bundles.product_of_key(key) in entitled
    )
    if not missing:
        return None
    titles = sorted({title for key in missing for title in day_sections.titles_of(key)})
    roles = sorted(
        role_bundles.bundle_copy(role)[0]
        for role, keys in role_bundles.ROLE_BUNDLES.items()
        if keys.issuperset(missing)
    )
    named = f"one of these roles: {', '.join(roles)}" if roles else ""
    if grants.GRANT_ONLY.isdisjoint(missing):
        who = "is an owner or administrator"
        if named:
            who += f", or who also has {named}"
    else:
        # Owners and administrators do not hold these keys without a grant either.
        who = f"also has {named}" if named else "was given the right to read these too"
    return (
        f"Version {number} holds what your role does not include: {', '.join(titles)}. "
        f"A version from you would lose it. Ask somebody who sends the report and {who}."
    )


async def _moved_away(
    session: AsyncSession, report: OpsLogDailyReport, number: int, last: StoredContent
) -> str | None:
    """Why nobody can send the next version: the airport of a log was changed, so what
    the last version holds from it stands in another airport's report now."""
    ids: dict[str, set[str]] = {"opslog.entry": set(), "opslog.handover": set()}
    in_log: set[str] = set()
    for part in last.parts:
        for line in part.lines:
            if line.id is None or line.kind not in ids:
                continue
            (in_log if part.key == "log" else ids[line.kind]).add(line.id)
    # An entry moved to another day left this report by its own change of time.
    at = _day_of(report, utc_now())
    still = await session.scalars(
        select(OpsLogEntry.id).where(OpsLogEntry.id.in_(in_log), *_day_entries(at))
    )
    moved = await report_scope.moved_with_their_log(
        session,
        organisation_id=report.organisation_id,
        airport=report.airport,
        entry_ids=sorted(ids["opslog.entry"].union(still)),
        handover_ids=sorted(ids["opslog.handover"]),
    )
    if not moved:
        return None
    logs = "; ".join(
        f"{name} (now {airport or 'without an airport'})"
        for name, airport in sorted(moved, key=lambda log: (log[0], log[1] or ""))
    )
    return (
        f"Version {number} holds lines from a log whose airport was changed since: "
        f"{logs}. A new version would lose them. Report the change in the daily "
        "report of that airport, or have the log set back first."
    )


async def _draft(
    session: AsyncSession, report: OpsLogDailyReport, membership: Membership
) -> OpsLogReportDraft:
    versions = (await _versions(session, [report.id])).get(report.id, [])
    editor = report.updated_by or report.created_by
    names = await service.user_names(session, {editor})
    gathered = await _gather(session, report, membership)
    last = await _last_content(session, report.id)
    cannot_send = None
    if last is not None:
        cannot_send = await _would_lose(
            session, membership, *last
        ) or await _moved_away(session, report, *last)
    return OpsLogReportDraft(
        **_summary(report, versions).model_dump(),
        revision=report.revision,
        updated_at=report.updated_at,
        updated_by_name=names.get(editor),
        cannot_send=cannot_send,
        seen_key=_seen_key(gathered),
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
    if day < EARLIEST_DAY:
        raise AppValidationError(f"The earliest day is {EARLIEST_DAY:%d %B %Y}")
    current = await _airports(session, organisation_id)
    if airport not in current and airport not in await _past_airports(
        session, organisation_id, current
    ):
        raise AppValidationError("No log, project or record is set to this airport")
    same_day = select(OpsLogDailyReport).where(
        OpsLogDailyReport.organisation_id == organisation_id,
        OpsLogDailyReport.airport.is_(None)
        if airport is None
        else OpsLogDailyReport.airport == airport,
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
    seen_key: str | None = None,
) -> OpsLogReportPublic:
    """Keep the report as it stands now. The row lock numbers the versions.
    ``seen_key`` is the draft's: the sender vouches only for what they read."""
    report = await _get(
        session,
        organisation_id=membership.organisation_id,
        report_id=report_id,
        lock=True,
    )
    _require_revision(report, revision)
    last = await _last_content(session, report.id)
    if last is not None:
        if reason is None:
            raise AppValidationError("Say why the report changes: it was sent already")
        lost = await _would_lose(session, membership, *last)
        if lost is not None:
            raise OpsLogForbiddenError(lost)
    now = utc_now()
    content = await _gather(session, report, membership)
    # Asked after the gathering, so a log changed meanwhile is seen.
    if last is not None:
        moved = await _moved_away(session, report, *last)
        if moved is not None:
            raise OpsLogConflictError(moved)
    if seen_key is not None and seen_key != _seen_key(content):
        raise OpsLogConflictError(
            "The log or another part of this report changed after you read it. Read "
            "it again, then send it."
        )
    session.add(
        OpsLogDailyReportVersion(
            report_id=report.id,
            organisation_id=report.organisation_id,
            number=last[0] + 1 if last is not None else 1,
            reason=reason if last is not None else None,
            content=content.model_dump(mode="json"),
            submitted_by=author.id,
            submitted_at=now,
        )
    )
    # A page opened before this send must be read again before the next one.
    report.revision += 1
    # The page says "last saved by"; the time of the send must not carry the name
    # of whoever typed before.
    report.updated_by = author.id
    await session.flush()
    return await get_report(session, membership=membership, report_id=report.id)
