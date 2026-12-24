"""Which log entries stand in a daily report, for whom, and what is left out (#1873).

A person's entry belongs to the airport of its log. An automatic entry carries the
words of another module, so it keeps that module's read key and the airport of its
record, whatever log it landed in (``day_sections.EntrySource``). The rule is used
when the report is gathered and again for each reader.
"""

from collections import Counter
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import NamedTuple

import sqlalchemy as sa
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import day_sections

from .models import (
    OpsLog,
    OpsLogEntry,
    OpsLogEntrySource,
    OpsLogFollowUpPeriod,
    OpsLogHandover,
)

NAMED_LOGS = 5


class Scope(NamedTuple):
    #: The entries that stand in the report; the query must join ``OpsLog``.
    condition: sa.ColumnElement[bool]
    #: The key a reader needs for an automatic entry, by entry id.
    read_keys: dict[str, str]
    #: What was left out, in words.
    gaps: list[str]
    #: The entries left out because ``held`` lacks their key.
    withheld: list[str]


def same_airport(airport: str | None) -> sa.ColumnElement[bool]:
    return OpsLog.airport.is_(None) if airport is None else OpsLog.airport == airport


async def entries_in_scope(
    session: AsyncSession,
    *,
    organisation_id: str,
    airport: str | None,
    held: frozenset[str],
    where: Sequence[sa.ColumnElement[bool]],
) -> Scope:
    """``where`` narrows to the entries in question, so the gaps count only those."""
    base = (
        OpsLogEntry.organisation_id == organisation_id,
        OpsLogEntry.private.is_(False),
    )
    automatic = OpsLogEntry.source == OpsLogEntrySource.AUTOMATIC.value
    rows = (
        (
            await session.execute(
                select(
                    OpsLogEntry.id,
                    OpsLogEntry.source_kind,
                    OpsLogEntry.source_id,
                    OpsLog.airport,
                )
                .join(OpsLog, OpsLog.id == OpsLogEntry.log_id)
                .where(*base, automatic, *where)
            )
        )
        .tuples()
        .all()
    )
    named = await _record_airports(
        session, organisation_id, {(kind, ref) for _, kind, ref, _ in rows}
    )
    allowed: list[str] = []
    read_keys: dict[str, str] = {}
    withheld: Counter[str] = Counter()
    withheld_ids: list[str] = []
    unknown = 0
    for entry_id, kind, record_id, log_airport in rows:
        source = day_sections.entry_source(kind)
        if source is None:
            unknown += log_airport == airport
            continue
        if source.airports is not None:
            about = named.get((source.kind, record_id or "")) or log_airport
            if about != airport:
                continue
        if source.read_key is not None and source.read_key not in held:
            withheld[source.title] += 1
            withheld_ids.append(entry_id)
            continue
        allowed.append(entry_id)
        if source.read_key is not None:
            read_keys[entry_id] = source.read_key
    gaps = [
        f"{count} automatic {'entry' if count == 1 else 'entries'} about "
        f"{title.lower()} left out: the person who prepares the report may not read "
        "that part."
        for title, count in sorted(withheld.items())
    ]
    if unknown:
        gaps.append(
            f"{unknown} automatic {'entry' if unknown == 1 else 'entries'} left out: "
            "it is not known who may read them."
        )
    return Scope(
        sa.and_(
            *base,
            sa.or_(
                sa.and_(sa.not_(automatic), same_airport(airport)),
                OpsLogEntry.id.in_(allowed),
            ),
        ),
        read_keys,
        gaps,
        withheld_ids,
    )


async def airports_of(
    session: AsyncSession,
    organisation_id: str,
    rows: Sequence[tuple[OpsLogEntry, OpsLog]],
) -> dict[str, str | None]:
    """The airport each entry is about, by entry id: that of its record when a module
    posted it, else that of its log."""
    automatic = OpsLogEntrySource.AUTOMATIC.value
    named = await _record_airports(
        session,
        organisation_id,
        {(e.source_kind, e.source_id) for e, _ in rows if e.source == automatic},
    )
    return {
        entry.id: (
            named.get((entry.source_kind or "", entry.source_id or ""))
            if entry.source == automatic
            else None
        )
        or log.airport
        for entry, log in rows
    }


async def about_airport(
    session: AsyncSession,
    organisation_id: str,
    airport: str,
    where: Sequence[sa.ColumnElement[bool]],
) -> sa.ColumnElement[bool]:
    """Narrows ``where`` to the entries about one airport, by the rule of the report.
    The query must join ``OpsLog``."""
    automatic = OpsLogEntry.source == OpsLogEntrySource.AUTOMATIC.value
    rows = (
        (
            await session.execute(
                select(OpsLogEntry, OpsLog)
                .join(OpsLog, OpsLog.id == OpsLogEntry.log_id)
                .where(automatic, *where)
            )
        )
        .tuples()
        .all()
    )
    airports = await airports_of(session, organisation_id, rows)
    found = [entry_id for entry_id, about in airports.items() if about == airport]
    # A record about every airport, such as a national warning, is about this one too.
    for entry, _ in rows:
        source = day_sections.entry_source(entry.source_kind)
        if source is not None and source.airports is None:
            found.append(entry.id)
    return sa.or_(
        sa.and_(sa.not_(automatic), OpsLog.airport == airport),
        OpsLogEntry.id.in_(found),
    )


async def _record_airports(
    session: AsyncSession,
    organisation_id: str,
    refs: set[tuple[str | None, str | None]],
) -> dict[tuple[str, str], str | None]:
    """The airport of each record the entries are about; one call for each kind."""
    by_kind: dict[str, set[str]] = {}
    for kind, record_id in refs:
        if kind is not None and record_id is not None:
            by_kind.setdefault(kind, set()).add(record_id)
    found: dict[tuple[str, str], str | None] = {}
    for kind, ids in by_kind.items():
        source = day_sections.entry_source(kind)
        if source is None or source.airports is None:
            continue
        airports = await source.airports(session, organisation_id, sorted(ids))
        found.update({(kind, ref): airport for ref, airport in airports.items()})
    return found


async def logs_without_airport(
    session: AsyncSession, *, organisation_id: str, airport: str | None
) -> list[str]:
    """Says which logs a report of a named airport leaves out: they name none."""
    if airport is None:
        return []
    names = (
        await session.scalars(
            select(OpsLog.name)
            .where(
                OpsLog.organisation_id == organisation_id,
                OpsLog.airport.is_(None),
                OpsLog.archived_at.is_(None),
            )
            .order_by(OpsLog.name)
        )
    ).all()
    if not names:
        return []
    shown = ", ".join(names[:NAMED_LOGS])
    if len(names) > NAMED_LOGS:
        shown += f" and {len(names) - NAMED_LOGS} more"
    return [
        f"Airport not stated on: {shown}. The entries, handovers and actions there "
        "are not in this report."
    ]


async def moved_with_their_log(
    session: AsyncSession,
    *,
    organisation_id: str,
    airport: str | None,
    entry_ids: Sequence[str],
    handover_ids: Sequence[str],
) -> dict[tuple[str, str | None], int]:
    """How many of these no longer belong to ``airport`` because their log was set to
    another one since: by the name of the log and its airport now.

    An entry whose record names an airport follows the record, not the log. One about
    every airport, such as a national warning, never leaves."""
    log_is_elsewhere = OpsLog.airport.is_distinct_from(airport)
    entries = (
        (
            await session.execute(
                select(OpsLogEntry, OpsLog)
                .join(OpsLog, OpsLog.id == OpsLogEntry.log_id)
                .where(
                    OpsLogEntry.organisation_id == organisation_id,
                    OpsLogEntry.id.in_(entry_ids),
                    log_is_elsewhere,
                )
            )
        )
        .tuples()
        .all()
    )
    automatic = OpsLogEntrySource.AUTOMATIC.value
    named = await _record_airports(
        session,
        organisation_id,
        {(e.source_kind, e.source_id) for e, _ in entries if e.source == automatic},
    )
    moved: Counter[tuple[str, str | None]] = Counter()
    for entry, log in entries:
        if entry.source == automatic:
            source = day_sections.entry_source(entry.source_kind)
            if source is None or source.airports is None:
                continue
            if named.get((source.kind, entry.source_id or "")):
                continue
        moved[(log.name, log.airport)] += 1
    handovers = await session.execute(
        select(OpsLog.name, OpsLog.airport, func.count())
        .join(OpsLogHandover, OpsLogHandover.log_id == OpsLog.id)
        .where(
            OpsLogHandover.organisation_id == organisation_id,
            OpsLogHandover.id.in_(handover_ids),
            log_is_elsewhere,
        )
        .group_by(OpsLog.name, OpsLog.airport)
    )
    for name, now_at, count in handovers.tuples():
        moved[(name, now_at)] += count
    return dict(moved)


class ActionState(NamedTuple):
    """The columns of ``action_states``: how each action stood at one moment."""

    entry_id: sa.ColumnElement[str]
    opened_at: sa.ColumnElement[datetime]
    started_at: sa.ColumnElement[datetime | None]
    closed_at: sa.ColumnElement[datetime | None]
    dropped_reason: sa.ColumnElement[str | None]


def action_states(organisation_id: str, moment: datetime) -> ActionState:
    """Each action's last opening before ``moment``, one row for each entry.

    An entry holds its latest opening; ``follow_up_period`` holds the earlier ones,
    so an action opened again later still reads as closed on the day it was."""
    entry, past = OpsLogEntry, OpsLogFollowUpPeriod
    openings = sa.union_all(
        select(
            entry.id.label("entry_id"),
            entry.follow_up_at.label("opened_at"),
            entry.follow_up_started_at.label("started_at"),
            entry.follow_up_closed_at.label("closed_at"),
            entry.follow_up_dropped_reason.label("dropped_reason"),
        ).where(
            entry.organisation_id == organisation_id, entry.follow_up_at.is_not(None)
        ),
        select(
            past.entry_id,
            past.opened_at,
            past.started_at,
            past.closed_at,
            past.dropped_reason,
        ).where(past.organisation_id == organisation_id),
    ).subquery()
    latest = (
        select(openings)
        .distinct(openings.c.entry_id)
        .where(openings.c.opened_at < moment)
        .order_by(openings.c.entry_id, openings.c.opened_at.desc())
        .subquery()
    )
    return ActionState(
        latest.c.entry_id,
        latest.c.opened_at,
        latest.c.started_at,
        latest.c.closed_at,
        latest.c.dropped_reason,
    )


#: The note of a part whose only records name no airport: never "nothing happened".
UNPLACED = "Something is recorded, but not for which airport."


def not_placed(noun: str, plural: str, found: Mapping[str, int]) -> list[str]:
    """Says how much a report of a named airport could not place, and in which logs."""
    if not found:
        return []
    names = sorted(found)
    shown = ", ".join(
        f"{found[name]} {noun if found[name] == 1 else plural} in {name}"
        for name in names[:NAMED_LOGS]
    )
    if len(names) > NAMED_LOGS:
        shown += f" and more in {len(names) - NAMED_LOGS} other logs"
    return [f"Not shown, because the log names no airport: {shown}."]


async def unplaced_entries(
    session: AsyncSession,
    *,
    organisation_id: str,
    airport: str | None,
    where: Sequence[sa.ColumnElement[bool]],
) -> dict[str, int]:
    """How many entries name no airport, by the name of their log: the log has none,
    and neither has the record of an automatic entry. Private ones are not counted."""
    if airport is None:
        return {}
    rows = (
        (
            await session.execute(
                select(
                    OpsLog.name,
                    OpsLogEntry.source,
                    OpsLogEntry.source_kind,
                    OpsLogEntry.source_id,
                )
                .join(OpsLog, OpsLog.id == OpsLogEntry.log_id)
                .where(
                    OpsLogEntry.organisation_id == organisation_id,
                    OpsLogEntry.private.is_(False),
                    OpsLog.airport.is_(None),
                    *where,
                )
            )
        )
        .tuples()
        .all()
    )
    automatic = OpsLogEntrySource.AUTOMATIC.value
    named = await _record_airports(
        session,
        organisation_id,
        {(kind, ref) for _, source, kind, ref in rows if source == automatic},
    )
    found: Counter[str] = Counter()
    for name, source, kind, ref in rows:
        if source == automatic:
            about = day_sections.entry_source(kind)
            # One about every airport stands in every report.
            if about is not None and about.airports is None:
                continue
            if named.get((kind or "", ref or "")):
                continue
        found[name] += 1
    return dict(found)
