"""An hour, or a correction, that WMO's network does not show is told once (#4756).

The network is a ``httpx.MockTransport`` that answers like the Global Replay; no test
reaches a real one. The reports in it are BUFR messages made from the file the publisher
wrote, so "ours" is recognised in the same bytes that wis2box would publish.
"""

import base64
import csv
import io
import json
from collections.abc import AsyncGenerator, Awaitable, Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID

import fakeredis
import httpx
import pytest
from redis.asyncio import Redis
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope, User
from src.eregister import database as register_database
from src.eregister import jobs, network_seen, rules, sends, wis2_replay
from src.eregister.encoders import bufr, encode
from src.eregister.models import STATUS_FAILED, TARGET_WIS2, ERegisterSend
from src.feature_flags import service as flag_service
from src.feature_flags.models import FeatureFlag
from src.notifications import gms
from src.notifications.models import Notification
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
        start, end = params["datetime"].split("/")
        assert end == ".."
        if self.ignores_filters:
            return self.features
        return [
            feature
            for feature in self.features
            if datetime.fromisoformat(feature["properties"]["pubtime"])
            >= datetime.fromisoformat(start)
            and all(
                feature["properties"][name] == params[name]
                for name in ("topic", "wigos_station_identifier")
            )
        ]

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        pulse = "topic" not in request.url.params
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


async def _set_send(db_async: AsyncSession, observation: str, **values: Any) -> None:
    await db_async.execute(
        update(ERegisterSend)
        .where(
            ERegisterSend.observation_id == UUID(observation),
            ERegisterSend.target == TARGET_WIS2,
        )
        .values(**values)
        .execution_options(synchronize_session=False)
    )
    await db_async.commit()


async def _set_times(observation: str, **moments: datetime) -> None:
    """When the register saved (``created_at``) or approved (``qc_at``) a version."""
    for name, moment in moments.items():
        await send_tests.register_exec(
            {
                "created_at": "UPDATE register_observations SET created_at = :at"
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
    """An approved hour whose file wis2box has since ``SENT``: (id, the file)."""
    if observation is None:
        observation = await send_tests.save(client)
    accepted = await client.post(send_tests.qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    content = (await superseded._wis2_row(db_async, observation)).detail["content"]
    assert (await superseded._publish(db_async)).failed == 0
    naive = SENT.replace(tzinfo=None)
    await _set_send(db_async, observation, sent_at=naive, created_at=naive)
    return observation, content


async def _look(
    db_async: AsyncSession, network: Network, redis: Redis, now: datetime = LATER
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
            session=db_async, register=register, redis=redis, client=http, now=now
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
    assert told.title == "Observation 30 Mar 12:00 UTC is not on WMO's network"
    assert "30 Mar 12:00 UTC (30 Mar 08:00 in Grenada)" in told.body
    assert "second sender" not in told.body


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


async def test_an_hour_is_given_thirty_minutes_from_the_hand_over(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    observation, _ = await _sent(send_client[0], db_async)
    # Approved three hours late, at night: the hour is old, the hand-over is not.
    night = OBSERVED + timedelta(hours=3)
    await _set_send(db_async, observation, sent_at=night.replace(tzinfo=None))

    assert await _look(db_async, network, redis, night + timedelta(minutes=29)) == 0
    assert network.requests == []
    assert await _told(db_async, observer) == []
    assert await _look(db_async, network, redis, night + timedelta(minutes=31)) >= 1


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
    assert back.title == "Observation 30 Mar 12:00 UTC is now on WMO's network"


async def test_a_file_that_waits_in_the_queue_is_told(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    observation = await superseded._accepted_with_queued_file(send_client[0])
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

    assert len(await _told(db_async, observer)) == 1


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
    await _set_send(db_async, observation, sent_at=approved.replace(tzinfo=None))
    network.add(_bufr(content), published=OBSERVED - timedelta(minutes=6))

    # The time runs from the hour, which is later than the hand-over.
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
    client, _ = send_client

    async def crashed(**_kwargs: object) -> None:
        return None

    observation = await send_tests.save(client)
    with monkeypatch.context() as crash:
        crash.setattr(sends, "dispatch_after_acceptance", crashed)
        accepted = await client.post(send_tests.qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    await _set_times(observation, qc_at=SENT)

    assert await _look(db_async, network, redis, SENT + timedelta(minutes=29)) == 0
    assert await _look(db_async, network, redis) >= 1
    assert await _look(db_async, network, redis, LATER + timedelta(minutes=10)) == 0

    (told,) = await _told(db_async, observer)
    assert "never handed over for sending. Tell your GMS lead." in told.body
    assert network.requests == []


@pytest.mark.parametrize("approved_after", [True, False])
async def test_the_approval_decides_whether_sending_was_on(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    monkeypatch: pytest.MonkeyPatch,
    approved_after: bool,
) -> None:
    client, _ = send_client

    async def crashed(**_kwargs: object) -> None:
        return None

    observation = await send_tests.save(client)
    with monkeypatch.context() as crash:
        crash.setattr(sends, "dispatch_after_acceptance", crashed)
        accepted = await client.post(send_tests.qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    await _switch(client, False)
    await _switch(client, True)
    switched_on = datetime.now(UTC)
    # The hour itself is from before the switch in both cases.
    minutes = timedelta(minutes=5 if approved_after else -5)
    await _set_times(
        observation,
        observed_at=switched_on - timedelta(hours=2),
        qc_at=switched_on + minutes,
    )

    now = switched_on + timedelta(minutes=36)
    assert (await _look(db_async, network, redis, now) >= 1) is approved_after
    assert len(await _told(db_async, observer)) == int(approved_after)


async def test_an_approved_hour_whose_send_was_refused_is_not_told(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    client, _ = send_client
    await send_tests.register_exec(
        "UPDATE observations.stations SET schedule = 'automatic',"
        " source_kind = 'automatic'"
    )
    observation = await send_tests.save(client)
    accepted = await client.post(send_tests.qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    row = await superseded._wis2_row(db_async, observation)
    assert (row.status, row.refused_by_policy) == (STATUS_FAILED, True)
    # The hours are the observer's again: only the refusal keeps the check silent.
    await send_tests.register_exec(
        "UPDATE observations.stations SET schedule = 'manual', source_kind = 'manual'"
    )
    await _set_times(observation, qc_at=SENT)

    assert await _look(db_async, network, redis) == 0
    assert await _told(db_async, observer) == []


@pytest.mark.parametrize("change", ["corrected", "reopened", "switched-off"])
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
    assert "The approved correction of station 78958" in told.body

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
    await _set_times(correction, created_at=saved)

    assert await _look(db_async, network, redis, saved + timedelta(minutes=29)) == 0
    assert await _look(db_async, network, redis, saved + timedelta(minutes=31)) >= 1

    (told,) = await _told(db_async, observer)
    assert "The correction of station 78958" in told.body
    assert "still not approved" in told.body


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
    await _set_times(correction, created_at=LATER)
    told_at = LATER + timedelta(minutes=31)
    assert await _look(db_async, network, redis, told_at) >= 1

    await send_tests.as_staff(db_async)
    rejected = await client.post(
        send_tests.qc_url(correction, "reject"), json={"reason": "Not needed"}
    )
    assert rejected.status_code == 200, rejected.text
    for minutes in (10, 20):
        await _look(db_async, network, redis, told_at + timedelta(minutes=minutes))

    assert [row.entity_type for row in await _told(db_async, observer)] == [
        network_seen.NOT_SEEN,
        network_seen.SEEN,
    ]


async def test_a_correction_of_an_hour_too_old_to_send_is_not_told(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    client, _ = send_client
    correction = await send_tests._correction_of(client, await send_tests.save(client))
    now = OBSERVED + timedelta(days=32)
    await _set_times(correction, created_at=now - timedelta(hours=1))

    assert await _look(db_async, network, redis, now) == 0
    assert await _told(db_async, observer) == []
    # The same correction a day and a half earlier could still be sent.
    now -= timedelta(hours=36)
    await _set_times(correction, created_at=now - timedelta(hours=1))
    assert await _look(db_async, network, redis, now) >= 1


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
    await _set_times(draft, created_at=saved)

    assert await _look(db_async, network, redis, saved + timedelta(minutes=29)) == 0
    assert await _look(db_async, network, redis, saved + timedelta(minutes=31)) >= 1
    assert await _look(db_async, network, redis, saved + timedelta(minutes=41)) == 0

    (told,) = await _told(db_async, observer)
    assert "still not approved" in told.body
    # Nothing was sent, so nothing was asked of the network.
    assert network.requests == []


async def test_the_time_of_a_reopened_report_runs_from_its_reopening(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    observation = await send_tests.save(send_client[0])
    await send_tests.set_state(observation, "qc_pending")
    reopened = OBSERVED + timedelta(hours=3)
    await _set_times(
        observation, created_at=OBSERVED + timedelta(minutes=10), qc_at=reopened
    )

    assert await _look(db_async, network, redis, reopened + timedelta(minutes=29)) == 0
    assert await _look(db_async, network, redis, reopened + timedelta(minutes=31)) >= 1
    (told,) = await _told(db_async, observer)
    assert "still not approved" in told.body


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


async def test_a_draft_from_before_sending_went_on_is_not_told(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    client, _ = send_client
    draft = await send_tests.save(client)
    await _switch(client, False)
    await _switch(client, True)

    # The switch went on today, long after the hour of the draft.
    now = datetime.now(UTC) + timedelta(minutes=1)
    before = now - timedelta(hours=2)
    await _set_times(draft, observed_at=before, created_at=before)
    assert await _look(db_async, network, redis, now) == 0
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
        (_answer(1, "x"), True),
        (
            lambda: httpx.Response(200, content=b" " * (wis2_replay.MAX_BYTES + 1)),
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
        "malformed",
        "too-large",
    ],
)
async def test_a_network_that_cannot_be_read_is_told_once_and_never_as_missing(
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

    # One failed look is not news.
    assert await _look(db_async, network, redis) == 0
    for minutes in (10, 20, 30, 40):
        await _look(db_async, network, redis, LATER + timedelta(minutes=minutes))

    (told,) = await _told(db_async, observer)
    assert told.title == "Could not look at WMO's network"
    assert "not known" in told.body

    # The network answers again: the hour is judged as usual.
    network.answer = None
    await _look(db_async, network, redis, LATER + timedelta(minutes=50))
    assert [row.entity_type for row in await _told(db_async, observer)] == [
        network_seen.LOOK,
        network_seen.NOT_SEEN,
    ]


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

    assert await _look(db_async, network, redis) == 0
    await _look(db_async, network, redis, LATER + timedelta(minutes=20))

    (told,) = await _told(db_async, observer)
    assert told.entity_type == network_seen.LOOK


async def test_a_relief_observer_is_not_told_the_same_outage_again(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _sent(send_client[0], db_async)
    network.answer = lambda: httpx.Response(503)
    assert await _look(db_async, network, redis) == 0
    assert await _look(db_async, network, redis, LATER + timedelta(minutes=20)) >= 1
    assert len(await _told(db_async, observer)) == 1
    relief = await make_user(db_async)
    await db_async.commit()

    async def on_duty(*_args: object, **_kwargs: object) -> set[UUID]:
        return {relief.id}

    monkeypatch.setattr(gms, "duty_or_holders", on_duty)
    assert await _look(db_async, network, redis, LATER + timedelta(minutes=30)) == 0
    assert await _told(db_async, relief) == []

    # The network answers, and later fails again: that is another outage.
    network.answer = None
    await _look(db_async, network, redis, LATER + timedelta(minutes=40))
    network.answer = lambda: httpx.Response(503)
    await _look(db_async, network, redis, LATER + timedelta(minutes=50))
    await _look(db_async, network, redis, LATER + timedelta(minutes=70))
    looks = [
        row
        for row in await _told(db_async, relief)
        if row.entity_type == network_seen.LOOK
    ]
    assert len(looks) == 1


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

    assert await _look(db_async, network, redis) == 0
    await _look(db_async, network, redis, LATER + timedelta(minutes=20))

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
    assert asked.params["datetime"] == "2026-03-30T11:00:00Z/.."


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
