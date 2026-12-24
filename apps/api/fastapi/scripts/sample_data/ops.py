"""Sample operations log and incidents of the GAA organisation.

They live in a log and an incident category of their own. That log takes no automatic
entries: the oldest log that takes them receives what other modules post, and this one
must never become it. Opening an incident normally posts to the operations log and tells
the category's manager; here both stay off (``nothing_queued``), so no line about an
invented incident lands in a real log.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, time, timedelta
from typing import TYPE_CHECKING, Final

from sqlalchemy import select

from scripts.sample_data.common import acting_as, nothing_queued
from scripts.sample_data.people import ACCOUNTS as PEOPLE_ACCOUNTS
from scripts.sample_data.people import staff_account
from src.incidents import service as incidents
from src.incidents.models import Incident, IncidentCategory, IncidentCheck
from src.incidents.schemas import (
    IncidentCategoryCreate,
    IncidentChecklistItemCreate,
    IncidentCreate,
)
from src.opslog import service as opslog
from src.opslog.models import OpsLog, OpsLogEntry
from src.opslog.schemas import (
    OpsLogCategoryCreate,
    OpsLogCreate,
    OpsLogEntryCreate,
)
from src.organisations.models import PlatformOrganisation
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA, local_today

if TYPE_CHECKING:
    from datetime import date

    from sqlalchemy.ext.asyncio import AsyncSession

    from scripts.sample_data.common import Database, SeedResult
    from src.auth.models import User

ORGANISATION_ID: Final = "gaa"
LOG_NAME: Final = "Sample duty log (made-up data)"
LOG_DESCRIPTION: Final = "Made-up entries for testing."
CATEGORY_NAME: Final = "Sample incidents (made-up data)"
MARK: Final = "SAMPLE:"
ACCOUNTS: Final = PEOPLE_ACCOUNTS[:3]
#: Days up to today that get entries. A later run fills the
#: gaps in them, and leaves older days empty.
DAYS: Final = 3

#: Grenada hour, log category, place, text.
ENTRIES: Final = (
    (6, "Runway", "Runway 10/28", "Morning inspection finished, no findings."),
    (9, "Equipment", "Terminal", "Baggage belt 2 stopped for ten minutes, reset."),
    (13, "Runway", "Taxiway B", "One edge light out, reported to maintenance."),
    (19, "Handover", None, "Evening shift took over. One edge light still open."),
)
CHECKLIST: Final = (
    ("Area made safe", True),
    ("Duty manager informed", True),
    ("Photographs taken", False),
)


@dataclass(frozen=True)
class SampleIncident:
    title: str
    summary: str
    location: str
    days_ago: int
    actions: tuple[str, ...] = field(default=())
    exercise: bool = False
    opened: bool = True
    closed: bool = False


INCIDENTS: Final = (
    SampleIncident(
        "Fuel spill at stand 3",
        "About five litres during refuelling, contained with absorbent.",
        "Stand 3",
        days_ago=6,
        actions=("Spill kit used.", "Stand reopened after inspection."),
        closed=True,
    ),
    SampleIncident(
        "Bird strike reported on departure",
        "The crew reported one small bird. Runway checked, no remains found.",
        "Runway 10/28",
        days_ago=1,
        actions=("Runway inspected.",),
    ),
    SampleIncident(
        "Terminal evacuation drill",
        "Planned exercise of the evacuation procedure.",
        "Terminal",
        days_ago=2,
        actions=("Assembly point count complete.",),
        exercise=True,
    ),
    SampleIncident(
        "Damaged perimeter fence",
        "Two panels loose near the north gate.",
        "North gate",
        days_ago=0,
        opened=False,
    ),
)


def plan() -> list[str]:
    return [
        f"operations log '{LOG_NAME}' with entries on the last {DAYS} days",
        f"{len(INCIDENTS)} incidents: closed, open, an exercise and a draft",
    ]


def databases() -> list[Database | None]:
    """None besides the main one."""
    return []


async def seed(session: AsyncSession, result: SeedResult) -> None:
    if await session.get(PlatformOrganisation, ORGANISATION_ID) is None:
        result.skipped.append(f"ops: there is no organisation '{ORGANISATION_ID}'")
        return
    manager, supervisor, officer = [
        acting_as(await staff_account(session, account, result)) for account in ACCOUNTS
    ]
    # These services leave the commit to the caller, so each part is saved whole.
    with nothing_queued():
        await _log(session, officer, supervisor, result)
        await session.commit()
        await _incidents(session, officer, manager, result)
        await session.commit()


async def _log(
    session: AsyncSession, officer: User, supervisor: User, result: SeedResult
) -> None:
    log = await session.scalar(
        select(OpsLog).where(
            OpsLog.organisation_id == ORGANISATION_ID, OpsLog.name == LOG_NAME
        )
    )
    if log is None:
        log = await opslog.create_log(
            session,
            organisation_id=ORGANISATION_ID,
            payload=OpsLogCreate(
                name=LOG_NAME,
                description=LOG_DESCRIPTION,
                automatic_entries=False,
            ),
        )
        for name in dict.fromkeys(category for _, category, _, _ in ENTRIES):
            await opslog.create_category(
                session,
                organisation_id=ORGANISATION_ID,
                log_id=log.id,
                payload=OpsLogCategoryCreate(name=name),
            )
        result.created.append("log")
    if log.archived_at is not None:
        result.skipped.append("log: somebody archived it")
        return
    if log.automatic_entries or log.description != LOG_DESCRIPTION:
        result.skipped.append(
            f"log: somebody else made '{LOG_NAME}', or has changed its settings"
        )
        return
    categories = {
        category.name: category.id
        for category in await opslog.list_categories(
            session,
            organisation_id=ORGANISATION_ID,
            log_id=log.id,
            include_archived=False,
        )
    }
    for days_ago in reversed(range(DAYS)):
        day = local_today(GRENADA) - timedelta(days=days_ago)
        await _day(session, log, categories, day, officer, supervisor, result)


async def _day(
    session: AsyncSession,
    log: OpsLog,
    categories: dict[str, str],
    day: date,
    officer: User,
    supervisor: User,
    result: SeedResult,
) -> None:
    added = 0
    for hour, category, place, words in ENTRIES:
        at = datetime.combine(day, time(hour), tzinfo=GRENADA)
        text = f"{MARK} {words}"
        if opslog.naive_utc(at) > utc_now() or await session.scalar(
            select(OpsLogEntry.id).where(
                OpsLogEntry.log_id == log.id,
                OpsLogEntry.occurred_at == opslog.naive_utc(at),
            )
        ):
            continue
        view = await opslog.create_entry(
            session,
            organisation_id=ORGANISATION_ID,
            log_id=log.id,
            author=officer,
            can_write_private=False,
            payload=OpsLogEntryCreate(
                text=text,
                occurred_at=at,
                category_id=categories.get(category),
                location=place,
            ),
        )
        if category == "Equipment":
            await opslog.add_comment(
                session,
                organisation_id=ORGANISATION_ID,
                entry_id=view.entry.id,
                author=supervisor,
                can_read_private=False,
                text=f"{MARK} Maintenance looked at it, no fault found.",
            )
        added += 1
    if added:
        result.created.append(f"log:{day}:{added} entries")


async def _incidents(
    session: AsyncSession, officer: User, manager: User, result: SeedResult
) -> None:
    category = await session.scalar(
        select(IncidentCategory).where(
            IncidentCategory.organisation_id == ORGANISATION_ID,
            IncidentCategory.name == CATEGORY_NAME,
        )
    )
    if category is None:
        category = await incidents.create_category(
            session,
            organisation_id=ORGANISATION_ID,
            payload=IncidentCategoryCreate(name=CATEGORY_NAME),
        )
        for position, (label, required) in enumerate(CHECKLIST):
            await incidents.add_checklist_item(
                session,
                organisation_id=ORGANISATION_ID,
                category_id=category.id,
                payload=IncidentChecklistItemCreate(
                    label=label, required=required, position=position
                ),
            )
    if category.archived_at is not None:
        result.skipped.append("incidents: somebody archived the sample category")
        return
    for sample in INCIDENTS:
        await _incident(session, category.id, sample, officer, manager, result)


async def _incident(
    session: AsyncSession,
    category_id: str,
    sample: SampleIncident,
    officer: User,
    manager: User,
    result: SeedResult,
) -> None:
    title = f"{MARK} {sample.title}"
    if await session.scalar(
        select(Incident.id).where(
            Incident.category_id == category_id, Incident.title == title
        )
    ):
        return
    at = datetime.now(GRENADA) - timedelta(days=sample.days_ago, hours=1)
    incident = await incidents.create_incident(
        session,
        organisation_id=ORGANISATION_ID,
        reporter=officer,
        payload=IncidentCreate(
            title=title,
            summary=f"{MARK} {sample.summary}",
            location=sample.location,
            occurred_at=at,
            category_id=category_id,
            exercise=sample.exercise,
        ),
    )
    result.created.append(f"incident:{sample.title}")
    if not sample.opened:
        return
    found = {"organisation_id": ORGANISATION_ID, "incident_id": incident.id}
    await incidents.open_incident(session, **found, actor=manager)
    for number, action in enumerate(sample.actions, start=1):
        await incidents.add_action(
            session,
            **found,
            author=officer,
            text=f"{MARK} {action}",
            occurred_at=at + timedelta(minutes=10 * number),
        )
    if not sample.closed:
        return
    checks = await session.scalars(
        select(IncidentCheck.id).where(IncidentCheck.incident_id == incident.id)
    )
    for check_id in list(checks):
        await incidents.set_check(
            session, **found, check_id=check_id, actor=officer, done=True
        )
    await incidents.close_incident(session, **found, actor=manager)
