"""An hour, or a correction, that WMO's network does not show is told once (#4756).

The network is a ``httpx.MockTransport`` that answers like the Global Replay; no test
reaches a real one. The reports in it are BUFR messages made from the file the publisher
wrote, so "ours" is recognised in the same bytes that wis2box would publish.
"""

import base64
import csv
import io
from collections.abc import AsyncGenerator, Callable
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
from src.eregister import network_seen, wis2_replay
from src.eregister.encoders import bufr
from src.eregister.models import TARGET_WIS2, ERegisterSend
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


class Network:
    """A Global Replay with the messages a test puts in it."""

    def __init__(self) -> None:
        self.features: list[dict[str, Any]] = []
        self.pulse = 5000
        self.answer: Callable[[], httpx.Response] | None = None
        self.requests: list[httpx.Request] = []

    def add(self, content: bytes | None, **properties: Any) -> None:
        self.features.append(
            {
                "type": "Feature",
                "properties": {
                    "topic": TOPIC,
                    "wigos_station_identifier": WIGOS,
                    "datetime": OBSERVED.isoformat().replace("+00:00", "Z"),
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

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.answer is not None:
            return self.answer()
        if "topic" not in request.url.params:
            return httpx.Response(
                200, json={"numberMatched": self.pulse, "features": []}
            )
        return httpx.Response(
            200, json={"numberMatched": len(self.features), "features": self.features}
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

    def answer(request: httpx.Request) -> httpx.Response:
        assert not db_async.in_transaction()
        assert not register.in_transaction()
        return network(request)

    async with (
        register,
        httpx.AsyncClient(transport=httpx.MockTransport(answer)) as http,
    ):
        return await network_seen.run(
            session=db_async, register=register, redis=redis, client=http, now=now
        )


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


async def test_our_hour_with_other_values_is_not_ours(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    _, content = await _sent(send_client[0], db_async)
    network.add(_bufr(content, air_temperature="299.15"))

    await _look(db_async, network, redis)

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
    await send_tests.register_exec(
        "UPDATE register_observations SET created_at = :at WHERE id = :i",
        at=saved,
        i=correction,
    )

    assert await _look(db_async, network, redis, saved + timedelta(minutes=29)) == 0
    assert await _look(db_async, network, redis, saved + timedelta(minutes=31)) >= 1

    (told,) = await _told(db_async, observer)
    assert "The correction of station 78958" in told.body
    assert "still not approved" in told.body


# --- drafts and the sending switch ----------------------------------------------


async def test_an_hour_with_only_a_draft_is_told_after_thirty_minutes(
    send_client: Client,
    db_async: AsyncSession,
    observer: User,
    network: Network,
    redis: Redis,
) -> None:
    await send_tests.save(send_client[0])

    assert await _look(db_async, network, redis, OBSERVED + timedelta(minutes=29)) == 0
    assert await _look(db_async, network, redis, OBSERVED + timedelta(minutes=31)) >= 1
    assert await _look(db_async, network, redis, OBSERVED + timedelta(minutes=41)) == 0

    (told,) = await _told(db_async, observer)
    assert "still not approved" in told.body
    # Nothing was sent, so nothing was asked of the network.
    assert network.requests == []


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
    await send_tests.save(client)
    await _switch(client, False)
    await _switch(client, True)

    # The switch went on today, long after the hour of the draft.
    now = datetime.now(UTC) + timedelta(minutes=1)
    await send_tests.register_exec(
        "UPDATE register_observations SET observed_at = :at",
        at=now - timedelta(hours=2),
    )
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


@pytest.mark.parametrize(
    "answer",
    [
        _refuse,
        lambda: httpx.Response(503),
        lambda: httpx.Response(302, headers={"location": "https://example.test/"}),
        lambda: httpx.Response(200, text="<html>"),
        lambda: httpx.Response(200, json={"numberMatched": 0, "features": []}),
        lambda: httpx.Response(200, json={"numberMatched": 9, "features": []}),
        lambda: httpx.Response(200, json={"numberMatched": 1, "features": ["x"]}),
        lambda: httpx.Response(200, content=b" " * (wis2_replay.MAX_BYTES + 1)),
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
) -> None:
    await _sent(send_client[0], db_async)
    network.answer = answer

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
    assert asked.params["datetime"] == "2026-03-30T12:00:00Z/.."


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
