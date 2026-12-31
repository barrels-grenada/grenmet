"""An hour, or a correction, that WMO's network does not show is told once (#4756).

The network is a ``httpx.MockTransport`` that answers like the Global Replay; no test
reaches a real one. The reports in it are BUFR messages made from the file the publisher
wrote, so "ours" is recognised in the same bytes that wis2box would publish.
"""

import base64
import csv
import gzip
import io
import json
from collections.abc import AsyncGenerator, Awaitable, Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import fakeredis
import httpx
import pytest
from redis.asyncio import Redis
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope, User
from src.eregister import database as register_database
from src.eregister import (
    gms_sweeps,
    jobs,
    network_seen,
    register,
    rules,
    sends,
    wis2_replay,
)
from src.eregister.encoders import bufr, encode
from src.eregister.models import (
    STATUS_FAILED,
    STATUS_QUEUED,
    STATUS_SENT,
    TARGET_WIS2,
    ERegisterSend,
)
from src.feature_flags import service as flag_service
from src.feature_flags.models import FeatureFlag
from src.notifications import gms
from src.notifications.models import Notification, NotificationSetting
from tests import test_eregister_send as send_tests
from tests import test_eregister_superseded_send as superseded
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

send_client = send_tests.send_client
incoming = send_tests.incoming
recipients = send_tests.recipients

OBSERVED = send_tests.OBSERVED
SENT = OBSERVED + timedelta(minutes=5)
LATER = SENT + timedelta(minutes=31)
WIGOS = "0-20000-0-78958"
TOPIC = "cache/a/wis2/gd-metservice/data/core/weather/surface-based-observations/synop"
# Where the present route says the station is.
OTHER_POSITION = {"latitude": "12.0", "longitude": "-61.7833"}

Client = tuple[httpx.AsyncClient, User]


def _iso(moment: datetime) -> str:
    return moment.isoformat().replace("+00:00", "Z")


class Network:
    """A Global Replay with the messages a test puts in it.

    It filters as the real one does: ``datetime`` on the time of publication, and the
    topic and the station by equality. A test can make it a source that does not.
    """

    def __init__(self) -> None:
        self.features: list[dict[str, Any]] = []
        self.pulse_topic = "cache/a/wis2/another-centre/data/core/weather"
        #: How long ago the newest message of any cache was published.
        self.pulse_age = timedelta(minutes=1)
        self.ignores_filters = False
        self.answer: Callable[[], httpx.Response] | None = None
        #: ``answer`` replaces the answer about the station only.
        self.answer_reports_only = False
        #: Runs while a look is under way.
        self.during: Callable[[], Awaitable[None]] | None = None
        self.requests: list[httpx.Request] = []
        self.pauses: list[float] = []

    async def pause(self, seconds: float) -> None:
        self.pauses.append(seconds)

    def add(
        self,
        content: bytes | None,
        *,
        published: datetime = SENT + timedelta(minutes=2),
        **properties: Any,
    ) -> None:
        self.features.append(
            {
                "type": "Feature",
                "properties": {
                    "topic": TOPIC,
                    "wigos_station_identifier": WIGOS,
                    "datetime": _iso(OBSERVED),
                    "pubtime": _iso(published),
                    **(
                        {
                            "content": {
                                "encoding": "base64",
                                "value": base64.b64encode(content).decode(),
                            }
                        }
                        if content is not None
                        else {}
                    ),
                    **properties,
                },
            }
        )

    def _found(self, params: httpx.QueryParams) -> list[dict[str, Any]]:
        start, end = map(datetime.fromisoformat, params["datetime"].split("/"))
        if self.ignores_filters:
            return self.features
        return [
            feature
            for feature in self.features
            if start <= datetime.fromisoformat(feature["properties"]["pubtime"]) <= end
            and all(
                feature["properties"][name] == params[name]
                for name in ("topic", "wigos_station_identifier")
                if name in params
            )
        ]

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        pulse = "wigos_station_identifier" not in request.url.params
        if self.answer is not None and not (pulse and self.answer_reports_only):
            return self.answer()
        if pulse:
            asked_at = datetime.fromisoformat(
                request.url.params["datetime"].split("/")[1]
            )
            found = [
                {
                    "properties": {
                        "topic": self.pulse_topic,
                        "pubtime": _iso(asked_at - self.pulse_age),
                    }
                }
            ]
        else:
            if self.during is not None:
                await self.during()
            found = self._found(request.url.params)
        return httpx.Response(
            200, json={"numberMatched": len(found), "features": found}
        )


@pytest.fixture
def network() -> Network:
    return Network()


@pytest.fixture
def redis() -> Redis:
    return fakeredis.FakeAsyncRedis(server=fakeredis.FakeServer())


@pytest.fixture
async def observer(db_async: AsyncSession) -> AsyncGenerator[User]:
    """The flag is on, and one person of GMS may record observations."""
    db_async.add(
        FeatureFlag(key=network_seen.FLAG, enabled=True, audience={"everyone": True})
    )
    user = await make_user(db_async)
    await make_department(db_async, "gms")
    await make_employee(db_async, user=user, department_id="gms")
    role, _ = await make_role_with_permission(db_async, "eregister.observe")
    await assign_role(db_async, user=user, role=role, scope=RoleAssignmentScope.ALL)
    await db_async.commit()
    flag_service.clear_cache()
    yield user
    flag_service.clear_cache()


def _bufr(content: str, **changes: str) -> bytes:
    [row] = csv.DictReader(io.StringIO(content))
    out = io.StringIO()
    writer = csv.DictWriter(out, fieldnames=list(row), lineterminator="\n")
    writer.writeheader()
    writer.writerow({**row, **changes})
    return bufr.to_bufr(out.getvalue())


async def _set_send(
    db_async: AsyncSession,
    observation: str,
    *,
    only: UUID | None = None,
    **values: Any,
) -> None:
    """Change every send of the hour to wis2box, or one of them."""
    change = update(ERegisterSend).where(
        ERegisterSend.observation_id == UUID(observation),
        ERegisterSend.target == TARGET_WIS2,
    )
    if only is not None:
        change = change.where(ERegisterSend.id == only)
    await db_async.execute(
        change.values(**values).execution_options(synchronize_session=False)
    )
    await db_async.commit()


async def _set_times(observation: str, **moments: datetime) -> None:
    """When the register saved (``updated_at``) or decided about (``qc_at``) a version."""
    for name, moment in moments.items():
        await send_tests.register_exec(
            {
                "updated_at": "UPDATE register_observations SET updated_at = :at"
                " WHERE id = :i",
                "qc_at": "UPDATE register_observations SET qc_at = :at WHERE id = :i",
                "observed_at": "UPDATE register_observations SET observed_at = :at"
                " WHERE id = :i",
            }[name],
            at=moment,
            i=observation,
        )


async def _sent(
    client: httpx.AsyncClient, db_async: AsyncSession, observation: str | None = None
) -> tuple[str, str]:
    """An hour that was approved, and whose file wis2box has, since ``SENT``."""
    if observation is None:
        observation = await send_tests.save(client)
    accepted = await client.post(send_tests.qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    content = (await superseded._wis2_row(db_async, observation)).detail["content"]
    assert (await superseded._publish(db_async)).failed == 0
    naive = SENT.replace(tzinfo=None)
    await _set_send(db_async, observation, sent_at=naive, created_at=naive)
    await _set_times(observation, updated_at=SENT, qc_at=SENT)
    return observation, content


async def _two_hours(
    client: httpx.AsyncClient, db_async: AsyncSession
) -> tuple[str, str]:
    first, _ = await _sent(client, db_async)
    second = await send_tests.save(
        client,
        {**send_tests.FULL_ROW, "time_utc": "13"},
        observed_at=OBSERVED.replace(hour=13).isoformat(),
    )
    await _sent(client, db_async, second)
    return first, second


async def _approved_without_hand_over(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> str:
    """The worker or the API died between the approval and the hand-over."""

    async def crashed(**_kwargs: object) -> None:
        return None

    observation = await send_tests.save(client)
    with monkeypatch.context() as crash:
        crash.setattr(sends, "dispatch_after_acceptance", crashed)
        accepted = await client.post(send_tests.qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    await _set_times(observation, updated_at=SENT, qc_at=SENT)
    return observation


async def _look(
    db_async: AsyncSession, network: Network, redis: Redis, now: datetime | None = LATER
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
        look = await network_seen.run(
            session=db_async,
            register=register,
            redis=redis,
            client=http,
            now=now,
            pause=network.pause,
        )
    await db_async.commit()
    await network_seen.remember(redis, look)
    return look.told


async def _told(db_async: AsyncSession, user: User) -> list[Notification]:
    return list(
        await db_async.scalars(
            select(Notification)
            .where(
                Notification.recipient_user_id == user.id,
                Notification.event_key == gms.OBSERVATION_NOT_ON_NETWORK,
            )
            .order_by(Notification.created_at)
        )
    )


pytestmark = pytest.mark.usefixtures("incoming", "recipients")


# --- hours ----------------------------------------------------------------------


async def test_a_sent_hour_that_is_not_seen_is_told_once_with_both_times(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    await _sent(send_client[0], db_async)

    assert await _look(db_async, network, redis) >= 1
    assert await _look(db_async, network, redis, LATER + timedelta(minutes=10)) == 0

    (told,) = await _told(db_async, observer)
    assert told.title == "Not seen on WMO's network: 12 UTC"
    assert "Sent, but not seen on the network: 12 (08:00)" in told.body
    assert told.body.endswith(
        " The public copy may have a gap. Check if the register shows each hour "
        "as sent, then tell your GMS lead."
    )
    assert "second sender" not in told.body


async def test_one_message_names_every_hour_that_is_newly_not_seen(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    client, _ = send_client
    await _sent(client, db_async)
    # Three hours wait when the source is readable again; a fourth comes later.
    for hour in (13, 14, 15):
        draft = await send_tests.save(
            client,
            {**send_tests.FULL_ROW, "time_utc": str(hour)},
            observed_at=OBSERVED.replace(hour=hour).isoformat(),
        )
        await _set_times(draft, updated_at=OBSERVED.replace(hour=hour))

    assert await _look(db_async, network, redis, OBSERVED + timedelta(hours=2.6)) >= 1
    assert await _look(db_async, network, redis, OBSERVED + timedelta(hours=3.6)) >= 1

    first, second = await _told(db_async, observer)
    assert first.title == "Not seen on WMO's network: 12, 13 and 14 UTC"
    assert "Sent, but not seen on the network: 12 (08:00)" in first.body
    assert "Still not approved, so not sent: 13 (09:00) and 14 (10:00)" in first.body
    assert second.title == "Not seen on WMO's network: 15 UTC"


@pytest.mark.parametrize("kinds_of_other", [["position"], ["position", "values"]])
def test_a_message_has_room_for_every_hour_of_a_window(
    kinds_of_other: list[Any],
) -> None:
    kinds: list[Any] = ["none", "queued", "failed", "done"]
    hours = [
        network_seen.Hour(
            observation_id=uuid4(),
            station_id="78958",
            observed_at=OBSERVED + timedelta(hours=n),
            changed_at=OBSERVED,
            correction=True,
            approved=n % 5 != 4,
            body={},
            handover=kinds[n % 5] if n % 5 != 4 else "none",
        )
        for n in range(21)
    ]
    assert len({hour.code for hour in hours}) == 21
    key = "wis2:" + ",".join(hour.code for hour in hours) + f":{uuid4()}"
    assert len(key) <= Notification.dedupe_key.type.length
    detail = network_seen._detail(
        "78958",
        [
            (hour, kinds_of_other[n % len(kinds_of_other)])
            for n, hour in enumerate(hours)
        ],
    )
    assert len(detail) <= Notification.body.type.length
    # The bell and the email show no line breaks, so each part is a sentence.
    assert "\n" not in detail
    assert detail.count(". ") + detail.endswith("GMS lead.") == 9


async def test_someone_new_on_duty_is_not_told_an_old_hour_again(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _sent(send_client[0], db_async)
    await _look(db_async, network, redis)
    relief = await make_user(db_async)
    await db_async.commit()

    async def on_duty(*_args: object, **_kwargs: object) -> set[UUID]:
        return {relief.id}

    monkeypatch.setattr(gms, "duty_or_holders", on_duty)
    assert await _look(db_async, network, redis, LATER + timedelta(minutes=10)) == 0
    assert await _told(db_async, relief) == []
    assert len(await _told(db_async, observer)) == 1


@pytest.mark.parametrize("step", ["updated_at", "qc_at"])
async def test_an_hour_is_given_thirty_minutes_from_its_last_save_or_approval(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    step: str,
) -> None:
    observation, _ = await _sent(send_client[0], db_async)
    # Three hours late, at night: the hour is old, the step is not.
    night = OBSERVED + timedelta(hours=3)
    await _set_times(observation, **{step: night})

    assert await _look(db_async, network, redis, night + timedelta(minutes=29)) == 0
    assert network.requests == []
    assert await _told(db_async, observer) == []
    assert await _look(db_async, network, redis, night + timedelta(minutes=31)) >= 1


async def test_only_the_hours_of_the_observer_are_expected(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    await _sent(send_client[0], db_async)
    schedule = (
        "UPDATE observations.stations SET schedule = 'hybrid', source_kind = 'manual',"
        " manual_hours_utc = ARRAY[{}]::smallint[]"
    )
    await send_tests.register_exec(schedule.format(11))
    assert await _look(db_async, network, redis) == 0
    assert network.requests == []

    await send_tests.register_exec(schedule.format(12))
    assert await _look(db_async, network, redis) >= 1
    assert len(await _told(db_async, observer)) == 1


async def test_an_hour_older_than_the_window_is_not_looked_at(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    await _sent(send_client[0], db_async)
    end = OBSERVED + network_seen.WINDOW

    assert await _look(db_async, network, redis, end + timedelta(minutes=1)) == 0
    assert await _told(db_async, observer) == []
    assert await _look(db_async, network, redis, end) >= 1


async def test_a_seen_report_that_is_reopened_and_edited_is_looked_at_again(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    observation, content = await _sent(send_client[0], db_async)
    network.add(_bufr(content))
    assert await _look(db_async, network, redis) == 0

    # The same version, approved again with another value. A file goes out only once.
    body = {**send_tests.FULL_ROW, "air_temp": "0290", "source": "eregister-workbook"}
    await send_tests.set_body(observation, body)
    again = LATER + timedelta(hours=1)
    await _set_times(observation, updated_at=again, qc_at=again)

    assert await _look(db_async, network, redis, again + timedelta(minutes=31)) >= 1
    assert len(await _told(db_async, observer)) == 1


async def test_a_seen_hour_is_silent_and_is_not_asked_for_again(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    _, content = await _sent(send_client[0], db_async)
    network.add(_bufr(content))

    assert await _look(db_async, network, redis) == 0
    assert len(network.requests) == 2
    assert await _look(db_async, network, redis, LATER + timedelta(minutes=10)) == 0
    assert len(network.requests) == 2
    assert await _told(db_async, observer) == []


async def test_an_hour_that_arrives_late_is_told_back_once(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    _, content = await _sent(send_client[0], db_async)
    await _look(db_async, network, redis)
    network.add(_bufr(content))

    assert await _look(db_async, network, redis, LATER + timedelta(minutes=10)) >= 1
    # Also without the marks of the first look.
    assert (
        await _look(
            db_async,
            network,
            fakeredis.FakeAsyncRedis(server=fakeredis.FakeServer()),
            LATER + timedelta(minutes=20),
        )
        == 0
    )

    _, back = await _told(db_async, observer)
    assert back.title == "Now on WMO's network: 12 UTC"


async def test_a_file_that_waits_in_the_queue_is_told(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    observation = await superseded._accepted_with_queued_file(send_client[0])
    await _set_times(observation, updated_at=SENT, qc_at=SENT)
    await _set_send(db_async, observation, created_at=SENT.replace(tzinfo=None))

    await _look(db_async, network, redis)

    (told,) = await _told(db_async, observer)
    assert "still waiting to be sent" in told.body


async def test_another_senders_report_is_not_ours_and_is_named(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    _, content = await _sent(send_client[0], db_async)
    network.add(_bufr(content, **OTHER_POSITION))

    await _look(db_async, network, redis)

    (told,) = await _told(db_async, observer)
    assert "possibly a second sender" in told.body


@pytest.mark.parametrize(
    ("minutes", "named"), [(-11, False), (-10, True), (10, True), (11, False)]
)
async def test_another_report_may_state_when_the_instruments_were_read(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    minutes: int,
    named: bool,
) -> None:
    _, content = await _sent(send_client[0], db_async)
    stated = OBSERVED + timedelta(minutes=minutes)
    time = {name: str(getattr(stated, name)) for name in network_seen._TIME}
    network.add(_bufr(content, **OTHER_POSITION, **time))

    await _look(db_async, network, redis)

    (told,) = await _told(db_async, observer)
    assert ("possibly a second sender" in told.body) is named


async def test_our_own_values_at_another_minute_are_not_our_report(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    _, content = await _sent(send_client[0], db_async)
    stated = OBSERVED - timedelta(minutes=5)
    time = {name: str(getattr(stated, name)) for name in network_seen._TIME}
    network.add(_bufr(content, **time))

    await _look(db_async, network, redis)

    (told,) = await _told(db_async, observer)
    assert told.entity_type == network_seen.NOT_SEEN


@pytest.mark.parametrize(
    ("column", "value"),
    [
        ("air_temperature", "299.15"),
        ("maximum_air_temperature", "303.15"),
        ("maximum_wind_gust_speed_10_minutes", "14.4"),
        ("total_precipitation_24_hours", "1.0"),
        ("low_cloud_type", "2"),
        ("height_of_cloud_base_l1", "600"),
        ("24_hour_barometric_change", "150"),
        ("past_weather_w_1", ""),
    ],
)
async def test_our_hour_with_one_other_value_is_not_ours(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    column: str,
    value: str,
) -> None:
    _, content = await _sent(send_client[0], db_async)
    network.add(_bufr(content, **{column: value}))

    await _look(db_async, network, redis)

    (told,) = await _told(db_async, observer)
    assert (
        "A different report is there for 12 UTC: an earlier version or a second"
        " sender." in told.body
    )
    assert "not from eRegister" not in told.body


def test_every_column_that_the_file_fills_is_compared() -> None:
    book = send_tests.workbook(s3_ground_state="2", s3_cloud_dir_low="3")
    _, decoded = rules.validate_synop(book)
    row = encode.wis2_row(book, decoded, OBSERVED, network_seen.wis2box_settings)
    filled = {name for name, value in row.items() if value != ""}
    compared = network_seen.read_report(bufr.to_bufr(encode.wis2_csv(row)))
    mapping = json.loads(bufr.TEMPLATE_PATH.read_text(encoding="utf-8"))["data"]
    # Every place in the report, not every column: one column can fill several places.
    places = [
        (entry["value"].removeprefix("data:"), entry["eccodes_key"])
        for entry in mapping
        if entry["value"].startswith("data:")
    ]

    assert sorted(network_seen.mapped_elements().values()) == sorted(
        key for _, key in places
    )
    assert [column for column, _ in places].count("thermometer_height") == 3
    with_value = [name for name, value in compared.items() if value is not None]
    # The update sequence number stands in the header, outside the mapped places.
    assert len(with_value) == 1 + sum(column in filled for column, _ in places)


def _with_element(message: bytes, key: str, value: float) -> bytes:
    ec = bufr._eccodes()
    handle = ec.codes_new_from_message(message)
    try:
        ec.codes_set(handle, "unpack", 1)
        ec.codes_set(handle, key, value)
        ec.codes_set(handle, "pack", 1)
        return ec.codes_get_message(handle)
    finally:
        ec.codes_release(handle)


@pytest.mark.parametrize(
    ("key", "change", "seen"),
    [
        ("#1#heightOfSensorAboveLocalGroundOrDeckOfMarinePlatform", 1, False),
        ("#6#heightOfSensorAboveLocalGroundOrDeckOfMarinePlatform", 1, False),
        ("#11#heightOfSensorAboveLocalGroundOrDeckOfMarinePlatform", 1, False),
        ("#1#cloudCoverTotal", 1, True),
        ("#1#cloudCoverTotal", 2, False),
    ],
)
async def test_every_place_of_a_value_is_compared(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    key: str,
    change: int,
    seen: bool,
) -> None:
    _, content = await _sent(send_client[0], db_async)
    ours = _bufr(content)
    names = {place: name for name, place in network_seen.mapped_elements().items()}
    value = network_seen.read_report(ours)[names[key]]
    network.add(_with_element(ours, key, value - change))

    await _look(db_async, network, redis)

    assert (await _told(db_async, observer) == []) is seen


def test_a_message_of_several_reports_is_refused_before_it_is_unpacked() -> None:
    book = send_tests.workbook()
    _, decoded = rules.validate_synop(book)
    row = encode.wis2_row(book, decoded, OBSERVED, network_seen.wis2box_settings)
    message = bytearray(bufr.to_bufr(encode.wis2_csv(row)))
    # Section 0 has 8 octets; the number of subsets is octets 5 and 6 of section 3.
    section_3 = 8 + int.from_bytes(message[8:11])
    assert message[section_3 + 4 : section_3 + 6] == b"\x00\x01"
    message[section_3 + 5] = 2

    with pytest.raises(bufr.ConversionError, match="not one report"):
        network_seen.read_report(bytes(message))


async def test_a_report_that_went_out_before_its_hour_is_seen(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    observation, content = await _sent(send_client[0], db_async)
    approved = OBSERVED - timedelta(minutes=8)
    await _set_times(observation, updated_at=approved, qc_at=approved)
    network.add(_bufr(content), published=OBSERVED - timedelta(minutes=6))

    # The time runs from the hour, which is later than the approval.
    assert await _look(db_async, network, redis, OBSERVED + timedelta(minutes=29)) == 0
    assert network.requests == []
    assert await _look(db_async, network, redis, OBSERVED + timedelta(minutes=31)) == 0
    assert len(network.requests) == 2
    assert await _told(db_async, observer) == []


async def test_an_approved_hour_that_was_never_handed_over_is_told(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _approved_without_hand_over(send_client[0], monkeypatch)

    assert await _look(db_async, network, redis, SENT + timedelta(minutes=29)) == 0
    assert await _look(db_async, network, redis) >= 1
    assert await _look(db_async, network, redis, LATER + timedelta(minutes=10)) == 0

    (told,) = await _told(db_async, observer)
    assert "no send record since: 12" in told.body
    assert "then tell your GMS lead" in told.body


async def _send_failed(db_async: AsyncSession, *observations: str) -> None:
    for observation in observations:
        await _set_send(
            db_async,
            observation,
            status=STATUS_FAILED,
            updated_at=SENT.replace(tzinfo=None),
        )


async def test_two_failed_sends_of_one_sweep_are_both_told_here_once(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    await _send_failed(db_async, *await _two_hours(send_client[0], db_async))
    role, _ = await make_role_with_permission(db_async, "eregister.send")
    await assign_role(db_async, user=observer, role=role, scope=RoleAssignmentScope.ALL)
    assert await gms_sweeps.send_failed(db_async, SENT) >= 1
    await db_async.commit()
    # The other alert folded them: the text of the first is gone.
    (folded,) = await db_async.scalars(
        select(Notification).where(
            Notification.recipient_user_id == observer.id,
            Notification.event_key == gms.SEND_FAILED,
        )
    )
    assert folded.repeat_count == 2

    now = LATER + timedelta(hours=1)
    assert await _look(db_async, network, redis, now) >= 1
    assert await _look(db_async, network, redis, now + timedelta(minutes=10)) == 0
    (told,) = await _told(db_async, observer)
    assert told.title == "Not seen on WMO's network: 12 and 13 UTC"
    assert "The send failed: 12 (08:00) and 13 (09:00)." in told.body


async def test_a_failed_send_that_is_sent_again_and_not_seen_is_told_again(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    observation, content = await _sent(send_client[0], db_async)
    await _send_failed(db_async, observation)
    assert await _look(db_async, network, redis) >= 1

    await _set_send(db_async, observation, status=STATUS_SENT)
    assert await _look(db_async, network, redis, LATER + timedelta(minutes=10)) >= 1
    assert await _look(db_async, network, redis, LATER + timedelta(minutes=20)) == 0
    failed, sent = await _told(db_async, observer)
    assert "The send failed: 12 (08:00)." in failed.body
    assert "Sent, but not seen on the network: 12 (08:00)." in sent.body

    # Both messages get one answer.
    network.add(_bufr(content))
    await _look(db_async, network, redis, LATER + timedelta(minutes=30))
    kinds = [row.entity_type for row in await _told(db_async, observer)]
    assert kinds == [network_seen.NOT_SEEN, network_seen.NOT_SEEN, network_seen.SEEN]


async def test_a_new_send_has_thirty_minutes_of_its_own_and_each_state_is_told(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    observation, _ = await _sent(send_client[0], db_async)
    await _send_failed(db_async, observation)
    assert await _look(db_async, network, redis) >= 1

    async def told_after(minutes: int, start: datetime) -> bool:
        now = start + timedelta(minutes=minutes)
        return await _look(db_async, network, redis, now) >= 1

    # Sending again makes a second record. The failed one stays, and is the older one.
    repeated = await send_client[0].post(
        f"/api/v1/eregister/observations/{observation}/publish"
    )
    assert repeated.status_code == 202, repeated.text
    # Plain values: a record held here would keep its old times in this session.
    failed, second = await db_async.execute(
        select(ERegisterSend.id, ERegisterSend.status)
        .where(
            ERegisterSend.observation_id == UUID(observation),
            ERegisterSend.target == TARGET_WIS2,
        )
        .order_by(ERegisterSend.created_at)
    )
    assert (failed.status, second.status) == (STATUS_FAILED, STATUS_QUEUED)

    again = LATER + timedelta(minutes=5)
    await _set_send(
        db_async, observation, only=second.id, created_at=again.replace(tzinfo=None)
    )
    assert not await told_after(5, again)
    assert not await told_after(29, again)
    assert await told_after(31, again)

    handed_over = again + timedelta(minutes=40)
    await _set_send(
        db_async,
        observation,
        only=second.id,
        status=STATUS_SENT,
        sent_at=handed_over.replace(tzinfo=None),
        updated_at=handed_over.replace(tzinfo=None),
    )
    assert not await told_after(29, handed_over)
    assert await told_after(31, handed_over)
    assert not await told_after(41, handed_over)

    bodies = [row.body for row in await _told(db_async, observer)]
    assert len(bodies) == 3
    assert "The send failed: 12 (08:00)." in bodies[0]
    assert "still waiting to be sent: 12 (08:00)." in bodies[1]
    assert "Sent, but not seen on the network: 12 (08:00)." in bodies[2]


async def test_an_hour_that_arrives_in_its_new_thirty_minutes_is_told_at_once(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    observation, content = await _sent(send_client[0], db_async)
    await _send_failed(db_async, observation)
    assert await _look(db_async, network, redis) >= 1

    again = LATER + timedelta(minutes=5)
    naive = again.replace(tzinfo=None)
    await _set_send(
        db_async,
        observation,
        status=STATUS_SENT,
        created_at=naive,
        sent_at=naive,
        updated_at=naive,
    )
    network.add(_bufr(content), published=again + timedelta(minutes=1))
    assert await _look(db_async, network, redis, again + timedelta(minutes=5)) >= 1
    _, back = await _told(db_async, observer)
    assert back.title == "Now on WMO's network: 12 UTC"


async def test_a_send_after_no_send_is_told_when_it_is_not_seen_either(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    observation, _ = await _sent(send_client[0], db_async)
    # Approved again after that send, which says nothing about this approval.
    await _set_send(db_async, observation, updated_at=SENT.replace(tzinfo=None))
    again = SENT + timedelta(hours=1)
    await _set_times(observation, updated_at=again, qc_at=again)
    assert await _look(db_async, network, redis, again + timedelta(minutes=31)) >= 1

    sent = again + timedelta(minutes=35)
    naive = sent.replace(tzinfo=None)
    await _set_send(
        db_async, observation, created_at=naive, sent_at=naive, updated_at=naive
    )
    assert await _look(db_async, network, redis, sent + timedelta(minutes=31)) >= 1
    first, second = await _told(db_async, observer)
    assert "no send record since: 12 (08:00)." in first.body
    assert "Sent, but not seen on the network: 12 (08:00)." in second.body


async def test_an_hour_approved_again_after_a_failed_send_is_told(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    observation, _ = await _sent(send_client[0], db_async)
    await _send_failed(db_async, observation)
    again = SENT + timedelta(hours=1)
    await _set_times(observation, updated_at=again, qc_at=again)

    assert await _look(db_async, network, redis, again + timedelta(minutes=29)) == 0
    assert await _look(db_async, network, redis, again + timedelta(minutes=31)) >= 1
    (told,) = await _told(db_async, observer)
    assert "no send record since: 12" in told.body


async def test_an_approved_hour_without_a_decision_time_counts_from_its_save(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    observation, _ = await _sent(send_client[0], db_async)
    await send_tests.register_exec(
        "UPDATE register_observations SET qc_at = NULL WHERE id = :i", i=observation
    )

    assert await _look(db_async, network, redis, SENT + timedelta(minutes=29)) == 0
    assert await _look(db_async, network, redis) >= 1
    (told,) = await _told(db_async, observer)
    assert "Sent, but not seen" in told.body


@pytest.mark.parametrize(
    "change", ["corrected", "reopened", "sending-off", "check-off"]
)
async def test_a_version_that_changes_during_the_look_is_not_told(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    change: str,
) -> None:
    client, _ = send_client
    observation, _ = await _sent(client, db_async)

    async def during() -> None:
        if change == "corrected":
            await send_tests._correction_of(client, observation)
        elif change == "reopened":
            await send_tests.set_state(observation, "qc_pending")
        elif change == "check-off":
            await db_async.execute(
                update(FeatureFlag)
                .where(FeatureFlag.key == network_seen.FLAG)
                .values(enabled=False)
            )
            await db_async.commit()
            flag_service.clear_cache()
        else:
            await send_tests.register_exec(
                "UPDATE observations.stations SET sends_enabled = false"
            )

    network.during = during
    assert await _look(db_async, network, redis) == 0
    assert len(network.requests) == 2
    assert await _told(db_async, observer) == []


async def test_only_people_who_may_still_record_hear_that_it_arrived(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, content = await _sent(send_client[0], db_async)
    await _look(db_async, network, redis)
    network.add(_bufr(content))

    async def nobody(*_args: object, **_kwargs: object) -> set[UUID]:
        return set()

    monkeypatch.setattr(gms, "permission_holders", nobody)
    assert await _look(db_async, network, redis, LATER + timedelta(minutes=10)) == 0
    assert len(await _told(db_async, observer)) == 1


async def test_a_role_added_after_the_alert_does_not_hear_that_it_arrived(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    _, content = await _sent(send_client[0], db_async)
    await _look(db_async, network, redis)
    relief = await make_user(db_async)
    await make_employee(db_async, user=relief, department_id="gms")
    role, _ = await make_role_with_permission(db_async, "eregister.observe")
    await assign_role(db_async, user=relief, role=role, scope=RoleAssignmentScope.ALL)
    db_async.add(
        NotificationSetting(
            organisation_id=gms.organisation_id(),
            event_key=gms.OBSERVATION_NOT_ON_NETWORK,
            recipient_roles=[role.name],
        )
    )
    await db_async.commit()
    network.add(_bufr(content))

    await _look(db_async, network, redis, LATER + timedelta(minutes=10))
    assert [row.entity_type for row in await _told(db_async, observer)] == [
        network_seen.NOT_SEEN,
        network_seen.SEEN,
    ]
    assert await _told(db_async, relief) == []


# --- corrections ----------------------------------------------------------------


async def _send_correction(
    client: httpx.AsyncClient, db_async: AsyncSession, original: str
) -> tuple[str, str]:
    correction = await send_tests._correction_of(client, original)
    return await _sent(client, db_async, correction)


async def test_a_correction_that_is_not_seen_is_told_although_the_first_was(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    client, _ = send_client
    original, first = await _sent(client, db_async)
    network.add(_bufr(first))
    assert await _look(db_async, network, redis) == 0
    _, second = await _send_correction(client, db_async, original)
    # The corrected values under the number of the first report are no proof either.
    network.add(_bufr(second, update_sequence_number="0"))

    assert await _look(db_async, network, redis, LATER + timedelta(minutes=10)) >= 1
    (told,) = await _told(db_async, observer)
    assert "not seen on the network: 12 (08:00, correction)" in told.body

    network.add(_bufr(second))
    assert await _look(db_async, network, redis, LATER + timedelta(minutes=20)) >= 1
    assert len(await _told(db_async, observer)) == 2


async def test_a_correction_that_stays_a_draft_is_told(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    client, _ = send_client
    original, _ = await _sent(client, db_async)
    correction = await send_tests._correction_of(client, original)
    saved = OBSERVED + timedelta(hours=2)
    await _set_times(correction, updated_at=saved)

    assert await _look(db_async, network, redis, saved + timedelta(minutes=29)) == 0
    assert await _look(db_async, network, redis, saved + timedelta(minutes=31)) >= 1

    (told,) = await _told(db_async, observer)
    assert "Still not approved, so not sent: 12 (08:00, correction)" in told.body


async def test_after_a_rejected_correction_the_first_report_is_looked_at_again(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    client, _ = send_client
    original, content = await _sent(client, db_async)
    network.add(_bufr(content))
    assert await _look(db_async, network, redis) == 0
    correction = await send_tests._correction_of(client, original)
    await _set_times(correction, updated_at=LATER)
    told_at = LATER + timedelta(minutes=31)
    assert await _look(db_async, network, redis, told_at) >= 1

    await send_tests.as_staff(db_async)
    rejected = await client.post(
        send_tests.qc_url(correction, "reject"), json={"reason": "Not needed"}
    )
    assert rejected.status_code == 200, rejected.text
    # The first report stands again from now on, so its time starts again.
    await _set_times(original, updated_at=told_at)
    for minutes in (31, 41):
        await _look(db_async, network, redis, told_at + timedelta(minutes=minutes))

    assert [row.entity_type for row in await _told(db_async, observer)] == [
        network_seen.NOT_SEEN,
        network_seen.SEEN,
    ]


async def test_many_old_corrections_do_not_hide_a_present_draft(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    draft = await send_tests.save(send_client[0])
    await send_tests.register_exec(
        "INSERT INTO register_observations (id, station_id, kind, observed_at, body,"
        " actor_id, supersedes_id, state, updated_at)"
        " SELECT gen_random_uuid(), station_id, kind,"
        " observed_at - make_interval(hours => n), body, actor_id, id, 'draft', :at"
        " FROM register_observations, generate_series(21, 1021) n WHERE id = :i",
        at=SENT,
        i=draft,
    )
    await _set_times(draft, updated_at=SENT)

    assert await _look(db_async, network, redis) >= 1
    (told,) = await _told(db_async, observer)
    assert told.title.endswith(": 12 UTC")


# --- drafts and the sending switch ----------------------------------------------


async def test_an_hour_with_only_a_draft_is_told_after_thirty_minutes(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    draft = await send_tests.save(send_client[0])
    saved = OBSERVED + timedelta(minutes=10)
    await _set_times(draft, updated_at=saved)

    assert await _look(db_async, network, redis, saved + timedelta(minutes=29)) == 0
    assert await _look(db_async, network, redis, saved + timedelta(minutes=31)) >= 1
    assert await _look(db_async, network, redis, saved + timedelta(minutes=41)) == 0

    (told,) = await _told(db_async, observer)
    assert "Still not approved" in told.body
    # Nothing was sent, so nothing was asked of the network.
    assert network.requests == []


async def test_the_time_of_an_edited_draft_runs_from_its_last_save(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    client, _ = send_client
    draft = await send_tests.save(client)
    # The observer saves the same draft again, three hours later.
    again = await client.post(
        "/api/v1/eregister/observations",
        json={
            "station_id": "78958",
            "kind": "SYNOP",
            "observed_at": OBSERVED.isoformat(),
            "body": {**send_tests.FULL_ROW, "source": "eregister-workbook"},
        },
    )
    assert (again.status_code, again.json()["id"]) == (200, draft)
    edited = OBSERVED + timedelta(hours=3)
    await _set_times(draft, updated_at=edited)

    assert await _look(db_async, network, redis, edited + timedelta(minutes=29)) == 0
    assert await _look(db_async, network, redis, edited + timedelta(minutes=31)) >= 1
    assert len(await _told(db_async, observer)) == 1


async def test_the_newest_version_of_the_hour_is_the_expected_one(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    client, _ = send_client
    _, content = await _sent(client, db_async)
    network.add(_bufr(content))
    # A second report of the same hour, keyed ten minutes later.
    second = await send_tests.save(
        client, observed_at=(OBSERVED + timedelta(minutes=10)).isoformat()
    )
    saved = LATER + timedelta(minutes=10)
    await _set_times(second, updated_at=saved)

    # It is not due yet, and the report before it is no longer the expected one.
    assert await _look(db_async, network, redis) == 0
    assert network.requests == []
    assert await _look(db_async, network, redis, saved + timedelta(minutes=31)) >= 1
    (told,) = await _told(db_async, observer)
    assert "Still not approved" in told.body


async def _switch(client: httpx.AsyncClient, enabled: bool) -> None:
    response = await client.put(
        "/api/v1/eregister/stations/78958/sending", json={"enabled": enabled}
    )
    assert response.status_code == 200, response.text


async def test_the_check_is_silent_while_sending_is_off(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    client, _ = send_client
    await _sent(client, db_async)
    await _switch(client, False)

    assert await _look(db_async, network, redis) == 0
    assert network.requests == []
    assert await _told(db_async, observer) == []


@pytest.mark.parametrize("after", [False, True])
async def test_only_hours_after_the_last_switch_on_are_expected(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    after: bool,
) -> None:
    client, _ = send_client
    draft = await send_tests.save(client)
    await _switch(client, False)
    await _switch(client, True)
    switched_on = datetime.now(UTC)
    hour = switched_on + timedelta(minutes=5 if after else -5)
    await _set_times(draft, observed_at=hour, updated_at=hour)

    now = switched_on + timedelta(minutes=36)
    assert (await _look(db_async, network, redis, now) >= 1) is after
    assert len(await _told(db_async, observer)) == int(after)


async def test_an_hour_from_before_sending_was_off_and_on_is_not_looked_at(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The stated limit: whoever turns the switch is there and looks."""
    client, _ = send_client
    observation = await _approved_without_hand_over(client, monkeypatch)
    now = datetime.now(UTC)
    hour = now - timedelta(hours=2)
    await _set_times(observation, observed_at=hour, updated_at=hour, qc_at=hour)
    await _switch(client, False)
    await _switch(client, True)

    assert await _look(db_async, network, redis, now + timedelta(minutes=1)) == 0
    assert network.requests == []
    assert await _told(db_async, observer) == []


async def test_sending_stops_and_resumes_during_the_look(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    client, _ = send_client
    observation, _ = await _sent(client, db_async)
    hour = datetime.now(UTC) - timedelta(hours=2)
    await _set_times(observation, observed_at=hour, updated_at=hour, qc_at=hour)

    async def during() -> None:
        await _switch(client, False)
        await _switch(client, True)

    network.during = during
    assert await _look(db_async, network, redis, now=None) == 0
    assert len(network.requests) == 2
    assert await _told(db_async, observer) == []


async def test_the_check_is_off_without_its_flag(
    send_client: Client, db_async: AsyncSession, network: Network, redis: Redis
) -> None:
    await _sent(send_client[0], db_async)
    flag_service.clear_cache()

    assert await _look(db_async, network, redis) == 0
    assert network.requests == []


# --- could not look -------------------------------------------------------------


def _refuse() -> httpx.Response:
    raise httpx.ConnectError("no route")


def _answer(matched: int, *features: Any) -> Callable[[], httpx.Response]:
    return lambda: httpx.Response(
        200, json={"numberMatched": matched, "features": list(features)}
    )


async def test_a_second_look_can_find_the_report_without_an_outage_alert(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, content = await _sent(send_client[0], db_async)
    network.add(_bufr(content))
    monkeypatch.setattr(
        network_seen.gms_sweeps,
        "utc_moment",
        lambda _now: LATER + timedelta(seconds=sum(network.pauses)),
    )

    def once() -> httpx.Response:
        network.answer = None
        return httpx.Response(503)

    network.answer = once
    assert await _look(db_async, network, redis) == 0
    assert network.pauses == [60]
    assert len(network.requests) == 3
    assert (
        network.requests[1]
        .url.params["datetime"]
        .endswith(_iso(LATER + timedelta(seconds=60)))
    )
    assert await _told(db_async, observer) == []


@pytest.mark.parametrize(
    ("answer", "reports_only"),
    [
        (_refuse, False),
        (lambda: httpx.Response(503), False),
        (
            lambda: httpx.Response(302, headers={"location": "https://example.test/"}),
            False,
        ),
        (lambda: httpx.Response(200, text="<html>"), False),
        (_answer(0), False),
        (_answer(9), True),
        (_answer(-1), True),
        (_answer(1, "x"), True),
        (
            lambda: httpx.Response(200, content=b" " * (wis2_replay.MAX_BYTES + 1)),
            True,
        ),
        (
            lambda: httpx.Response(
                200,
                headers={"Content-Encoding": "gzip"},
                content=gzip.compress(b'{"numberMatched": 0, "features": []}'),
            ),
            True,
        ),
    ],
    ids=[
        "unreachable",
        "error",
        "redirect",
        "not-json",
        "behind",
        "incomplete",
        "unknown_count",
        "malformed",
        "too-large",
        "compressed",
    ],
)
async def test_a_network_that_cannot_be_read_is_told_once_a_day_and_never_as_not_seen(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    answer: Callable[[], httpx.Response],
    reports_only: bool,
) -> None:
    await _sent(send_client[0], db_async)
    network.answer = answer
    network.answer_reports_only = reports_only

    assert await _look(db_async, network, redis) >= 1
    assert network.pauses == [60]
    assert len(network.requests) == (4 if reports_only else 2)
    for minutes in (10, 20):
        await _look(db_async, network, redis, LATER + timedelta(minutes=minutes))

    (told,) = await _told(db_async, observer)
    assert told.title == "Could not look at WMO's network"
    assert "not known" in told.body

    # It is told again on the next day in Grenada, and nobody hears that it is over.
    next_day = OBSERVED + timedelta(hours=17)
    await _look(db_async, network, redis, next_day)
    await _look(db_async, network, redis, next_day + timedelta(minutes=10))
    network.answer = None
    await _look(db_async, network, redis, next_day + timedelta(minutes=20))
    assert [row.entity_type for row in await _told(db_async, observer)] == [
        network_seen.LOOK,
        network_seen.LOOK,
        network_seen.NOT_SEEN,
    ]


async def _store_body(observation: str, body: str) -> None:
    await send_tests.register_exec(
        "UPDATE register_observations SET body = CAST(:body AS jsonb) WHERE id = :i",
        body=body,
        i=observation,
    )


@pytest.mark.parametrize("body", ["null", "[]", "[1]", '{"workbook": []}'])
async def test_a_bad_stored_body_does_not_hide_the_next_hour(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    body: str,
) -> None:
    first, _ = await _two_hours(send_client[0], db_async)
    await _store_body(first, body)

    await _look(db_async, network, redis, LATER + timedelta(hours=1))
    missing, failure = await _told(db_async, observer)
    assert missing.title == "Not seen on WMO's network: 13 UTC"
    assert failure.entity_type == network_seen.LOOK
    assert "could not be compared" in failure.body


async def test_an_impossible_code_does_not_hide_the_next_hour(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    first, _ = await _two_hours(send_client[0], db_async)
    body = {**send_tests.FULL_ROW, "cloud_base": "10"}
    await send_tests.set_body(first, body)

    await _look(db_async, network, redis, LATER + timedelta(hours=1))
    missing, failure = await _told(db_async, observer)
    assert missing.title == "Not seen on WMO's network: 13 UTC"
    assert "could not be compared" in failure.body


async def test_a_flat_report_with_an_empty_workbook_is_compared(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    observation, content = await _sent(send_client[0], db_async)
    await send_tests.register_exec(
        "UPDATE register_observations SET body = body || CAST(:body AS jsonb)"
        " WHERE id = :i",
        body='{"workbook": null}',
        i=observation,
    )
    network.add(_bufr(content))

    assert await _look(db_async, network, redis) == 0
    assert len(network.requests) == 2
    assert await _told(db_async, observer) == []


async def test_a_failure_of_an_hour_that_was_replaced_meanwhile_is_not_told(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    client, _ = send_client
    first, _ = await _two_hours(client, db_async)
    # The public report of the first hour cannot be read, but that hour is corrected.
    network.add(None)

    async def during() -> None:
        await send_tests._correction_of(client, first)

    network.during = during
    await _look(db_async, network, redis, LATER + timedelta(hours=1))
    (told,) = await _told(db_async, observer)
    assert told.title == "Not seen on WMO's network: 13 UTC"


def test_the_job_has_time_for_two_looks_and_the_pause() -> None:
    [job] = [
        job
        for job in register.DOMAIN.jobs
        if job.function.endswith("check_network_seen")
    ]
    longest = 2 * wis2_replay.LOOK_SECONDS + network_seen.PAUSE
    assert longest == 140
    assert longest + 60 < job.cron["timeout"] < 300


async def test_each_kind_of_failure_is_told_once_per_day(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    _, second = await _two_hours(send_client[0], db_async)
    now = LATER + timedelta(hours=1)
    network.answer = _refuse
    await _look(db_async, network, redis, now)
    # The source fails in another way: for the observer that is the same thing.
    network.answer = lambda: httpx.Response(503)
    await _look(db_async, network, redis, now + timedelta(minutes=5))
    network.answer = None
    network.add(None)
    await _store_body(second, "[1]")
    for minutes in (10, 20):
        await _look(db_async, network, redis, now + timedelta(minutes=minutes))

    alerts = await _told(db_async, observer)
    assert len(alerts) == 3
    assert all(alert.entity_type == network_seen.LOOK for alert in alerts)
    assert (
        sum(alert.title == "Could not look at WMO's network" for alert in alerts) == 1
    )
    assert sum("could not be compared" in alert.body for alert in alerts) == 1
    assert sum("could not read a report" in alert.body for alert in alerts) == 1


async def test_our_own_report_that_cannot_be_encoded_has_its_own_text(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _sent(send_client[0], db_async)

    def broken(_content: str) -> bytes:
        raise bufr.ConversionError("no")

    monkeypatch.setattr(bufr, "to_bufr", broken)
    await _look(db_async, network, redis)

    (told,) = await _told(db_async, observer)
    assert told.entity_type == network_seen.LOOK
    assert "could not be made into a WMO message" in told.body
    assert "could not read WMO's public network" not in told.body


@pytest.mark.parametrize(
    "fault", ["old", "no-cache-heard", "other-topic", "other-station", "no-station"]
)
async def test_an_answer_that_is_not_what_was_asked_is_no_look(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    fault: str,
) -> None:
    _, content = await _sent(send_client[0], db_async)
    network.ignores_filters = True
    if fault == "old":
        network.pulse_age = wis2_replay.FRESH_WITHIN + timedelta(minutes=1)
    elif fault == "no-cache-heard":
        # Nodes are heard, caches are not: nothing could be seen there.
        network.pulse_topic = "origin/a/wis2/x/cache"
    elif fault == "other-topic":
        network.add(_bufr(content), topic=TOPIC.replace("cache/", "origin/", 1))
    elif fault == "other-station":
        network.add(_bufr(content), wigos_station_identifier="0-20000-0-78954")
    else:
        network.add(_bufr(content), wigos_station_identifier=None)

    await _look(db_async, network, redis)

    (told,) = await _told(db_async, observer)
    assert told.entity_type == network_seen.LOOK


async def test_the_oldest_message_that_was_asked_for_is_fresh(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    await _sent(send_client[0], db_async)
    network.pulse_age = wis2_replay.FRESH_WITHIN

    # The question has whole seconds; the clock of the job does not.
    now = LATER + timedelta(milliseconds=900)
    assert await _look(db_async, network, redis, now) >= 1
    (told,) = await _told(db_async, observer)
    assert told.entity_type == network_seen.NOT_SEEN


async def test_a_relief_observer_is_not_told_the_same_outage_again(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, content = await _sent(send_client[0], db_async)
    network.answer = lambda: httpx.Response(503)
    assert await _look(db_async, network, redis) >= 1
    assert len(await _told(db_async, observer)) == 1
    relief = await make_user(db_async)
    await db_async.commit()

    async def on_duty(*_args: object, **_kwargs: object) -> set[UUID]:
        return {relief.id}

    monkeypatch.setattr(gms, "duty_or_holders", on_duty)
    assert await _look(db_async, network, redis, LATER + timedelta(minutes=30)) == 0
    assert await _told(db_async, relief) == []

    # The hour is told to who is on duty now. Its arrival goes to the same person only.
    network.answer = None
    await _look(db_async, network, redis, LATER + timedelta(minutes=40))
    network.add(_bufr(content))
    monkeypatch.setattr(gms, "permission_holders", on_duty)
    await _look(db_async, network, redis, LATER + timedelta(minutes=50))
    assert [row.entity_type for row in await _told(db_async, relief)] == [
        network_seen.NOT_SEEN,
        network_seen.SEEN,
    ]
    assert len(await _told(db_async, observer)) == 1


@pytest.mark.parametrize("content", [None, b"BUFR broken"], ids=["absent", "broken"])
async def test_an_unreadable_report_of_the_hour_is_no_proof_that_it_is_missing(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    content: bytes | None,
) -> None:
    await _sent(send_client[0], db_async)
    network.add(content)

    await _look(db_async, network, redis)

    (told,) = await _told(db_async, observer)
    assert told.entity_type == network_seen.LOOK


async def test_only_the_cache_topic_and_the_station_are_asked_and_counted(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    _, content = await _sent(send_client[0], db_async)
    # Announced by us, but held by no Global Cache; and another station's report.
    network.add(_bufr(content), topic=TOPIC.replace("cache/", "origin/", 1))
    network.add(_bufr(content), wigos_station_identifier="0-20000-0-78954")

    await _look(db_async, network, redis)

    assert len(await _told(db_async, observer)) == 1
    asked = network.requests[-1].url
    assert str(asked).startswith(wis2_replay.ITEMS_URL)
    assert asked.params["topic"] == TOPIC
    assert asked.params["wigos_station_identifier"] == WIGOS
    # The end moves with the time of the look (12:36), so that no cache can hand over an
    # older answer: the usage policy of the source forbids the header for that. It lies
    # an hour ahead, so that a slow clock here hides no report.
    assert asked.params["datetime"] == "2026-03-30T11:00:00Z/2026-03-30T13:36:00Z"
    for request in network.requests:
        assert request.headers["Accept-Encoding"] == "identity"
        assert not {"cache-control", "pragma"} & set(request.headers)


async def test_the_check_never_changes_a_send(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    incoming: Path,
) -> None:
    observation, _ = await _sent(send_client[0], db_async)
    before = await superseded._wis2_row(db_async, observation)
    kept = (before.status, before.attempts, before.sent_at, dict(before.detail))
    files = superseded._delivered(incoming)

    await _look(db_async, network, redis)

    after = await superseded._wis2_row(db_async, observation)
    assert (after.status, after.attempts, after.sent_at, dict(after.detail)) == kept
    assert superseded._delivered(incoming) == files
    assert len(await _told(db_async, observer)) == 1


async def test_the_worker_job_saves_the_message_and_then_remembers_what_it_saw(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, content = await _sent(send_client[0], db_async)
    monkeypatch.setattr(network_seen.gms_sweeps, "utc_moment", lambda _now: LATER)
    monkeypatch.setattr(
        wis2_replay,
        "make_client",
        lambda: httpx.AsyncClient(transport=httpx.MockTransport(network)),
    )

    assert await jobs.check_network_seen({"redis": redis}) >= 1
    assert len(await _told(db_async, observer)) == 1

    network.add(_bufr(content))
    assert await jobs.check_network_seen({"redis": redis}) >= 1
    asked = len(network.requests)
    assert await jobs.check_network_seen({"redis": redis}) == 0
    # The arrival closed the message, so the mark counts: nothing is asked again.
    assert len(network.requests) == asked
