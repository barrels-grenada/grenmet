"""Staff bus runs through the routes (#2894): driver, rider and office."""

import asyncio
import uuid
from collections.abc import AsyncGenerator, Awaitable, Callable
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from alembic.config import Config
from pydantic import BaseModel
from sqlalchemy import Engine, select, text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from alembic import command
from src import integration_events
from src.auth.models import Role, User
from src.auth.permissions import seed_permissions_and_roles_async
from src.auth.utils import create_access_token
from src.database import async_session_factory
from src.hr.roster.models import PublicHoliday
from src.main import app
from src.rate_limit import limiter
from src.transport import database, jobs
from src.transport.config import transport_settings
from src.transport.dependencies import get_session
from src.transport.models import CheckInUndo
from src.transport.runs import schemas, service, transitions
from src.transport.timetable import follow
from src.transport.timetable import service as timetable
from tests.factories import drop_name, make_department, make_employee, make_user
from tests.organisations.support import headers_for
from tests.utils.lock_waits import wait_until_blocked

ROOT = Path(__file__).resolve().parents[2]
ME = "/api/v1/transport/me"
ADMIN = "/api/v1/transport/admin"

# 2026-03-10 is a Tuesday, 03-12 a Thursday (made a holiday), 03-15 a Sunday.
TUESDAY = "2026-03-10"
HOLIDAY = "2026-03-12"
SUNDAY = "2026-03-15"


def at(moment: str) -> datetime:
    """A Grenada (UTC-4) wall-clock time."""
    return datetime.fromisoformat(f"{moment}:00-04:00")


def instant(value: str) -> datetime:
    return datetime.fromisoformat(value)


# Trips: 1 daily 11:00, 2 Monday to Saturday 16:00, 3 Sundays and holidays 08:00
# (unconfirmed), 4 daily night run past midnight, 9 in an unpublished draft.
SEED = """
INSERT INTO routes (id, number, name, sort_order) VALUES (1, 1, 'North', 1);
INSERT INTO shifts (id, slug, name, start_time, end_time, sort_order) VALUES
  (1, 'day', 'Day', '05:30', '14:00', 1);
INSERT INTO stops (id, slug, code, name, sort_order) VALUES
  (1, 'gate', 'GATE', 'Gate', 1), (2, 'market', 'MARKET', 'Market', 2),
  (3, 'school', 'SCHOOL', 'School', 3), (4, 'lonely', 'LONELY', 'Lonely', 4);
INSERT INTO timetable_versions (id, label, status, effective_date, published_at)
  VALUES (50, 'March', 'published', '2026-01-01', '2026-01-01T12:00:00Z');
INSERT INTO timetable_versions (id, label, status) VALUES (51, 'Next', 'draft');
INSERT INTO timetable_trips (id, version_id, route_id, shift_id,
  service_calendar_id, direction, depart_seconds, arrive_seconds, status) VALUES
  (1, 50, 1, 1, 1, 'inbound', 39600, 42000, 'confirmed'),
  (2, 50, 1, 1, 2, 'outbound', 57600, NULL, 'confirmed'),
  (3, 50, 1, 1, 3, 'inbound', 28800, NULL, 'awaiting_confirmation'),
  (4, 50, 1, 1, 1, 'outbound', 84600, 88800, 'confirmed'),
  (9, 51, 1, 1, 1, 'inbound', 43200, NULL, 'confirmed');
INSERT INTO timetable_stop_times
  (trip_id, stop_id, stop_sequence, departure_seconds) VALUES
  (1, 1, 1, 39600), (1, 2, 2, 40800), (1, 3, 3, NULL),
  (2, 1, 1, 57600), (2, 2, 2, 58800),
  (3, 1, 1, 28800), (3, 2, 2, 30000),
  (4, 1, 1, 84600), (4, 2, 2, 87300), (4, 3, 3, 88800),
  (9, 1, 1, 43200);
"""


@pytest.fixture
async def transport_db(
    fresh_weather_engine: Engine,
) -> AsyncGenerator[Callable[[], AsyncSession]]:
    with fresh_weather_engine.begin() as connection:
        config = Config(str(ROOT / "src/transport/alembic.ini"))
        config.attributes["expected_database"] = fresh_weather_engine.url.database
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
        connection.execute(text(SEED))
    engine = create_async_engine(
        fresh_weather_engine.url.set(drivername="postgresql+asyncpg"),
        poolclass=NullPool,
    )

    def open_session() -> AsyncSession:
        return AsyncSession(engine, expire_on_commit=False)

    async def session() -> AsyncGenerator[AsyncSession]:
        async with open_session() as value:
            yield value

    app.dependency_overrides[get_session] = session
    try:
        yield open_session
    finally:
        app.dependency_overrides.pop(get_session, None)
        await engine.dispose()


@pytest.fixture(autouse=True)
def clock(monkeypatch: pytest.MonkeyPatch) -> dict[str, datetime]:
    state = {"now": at(f"{TUESDAY}T10:00")}
    monkeypatch.setattr(service, "now", lambda: state["now"])
    monkeypatch.setattr(timetable, "now", lambda: state["now"])
    return state


@pytest.fixture
def published(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, dict[str, Any]]]:
    seen: list[tuple[str, dict[str, Any]]] = []
    real = integration_events.publish

    async def spy(session: AsyncSession, **kwargs: Any) -> uuid.UUID:
        data: BaseModel = kwargs["data"]
        seen.append((kwargs["event"], data.model_dump(exclude_none=True)))
        return await real(session, **kwargs)

    monkeypatch.setattr(integration_events, "publish", spy)
    return seen


@dataclass
class World:
    client: httpx.AsyncClient
    office: User
    viewer: User
    driver: User
    other_driver: User
    rider: User
    other_rider: User
    plain: User
    transport: Callable[[], AsyncSession]

    async def assign(
        self,
        trip: int,
        day: str = TUESDAY,
        driver: User | None = None,
        by: User | None = None,
    ) -> httpx.Response:
        return await self.client.put(
            f"{ADMIN}/run-drivers",
            json={
                "tripId": trip,
                "serviceDate": day,
                "driverUserId": str((driver or self.driver).id),
            },
            headers=headers_for(by or self.office),
        )

    async def run(self, trip: int, day: str = TUESDAY) -> int:
        response = await self.assign(trip, day)
        assert response.status_code == 200, response.text
        return response.json()["runId"]

    async def step(
        self,
        run: int,
        step: str,
        sequence: int | None = None,
        *,
        key: str | None = None,
        user: User | None = None,
        stop: int | None = None,
        corrects: str | None = None,
    ) -> httpx.Response:
        """In the seed a stop's id is its place in the list; ``stop`` is another id."""
        return await self.client.post(
            f"{ME}/run-steps",
            json={
                "runId": run,
                "step": step,
                "stopSequence": sequence,
                "stopId": stop or sequence,
                "deviceTime": "2026-03-10T09:00:00-04:00",
                "correctsKey": corrects,
            },
            headers=headers_for(user or self.driver)
            | {"Idempotency-Key": key or uuid.uuid4().hex},
        )

    async def mine(self, user: User | None = None) -> list[dict[str, Any]]:
        response = await self.client.get(
            f"{ME}/runs", headers=headers_for(user or self.driver)
        )
        assert response.status_code == 200, response.text
        return response.json()["runs"]

    async def board(self, day: str | None = None) -> dict[int, dict[str, Any]]:
        response = await self.client.get(
            f"{ADMIN}/runs",
            params={"day": day} if day else {},
            headers=headers_for(self.viewer),
        )
        assert response.status_code == 200, response.text
        return {run["tripId"]: run for run in response.json()["runs"]}

    async def next_bus(self, stop: int) -> dict[str, Any]:
        response = await self.client.get(
            f"{ME}/stops/{stop}/next-bus", headers=headers_for(self.rider)
        )
        assert response.status_code == 200, response.text
        return response.json()

    async def check_in(
        self, trip: int, stop: int = 1, day: str = TUESDAY, user: User | None = None
    ) -> httpx.Response:
        return await self.client.post(
            f"{ME}/check-ins",
            json={"tripId": trip, "serviceDate": day, "stopId": stop},
            headers=headers_for(user or self.rider),
        )


async def _person(db: AsyncSession, role_name: str | None) -> User:
    user = await make_user(db)
    if role_name:
        role = await db.scalar(select(Role).where(Role.name == role_name))
        assert role is not None
        user.roles.append(role)
        await db.commit()
    return user


@pytest.fixture
async def world(
    transport_db: Callable[[], AsyncSession],
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
) -> World:
    await seed_permissions_and_roles_async(db_async)
    people = [
        await _person(db_async, role)
        for role in (
            "transport-duty-manager",
            "transport-viewer",
            "transport-driver",
            "transport-driver",
            "transport-rider",
            "transport-rider",
            None,
        )
    ]
    db_async.add(
        PublicHoliday(
            name="Invented Day",
            holiday_date=date.fromisoformat(HOLIDAY),
            created_by_user_id=people[0].id,
        )
    )
    await db_async.commit()
    return World(async_client, *people, transport=transport_db)


def test_the_state_table() -> None:
    table = {
        move: (sorted(s.value for s in row.allowed_from), row.target.value)
        for move, row in transitions.TRANSITIONS.items()
    }
    assert table == {
        "start": (["scheduled"], "under_way"),
        "mark_stop": (["scheduled", "under_way"], "under_way"),
        "record_late_stop": (["ended"], "ended"),
        "end": (["scheduled", "under_way"], "ended"),
        "unmark_stop": (["under_way"], "under_way"),
        "unmark_late_stop": (["ended"], "ended"),
        "unstart": (["under_way"], "scheduled"),
        "reopen": (["ended"], "under_way"),
        "reopen_unstarted": (["ended"], "scheduled"),
        "cancel": (["scheduled", "under_way"], "cancelled"),
    }


@pytest.mark.parametrize(
    ("day", "trips"),
    [
        (TUESDAY, {1, 2, 4}),
        (HOLIDAY, {1, 3, 4}),
        (SUNDAY, {1, 3, 4}),
    ],
)
async def test_the_day_follows_the_published_calendars(
    world: World, day: str, trips: set[int]
) -> None:
    board = await world.board(day)
    assert set(board) == trips
    if 3 in trips:
        assert board[3]["timetableStatus"] == "awaiting_confirmation"


async def test_no_run_on_a_timetable_that_is_not_published(world: World) -> None:
    assert (await world.assign(9)).status_code == 404
    assert (await world.check_in(9)).status_code == 404
    # A calendar that does not run that day has no run either.
    assert (await world.assign(3)).status_code == 404


async def test_each_route_needs_its_own_key(world: World) -> None:
    run = await world.run(1)
    client = world.client
    assignment = {
        "tripId": 1,
        "serviceDate": TUESDAY,
        "driverUserId": str(world.driver.id),
    }
    for user in (world.plain, world.rider):
        headers = headers_for(user)
        assert (await client.get(f"{ME}/runs", headers=headers)).status_code == 403
        assert (await world.step(run, "start", user=user)).status_code == 403
        assert (await client.get(f"{ADMIN}/runs", headers=headers)).status_code == 403
    for user in (world.plain, world.driver, world.viewer):
        response = await client.put(
            f"{ADMIN}/run-drivers", json=assignment, headers=headers_for(user)
        )
        assert response.status_code == 403
    for user in (world.plain, world.driver):
        headers = headers_for(user)
        response = await client.get(f"{ME}/stops/1/next-bus", headers=headers)
        assert response.status_code == 403
        assert (await world.check_in(1, user=user)).status_code == 403
    access = await client.get(
        "/api/v1/transport/access", headers=headers_for(world.plain)
    )
    assert not any(access.json().values())
    assert (await client.get(f"{ME}/runs")).status_code == 401


async def test_invalid_input_is_refused(world: World) -> None:
    run = await world.run(1)
    assert (await world.step(run, "pause")).status_code == 422
    assert (await world.step(run, "stop")).status_code == 422
    assert (await world.step(run, "stop", 9)).status_code == 404
    assert (await world.assign(1, driver=world.rider)).status_code == 404
    assert (await world.assign(1, "2026-06-09")).status_code == 409
    assert (await world.check_in(1, stop=4)).status_code == 404
    response = await world.client.get(
        f"{ME}/stops/99/next-bus", headers=headers_for(world.rider)
    )
    assert response.status_code == 404
    keyless = await world.client.post(
        f"{ME}/run-steps",
        json={"runId": run, "step": "start", "deviceTime": "2026-03-10T09:00:00Z"},
        headers=headers_for(world.driver),
    )
    assert keyless.status_code == 400


async def test_a_driver_sees_and_moves_only_their_assigned_runs(
    world: World, clock: dict[str, datetime], published: list[Any]
) -> None:
    run = await world.run(2)
    early = await world.run(1)
    theirs = (await world.assign(4, driver=world.other_driver)).json()["runId"]

    assert [r["runId"] for r in await world.mine()] == [early, run]
    assert (await world.step(theirs, "start")).status_code == 404
    assert (await world.step(9999, "start")).status_code == 404

    clock["now"] = at(f"{TUESDAY}T11:02")
    started = await world.step(early, "start")
    assert started.json()["applied"] is True
    assert started.json()["run"]["status"] == "under_way"
    assert instant(started.json()["run"]["startedAt"]) == clock["now"]
    marked = await world.step(early, "stop", 2)
    stop = marked.json()["run"]["stops"][1]
    assert instant(stop["reachedAt"]) == clock["now"]
    ended = await world.step(early, "end")
    assert ended.json()["run"]["status"] == "ended"
    assert published == [
        ("transport.run.started", {"run_id": early, "trip_id": 1, "route_id": 1}),
        ("transport.run.started", {"run_id": early, "trip_id": 1, "route_id": 1}),
        (
            "transport.run.stop.reached",
            {"run_id": early, "trip_id": 1, "route_id": 1, "stop_id": 2},
        ),
        ("transport.run.started", {"run_id": early, "trip_id": 1, "route_id": 1}),
        ("transport.run.ended", {"run_id": early, "trip_id": 1, "route_id": 1}),
    ]


async def test_a_replaced_driver_loses_access_at_once(world: World) -> None:
    run = await world.run(1)
    key = uuid.uuid4().hex
    assert (await world.step(run, "start", key=key)).status_code == 200
    replaced = await world.assign(1, driver=world.other_driver)
    assert replaced.json()["status"] == "under_way"
    assert await world.mine() == []
    for again in (key, uuid.uuid4().hex):
        assert (await world.step(run, "start", key=again)).status_code == 404
    assert [r["runId"] for r in await world.mine(world.other_driver)] == [run]


async def test_marks_in_the_wrong_order(
    world: World, clock: dict[str, datetime]
) -> None:
    run = await world.run(1)
    clock["now"] = at(f"{TUESDAY}T11:30")
    third = await world.step(run, "stop", 3)
    assert third.json()["run"]["status"] == "under_way"
    second = await world.step(run, "stop", 2)
    assert second.json()["applied"] is True
    # The earlier stop does not move the bus back for riders.
    assert (await world.next_bus(2))["buses"][0]["tripId"] != 1

    late_start = await world.step(run, "start")
    assert late_start.json()["applied"] is False

    assert (await world.step(run, "end")).json()["run"]["status"] == "ended"
    ended_at = (await world.board())[1]["endedAt"]
    clock["now"] = at(f"{TUESDAY}T11:45")
    for step, sequence, applied in (
        ("start", None, False),
        ("end", None, False),
        ("stop", 3, False),
        ("stop", 1, True),
    ):
        late = await world.step(run, step, sequence)
        assert late.status_code == 200, late.text
        assert late.json()["applied"] is applied
        assert late.json()["run"]["status"] == "ended"
        assert late.json()["run"]["endedAt"] == ended_at
    assert (await world.assign(1, driver=world.other_driver)).status_code == 409


async def test_the_same_key_applies_once(world: World) -> None:
    run = await world.run(1)
    other = await world.run(2)
    key = uuid.uuid4().hex
    first = await world.step(run, "start", key=key)
    again = await world.step(run, "start", key=key)
    assert again.headers["Idempotency-Replayed"] == "true"
    assert again.json() == first.json()
    assert (await world.step(run, "end", key=key)).status_code == 409
    assert (await world.step(other, "start", key=key)).status_code == 409


async def test_a_night_run_past_midnight_in_grenada_time(
    world: World, clock: dict[str, datetime]
) -> None:
    run = await world.run(4)
    night = (await world.mine())[0]
    assert instant(night["departsAt"]) == at(f"{TUESDAY}T23:30")
    assert instant(night["stops"][1]["scheduledAt"]) == at("2026-03-11T00:15")

    # 23:45 in Grenada is already the next day in UTC: still Tuesday's run.
    clock["now"] = at(f"{TUESDAY}T23:45")
    assert (await world.step(run, "start")).status_code == 200
    clock["now"] = at("2026-03-11T00:20")
    assert [r["runId"] for r in await world.mine()] == [run]
    bus = (await world.next_bus(3))["buses"][0]
    assert (bus["tripId"], bus["serviceDate"]) == (4, TUESDAY)
    assert (await world.check_in(4, stop=2)).status_code == 200
    open_runs = (
        await world.client.get(f"{ADMIN}/runs", headers=headers_for(world.viewer))
    ).json()["runs"]
    assert (run, TUESDAY) in [(r["runId"], r["serviceDate"]) for r in open_runs]
    assert (await world.step(run, "end")).json()["run"]["status"] == "ended"
    # Listed while it can still be opened again, then gone.
    assert [r["runId"] for r in await world.mine()] == [run]
    clock["now"] = at("2026-03-11T00:26")
    assert await world.mine() == []

    # Two days on, the run can no longer be marked.
    clock["now"] = at(f"{HOLIDAY}T09:00")
    assert (await world.step(run, "stop", 1)).status_code == 404


async def test_next_bus_says_what_it_is_based_on(
    world: World, clock: dict[str, datetime]
) -> None:
    assigned = await world.assign(1)
    run = assigned.json()["runId"]
    board = await world.next_bus(2)
    bus = board["buses"][0]
    assert (bus["tripId"], bus["basis"], bus["underWay"]) == (1, "timetable", False)
    assert instant(bus["scheduledAt"]) == at(f"{TUESDAY}T11:20")
    assert (bus["minutesLateToStart"], bus["stopsBefore"]) == (None, 1)
    assert board["publicHoliday"] is False

    # Its time at the stop has passed and it has not started: still shown, as late.
    clock["now"] = at(f"{TUESDAY}T11:25")
    bus = (await world.next_bus(2))["buses"][0]
    assert (bus["tripId"], bus["minutesLateToStart"]) == (1, 25)

    await world.step(run, "start")
    assert (await world.next_bus(2))["buses"][0]["basis"] == "timetable"
    clock["now"] = at(f"{TUESDAY}T11:27")
    await world.step(run, "stop", 1)
    bus = (await world.next_bus(2))["buses"][0]
    assert (bus["basis"], bus["lastStopName"]) == ("last_marked_stop", "Gate")
    assert bus["minutesLateAtLastStop"] == 27
    assert instant(bus["lastStopReachedAt"]) == at(f"{TUESDAY}T11:27")
    # The planned time stays the planned time.
    assert instant(bus["scheduledAt"]) == at(f"{TUESDAY}T11:20")
    assert "expectedAt" not in bus

    nothing = await world.next_bus(4)
    assert nothing["buses"] == []
    assert nothing["firstBusTomorrow"] is None
    assert nothing["message"] == "No bus is known for this stop for the rest of today."


async def test_after_the_last_bus_the_first_of_tomorrow(
    world: World, clock: dict[str, datetime]
) -> None:
    clock["now"] = at(f"{TUESDAY}T23:00")
    board = await world.next_bus(1)
    assert [bus["tripId"] for bus in board["buses"]] == [4]
    # There was room left, so the answer already knows about tomorrow.
    assert board["firstBusTomorrow"]["tripId"] == 1
    clock["now"] = at(f"{TUESDAY}T23:50")
    await world.step(await world.run(4), "stop", 1)
    board = await world.next_bus(1)
    assert board["buses"] == []
    first = board["firstBusTomorrow"]
    assert (first["serviceDate"], first["tripId"]) == ("2026-03-11", 1)


async def test_the_driver_sees_the_bus_and_the_number_to_call(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(transport_settings, "OFFICE_PHONE", "+1 473 555 0199")
    await world.client.put(
        f"{ADMIN}/run-drivers",
        json={
            "tripId": 1,
            "serviceDate": TUESDAY,
            "driverUserId": str(world.driver.id),
            "busLabel": "Bus 4",
        },
        headers=headers_for(world.office),
    )
    response = await world.client.get(f"{ME}/runs", headers=headers_for(world.driver))
    body = response.json()
    assert body["officePhone"] == "+1 473 555 0199"
    [run] = body["runs"]
    assert (run["busLabel"], run["shiftName"]) == ("Bus 4", "Day")


async def test_boarding_check_in(world: World, clock: dict[str, datetime]) -> None:
    assert (await world.check_in(1)).status_code == 409  # an hour early
    clock["now"] = at(f"{TUESDAY}T10:45")
    first = await world.check_in(1)
    again = await world.check_in(1)
    assert first.status_code == again.status_code == 200
    assert again.json() == first.json()
    run = (await world.board())[1]
    assert run["checkIns"] == 1
    assert str(world.rider.id) not in str(run)


async def test_the_office_sees_the_day_at_a_glance(
    world: World, clock: dict[str, datetime]
) -> None:
    clock["now"] = at(f"{TUESDAY}T11:09")
    assert (await world.board())[1]["standing"] == "scheduled"
    clock["now"] = at(f"{TUESDAY}T11:10")
    board = await world.board()
    assert {trip: run["standing"] for trip, run in board.items()} == {
        1: "late",
        2: "scheduled",
        4: "scheduled",
    }
    run = await world.run(1)
    await world.step(run, "start")
    under_way = (await world.board())[1]
    assert (under_way["standing"], under_way["startedLate"]) == ("under_way", True)
    assert under_way["driverName"] == "Test User"
    await world.step(run, "end")

    clock["now"] = at(f"{TUESDAY}T17:30")
    board = await world.board()
    assert {trip: run["standing"] for trip, run in board.items()} == {
        1: "ended",
        2: "missed",
        4: "scheduled",
    }


async def test_a_new_publication_keeps_the_run_under_way(world: World) -> None:
    run = await world.run(1)
    await world.step(run, "start")
    async with world.transport() as session:
        await session.execute(
            text(
                "INSERT INTO timetable_versions "
                "(id, label, status, effective_date, published_at) "
                "VALUES (52, 'Fix', 'published', '2026-03-10', now())"
            )
        )
        await session.execute(
            text(
                "INSERT INTO timetable_trips (id, version_id, route_id, shift_id, "
                "service_calendar_id, direction, depart_seconds) "
                "VALUES (21, 52, 1, 1, 1, 'inbound', 39600)"
            )
        )
        await session.commit()
    board = await world.board()
    assert set(board) == {1}
    assert board[1]["runId"] == run
    assert [r["runId"] for r in await world.mine()] == [run]


#: Trip 1 with a later market, trip 2 half an hour later, and the night run as it was.
CORRECTED = """
DELETE FROM timetable_stop_times WHERE trip_id = 9;
DELETE FROM timetable_trips WHERE id = 9;
INSERT INTO timetable_trips (id, version_id, route_id, shift_id,
  service_calendar_id, direction, depart_seconds, arrive_seconds, status) VALUES
  (31, 51, 1, 1, 1, 'inbound', 39600, 42000, 'confirmed'),
  (32, 51, 1, 1, 2, 'outbound', 59400, NULL, 'confirmed'),
  (34, 51, 1, 1, 1, 'outbound', 84600, 88800, 'confirmed');
INSERT INTO timetable_stop_times
  (trip_id, stop_id, stop_sequence, departure_seconds) VALUES
  (31, 1, 1, 39600), (31, 2, 2, 41100),
  (32, 1, 1, 59400), (32, 2, 2, 60600),
  (34, 1, 1, 84600), (34, 2, 2, 87300), (34, 3, 3, 88800);
"""


async def _publish_correction(
    world: World, db: AsyncSession, effective: str
) -> dict[str, Any]:
    officer = await _person(db, "transport-officer")
    async with world.transport() as session:
        connection = await session.connection()
        for statement in CORRECTED.split(";"):
            if statement.strip():
                await connection.execute(text(statement))
        await session.commit()
    response = await world.client.post(
        "/api/v1/transport/timetable/versions/51/publish",
        json={"effectiveDate": effective},
        headers=headers_for(officer),
    )
    assert response.status_code == 200, response.text
    return response.json()


async def test_a_corrected_timetable_reaches_runs_that_have_not_started(
    world: World, db_async: AsyncSession, clock: dict[str, datetime]
) -> None:
    tomorrow = "2026-03-11"
    today_run = await world.run(1)
    run = await world.run(1, tomorrow)
    lost = await world.run(2, tomorrow)
    assert (await _cancel(world, 4, serviceDate=tomorrow)).status_code == 200

    published = await _publish_correction(world, db_async, tomorrow)

    [gone] = published["lostAssignments"]
    assert (gone["serviceDate"], gone["routeNumber"]) == (tomorrow, 1)
    assert instant(gone["departsAt"]) == at(f"{tomorrow}T16:00")
    assert gone["driverUserId"] == str(world.driver.id)
    assert gone["driverName"] == "Test User"

    # Today keeps the timetable it was made with.
    assert (await world.board())[1]["runId"] == today_run
    board = await world.board(tomorrow)
    assert set(board) == {31, 32, 34}
    assert board[31]["runId"] == run
    assert board[31]["driverUserId"] == str(world.driver.id)
    assert (board[32]["runId"], board[34]["standing"]) == (None, "cancelled")
    listed = await world.client.get(
        f"{ADMIN}/runs", params={"day": tomorrow}, headers=headers_for(world.viewer)
    )
    assert [item["departsAt"] for item in listed.json()["lostAssignments"]] == [
        gone["departsAt"]
    ]
    assert lost not in [item["runId"] for item in listed.json()["runs"]]

    # The driver and the rider read the corrected stops.
    clock["now"] = at(f"{tomorrow}T10:00")
    [mine] = await world.mine()
    assert (mine["runId"], len(mine["stops"])) == (run, 2)
    bus = await world.next_bus(2)
    assert instant(bus["buses"][0]["scheduledAt"]) == at(f"{tomorrow}T11:25")
    assert [item["tripId"] for item in bus["cancelled"]] == [34]


async def test_a_run_that_is_due_keeps_the_stops_it_is_driven_on(
    world: World, db_async: AsyncSession, clock: dict[str, datetime]
) -> None:
    run = await world.run(1)
    # Due four minutes ago: the driver may be on the road without signal.
    clock["now"] = at(f"{TUESDAY}T11:04")
    published = await _publish_correction(world, db_async, TUESDAY)
    assert published["lostAssignments"] == []
    board = await world.board()
    assert set(board) == {1, 32, 34}
    assert (board[1]["runId"], len(board[1]["stops"])) == (run, 3)


async def test_a_cancelled_run_that_was_driven_keeps_its_stops(
    world: World, db_async: AsyncSession
) -> None:
    run = await world.run(1)
    # Left early, and broke down after the market.
    for sequence in (1, 2):
        assert (await world.step(run, "stop", sequence)).status_code == 200
    assert (await _cancel(world, 1)).status_code == 200
    # The new timetable has the school where the market was.
    await _run_sql(
        world,
        """
        INSERT INTO timetable_trips (id, version_id, route_id, shift_id,
          service_calendar_id, direction, depart_seconds) VALUES
          (43, 51, 1, 1, 1, 'inbound', 39600);
        INSERT INTO timetable_stop_times
          (trip_id, stop_id, stop_sequence, departure_seconds) VALUES
          (43, 1, 1, 39600), (43, 3, 2, 40000), (43, 2, 3, 41000);
        """,
    )
    assert await _publish_draft(world, db_async, NEXT_DRAFT, 51, TUESDAY) == []

    board = await world.board()
    # It stands in for the bus of the new timetable, which does not run beside it.
    assert set(board) == {1}
    assert (board[1]["runId"], board[1]["status"]) == (run, "cancelled")
    marked = [s["stopName"] for s in board[1]["stops"] if s["reachedAt"]]
    assert marked == ["Gate", "Market"]
    assert await _lost_on(world, TUESDAY) == []


async def test_a_bus_cancelled_on_the_road_is_named_at_a_stop_added_later(
    world: World, db_async: AsyncSession, clock: dict[str, datetime]
) -> None:
    await _run_sql(
        world,
        "INSERT INTO stops (id, slug, code, name, sort_order) "
        "VALUES (7, 'new', 'NEW', 'New stop', 5);",
    )
    run = await world.run(1)
    assert (await world.step(run, "stop", 1)).status_code == 200
    assert (await _cancel(world, 1)).status_code == 200
    await _run_sql(
        world,
        """
        INSERT INTO timetable_trips (id, version_id, route_id, shift_id,
          service_calendar_id, direction, depart_seconds) VALUES
          (43, 51, 1, 1, 1, 'inbound', 39600);
        INSERT INTO timetable_stop_times
          (trip_id, stop_id, stop_sequence, departure_seconds) VALUES
          (43, 1, 1, 39600), (43, 2, 2, 41400), (43, 7, 3, 46800);
        """,
    )
    assert await _publish_draft(world, db_async, NEXT_DRAFT, 51, TUESDAY) == []

    [added] = (await world.next_bus(7))["cancelled"]
    assert (added["runId"], added["tripId"]) == (run, 1)
    assert instant(added["scheduledAt"]) == at(f"{TUESDAY}T13:00")
    # Use the current timetable's call at a shared stop and keep an old-only call.
    [shared] = (await world.next_bus(2))["cancelled"]
    [old_only] = (await world.next_bus(3))["cancelled"]
    assert (shared["runId"], old_only["runId"]) == (run, run)
    assert instant(shared["scheduledAt"]) == at(f"{TUESDAY}T11:30")
    assert instant(old_only["scheduledAt"]) == at(f"{TUESDAY}T11:20")
    # Until the time the timetable in force gives the last stop.
    clock["now"] = at(f"{TUESDAY}T12:55")
    assert [b["runId"] for b in (await world.next_bus(7))["cancelled"]] == [run]
    clock["now"] = at(f"{TUESDAY}T13:01")
    assert (await world.next_bus(7))["cancelled"] == []


async def test_a_cancelled_night_run_stays_until_the_new_timetable_finishes(
    world: World, db_async: AsyncSession, clock: dict[str, datetime]
) -> None:
    await _run_sql(
        world,
        """
        UPDATE timetable_trips SET arrive_seconds = 86100 WHERE id = 4;
        UPDATE timetable_stop_times SET departure_seconds = 85800
          WHERE trip_id = 4 AND stop_sequence = 2;
        UPDATE timetable_stop_times SET departure_seconds = 86100
          WHERE trip_id = 4 AND stop_sequence = 3;
        """,
    )
    run = await world.run(4)
    clock["now"] = at(f"{TUESDAY}T23:35")
    assert (await world.step(run, "stop", 1)).status_code == 200
    assert (await _cancel(world, 4)).status_code == 200
    await _run_sql(
        world,
        """
        INSERT INTO timetable_trips (id, version_id, route_id, shift_id,
          service_calendar_id, direction, depart_seconds, arrive_seconds) VALUES
          (44, 51, 1, 1, 1, 'outbound', 84600, 87600);
        INSERT INTO timetable_stop_times
          (trip_id, stop_id, stop_sequence, departure_seconds) VALUES
          (44, 1, 1, 84600), (44, 2, 2, 87000), (44, 3, 3, 87600);
        """,
    )
    assert await _publish_draft(world, db_async, NEXT_DRAFT, 51, TUESDAY) == []

    for time in ("00:01", "00:20"):
        clock["now"] = at(f"2026-03-11T{time}")
        [cancelled] = (await world.next_bus(3))["cancelled"]
        assert (cancelled["runId"], cancelled["serviceDate"]) == (run, TUESDAY)
        assert instant(cancelled["scheduledAt"]) == at("2026-03-11T00:20")
    clock["now"] = at("2026-03-11T00:21")
    assert (await world.next_bus(3))["cancelled"] == []


async def test_a_run_that_is_due_stays_when_the_new_timetable_has_no_such_bus(
    world: World, db_async: AsyncSession, clock: dict[str, datetime]
) -> None:
    run = await world.run(2)
    # Started without signal at 16:00; the new timetable only has a bus at 16:30.
    clock["now"] = at(f"{TUESDAY}T16:04")
    published = await _publish_correction(world, db_async, TUESDAY)
    assert published["lostAssignments"] == []

    assert [item["runId"] for item in await world.mine()] == [run]
    board = await world.board()
    assert set(board) == {31, 2, 32, 34}
    started = await world.step(run, "start")
    assert started.status_code == 200, started.text
    assert started.json()["run"]["status"] == "under_way"


async def test_a_run_lost_before_it_was_due_does_not_come_back(
    world: World, db_async: AsyncSession, clock: dict[str, datetime]
) -> None:
    run = await world.run(2)
    published = await _publish_correction(world, db_async, TUESDAY)
    assert len(published["lostAssignments"]) == 1
    clock["now"] = at(f"{TUESDAY}T16:04")
    assert await world.mine() == []
    assert set(await world.board()) == {31, 32, 34}
    assert (await world.step(run, "start")).status_code == 404


async def test_a_mark_made_on_the_old_stop_list_is_refused_on_the_new_one(
    world: World, db_async: AsyncSession
) -> None:
    run = await world.run(1)
    await _publish_correction(world, db_async, TUESDAY)
    async with world.transport() as session:
        # The new timetable has the school before the market.
        for statement in (
            "UPDATE timetable_stop_times SET stop_sequence = 3 "
            "WHERE trip_id = 31 AND stop_id = 2",
            "INSERT INTO timetable_stop_times "
            "(trip_id, stop_id, stop_sequence) VALUES (31, 3, 2)",
        ):
            await session.execute(text(statement))
        await session.commit()

    wrong = await world.step(run, "stop", 2, stop=2)
    assert wrong.status_code == 409, wrong.text
    [mine] = await world.mine()
    assert [stop["reachedAt"] for stop in mine["stops"]] == [None, None, None]
    assert (await world.step(run, "stop", 2, stop=3)).status_code == 200


#: A second bus at the same time as trip 1, for the same shift.
TWIN = """
INSERT INTO timetable_trips (id, version_id, route_id, shift_id,
  service_calendar_id, direction, depart_seconds, arrive_seconds, status)
  VALUES (5, 50, 1, 1, 1, 'inbound', 39600, 42000, 'confirmed');
INSERT INTO timetable_stop_times
  (trip_id, stop_id, stop_sequence, departure_seconds) VALUES (5, 1, 1, 39600);
"""


async def _run_sql(world: World, script: str) -> None:
    async with world.transport() as session:
        connection = await session.connection()
        for statement in script.split(";"):
            if statement.strip():
                await connection.execute(text(statement))
        await session.commit()


async def _publish_draft(
    world: World, db: AsyncSession, script: str, version: int, effective: str
) -> list[dict[str, Any]]:
    """Fill a draft with ``script``, publish it, and answer whom to tell."""
    await _run_sql(world, script)
    response = await world.client.post(
        f"/api/v1/transport/timetable/versions/{version}/publish",
        json={"effectiveDate": effective},
        headers=headers_for(await _person(db, "transport-officer")),
    )
    assert response.status_code == 200, response.text
    return response.json()["lostAssignments"]


async def _lost_on(world: World, day: str) -> list[dict[str, Any]]:
    response = await world.client.get(
        f"{ADMIN}/runs", params={"day": day}, headers=headers_for(world.viewer)
    )
    return response.json()["lostAssignments"]


NEXT_DRAFT = """
DELETE FROM timetable_stop_times WHERE trip_id = 9;
DELETE FROM timetable_trips WHERE id = 9;
"""
#: The two buses of 11:00 (trip 1 with three stops, trip 5 with one), the other way round.
TWINS_SWAPPED = (
    NEXT_DRAFT
    + """
INSERT INTO timetable_trips (id, version_id, route_id, shift_id,
  service_calendar_id, direction, depart_seconds) VALUES
  (41, 51, 1, 1, 1, 'inbound', 39600), (42, 51, 1, 1, 1, 'inbound', 39600);
INSERT INTO timetable_stop_times
  (trip_id, stop_id, stop_sequence, departure_seconds) VALUES
  (41, 1, 1, 39600), (42, 1, 1, 39600), (42, 2, 2, 41000), (42, 3, 3, NULL);
"""
)
#: The same two buses, and both have other stops than before.
TWINS_CHANGED = (
    NEXT_DRAFT
    + """
INSERT INTO timetable_trips (id, version_id, route_id, shift_id,
  service_calendar_id, direction, depart_seconds) VALUES
  (41, 51, 1, 1, 1, 'inbound', 39600), (42, 51, 1, 1, 1, 'inbound', 39600);
INSERT INTO timetable_stop_times
  (trip_id, stop_id, stop_sequence, departure_seconds) VALUES
  (41, 1, 1, 39600), (41, 3, 2, 40000), (42, 1, 1, 39600), (42, 2, 2, 41000);
"""
)
#: Only one of the two is left, with the stops of neither.
ONE_TWIN_LEFT = (
    NEXT_DRAFT
    + """
INSERT INTO timetable_trips (id, version_id, route_id, shift_id,
  service_calendar_id, direction, depart_seconds) VALUES
  (41, 51, 1, 1, 1, 'inbound', 39600);
INSERT INTO timetable_stop_times
  (trip_id, stop_id, stop_sequence, departure_seconds) VALUES
  (41, 1, 1, 39600), (41, 3, 2, 40000);
"""
)
TOMORROW = "2026-03-11"


async def test_two_buses_at_one_time_keep_their_own_driver_and_cancellation(
    world: World, db_async: AsyncSession
) -> None:
    await _run_sql(world, TWIN)
    driven = await world.run(1, TOMORROW)
    assert (await _cancel(world, 5, serviceDate=TOMORROW)).status_code == 200

    lost = await _publish_draft(world, db_async, TWINS_SWAPPED, 51, TOMORROW)

    assert lost == []
    board = await world.board(TOMORROW)
    assert (board[42]["runId"], board[42]["status"]) == (driven, "scheduled")
    assert board[42]["driverUserId"] == str(world.driver.id)
    assert (board[41]["status"], board[41]["driverUserId"]) == ("cancelled", None)


@pytest.mark.parametrize("script", [TWINS_CHANGED, ONE_TWIN_LEFT])
async def test_what_fits_no_bus_for_certain_moves_nowhere_and_the_office_is_told(
    world: World, db_async: AsyncSession, script: str
) -> None:
    await _run_sql(world, TWIN)
    await world.run(1, TOMORROW)
    assert (await _cancel(world, 5, serviceDate=TOMORROW)).status_code == 200

    lost = await _publish_draft(world, db_async, script, 51, TOMORROW)

    told = [(item["cancelled"], item["driverUserId"]) for item in lost]
    assert told == [(False, str(world.driver.id)), (True, None)]
    assert await _lost_on(world, TOMORROW) == lost
    board = await world.board(TOMORROW)
    assert (board[41]["runId"], board[41]["status"]) == (None, "scheduled")
    # The cancellation stays in sight until one of the buses is cancelled again.
    assert board[5]["status"] == "cancelled"
    assert (await _cancel(world, 41, serviceDate=TOMORROW)).status_code == 200
    assert [item["cancelled"] for item in await _lost_on(world, TOMORROW)] == [False]


async def test_a_run_one_timetable_dropped_does_not_return_with_a_later_one(
    world: World, db_async: AsyncSession, clock: dict[str, datetime]
) -> None:
    dropped = await world.run(2, TOMORROW)
    assert len(await _publish_draft(world, db_async, CORRECTED, 51, TOMORROW)) == 1

    clock["now"] = at(f"{TUESDAY}T12:00")
    again = """
INSERT INTO timetable_versions (id, label, status) VALUES (53, 'Back', 'draft');
INSERT INTO timetable_trips (id, version_id, route_id, shift_id,
  service_calendar_id, direction, depart_seconds) VALUES
  (62, 53, 1, 1, 2, 'outbound', 57600);
INSERT INTO timetable_stop_times
  (trip_id, stop_id, stop_sequence, departure_seconds) VALUES
  (62, 1, 1, 57600), (62, 2, 2, 58800);
"""
    assert await _publish_draft(world, db_async, again, 53, TOMORROW) == []

    board = await world.board(TOMORROW)
    assert (board[62]["runId"], board[62]["driverUserId"]) == (None, None)
    assert [item["driverUserId"] for item in await _lost_on(world, TOMORROW)] == [
        str(world.driver.id)
    ]
    clock["now"] = at(f"{TOMORROW}T15:55")
    assert await world.mine() == []
    assert (await world.step(dropped, "start")).status_code == 404


async def _check_ins(world: World) -> list[int]:
    """The trips that have a check-in, whatever the board shows."""
    async with world.transport() as session:
        rows = await session.scalars(
            text(
                "SELECT runs.trip_id FROM check_ins "
                "JOIN runs ON runs.id = check_ins.run_id"
            )
        )
        return list(rows)


async def test_a_check_in_that_waited_while_a_timetable_came_out_reads_the_new_one(
    world: World, db_async: AsyncSession, clock: dict[str, datetime]
) -> None:
    clock["now"] = at(f"{TUESDAY}T10:45")
    async with async_session_factory() as other:
        await service.lock_rider(other, world.rider)
        waiting = asyncio.create_task(world.check_in(1))
        await wait_until_blocked()
        await _publish_correction(world, db_async, TUESDAY)
        await other.rollback()
    assert (await waiting).status_code == 404
    assert await _check_ins(world) == []
    assert (await world.check_in(31)).status_code == 200
    assert (await world.board())[31]["checkIns"] == 1


async def _check_in_trip_1(world: World) -> httpx.Response:
    return await world.check_in(1)


async def _assign_trip_1(world: World) -> httpx.Response:
    return await world.assign(1)


async def _assign_trip_1_for_days(world: World) -> httpx.Response:
    return await world.client.put(
        f"{ADMIN}/run-driver-series",
        json={
            "tripId": 1,
            "fromDate": TUESDAY,
            "toDate": TUESDAY,
            "driverUserId": str(world.driver.id),
        },
        headers=headers_for(world.office),
    )


async def _cancel_trip_1(world: World) -> httpx.Response:
    return await _cancel(world, 1)


async def _handle_trip_1(world: World) -> httpx.Response:
    return await world.client.put(
        f"{ADMIN}/run-handlers",
        json={"tripId": 1, "serviceDate": TUESDAY, "handling": True},
        headers=headers_for(world.office),
    )


@pytest.mark.parametrize(
    "act",
    [
        _check_in_trip_1,
        _assign_trip_1,
        _assign_trip_1_for_days,
        _cancel_trip_1,
        _handle_trip_1,
    ],
)
async def test_nothing_is_written_on_a_trip_while_a_timetable_comes_out(
    world: World,
    db_async: AsyncSession,
    clock: dict[str, datetime],
    monkeypatch: pytest.MonkeyPatch,
    act: Callable[[World], Awaitable[httpx.Response]],
) -> None:
    clock["now"] = at(f"{TUESDAY}T10:45")
    real = follow.take_runs_along
    moved, go_on = asyncio.Event(), asyncio.Event()

    async def paused(*args: Any) -> list[follow.LostRun]:
        lost = await real(*args)
        moved.set()
        await go_on.wait()
        return lost

    monkeypatch.setattr(follow, "take_runs_along", paused)
    publishing = asyncio.create_task(_publish_correction(world, db_async, TUESDAY))
    await asyncio.wait_for(moved.wait(), timeout=10)
    waiting = asyncio.ensure_future(act(world))
    try:
        await wait_until_blocked(session_factory=world.transport)
    finally:
        go_on.set()
        await publishing
        answer = await waiting
    if act is _assign_trip_1_for_days:
        assert answer.json()["assigned"] == []
    else:
        assert answer.status_code == 404, answer.text
    async with world.transport() as session:
        assert (await session.scalars(text("SELECT trip_id FROM runs"))).all() == []


async def test_a_timetable_waits_for_a_check_in_and_takes_it_along(
    world: World, db_async: AsyncSession, clock: dict[str, datetime]
) -> None:
    clock["now"] = at(f"{TUESDAY}T10:45")
    async with world.transport() as session, async_session_factory() as main:
        await service.add_check_in(
            session,
            main,
            world.rider,
            schemas.CheckInInput(
                tripId=1, serviceDate=date.fromisoformat(TUESDAY), stopId=1
            ),
        )
        publishing = asyncio.create_task(_publish_correction(world, db_async, TUESDAY))
        try:
            await wait_until_blocked(session_factory=world.transport)
        finally:
            await session.commit()
            await publishing
    assert (await world.board())[31]["checkIns"] == 1


@pytest.mark.parametrize(("mine", "other"), [(1, 5), (5, 1)])
async def test_two_buses_at_one_time_only_the_named_check_in_is_taken_back(
    world: World, clock: dict[str, datetime], mine: int, other: int
) -> None:
    async with world.transport() as session:
        for statement in TWIN.split(";"):
            if statement.strip():
                await session.execute(text(statement))
        await session.commit()
    clock["now"] = at(f"{TUESDAY}T10:45")
    for trip in (1, 5):
        assert (await world.check_in(trip)).status_code == 200

    async def take_back() -> bool:
        response = await world.client.post(
            f"{ME}/check-in-undos",
            json={"tripId": mine, "serviceDate": TUESDAY},
            headers=headers_for(world.rider),
        )
        assert response.status_code == 200, response.text
        return bool(response.json()["removed"])

    assert await take_back() is True
    # Sent again after a lost answer: the other bus keeps its check-in.
    assert await take_back() is False
    board = await world.board()
    assert (board[mine]["checkIns"], board[other]["checkIns"]) == (0, 1)


async def test_a_bus_stays_open_for_check_in_shortly_after_it_called(
    world: World, clock: dict[str, datetime]
) -> None:
    run = await world.run(1)
    clock["now"] = at(f"{TUESDAY}T11:21")
    assert (await world.next_bus(2))["justCalled"] == []
    await world.step(run, "stop", 2)
    clock["now"] = at(f"{TUESDAY}T11:30")
    board = await world.next_bus(2)
    assert 1 not in [bus["tripId"] for bus in board["buses"]]
    [bus] = board["justCalled"]
    assert (bus["tripId"], bus["lastStopName"]) == (1, "Market")
    assert instant(bus["lastStopReachedAt"]) == at(f"{TUESDAY}T11:21")
    assert (await world.check_in(1, 2)).status_code == 200
    clock["now"] = at(f"{TUESDAY}T11:32")
    assert (await world.next_bus(2))["justCalled"] == []


async def test_a_bus_home_stays_open_shortly_after_it_left_the_first_stop(
    world: World, clock: dict[str, datetime]
) -> None:
    run = await world.run(2)
    clock["now"] = at(f"{TUESDAY}T16:01")
    await world.step(run, "stop", 1)
    clock["now"] = at(f"{TUESDAY}T16:05")
    [bus] = (await world.next_bus(2))["justCalled"]
    assert (bus["tripId"], bus["lastStopName"]) == (2, "Gate")
    # Nobody gets on where the bus home does not call.
    assert (await world.next_bus(3))["justCalled"] == []


async def test_a_rider_makes_five_changes_in_ten_seconds(
    world: World, clock: dict[str, datetime], monkeypatch: pytest.MonkeyPatch
) -> None:
    clock["now"] = at(f"{TUESDAY}T10:45")
    monkeypatch.setattr(limiter, "enabled", True)
    limiter.reset()

    async def take_back() -> httpx.Response:
        return await world.client.post(
            f"{ME}/check-in-undos",
            json={"tripId": 1, "serviceDate": TUESDAY},
            headers=headers_for(world.rider),
        )

    async def save_stop() -> httpx.Response:
        return await world.client.put(
            f"{ME}/saved-stop",
            json={"stopId": 1, "direction": "inbound"},
            headers=headers_for(world.rider),
        )

    # Every kind counts together, and so does one that is refused.
    made = [
        await world.check_in(1, 4),
        await world.check_in(1),
        await take_back(),
        await save_stop(),
        await world.check_in(1),
    ]
    assert [response.status_code for response in made] == [404, 200, 200, 200, 200]
    async with async_session_factory() as other:
        # While the account is held, a request too many is refused and does not wait.
        await service.lock_rider(other, world.rider)
        async with asyncio.timeout(10):
            for refused in (
                await world.check_in(1),
                await take_back(),
                await save_stop(),
            ):
                assert refused.status_code == 429
        await other.rollback()
    # Counted for the person, not for the address; the board stays open.
    assert (await world.check_in(1, user=world.other_rider)).status_code == 200
    assert (await world.next_bus(1))["buses"]
    limiter.reset()


async def test_a_check_in_is_taken_back_under_the_old_trip(
    world: World, db_async: AsyncSession, clock: dict[str, datetime]
) -> None:
    clock["now"] = at(f"{TUESDAY}T10:45")
    assert (await world.check_in(1)).status_code == 200
    await _publish_correction(world, db_async, TUESDAY)
    assert (await world.board())[31]["checkIns"] == 1
    undone = await world.client.post(
        f"{ME}/check-in-undos",
        json={"tripId": 1, "serviceDate": TUESDAY},
        headers=headers_for(world.rider),
    )
    assert undone.json()["removed"] is True
    assert (await world.board())[31]["checkIns"] == 0


async def test_a_repeated_undo_leaves_the_other_bus_after_a_new_timetable(
    world: World, db_async: AsyncSession, clock: dict[str, datetime]
) -> None:
    await _run_sql(world, TWIN)
    clock["now"] = at(f"{TUESDAY}T10:45")
    for trip in (1, 5):
        assert (await world.check_in(trip)).status_code == 200

    async def take_back(trip: int) -> bool:
        response = await world.client.post(
            f"{ME}/check-in-undos",
            json={"tripId": trip, "serviceDate": TUESDAY},
            headers=headers_for(world.rider),
        )
        assert response.status_code == 200, response.text
        return bool(response.json()["removed"])

    assert await take_back(1) is True
    assert await _publish_draft(world, db_async, TWINS_SWAPPED, 51, TUESDAY) == []
    # The answer was lost and the phone sends it again under the old trip.
    assert await take_back(1) is False
    assert (await world.board())[41]["checkIns"] == 1
    assert await take_back(5) is True


async def test_a_stop_on_the_way_home_without_a_time_says_so(
    world: World, clock: dict[str, datetime]
) -> None:
    async with world.transport() as session:
        await session.execute(
            text(
                "UPDATE timetable_stop_times SET departure_seconds = NULL "
                "WHERE trip_id IN (2, 4)"
            )
        )
        await session.commit()
    clock["now"] = at(f"{TUESDAY}T15:50")
    bus = (await world.next_bus(2))["buses"][0]
    assert (bus["tripId"], bus["scheduledAt"]) == (2, None)
    assert instant(bus["departsAt"]) == at(f"{TUESDAY}T16:00")
    # Where it starts, the departure is the planned time.
    first = (await world.next_bus(1))["buses"][0]
    assert instant(first["scheduledAt"]) == at(f"{TUESDAY}T16:00")
    times = await world.client.get(
        f"{ME}/stops/2/timetable",
        params={"direction": "outbound"},
        headers=headers_for(world.rider),
    )
    every = [item for day in times.json()["dayTypes"] for item in day["times"]]
    assert {(item["time"], item["departs"]) for item in every} == {
        (None, "16:00"),
        (None, "23:30"),
    }

    # No delay is worked out against a time nobody gave.
    run = await world.run(4)
    clock["now"] = at(f"{TUESDAY}T23:55")
    await world.step(run, "stop", 2)
    [night] = (await world.next_bus(3))["buses"]
    assert (night["lastStopName"], night["minutesLateAtLastStop"]) == ("Market", None)
    assert (await _cancel(world, 4)).status_code == 200
    [cancelled] = (await world.next_bus(3))["cancelled"]
    assert cancelled["scheduledAt"] is None


async def test_the_way_to_work_keeps_the_time_given_before_a_stop(world: World) -> None:
    bus = (await world.next_bus(3))["buses"][0]
    assert (bus["tripId"], bus["timeApproximate"]) == (1, True)
    assert instant(bus["scheduledAt"]) == at(f"{TUESDAY}T11:20")


async def test_a_refused_stop_mark_sends_no_event(
    world: World, published: list[tuple[str, dict[str, Any]]]
) -> None:
    run = await world.run(1)
    assert (await _cancel(world, 1)).status_code == 200
    published.clear()
    for _ in range(2):
        response = await world.step(run, "stop", 1, key="late-stop")
        assert response.json()["applied"] is False
    assert published == []


@pytest.mark.parametrize("day", ["9999-12-31", "0001-01-01"])
async def test_a_day_nobody_can_mean_is_refused(world: World, day: str) -> None:
    response = await world.client.get(
        f"{ADMIN}/runs", params={"day": day}, headers=headers_for(world.viewer)
    )
    assert response.status_code == 422
    assert (await world.assign(1, day)).status_code == 422
    assert (await world.check_in(1, day=day)).status_code == 422


async def test_an_unavailable_transport_database_is_503(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delitem(app.dependency_overrides, get_session)
    monkeypatch.setattr("src.transport.database.create_session", lambda: None)
    response = await world.client.get(f"{ME}/runs", headers=headers_for(world.driver))
    assert response.status_code == 503


def app_headers(user: User, app_key: str = "bus") -> dict[str, str]:
    token = create_access_token(user.id, timedelta(minutes=5), app=app_key)
    return {"Authorization": f"Bearer {token}"}


async def _bus_member(db: AsyncSession, user: User) -> None:
    role = await db.scalar(select(Role).where(Role.name == "bus-member"))
    assert role is not None
    await db.refresh(user, ["roles"])
    user.roles.append(role)
    await db.commit()


async def test_the_bus_app_sign_in_reaches_the_driver_and_rider_routes(
    world: World, clock: dict[str, datetime], db_async: AsyncSession
) -> None:
    run = await world.run(1)
    await _bus_member(db_async, world.driver)
    await _bus_member(db_async, world.rider)
    clock["now"] = at(f"{TUESDAY}T10:45")
    client = world.client

    mine = await client.get(f"{ME}/runs", headers=app_headers(world.driver))
    assert [r["runId"] for r in mine.json()["runs"]] == [run]
    step = await client.post(
        f"{ME}/run-steps",
        json={"runId": run, "step": "start", "deviceTime": "2026-03-10T14:45:00Z"},
        headers=app_headers(world.driver) | {"Idempotency-Key": "app-start"},
    )
    assert step.status_code == 200, step.text
    rider = app_headers(world.rider)
    assert (
        await client.get(f"{ME}/stops/1/next-bus", headers=rider)
    ).status_code == 200
    checked = await client.post(
        f"{ME}/check-ins",
        json={"tripId": 1, "serviceDate": TUESDAY, "stopId": 1},
        headers=rider,
    )
    assert checked.status_code == 200, checked.text
    # The app's sign-in adds no permission: a rider is not a driver.
    assert (await client.get(f"{ME}/runs", headers=rider)).status_code == 403


async def test_the_bus_app_sign_in_reaches_nothing_else(
    world: World, db_async: AsyncSession
) -> None:
    for user in (world.office, world.driver, world.viewer):
        await _bus_member(db_async, user)
    client = world.client
    office = app_headers(world.office)
    for path in (f"{ADMIN}/runs", "/api/v1/transport/access"):
        assert (await client.get(path, headers=office)).status_code == 401
    assignment = await client.put(
        f"{ADMIN}/run-drivers",
        json={
            "tripId": 1,
            "serviceDate": TUESDAY,
            "driverUserId": str(world.driver.id),
        },
        headers=office,
    )
    assert assignment.status_code == 401
    # Another app's session, and a member who lost the app, are refused.
    other = app_headers(world.driver, "janitor")
    assert (await client.get(f"{ME}/runs", headers=other)).status_code == 401
    stranger = app_headers(world.rider)
    assert (
        await client.get(f"{ME}/stops/1/next-bus", headers=stranger)
    ).status_code == 401


async def test_only_the_last_stop_mark_is_undone_and_only_for_a_short_time(
    world: World, clock: dict[str, datetime]
) -> None:
    run = await world.run(1)
    clock["now"] = at(f"{TUESDAY}T11:00")
    first = (await world.step(run, "stop", 1)).json()["run"]
    assert (first["status"], first["undoStopSequence"]) == ("under_way", 1)
    assert instant(first["undoStopUntil"]) == at(f"{TUESDAY}T11:05")
    clock["now"] = at(f"{TUESDAY}T11:01")
    await world.step(run, "stop", 2)
    assert (await world.step(run, "undo", 1)).status_code == 409
    assert (await world.step(run, "undo", 3)).json()["applied"] is False
    theirs = await world.step(run, "undo", 2, user=world.other_driver)
    assert theirs.status_code == 404

    undone = (await world.step(run, "undo", 2)).json()
    assert undone["applied"] is True
    assert undone["run"]["status"] == "under_way"
    assert undone["run"]["stops"][1]["reachedAt"] is None

    clock["now"] = at(f"{TUESDAY}T11:06")
    assert (await world.step(run, "undo", 1)).status_code == 409
    clock["now"] = at(f"{TUESDAY}T11:05")
    # The mark had started the run, so undoing it takes the start back too.
    back = (await world.step(run, "undo", 1)).json()["run"]
    assert (back["status"], back["startedAt"]) == ("scheduled", None)
    assert (await world.step(run, "undo", 1)).json()["applied"] is False


async def test_a_late_undo_leaves_a_newer_mark_of_the_same_stop(world: World) -> None:
    run = await world.run(1)
    marked = (await world.step(run, "stop", 1, key="first")).json()["run"]
    assert marked["undoStopKey"] == "first"
    # Another phone takes the mark back and makes it again.
    undone = (await world.step(run, "undo", 1, corrects="first")).json()
    assert undone["applied"] is True
    assert undone["run"]["undoStopKey"] is None
    await world.step(run, "stop", 1, key="second")

    late = (await world.step(run, "undo", 1, corrects="first")).json()
    assert late["applied"] is False
    assert late["run"]["stops"][0]["reachedAt"] is not None
    assert late["run"]["undoStopKey"] == "second"
    right = (await world.step(run, "undo", 1, corrects="second")).json()
    assert right["applied"] is True
    assert right["run"]["status"] == "scheduled"


async def test_an_undo_of_a_mark_that_changed_nothing_leaves_the_stop(
    world: World,
) -> None:
    run = await world.run(1)
    await world.step(run, "stop", 1, key="first")
    # Pressed without signal on a second phone, and sent after the first one's.
    double = (await world.step(run, "stop", 1, key="double")).json()
    assert (double["applied"], double["run"]["undoStopKey"]) == (False, "first")
    late = (await world.step(run, "undo", 1, corrects="double")).json()
    assert (late["applied"], late["run"]["undoStopKey"]) == (False, "first")


async def test_an_undo_of_a_mark_that_was_refused_leaves_the_stop(
    world: World,
) -> None:
    run = await world.run(1)
    assert (await world.step(run, "stop", 1, stop=2, key="refused")).status_code == 409
    gone = await world.step(run, "undo", 1, corrects="refused")
    assert (gone.status_code, gone.json()["applied"]) == (200, False)
    await world.step(run, "stop", 1, key="right")
    late = (await world.step(run, "undo", 1, corrects="refused")).json()
    assert (late["applied"], late["run"]["undoStopKey"]) == (False, "right")


async def test_a_late_reopen_leaves_a_run_that_was_ended_again(world: World) -> None:
    run = await world.run(1)
    await world.step(run, "start")
    ended = (await world.step(run, "end", key="first")).json()["run"]
    assert ended["reopenKey"] == "first"
    opened = (await world.step(run, "reopen", corrects="first")).json()
    assert (opened["applied"], opened["run"]["reopenKey"]) == (True, None)
    await world.step(run, "end", key="second")

    late = (await world.step(run, "reopen", corrects="first")).json()
    assert (late["applied"], late["run"]["status"]) == (False, "ended")
    assert late["run"]["reopenKey"] == "second"
    right = (await world.step(run, "reopen", corrects="second")).json()
    assert (right["applied"], right["run"]["status"]) == (True, "under_way")


async def test_a_late_correction_of_an_older_mark_is_no_error_after_the_window(
    world: World, clock: dict[str, datetime]
) -> None:
    run = await world.run(1)
    clock["now"] = at(f"{TUESDAY}T11:00")
    await world.step(run, "stop", 1, key="stop")
    await world.step(run, "end", key="end")
    clock["now"] = at(f"{TUESDAY}T11:06")
    for step, sequence, key in (("undo", 1, "stop"), ("reopen", None, "end")):
        gone = await world.step(run, step, sequence, corrects="another")
        assert (gone.status_code, gone.json()["applied"]) == (200, False)
        late = await world.step(run, step, sequence, corrects=key)
        assert late.status_code == 409


@pytest.mark.parametrize(("step", "sequence"), [("start", None), ("stop", 1)])
async def test_only_a_correction_names_another_mark(
    world: World, step: str, sequence: int | None
) -> None:
    run = await world.run(1)
    refused = await world.step(run, step, sequence, corrects="first")
    assert refused.status_code == 422


async def test_undoing_a_mark_keeps_a_run_that_was_started(world: World) -> None:
    run = await world.run(1)
    await world.step(run, "start")
    await world.step(run, "stop", 1)
    back = (await world.step(run, "undo", 1)).json()["run"]
    assert back["status"] == "under_way"
    assert back["startedAt"] is not None


async def test_an_ended_run_opens_again_for_a_short_time(
    world: World, clock: dict[str, datetime]
) -> None:
    run = await world.run(1)
    clock["now"] = at(f"{TUESDAY}T11:00")
    assert (await world.step(run, "reopen")).json()["applied"] is False
    await world.step(run, "start")
    ended = (await world.step(run, "end")).json()["run"]
    assert instant(ended["reopenUntil"]) == at(f"{TUESDAY}T11:05")
    refused = await world.step(run, "reopen", user=world.rider)
    assert refused.status_code == 403
    opened = (await world.step(run, "reopen")).json()["run"]
    assert (opened["status"], opened["endedAt"]) == ("under_way", None)
    assert opened["startedAt"] == ended["startedAt"]

    await world.step(run, "end")
    clock["now"] = at(f"{TUESDAY}T11:06")
    assert (await world.step(run, "reopen")).status_code == 409
    assert (await world.board())[1]["status"] == "ended"


async def test_a_run_ended_before_it_started_opens_as_scheduled(world: World) -> None:
    run = await world.run(1)
    await world.step(run, "end")
    opened = (await world.step(run, "reopen")).json()["run"]
    assert (opened["status"], opened["startedAt"]) == ("scheduled", None)


async def test_a_night_run_ended_just_before_midnight_can_be_opened_after_it(
    world: World, clock: dict[str, datetime]
) -> None:
    run = await world.run(4)
    clock["now"] = at(f"{TUESDAY}T23:58")
    await world.step(run, "end")
    clock["now"] = at("2026-03-11T00:01")
    assert [r["runId"] for r in await world.mine()] == [run]
    assert (await world.step(run, "reopen")).json()["applied"] is True


async def _cancel(
    world: World, trip: int, user: User | None = None, **body: Any
) -> httpx.Response:
    return await world.client.put(
        f"{ADMIN}/run-cancellations",
        json={
            "tripId": trip,
            "serviceDate": TUESDAY,
            "reason": "Bus broke down",
            **body,
        },
        headers=headers_for(user or world.office),
    )


async def test_the_office_cancels_a_run_with_a_reason(
    world: World, clock: dict[str, datetime]
) -> None:
    run = await world.run(1)
    for user in (world.driver, world.viewer, world.plain):
        assert (await _cancel(world, 1, user=user)).status_code == 403
    assert (await _cancel(world, 1, reason="")).status_code == 422
    assert (await _cancel(world, 9)).status_code == 404
    assert (await _cancel(world, 1, serviceDate="2026-06-09")).status_code == 409

    cancelled = await _cancel(world, 1)
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["standing"] == "cancelled"
    again = await _cancel(world, 1, reason="Another")
    assert again.json()["cancelReason"] == "Bus broke down"

    [mine] = await world.mine()
    assert (mine["status"], mine["cancelReason"]) == ("cancelled", "Bus broke down")
    for step in ("start", "end", "reopen"):
        late = await world.step(run, step)
        assert (late.status_code, late.json()["applied"]) == (200, False)
    assert (await world.assign(1, driver=world.other_driver)).status_code == 409
    clock["now"] = at(f"{TUESDAY}T10:45")
    assert (await world.check_in(1)).status_code == 409
    board = await world.next_bus(2)
    assert 1 not in [bus["tripId"] for bus in board["buses"]]
    [gone] = board["cancelled"]
    assert (gone["tripId"], gone["reason"]) == (1, "Bus broke down")
    assert gone["runId"] == run


async def test_an_ended_run_is_not_cancelled(world: World) -> None:
    run = await world.run(1)
    await world.step(run, "end")
    assert (await _cancel(world, 1)).status_code == 409


#: The first bus of 11:00 is as before. The second, which stopped at the gate only,
#: now goes to the school.
SECOND_TWIN_CHANGED = (
    NEXT_DRAFT
    + """
INSERT INTO timetable_trips (id, version_id, route_id, shift_id,
  service_calendar_id, direction, depart_seconds) VALUES
  (41, 51, 1, 1, 1, 'inbound', 39600), (42, 51, 1, 1, 1, 'inbound', 39600);
INSERT INTO timetable_stop_times
  (trip_id, stop_id, stop_sequence, departure_seconds) VALUES
  (41, 1, 1, 39600), (41, 2, 2, 41000), (41, 3, 3, NULL),
  (42, 1, 1, 39600), (42, 3, 2, 40000);
"""
)
#: After it: the first bus now stops at the gate only, as the second did at first.
FIRST_TWIN_CHANGED = """
INSERT INTO timetable_versions (id, label, status) VALUES (53, 'Third', 'draft');
INSERT INTO timetable_trips (id, version_id, route_id, shift_id,
  service_calendar_id, direction, depart_seconds) VALUES
  (61, 53, 1, 1, 1, 'inbound', 39600), (62, 53, 1, 1, 1, 'inbound', 39600);
INSERT INTO timetable_stop_times
  (trip_id, stop_id, stop_sequence, departure_seconds) VALUES
  (61, 1, 1, 39600), (62, 1, 1, 39600), (62, 3, 2, 40000);
"""


async def _take_back_without_a_time(world: World, trip: int) -> httpx.Response:
    return await world.client.post(
        f"{ME}/check-in-undos",
        json={"tripId": trip, "serviceDate": TUESDAY},
        headers=headers_for(world.rider),
    )


async def test_an_undo_follows_its_bus_through_two_new_timetables(
    world: World, db_async: AsyncSession, clock: dict[str, datetime]
) -> None:
    await _run_sql(world, TWIN)
    clock["now"] = at(f"{TUESDAY}T10:45")
    assert (await world.check_in(1)).status_code == 200
    clock["now"] = at(f"{TUESDAY}T10:46")
    await _publish_draft(world, db_async, SECOND_TWIN_CHANGED, 51, TUESDAY)
    clock["now"] = at(f"{TUESDAY}T10:47")
    await _publish_draft(world, db_async, FIRST_TWIN_CHANGED, 53, TUESDAY)
    assert (await world.board())[61]["checkIns"] == 1

    # The first and the last timetable side by side would say that 5 became 61.
    other = await _take_back_without_a_time(world, 5)
    assert (other.status_code, other.json()["removed"]) == (200, False)
    assert (await world.board())[61]["checkIns"] == 1
    mine = await _take_back_without_a_time(world, 1)
    assert (mine.status_code, mine.json()["removed"]) == (200, True)
    assert (await world.board())[61]["checkIns"] == 0


async def test_a_cancelled_run_stands_in_for_its_own_bus_after_two_new_timetables(
    world: World, db_async: AsyncSession, clock: dict[str, datetime]
) -> None:
    await _run_sql(world, TWIN)
    run = await world.run(1)
    assert (await world.step(run, "stop", 1)).status_code == 200
    assert (await _cancel(world, 1)).status_code == 200
    await _publish_draft(world, db_async, SECOND_TWIN_CHANGED, 51, TUESDAY)
    clock["now"] += timedelta(minutes=1)
    await _publish_draft(world, db_async, FIRST_TWIN_CHANGED, 53, TUESDAY)

    # Bus 62, the second one, runs; the cancelled run takes the place of 61.
    board = await world.board()
    assert set(board) == {1, 62}
    assert (board[1]["runId"], board[62]["status"]) == (run, "scheduled")


async def test_a_second_publication_reports_a_newly_unclear_cancellation(
    world: World, db_async: AsyncSession, clock: dict[str, datetime]
) -> None:
    await _run_sql(world, TWIN)
    run = await world.run(1)
    assert (await world.step(run, "stop", 1)).status_code == 200
    assert (await _cancel(world, 1)).status_code == 200
    assert await _publish_draft(world, db_async, SECOND_TWIN_CHANGED, 51, TUESDAY) == []
    clock["now"] += timedelta(minutes=1)

    # Both trips change their stop list, so the old run could mean either one.
    ambiguous = FIRST_TWIN_CHANGED.replace("(62, 3, 2, 40000);", "(62, 2, 2, 41000);")
    lost = await _publish_draft(world, db_async, ambiguous, 53, TUESDAY)
    assert [item["cancelled"] for item in lost] == [True]
    assert await _lost_on(world, TUESDAY) == lost
    board = await world.board()
    assert set(board) == {1, 61, 62}
    assert (board[1]["runId"], board[1]["status"]) == (run, "cancelled")
    assert [board[trip]["status"] for trip in (61, 62)] == ["scheduled", "scheduled"]


async def test_an_undo_that_names_a_trip_of_a_draft_is_refused(
    world: World, clock: dict[str, datetime]
) -> None:
    await _run_sql(
        world,
        """
        INSERT INTO timetable_trips (id, version_id, route_id, shift_id,
          service_calendar_id, direction, depart_seconds) VALUES
          (41, 51, 1, 1, 1, 'inbound', 39600);
        """,
    )
    clock["now"] = at(f"{TUESDAY}T10:45")
    assert (await world.check_in(1)).status_code == 200
    assert (await _take_back_without_a_time(world, 41)).status_code == 409
    assert (await world.board())[1]["checkIns"] == 1


async def test_an_undo_that_fits_no_bus_for_certain_is_refused(
    world: World, db_async: AsyncSession, clock: dict[str, datetime]
) -> None:
    await _run_sql(world, TWIN)
    clock["now"] = at(f"{TUESDAY}T10:45")
    await _publish_draft(world, db_async, TWINS_CHANGED, 51, TUESDAY)
    assert (await world.check_in(41)).status_code == 200
    assert (await _take_back_without_a_time(world, 1)).status_code == 409
    assert (await world.board())[41]["checkIns"] == 1


@pytest.mark.parametrize("ended", [False, True])
async def test_a_mark_is_read_with_its_own_key_while_another_takes_its_place(
    world: World,
    clock: dict[str, datetime],
    monkeypatch: pytest.MonkeyPatch,
    *,
    ended: bool,
) -> None:
    async def press(step: str, key: str) -> None:
        response = await world.client.post(
            f"{ME}/run-steps",
            json={
                "runId": run,
                "step": step,
                "stopSequence": None if ended else 1,
                "stopId": None if ended else 1,
                "deviceTime": clock["now"].isoformat(),
            },
            headers=headers_for(world.driver) | {"Idempotency-Key": key},
        )
        assert response.json()["applied"] is True, response.text

    run = await world.run(1)
    clock["now"] = at(f"{TUESDAY}T11:00")
    await press("end" if ended else "stop", "mark-one")
    seen = {
        "mark-one": at(f"{TUESDAY}T11:00"),
        "mark-two": at(f"{TUESDAY}T11:02"),
    }

    async with world.transport() as session, async_session_factory() as main:
        execute = session.execute
        table = "FROM runs" if ended else "FROM run_stop_arrivals"
        replaced = False

        async def between(statement: Any, *args: Any, **kwargs: Any) -> Any:
            """The driver takes the mark back and makes another, right after it is read."""
            nonlocal replaced
            result = await execute(statement, *args, **kwargs)
            if not replaced and table in str(statement):
                replaced = True
                clock["now"] = at(f"{TUESDAY}T11:02")
                await press("reopen" if ended else "undo", "back")
                await press("end" if ended else "stop", "mark-two")
            return result

        monkeypatch.setattr(session, "execute", between)
        [item] = [
            service._view(item)
            for item in await service._day_runs(
                session, main, date.fromisoformat(TUESDAY)
            )
            if item.run and item.run.id == run
        ]
    assert replaced
    key = item.reopenKey if ended else item.undoStopKey
    made = item.endedPressedAt if ended else item.stops[0].reachedAt
    assert key is not None
    assert made == seen[key]


async def test_a_rider_takes_a_check_in_back_for_a_short_time(
    world: World, clock: dict[str, datetime]
) -> None:
    async def take_back(user: User) -> httpx.Response:
        return await world.client.post(
            f"{ME}/check-in-undos",
            json={"tripId": 1, "serviceDate": TUESDAY},
            headers=headers_for(user),
        )

    clock["now"] = at(f"{TUESDAY}T10:45")
    first = await world.check_in(1)
    assert instant(first.json()["undoUntil"]) == at(f"{TUESDAY}T10:50")
    assert first.json()["runId"] == (await world.board())[1]["runId"]
    assert (await take_back(world.plain)).status_code == 403
    assert (await take_back(world.rider)).json()["removed"] is True
    assert (await take_back(world.rider)).json()["removed"] is False
    assert (await world.board())[1]["checkIns"] == 0

    await world.check_in(1)
    clock["now"] = at(f"{TUESDAY}T10:51")
    assert (await take_back(world.rider)).status_code == 409
    assert (await world.board())[1]["checkIns"] == 1


async def test_an_undo_takes_back_only_the_check_in_it_names(
    world: World, clock: dict[str, datetime]
) -> None:
    first, second = f"{TUESDAY}T10:45:00-04:00", f"{TUESDAY}T10:46:00-04:00"

    async def check_in(pressed: str) -> httpx.Response:
        return await world.client.post(
            f"{ME}/check-ins",
            json={
                "tripId": 1,
                "serviceDate": TUESDAY,
                "stopId": 1,
                "pressedAt": pressed,
            },
            headers=headers_for(world.rider),
        )

    async def take_back(pressed: str) -> bool:
        response = await world.client.post(
            f"{ME}/check-in-undos",
            json={"tripId": 1, "serviceDate": TUESDAY, "pressedAt": pressed},
            headers=headers_for(world.rider),
        )
        assert response.status_code == 200, response.text
        return bool(response.json()["removed"])

    clock["now"] = at(f"{TUESDAY}T10:46")
    assert (await check_in(first)).status_code == 200
    assert await take_back(first) is True
    # The first message arrives a second time: it stays taken back.
    assert (await check_in(first)).status_code == 409
    assert (await world.board())[1]["checkIns"] == 0
    # Another phone checks in; the undo repeated by the first one leaves it.
    assert (await check_in(second)).status_code == 200
    assert await take_back(first) is False
    assert (await world.board())[1]["checkIns"] == 1
    assert await take_back(second) is True
    # What was taken back is known for a day.
    clock["now"] = at(f"{TOMORROW}T10:47")
    await take_back(f"{TOMORROW}T10:46:00-04:00")
    async with world.transport() as session:
        assert len((await session.scalars(select(CheckInUndo))).all()) == 1


async def test_the_newest_press_names_a_check_in_made_on_two_phones(
    world: World, clock: dict[str, datetime]
) -> None:
    clock["now"] = at(f"{TUESDAY}T10:46")
    one, two = f"{TUESDAY}T10:45:00-04:00", f"{TUESDAY}T10:46:00-04:00"
    body = {"tripId": 1, "serviceDate": TUESDAY}
    rider = headers_for(world.rider)
    for pressed in (one, two, one):
        sent = await world.client.post(
            f"{ME}/check-ins",
            json=body | {"stopId": 1, "pressedAt": pressed},
            headers=rider,
        )
        assert sent.status_code == 200, sent.text
    removed = []
    for pressed in (one, two):
        undone = await world.client.post(
            f"{ME}/check-in-undos", json=body | {"pressedAt": pressed}, headers=rider
        )
        removed.append(undone.json()["removed"])
    assert removed == [False, True]


async def test_a_holiday_kept_every_year_counts_in_later_years(
    world: World, db_async: AsyncSession
) -> None:
    for name, day, recurring in (
        ("Every year", "2025-03-10", True),
        ("Once", "2025-03-11", False),
    ):
        db_async.add(
            PublicHoliday(
                name=name,
                holiday_date=date.fromisoformat(day),
                is_recurring=recurring,
                created_by_user_id=world.office.id,
            )
        )
    await db_async.commit()
    assert set(await world.board(TUESDAY)) == {1, 3, 4}
    assert set(await world.board(TOMORROW)) == {1, 2, 4}


async def test_buses_home_come_in_the_order_they_leave_the_airport(
    world: World, clock: dict[str, datetime]
) -> None:
    # Trip 6 leaves before trip 2 and reaches the market after it.
    await _run_sql(
        world,
        """
INSERT INTO timetable_trips (id, version_id, route_id, shift_id,
  service_calendar_id, direction, depart_seconds)
  VALUES (6, 50, 1, 1, 2, 'outbound', 57000);
INSERT INTO timetable_stop_times
  (trip_id, stop_id, stop_sequence, departure_seconds)
  VALUES (6, 1, 1, 57000), (6, 2, 2, 61200)
""",
    )

    async def home() -> dict[str, Any]:
        response = await world.client.get(
            f"{ME}/stops/2/next-bus",
            params={"direction": "outbound"},
            headers=headers_for(world.rider),
        )
        return response.json()

    assert [bus["tripId"] for bus in (await home())["buses"]] == [6, 2, 4]
    clock["now"] = at(f"{TUESDAY}T23:59")
    assert (await home())["firstBusTomorrow"]["tripId"] == 6


async def test_a_rider_saves_one_stop_with_its_direction(
    world: World, db_async: AsyncSession
) -> None:
    client = world.client
    rider = headers_for(world.rider)

    async def save(stop: int | None, direction: str | None) -> httpx.Response:
        return await client.put(
            f"{ME}/saved-stop",
            json={"stopId": stop, "direction": direction},
            headers=rider,
        )

    nothing = {"stopId": None, "stopName": None, "direction": None}
    assert (await client.get(f"{ME}/saved-stop", headers=rider)).json() == nothing
    assert (await save(1, "inbound")).status_code == 200
    saved = await save(2, "outbound")
    assert saved.json() == {"stopId": 2, "stopName": "Market", "direction": "outbound"}
    assert (await client.get(f"{ME}/saved-stop", headers=rider)).json() == saved.json()
    # Another person's saved stop is their own.
    await _bus_member(db_async, world.driver)
    other = await client.get(f"{ME}/saved-stop", headers=app_headers(world.driver))
    assert other.status_code == 403
    assert (await save(4, "inbound")).status_code == 404
    assert (await save(1, None)).status_code == 422
    assert (await save(None, None)).json() == nothing
    for method, path in (("get", "saved-stop"), ("get", "stops")):
        response = await client.request(
            method, f"{ME}/{path}", headers=headers_for(world.plain)
        )
        assert response.status_code == 403
    refused = await client.put(
        f"{ME}/saved-stop",
        json={"stopId": 1, "direction": "inbound"},
        headers=headers_for(world.plain),
    )
    assert refused.status_code == 403


async def test_a_stop_with_only_a_bus_home_is_no_stop_to_the_airport(
    world: World, clock: dict[str, datetime]
) -> None:
    await _run_sql(
        world, "DELETE FROM timetable_stop_times WHERE trip_id = 1 AND stop_id = 3"
    )
    rider = headers_for(world.rider)

    async def save(direction: str) -> httpx.Response:
        return await world.client.put(
            f"{ME}/saved-stop",
            json={"stopId": 3, "direction": direction},
            headers=rider,
        )

    assert (await save("outbound")).status_code == 200
    assert (await save("inbound")).status_code == 404
    kept = (await world.client.get(f"{ME}/saved-stop", headers=rider)).json()
    assert (kept["stopId"], kept["direction"]) == (3, "outbound")

    board = await world.client.get(
        f"{ME}/stops/3/next-bus", params={"direction": "inbound"}, headers=rider
    )
    assert board.status_code == 200
    assert (board.json()["buses"], board.json()["firstBusTomorrow"]) == ([], None)
    clock["now"] = at(f"{TUESDAY}T10:45")
    assert (await world.check_in(1, 3)).status_code == 404


async def test_the_stop_list_and_all_times_of_a_stop(world: World) -> None:
    client = world.client
    rider = headers_for(world.rider)
    listed = (await client.get(f"{ME}/stops", headers=rider)).json()["stops"]
    # Only stops of the published timetable, by name.
    assert [s["stopName"] for s in listed] == ["Gate", "Market", "School"]
    assert listed[0]["directions"] == ["inbound", "outbound"]

    board = (await client.get(f"{ME}/stops/2/timetable", headers=rider)).json()
    by_type = [[t["time"] for t in day["times"]] for day in board["dayTypes"]]
    assert by_type == [["11:20", "24:15"], ["16:20"], ["08:20"]]
    assert board["dayTypes"][2]["publicHolidays"] is True
    assert "sunday" in board["dayTypes"][2]["days"]
    assert board["dayTypes"][0]["times"][0]["towards"] == "School"

    inbound = await client.get(
        f"{ME}/stops/2/timetable", params={"direction": "inbound"}, headers=rider
    )
    assert [len(day["times"]) for day in inbound.json()["dayTypes"]] == [1, 1]
    missing = await client.get(f"{ME}/stops/99/timetable", headers=rider)
    assert missing.status_code == 404
    refused = await client.get(
        f"{ME}/stops/2/timetable", headers=headers_for(world.driver)
    )
    assert refused.status_code == 403


async def test_next_bus_in_one_direction(world: World) -> None:
    response = await world.client.get(
        f"{ME}/stops/2/next-bus",
        params={"direction": "outbound"},
        headers=headers_for(world.rider),
    )
    assert [bus["tripId"] for bus in response.json()["buses"]] == [2, 4]


async def test_the_office_says_who_deals_with_a_late_run(
    world: World, clock: dict[str, datetime], db_async: AsyncSession
) -> None:
    second = await _person(db_async, "transport-duty-manager")

    async def handle(user: User, handling: bool = True) -> httpx.Response:
        return await world.client.put(
            f"{ADMIN}/run-handlers",
            json={"tripId": 1, "serviceDate": TUESDAY, "handling": handling},
            headers=headers_for(user),
        )

    clock["now"] = at(f"{TUESDAY}T11:15")
    for user in (world.viewer, world.driver, world.plain):
        assert (await handle(user)).status_code == 403
    taken = (await handle(world.office)).json()
    assert (taken["standing"], taken["handlerUserId"]) == ("late", str(world.office.id))
    assert instant(taken["handledAt"]) == at(f"{TUESDAY}T11:15")
    # Someone else cannot take another's name off, but can take the run over.
    kept = (await handle(second, False)).json()
    assert kept["handlerUserId"] == str(world.office.id)
    assert (await handle(second)).json()["handlerUserId"] == str(second.id)
    assert (await handle(second, False)).json()["handlerUserId"] is None
    assert (await world.board())[1]["handlerName"] is None


async def test_the_drivers_to_choose_from(world: World, db_async: AsyncSession) -> None:
    gone = await _person(db_async, "transport-driver")
    gone.is_active = False
    db_async.add(gone)
    await db_async.commit()
    response = await world.client.get(
        f"{ADMIN}/drivers", headers=headers_for(world.viewer)
    )
    assert response.status_code == 200, response.text
    listed = {d["userId"] for d in response.json()["drivers"]}
    assert listed == {str(world.driver.id), str(world.other_driver.id)}
    for user in (world.driver, world.rider, world.plain):
        refused = await world.client.get(f"{ADMIN}/drivers", headers=headers_for(user))
        assert refused.status_code == 403


async def test_one_driver_for_several_days(world: World) -> None:
    async def series(user: User | None = None, **body: Any) -> httpx.Response:
        return await world.client.put(
            f"{ADMIN}/run-driver-series",
            json={
                "tripId": 2,
                "fromDate": TUESDAY,
                "toDate": "2026-03-16",
                "driverUserId": str(world.driver.id),
                **body,
            },
            headers=headers_for(user or world.office),
        )

    assert (await series(user=world.viewer)).status_code == 403
    assert (await series(toDate="2026-03-09")).status_code == 422
    assert (await series(toDate="2026-06-09")).status_code == 409
    assert (await series(driverUserId=str(world.rider.id))).status_code == 404

    every = (await series()).json()
    # Trip 2 runs Monday to Saturday, and not on the holiday.
    assert every["assigned"] == [
        "2026-03-10",
        "2026-03-11",
        "2026-03-13",
        "2026-03-14",
        "2026-03-16",
    ]
    assert [d["serviceDate"] for d in every["skipped"]] == [HOLIDAY, SUNDAY]
    some = (await series(weekdays=["monday"])).json()
    assert (some["assigned"], some["skipped"]) == (["2026-03-16"], [])


async def test_after_90_days_the_trip_stays_without_the_people(
    world: World, clock: dict[str, datetime], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(database, "create_session", world.transport)
    # The same two people on two days, and a second rider on the first.
    for day in (TUESDAY, TOMORROW):
        clock["now"] = at(f"{day}T10:45")
        run = await world.run(1, day)
        assert (await world.step(run, "stop", 1)).status_code == 200
        for rider in (world.rider, world.other_rider):
            sent = await world.check_in(1, 2, day=day, user=rider)
            assert sent.status_code == 200, sent.text
    people = {world.driver.id, world.rider.id, world.other_rider.id}

    async def rows(table: str, person: str, day: str) -> list[dict[str, Any]]:
        """What is stored about the run of that day, the person apart."""
        async with world.transport() as session:
            found = await session.execute(
                text(
                    f"SELECT {table}.* FROM {table} JOIN runs ON "  # noqa: S608
                    f"runs.id = {table}.run_id WHERE service_date = '{day}' "
                    f"ORDER BY {person}"
                )
            )
            return [dict(row) for row in found.mappings()]

    async def named(day: str) -> set[uuid.UUID]:
        async with world.transport() as session:
            driver = await session.scalar(
                text("SELECT driver_user_id FROM runs WHERE service_date = :day"),
                {"day": date.fromisoformat(day)},
            )
        return people & {
            driver,
            *(r["rider_user_id"] for r in await rows("check_ins", "stop_id", day)),
            *(r["actor_user_id"] for r in await rows("run_steps", "run_id", day)),
        }

    before = await world.board(TUESDAY)
    [mark] = await rows("run_steps", "run_id", TUESDAY)

    # 90 days after 10 March is 8 June: that day the names are still there. The day
    # changes in Grenada, four hours after it does in UTC.
    clock["now"] = at("2026-06-09T04:20")
    assert await jobs.remove_people({}) == 0
    assert await named(TUESDAY) == people
    monkeypatch.setattr(transport_settings, "PEOPLE_REMOVAL_ENABLED", True)
    clock["now"] = at("2026-06-08T23:30")
    assert await jobs.remove_people({}) == 0
    clock["now"] = at("2026-06-09T04:20")
    assert await jobs.remove_people({}) == 3
    # A second night finds nothing left to do.
    assert await jobs.remove_people({}) == 0

    assert await named(TUESDAY) == set()
    assert await named(TOMORROW) == people
    check_ins = await rows("check_ins", "stop_id", TUESDAY)
    # Every ride has a stand-in of its own, so two rides do not show one person.
    assert len({row["rider_user_id"] for row in check_ins}) == 2
    assert [row["stop_id"] for row in check_ins] == [2, 2]
    assert {row["checked_in_at"] for row in check_ins} == {at(f"{TUESDAY}T10:45")}
    [kept] = await rows("run_steps", "run_id", TUESDAY)
    gone = {"actor_user_id", "person_removed_at"}
    assert {k: v for k, v in kept.items() if k not in gone} == {
        k: v for k, v in mark.items() if k not in gone
    }
    after = await world.board(TUESDAY)
    assert (after[1]["checkIns"], after[1]["driverUserId"]) == (2, None)
    for same in ("runId", "status", "startedAt", "stops"):
        assert after[1][same] == before[1][same]

    # The next day's run is old now too: nothing ties its people to the day before.
    clock["now"] = at("2026-06-10T04:20")
    assert await jobs.remove_people({}) == 3
    assert await named(TOMORROW) == set()
    riders = [
        row["rider_user_id"]
        for day in (TUESDAY, TOMORROW)
        for row in await rows("check_ins", "stop_id", day)
    ]
    drivers = [
        row["actor_user_id"]
        for day in (TUESDAY, TOMORROW)
        for row in await rows("run_steps", "run_id", day)
    ]
    assert (len(riders), len(drivers)) == (4, 2)
    assert len({*riders, *drivers}) == 6


async def test_an_old_run_without_its_driver_stays_on_the_board_of_its_day(
    world: World,
    db_async: AsyncSession,
    clock: dict[str, datetime],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(database, "create_session", world.transport)
    monkeypatch.setattr(transport_settings, "PEOPLE_REMOVAL_ENABLED", True)
    run = await world.run(2)
    # Due when the new timetable, which has no such bus, came out.
    clock["now"] = at(f"{TUESDAY}T16:04")
    await _publish_correction(world, db_async, TUESDAY)
    before = await world.board(TUESDAY)
    assert before[2]["runId"] == run

    clock["now"] = at("2026-06-09T04:20")
    await jobs.remove_people({})
    after = await world.board(TUESDAY)
    assert set(after) == set(before)
    assert (after[2]["runId"], after[2]["driverUserId"]) == (run, None)


async def test_what_was_taken_back_is_forgotten_after_a_day(
    world: World, clock: dict[str, datetime], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(database, "create_session", world.transport)
    clock["now"] = at(f"{TUESDAY}T10:46")
    undone = await world.client.post(
        f"{ME}/check-in-undos",
        json={
            "tripId": 1,
            "serviceDate": TUESDAY,
            "pressedAt": f"{TUESDAY}T10:45:00-04:00",
        },
        headers=headers_for(world.rider),
    )
    assert undone.status_code == 200, undone.text
    clock["now"] = at(f"{TOMORROW}T10:46")
    assert await jobs.purge_check_in_undos({}) == 0
    # The rider takes nothing back again; the record goes all the same.
    clock["now"] = at(f"{TOMORROW}T10:47")
    assert await jobs.purge_check_in_undos({}) == 1
    async with world.transport() as session:
        assert (await session.scalars(select(CheckInUndo))).all() == []


async def test_riders_see_the_time_the_driver_pressed_when_it_is_believable(
    world: World, clock: dict[str, datetime]
) -> None:
    run = await world.run(1)

    async def mark(stop: int, pressed: str) -> dict[str, Any]:
        response = await world.client.post(
            f"{ME}/run-steps",
            json={
                "runId": run,
                "step": "stop",
                "stopSequence": stop,
                "stopId": stop,
                "deviceTime": f"{TUESDAY}T{pressed}:00-04:00",
            },
            headers=headers_for(world.driver) | {"Idempotency-Key": f"mark-{stop}"},
        )
        assert response.status_code == 200, response.text
        return response.json()["run"]["stops"][stop - 1]

    # Sent ten minutes after the press, from a place without signal.
    clock["now"] = at(f"{TUESDAY}T11:12")
    first = await mark(1, "11:02")
    assert instant(first["reachedAt"]) == at(f"{TUESDAY}T11:02")
    assert first["reachedLate"] is True
    bus = (await world.next_bus(2))["buses"][0]
    assert instant(bus["lastStopReachedAt"]) == at(f"{TUESDAY}T11:02")
    assert (bus["minutesLateAtLastStop"], bus["lastStopReportedLate"]) == (2, True)
    # A phone clock running ahead is not believed.
    second = await mark(2, "11:40")
    assert instant(second["reachedAt"]) == at(f"{TUESDAY}T11:12")
    assert second["reachedLate"] is False


async def test_the_app_learns_the_roles_and_reads_the_timetable(
    world: World, db_async: AsyncSession
) -> None:
    await _bus_member(db_async, world.driver)
    await _bus_member(db_async, world.rider)
    client = world.client

    async def access(user: User) -> dict[str, bool]:
        response = await client.get(f"{ME}/access", headers=app_headers(user))
        assert response.status_code == 200, response.text
        return response.json()

    nothing = {"canDrive": False, "canRide": False, "canUseOffice": False}
    assert await access(world.driver) == nothing | {"canDrive": True}
    assert await access(world.rider) == nothing | {"canRide": True}
    rider = app_headers(world.rider)
    for path in ("catalogue", "timetable/current"):
        url = f"/api/v1/transport/{path}"
        assert (await client.get(url, headers=rider)).status_code == 200
        other = app_headers(world.rider, "janitor")
        assert (await client.get(url, headers=other)).status_code == 401
    assert (await client.get(f"{ME}/access")).status_code == 401


async def test_the_board_says_when_it_was_read(
    world: World, clock: dict[str, datetime]
) -> None:
    response = await world.client.get(
        f"{ADMIN}/runs", headers=headers_for(world.viewer)
    )
    assert instant(response.json()["checkedAt"]) == clock["now"]


async def test_start_and_end_keep_the_pressed_time_beside_the_servers(
    world: World, clock: dict[str, datetime]
) -> None:
    run = await world.run(1)

    async def press(step: str, pressed: str) -> dict[str, Any]:
        response = await world.client.post(
            f"{ME}/run-steps",
            json={
                "runId": run,
                "step": step,
                "deviceTime": f"{TUESDAY}T{pressed}:00-04:00",
            },
            headers=headers_for(world.driver) | {"Idempotency-Key": f"press-{step}"},
        )
        assert response.status_code == 200, response.text
        return response.json()["run"]

    clock["now"] = at(f"{TUESDAY}T11:12")
    started = await press("start", "11:01")
    # The mark came late, the bus did not leave late.
    assert (await world.board())[1]["startedLate"] is False
    assert instant(started["startedPressedAt"]) == at(f"{TUESDAY}T11:01")
    assert instant(started["startedAt"]) == clock["now"]
    # A phone clock running ahead is not believed.
    ended = await press("end", "11:55")
    assert ended["endedPressedAt"] is None
    assert instant(ended["endedAt"]) == clock["now"]


async def test_what_the_phone_reads_about_times_and_holidays(
    world: World, clock: dict[str, datetime]
) -> None:
    mine = await world.client.get(f"{ME}/runs", headers=headers_for(world.driver))
    assert instant(mine.json()["checkedAt"]) == clock["now"]
    assert (await world.next_bus(2))["publicHolidayTomorrow"] is False
    await _cancel(world, 1)
    [gone] = (await world.next_bus(2))["cancelled"]
    assert instant(gone["departsAt"]) == at(f"{TUESDAY}T11:00")
    assert instant((await world.board())[1]["cancelledAt"]) == clock["now"]
    clock["now"] = at("2026-03-11T10:00")
    assert (await world.next_bus(2))["publicHolidayTomorrow"] is True


async def test_the_second_to_take_a_run_is_told_who_has_it(
    world: World, db_async: AsyncSession
) -> None:
    second = await _person(db_async, "transport-duty-manager")

    async def handle(user: User, seen: str | None) -> httpx.Response:
        return await world.client.put(
            f"{ADMIN}/run-handlers",
            json={
                "tripId": 1,
                "serviceDate": TUESDAY,
                "handling": True,
                "seenHandlerUserId": seen,
            },
            headers=headers_for(user),
        )

    assert (await handle(world.office, None)).status_code == 200
    late = await handle(second, None)
    assert late.status_code == 409
    assert "Test User" in late.json()["detail"]
    assert (await world.board())[1]["handlerUserId"] == str(world.office.id)
    # Sending it again is harmless; knowing who has it, another may take over.
    assert (await handle(world.office, None)).status_code == 200
    assert (await handle(second, str(world.office.id))).status_code == 200


async def test_a_driver_is_named_by_name_and_department_never_by_email(
    world: World, db_async: AsyncSession
) -> None:
    department = await make_department(db_async)
    await make_employee(db_async, user=world.driver, department_id=department.id)
    await drop_name(db_async, world.other_driver)
    response = await world.client.get(
        f"{ADMIN}/drivers", headers=headers_for(world.viewer)
    )
    listed = {d["userId"]: d for d in response.json()["drivers"]}
    named, unnamed = listed[str(world.driver.id)], listed[str(world.other_driver.id)]
    assert (named["name"], named["departmentName"]) == ("Test User", department.name)
    assert (unnamed["name"], unnamed["departmentName"]) == (None, None)
    await world.assign(1, driver=world.other_driver)
    assert (await world.board())[1]["driverName"] is None
