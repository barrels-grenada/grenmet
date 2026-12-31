"""While eRegister does not send, an hour that nobody's report reached is told (#4756).

The network is the one of ``test_eregister_network_seen``: no test reaches a real one.
"""

import asyncio
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.database import async_session_factory
from src.eregister import database as register_database
from src.eregister import (
    jobs,
    network_seen,
    rules,
    station_watch,
    wis2_replay,
)
from src.eregister.config import wis2box_settings
from src.eregister.encoders import encode
from src.feature_flags import service as flag_service
from src.feature_flags.models import FeatureFlag
from src.notifications.models import Notification
from tests import test_eregister_network_seen as seen_tests
from tests import test_eregister_send as send_tests
from tests.factories import make_user

send_client = send_tests.send_client
network = seen_tests.network
redis = seen_tests.redis
observer = seen_tests.observer

Network = seen_tests.Network
OBSERVED = seen_tests.OBSERVED
#: The first run that may tell about the hour, and the one before it.
DUE = OBSERVED + timedelta(minutes=45)
EARLY = OBSERVED + timedelta(minutes=44)
WIGOS = seen_tests.WIGOS


def _report(hour: datetime = OBSERVED, **changes: str) -> bytes:
    """A report of the hour as another sender makes it, with other values."""
    book = send_tests.workbook()
    _, decoded = rules.validate_synop(book, recompute=False)
    row = encode.wis2_row(book, decoded, hour, wis2box_settings, update_sequence=0)
    other = {**seen_tests.OTHER_POSITION, "air_temperature": "299.15"}
    return seen_tests._bufr(encode.wis2_csv(row), **{**other, **changes})


# Before ``watch``, which changes the register that this fixture makes.
pytestmark = pytest.mark.usefixtures("send_client")


@pytest.fixture
async def watch(
    db_async: AsyncSession,
    observer: User,
) -> User:
    """The flag is on, sending is off, and the observer has the hours 12 and 13."""
    db_async.add(
        FeatureFlag(key=station_watch.FLAG, enabled=True, audience={"everyone": True})
    )
    await db_async.commit()
    flag_service.clear_cache()
    await send_tests.register_exec(
        "UPDATE observations.stations SET sends_enabled = false, schedule = 'hybrid', manual_hours_utc = '{12,13}'"
    )
    return observer


async def _look(
    db_async: AsyncSession, network: Network, now: datetime | None = DUE
) -> int:
    register = register_database.create_session()
    assert register is not None

    async def answer(request: httpx.Request) -> httpx.Response:
        assert not db_async.in_transaction()
        assert not register.in_transaction()
        return await network(request)

    async with (
        register,
        httpx.AsyncClient(transport=httpx.MockTransport(answer)) as http,
    ):
        told = await station_watch.run(
            session=db_async,
            register=register,
            client=http,
            now=now,
            pause=network.pause,
        )
    await db_async.commit()
    return told


_told = seen_tests._told


async def test_an_hour_without_any_report_is_told_once_within_the_hour(
    watch: User, db_async: AsyncSession, network: Network
) -> None:
    assert await _look(db_async, network, EARLY) == 0
    assert network.requests == []
    assert await _look(db_async, network) >= 1
    assert await _look(db_async, network, DUE + timedelta(minutes=10)) == 0

    (told,) = await _told(db_async, watch)
    assert told.title == "No report seen on WMO's network: 12 UTC"
    assert "No readable report from any sender was seen for 12 (08:00)." in told.body
    # It says what was seen, and never that eRegister sent something.
    assert "eRegister" not in told.body


async def test_a_report_of_another_sender_with_other_values_is_enough(
    watch: User, db_async: AsyncSession, network: Network
) -> None:
    network.add(_report())

    assert await _look(db_async, network) == 0
    assert await _told(db_async, watch) == []


async def test_only_the_hour_that_is_lost_is_named(
    watch: User, db_async: AsyncSession, network: Network
) -> None:
    network.add(_report())

    assert await _look(db_async, network, DUE + timedelta(hours=1)) >= 1
    (told,) = await _told(db_async, watch)
    assert told.title.endswith(": 13 UTC")


async def test_an_hour_that_arrives_late_is_told_back_once(
    watch: User, db_async: AsyncSession, network: Network
) -> None:
    await _look(db_async, network)
    network.add(_report(), published=DUE + timedelta(minutes=5))

    assert await _look(db_async, network, DUE + timedelta(minutes=10)) == 1
    assert await _look(db_async, network, DUE + timedelta(minutes=20)) == 0
    _, arrived = await _told(db_async, watch)
    assert arrived.title == "Now on WMO's network: 12 UTC"
    assert "not compared with eRegister" in arrived.body


@pytest.mark.parametrize(
    ("published_as", "changes"),
    [
        # An announcement of the hour whose report is of another station, or unreadable.
        (OBSERVED, {"wsi_local": "78999"}),
        (OBSERVED, None),
        # Nothing says which hour it is of.
        (None, None),
    ],
)
async def test_a_report_that_cannot_be_used_leaves_its_hour_open(
    watch: User,
    db_async: AsyncSession,
    network: Network,
    published_as: datetime | None,
    changes: dict[str, str] | None,
) -> None:
    network.add(
        b"BUFR but broken" if changes is None else _report(**changes),
        datetime=None if published_as is None else seen_tests._iso(published_as),
    )

    assert await _look(db_async, network) >= 1
    (told,) = await _told(db_async, watch)
    assert told.title == "Could not read a public report"


async def test_a_report_without_a_time_hides_only_the_hours_near_it(
    watch: User, db_async: AsyncSession, network: Network
) -> None:
    """The hour 12 was lost; the broken report came at 14:01."""
    await send_tests.register_exec(
        "UPDATE observations.stations SET schedule = 'manual'"
    )
    network.add(
        b"BUFR but broken",
        datetime=None,
        published=OBSERVED + timedelta(hours=2, minutes=1),
    )

    await _look(db_async, network, DUE + timedelta(hours=2))
    titles = {told.title for told in await _told(db_async, watch)}
    assert "Could not read a public report" in titles
    (missing,) = titles - {"Could not read a public report"}
    assert missing.endswith("11 and 12 UTC")


@pytest.mark.parametrize(
    ("minutes", "counts"),
    [(-11, False), (-10, True), (5, True), (10, True), (11, False), (37, False)],
)
async def test_a_report_may_state_when_the_instruments_were_read(
    watch: User,
    db_async: AsyncSession,
    network: Network,
    minutes: int,
    counts: bool,
) -> None:
    network.add(_report(OBSERVED + timedelta(minutes=minutes)))

    await _look(db_async, network)
    assert (await _told(db_async, watch) == []) is counts


@pytest.mark.parametrize(
    "properties",
    [
        {"topic": None},
        {"topic": ""},
        {"topic": "synop"},
        {"topic": "cache/a/wis2//data/core"},
        # The source filters on the time of publication, so it has one.
        {"datetime": None, "pubtime": "no time"},
    ],
)
async def test_a_row_that_is_not_as_asked_is_a_failed_look(
    watch: User,
    db_async: AsyncSession,
    network: Network,
    properties: dict[str, str | None],
) -> None:
    network.add(_report(), **properties)
    network.ignores_filters = True

    await _look(db_async, network)
    (told,) = await _told(db_async, watch)
    assert told.title == "Could not look at WMO's network"


async def test_a_flag_switched_off_during_the_look_stops_the_message(
    watch: User,
    db_async: AsyncSession,
    network: Network,
) -> None:
    """Another process has it switched off: the copy of the flag here still says on."""

    async def during() -> None:
        async with async_session_factory() as other:
            await other.execute(
                update(FeatureFlag)
                .where(FeatureFlag.key == station_watch.FLAG)
                .values(enabled=False)
            )
            await other.commit()

    network.during = during
    assert await _look(db_async, network) == 0
    assert await _told(db_async, watch) == []


async def test_two_runs_at_once_name_an_hour_once(
    watch: User, db_async: AsyncSession
) -> None:
    """They found different hours, so the key of the message does not stop the second."""
    later = OBSERVED + timedelta(hours=1)
    now = DUE + timedelta(hours=1)
    async with async_session_factory() as first, async_session_factory() as next_:
        assert await station_watch._tell(first, "78958", [OBSERVED], [], now) == 1
        second = asyncio.create_task(
            station_watch._tell(next_, "78958", [OBSERVED, later], [], now)
        )
        await asyncio.sleep(0.3)
        assert not second.done()
        await first.commit()
        assert await second == 1
        await next_.commit()

    assert [told.title.split(": ")[1] for told in await _told(db_async, watch)] == [
        "12 UTC",
        "13 UTC",
    ]


async def test_the_time_in_the_report_decides_and_not_the_one_announced(
    watch: User, db_async: AsyncSession, network: Network
) -> None:
    network.add(_report(OBSERVED - timedelta(hours=1)))

    await _look(db_async, network)

    (told,) = await _told(db_async, watch)
    assert told.title == "No report seen on WMO's network: 12 UTC"


async def test_a_network_that_cannot_be_read_is_told_once_and_never_as_missing(
    watch: User, db_async: AsyncSession, network: Network
) -> None:
    network.answer = lambda: httpx.Response(503)

    assert await _look(db_async, network) >= 1
    assert network.pauses == [network_seen.PAUSE]
    assert await _look(db_async, network, DUE + timedelta(hours=1)) == 0
    (told,) = await _told(db_async, watch)
    assert told.title == "Could not look at WMO's network"

    # What the outage hid is told by the first look that works.
    network.answer = None
    assert await _look(db_async, network, DUE + timedelta(hours=2)) >= 1
    assert (await _told(db_async, watch))[-1].title.endswith(": 12 and 13 UTC")


@pytest.mark.parametrize("off", ["sending", "station", "flag"])
@pytest.mark.usefixtures("send_client", "watch")
async def test_it_asks_nothing_when_it_has_nothing_to_watch(
    db_async: AsyncSession, network: Network, off: str
) -> None:
    if off == "sending":
        await send_tests.register_exec(
            "UPDATE observations.stations SET sends_enabled = true"
        )
    elif off == "station":
        await send_tests.register_exec(
            "UPDATE observations.stations SET active = false"
        )
    else:
        await db_async.execute(
            update(FeatureFlag)
            .where(FeatureFlag.key == station_watch.FLAG)
            .values(enabled=False)
        )
        await db_async.commit()
        flag_service.clear_cache()

    assert await _look(db_async, network) == 0
    assert network.requests == []


async def test_sending_that_starts_during_the_look_ends_it(
    watch: User, db_async: AsyncSession, network: Network
) -> None:
    async def during() -> None:
        await send_tests.register_exec(
            "UPDATE observations.stations SET sends_enabled = true"
        )

    network.during = during
    assert await _look(db_async, network) == 0
    assert len(network.requests) == 2
    assert await _told(db_async, watch) == []


@pytest.mark.parametrize(("off_at", "first"), [(54, "12"), (56, "13")])
async def test_the_hour_just_before_sending_went_off_is_watched_too(
    watch: User,
    db_async: AsyncSession,
    network: Network,
    monkeypatch: pytest.MonkeyPatch,
    off_at: int,
    first: str,
) -> None:
    """The other look had no time for it. The hours before that belong to it."""
    await send_tests.register_exec(
        "UPDATE observations.stations SET schedule = 'manual'"
    )

    async def off_periods(
        *_args: object, **_named: object
    ) -> list[station_watch.deliveries.OffPeriod]:
        return [(OBSERVED + timedelta(minutes=off_at), None)]

    monkeypatch.setattr(station_watch.deliveries, "off_periods", off_periods)

    await _look(db_async, network, DUE + timedelta(hours=1))
    (told,) = await _told(db_async, watch)
    assert told.title.startswith(f"No report seen on WMO's network: {first}")


async def test_the_switch_itself_sets_the_first_hour(
    watch: User,
    send_client: seen_tests.Client,
    db_async: AsyncSession,
    network: Network,
) -> None:
    await send_tests.register_exec(
        "UPDATE observations.stations SET sends_enabled = true, schedule = 'manual'"
    )
    await seen_tests._switch(send_client[0], False)
    switched = datetime.now(UTC)

    # Without the time of the switch, twenty hours would be named.
    await _look(db_async, network, switched + timedelta(hours=1))
    (told,) = await _told(db_async, watch)
    assert told.body.count(":00)") <= 2


CENTRE = (
    "cache/a/wis2/another-centre/data/core/weather/surface-based-observations/synop"
)


@pytest.mark.parametrize(
    ("topic", "counts"),
    [
        (CENTRE, True),
        # The node that published it says so itself; no cache has it.
        (CENTRE.replace("cache/", "origin/"), False),
        ("cache/a/wis2/gd-metservice/data/recommended/weather/aviation/metar", False),
    ],
)
async def test_an_hourly_report_in_a_cache_counts_from_every_centre(
    watch: User, db_async: AsyncSession, network: Network, topic: str, counts: bool
) -> None:
    network.add(_report(), topic=topic)

    await _look(db_async, network)
    assert (await _told(db_async, watch) == []) is counts


async def test_someone_who_was_not_told_does_not_hear_that_it_arrived(
    watch: User, db_async: AsyncSession, network: Network
) -> None:
    await _look(db_async, network)
    newcomer = await make_user(db_async)
    await seen_tests.make_employee(db_async, user=newcomer, department_id="gms")
    role, _ = await seen_tests.make_role_with_permission(db_async, "eregister.observe")
    await seen_tests.assign_role(
        db_async, user=newcomer, role=role, scope=seen_tests.RoleAssignmentScope.ALL
    )
    await db_async.commit()
    # Nor is the newcomer told the old hour.
    assert await _look(db_async, network, DUE + timedelta(minutes=10)) == 0
    network.add(_report())

    await _look(db_async, network, DUE + timedelta(minutes=20))
    assert await _told(db_async, newcomer) == []
    assert len(await _told(db_async, watch)) == 2


def test_a_message_has_room_for_every_hour_of_a_window() -> None:
    hours = [OBSERVED + timedelta(hours=n) for n in range(21)]
    codes = ",".join(f"{hour:{station_watch._CODE}}" for hour in hours)
    key = f"watch-seen:{codes}:{'x' * 36}"
    assert len(key) <= Notification.dedupe_key.type.length
    detail = station_watch._missing_detail("78958", hours)
    assert len(detail) <= Notification.body.type.length
    title = station_watch._title("No report seen on WMO's network", hours)
    assert len(title) <= Notification.title.type.length


async def test_the_other_look_does_not_take_these_messages_for_its_own(
    watch: User, db_async: AsyncSession
) -> None:
    """The codes of the two look alike: year and month here, day and hour there."""
    observed = datetime(2026, 12, 26, 12, tzinfo=UTC)
    now = observed + timedelta(minutes=50)
    db_async.add(
        Notification(
            recipient_user_id=watch.id,
            event_key=seen_tests.gms.OBSERVATION_NOT_ON_NETWORK,
            title="No report seen",
            entity_type=station_watch.NOT_SEEN,
            entity_id="78958",
            dedupe_key=f"watch:26122611:{watch.id}",
            created_at=observed.replace(tzinfo=None),
        )
    )
    await db_async.commit()
    hour = network_seen.Hour(
        observation_id=seen_tests.uuid4(),
        station_id="78958",
        observed_at=observed,
        changed_at=observed,
        correction=False,
        approved=True,
        body={},
    )

    assert (
        await network_seen._tell(db_async, "78958", [], [hour], frozenset(), now) == 0
    )


async def test_the_worker_job_runs_this_look_and_saves_its_message(
    watch: User,
    db_async: AsyncSession,
    network: Network,
    redis: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(station_watch.gms_sweeps, "utc_moment", lambda _now: DUE)
    monkeypatch.setattr(
        wis2_replay,
        "make_client",
        lambda: httpx.AsyncClient(transport=httpx.MockTransport(network)),
    )

    assert await jobs.check_network_seen({"redis": redis}) >= 1
    await db_async.rollback()
    assert len(await _told(db_async, watch)) == 1


def test_a_report_with_an_impossible_time_is_of_no_hour() -> None:
    values = network_seen.read_report(_report())
    assert station_watch._time_of(values, WIGOS) == OBSERVED
    assert station_watch._time_of({**values, "month": 13}, WIGOS) is None
