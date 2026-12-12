"""Barrels-wide rewards summary (#2729): level and points, derived on every read.

Points are status only. They are not redeemable, not transferable, not
purchasable and never stored: no table holds a balance, and no row is written
here. Each qualifying action is read from the record that already holds it,
filtered to the signed-in person and to non-reversed actions, then aggregated
in one SQL statement per shape (counts by source, and the newest ten).

Where a source's table has no link to a person, the qualifying-action ledger
(``rewards.entry``) is read instead. That ledger is the one place the platform
records a person's action for such a source, so a source with no programme in
the organisation shows zero until its product emits the action.

Nothing is earned for opening the app, signing in or viewing a page, and a
payment's size never changes its points. The levels use a fixed threshold table.
"""

import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any, Final

from sqlalchemy import Select, cast, func, literal, select, union_all
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.types import Text

from . import sources
from .models import Entry, EntryKind, EntryStatus
from .schemas import (
    RewardsSummaryActionPublic,
    RewardsSummaryAppPublic,
    RewardsSummaryPublic,
)

#: The apps the summary reports, in display order. Every catalogue source names one.
APPS: Final[tuple[str, ...]] = (
    "events",
    "bookings",
    "billing",
    "payments",
    "check-ins",
)
APP_LABELS: Final[dict[str, str]] = {
    "events": "Events",
    "bookings": "Bookings",
    "billing": "Billing",
    "payments": "Payments",
    "check-ins": "Check-ins",
}

#: (level, name, points needed to reach it). Fixed; the top level has no next level.
LEVELS: Final[tuple[tuple[int, str, int], ...]] = (
    (1, "Newcomer", 0),
    (2, "Explorer", 20),
    (3, "Regular", 50),
    (4, "Local", 100),
    (5, "Trailblazer", 200),
    (6, "Champion", 400),
    (7, "Legend", 800),
)

RECENT_LIMIT: Final = 10


@dataclass(frozen=True)
class Level:
    number: int
    name: str
    points_into_level: int
    #: Points from this level's threshold to the next one; None at the top level.
    points_for_next_level: int | None


def level_for(points: int) -> Level:
    """The highest level whose threshold the points reach."""
    index = 0
    for position, (_, _, threshold) in enumerate(LEVELS):
        if points >= threshold:
            index = position
    number, name, threshold = LEVELS[index]
    band = LEVELS[index + 1][2] - threshold if index + 1 < len(LEVELS) else None
    return Level(
        number=number,
        name=name,
        points_into_level=points - threshold,
        points_for_next_level=band,
    )


# --- one SELECT per source shape: (source_type, source_id, occurred_at) ----------


def source_label(value: str) -> Any:
    """A source key as a text column (the ``source_type`` of a reader's SELECT)."""
    return cast(literal(value), Text)


Reader = Callable[[uuid.UUID], Select[Any]]

#: Sources read from their own record. Any other catalogue source is read from the
#: qualifying-action ledger, so a source added to the catalogue counts without a
#: change to this module. Products add theirs with ``register_reader`` from their
#: manifest's ``registrations`` (#2873), so rewards imports no product.
DIRECT_READERS: Final[dict[str, Reader]] = {}


def register_reader(source_type: str, reader: Reader) -> None:
    """Read ``source_type`` from the product's own record instead of the ledger.

    ``reader(user_id)`` selects ``(source_type, source_id, occurred_at)`` for the
    person's non-reversed actions. Registering a source again replaces its reader.
    """
    if not sources.is_qualifying_source(source_type):
        msg = f"{source_type!r} is not a qualifying source"
        raise ValueError(msg)
    DIRECT_READERS[source_type] = reader


def ledger_sources() -> tuple[str, ...]:
    return tuple(key for key in sources.QUALIFYING_SOURCES if key not in DIRECT_READERS)


def _ledger(user_id: uuid.UUID, keys: Sequence[str]) -> Select[Any]:
    """One row per (source, source id): a source credited to several programmes
    of an organisation counts once. Reversed earns count for nothing."""
    return (
        select(
            cast(Entry.source_type, Text).label("source_type"),
            cast(Entry.source_id, Text).label("source_id"),
            func.min(Entry.created_at).label("occurred_at"),
        )
        .where(
            Entry.account_id == user_id,
            Entry.kind == EntryKind.EARN.value,
            Entry.status != EntryStatus.REVERSED.value,
            Entry.source_type.in_(keys),
        )
        .group_by(Entry.source_type, Entry.source_id)
    )


def _actions(user_id: uuid.UUID) -> Any:
    selects = [reader(user_id) for reader in DIRECT_READERS.values()]
    selects.append(_ledger(user_id, ledger_sources()))
    return union_all(*selects).subquery("actions")


async def summary_for(
    session: AsyncSession, user_id: uuid.UUID
) -> RewardsSummaryPublic:
    actions = _actions(user_id)
    per_source = (
        await session.execute(
            select(actions.c.source_type, func.count().label("actions")).group_by(
                actions.c.source_type
            )
        )
    ).all()
    newest = (
        await session.execute(
            select(actions.c.source_type, actions.c.source_id, actions.c.occurred_at)
            .order_by(actions.c.occurred_at.desc(), actions.c.source_id.desc())
            .limit(RECENT_LIMIT)
        )
    ).all()

    app_points = dict.fromkeys(APPS, 0)
    app_actions = dict.fromkeys(APPS, 0)
    for source_type, count in per_source:
        source = sources.QUALIFYING_SOURCES[source_type]
        app_points[source.app] += count * source.points
        app_actions[source.app] += count
    points = sum(app_points.values())
    level = level_for(points)

    return RewardsSummaryPublic(
        points=points,
        level=level.number,
        level_name=level.name,
        points_into_level=level.points_into_level,
        points_for_next_level=level.points_for_next_level,
        by_app=[
            RewardsSummaryAppPublic(
                key=app,
                label=APP_LABELS[app],
                points=app_points[app],
                actions=app_actions[app],
            )
            for app in APPS
        ],
        recent=[
            RewardsSummaryActionPublic(
                app=sources.QUALIFYING_SOURCES[row.source_type].app,
                kind=row.source_type,
                label=sources.QUALIFYING_SOURCES[row.source_type].label,
                occurred_at=row.occurred_at,
            )
            for row in newest
        ],
    )
