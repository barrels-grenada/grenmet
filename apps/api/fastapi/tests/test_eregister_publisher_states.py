"""The WIS2 publisher sends an accepted observation, and nothing else (#2597).

Covers every register state, an observation the register does not have, a held file
whose release was lost in a crash, and a correction made while a file is being sent.
The tests of the last group run the request and the publisher at the same time, each
on its own database connection.
"""

import asyncio
import threading
from collections.abc import Awaitable, Callable
from datetime import timedelta
from pathlib import Path
from typing import Any, get_args
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.database import async_session_factory
from src.eregister import gate, missing_hours, publisher, sends, transitions
from src.eregister.exceptions import SendRefusedByPolicyError
from src.eregister.models import (
    STATUS_FAILED,
    STATUS_QUEUED,
    STATUS_SENT,
    TARGET_WIS2,
    ERegisterSend,
)
from src.utils.datetime import utc_now
from tests import test_eregister_send as send_tests
from tests import test_eregister_superseded_send as superseded
from tests.utils.lock_waits import wait_until, wait_until_blocked

send_client = send_tests.send_client
incoming = send_tests.incoming
recipients = send_tests.recipients

pytestmark = pytest.mark.usefixtures("recipients")

STATES = get_args(transitions.RegisterState)
NOT_ACCEPTED = [
    state
    for state in STATES
    if state not in (transitions.ACCEPTED, transitions.SUPERSEDED)
]
Client = tuple[httpx.AsyncClient, User]


async def _make_due(db_async: AsyncSession) -> None:
    await db_async.execute(
        update(ERegisterSend)
        .where(
            ERegisterSend.status == STATUS_QUEUED,
            ERegisterSend.next_retry_at.is_not(None),
        )
        .values(next_retry_at=utc_now() - timedelta(days=1))
        .execution_options(synchronize_session=False)
    )
    await db_async.commit()


async def _run_until_given_up(
    db_async: AsyncSession, observation: str, monkeypatch: pytest.MonkeyPatch
) -> tuple[ERegisterSend, list[float]]:
    """Run the publisher until the row leaves the queue; the waits, in seconds.

    The publisher's clock stands still, so a slow machine cannot change a wait.
    """
    now = utc_now()
    monkeypatch.setattr(publisher, "utc_now", lambda: now)
    waits: list[float] = []
    for _ in range(sends.wis2box_settings.WIS2BOX_MAX_ATTEMPTS + 1):
        run = await superseded._publish(db_async)
        assert (run.handled, run.failed) == (1, 1)
        row = await superseded._wis2_row(db_async, observation)
        if row.next_retry_at is None:
            return row, waits
        waits.append((row.next_retry_at - now).total_seconds())
        await _make_due(db_async)
    raise AssertionError(f"still queued after {len(waits)} tries")


# --- every register state -------------------------------------------------------


@pytest.mark.parametrize("state", STATES)
async def test_only_an_accepted_observation_is_delivered(
    send_client: Client, db_async: AsyncSession, incoming: Path, state: str
) -> None:
    client, _ = send_client
    observation = await superseded._accepted_with_queued_file(client)
    await send_tests.set_state(observation, state)

    await superseded._publish(db_async)

    row = await superseded._wis2_row(db_async, observation)
    if state == transitions.ACCEPTED:
        assert len(superseded._delivered(incoming)) == 1
        assert row.status == STATUS_SENT
        return
    assert superseded._delivered(incoming) == []
    assert row.status == STATUS_QUEUED
    assert "content" in row.detail
    held = state == transitions.SUPERSEDED
    assert (row.next_retry_at == sends.HELD_UNTIL) is held


@pytest.mark.parametrize("state", NOT_ACCEPTED)
async def test_an_observation_that_is_not_accepted_backs_off_and_then_fails(
    send_client: Client,
    db_async: AsyncSession,
    incoming: Path,
    monkeypatch: pytest.MonkeyPatch,
    state: str,
) -> None:
    client, _ = send_client
    observation = await superseded._accepted_with_queued_file(client)
    await send_tests.set_state(observation, state)

    row, waits = await _run_until_given_up(db_async, observation, monkeypatch)

    assert waits == [60, 120, 240, 480]
    assert (row.status, row.attempts) == (STATUS_FAILED, 5)
    assert state in (row.last_error or "")
    # Not refused by design: the failed-send sweep tells the duty staff.
    assert row.refused_by_policy is False
    assert superseded._delivered(incoming) == []


async def test_a_file_goes_out_once_its_observation_is_accepted_again(
    send_client: Client, db_async: AsyncSession, incoming: Path
) -> None:
    client, _ = send_client
    observation = await superseded._accepted_with_queued_file(client)
    await send_tests.set_state(observation, "qc_pending")
    await superseded._publish(db_async)
    assert superseded._delivered(incoming) == []

    await send_tests.set_state(observation, "accepted")
    await _make_due(db_async)
    await superseded._publish(db_async)

    assert len(superseded._delivered(incoming)) == 1
    row = await superseded._wis2_row(db_async, observation)
    assert (row.status, row.last_error) == (STATUS_SENT, None)


@pytest.mark.usefixtures("incoming")
async def test_an_observation_reopened_while_it_waits_for_the_hour_is_not_queued(
    send_client: Client, db_async: AsyncSession
) -> None:
    """The state is read again under the hour's lock, and only accepted passes."""
    client, user = send_client
    observation = UUID(await send_tests.save(client, accepted=True))
    db_async.add(user)
    register = publisher.register_database.create_session()
    assert register is not None
    async with register:
        item = await sends.load_sendable(register, observation, require_accepted=True)
        await register.rollback()
        await send_tests.set_state(str(observation), "qc_pending")
        with pytest.raises(SendRefusedByPolicyError):
            await sends.queue_wis2(
                session=db_async,
                register=register,
                item=item,
                observation_id=observation,
                user=user,
                resend=False,
            )
    await db_async.rollback()
    assert (await db_async.scalars(select(ERegisterSend))).all() == []


@pytest.mark.usefixtures("incoming")
async def test_values_edited_while_a_send_waits_for_the_hour_are_not_sent_as_they_were(
    send_client: Client, db_async: AsyncSession
) -> None:
    """Reopened, edited and accepted again while the first request waited."""
    client, user = send_client
    observation = UUID(await send_tests.save(client, accepted=True))
    db_async.add(user)
    register = publisher.register_database.create_session()
    assert register is not None
    async with register:
        item = await sends.load_sendable(register, observation, require_accepted=True)
        await register.rollback()
        await send_tests.set_body(
            str(observation), {**item.row["body"], "air_temp": "0290"}
        )
        with pytest.raises(SendRefusedByPolicyError, match="changed"):
            await sends.queue_wis2(
                session=db_async,
                register=register,
                item=item,
                observation_id=observation,
                user=user,
                resend=False,
            )
    await db_async.rollback()
    assert (await db_async.scalars(select(ERegisterSend))).all() == []


async def test_a_reopen_sees_the_file_that_is_being_queued(
    send_client: Client,
    db_async: AsyncSession,
    incoming: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Otherwise the observation leaves accepted with its file still in the queue."""
    client, _ = send_client
    observation = await send_tests.save(client)
    await send_tests.as_staff(db_async)
    queueing, proceed = asyncio.Event(), asyncio.Event()
    real_claim = gate.claim_manual_hour

    async def paused_claim(*args: Any, **kwargs: Any) -> Any:
        queueing.set()
        await proceed.wait()
        return await real_claim(*args, **kwargs)

    monkeypatch.setattr(gate, "claim_manual_hour", paused_claim)
    accepting = asyncio.create_task(
        client.post(send_tests.qc_url(observation, "accept"))
    )
    await asyncio.wait_for(queueing.wait(), 10)
    reopening = asyncio.create_task(
        client.post(
            send_tests.qc_url(observation, "reopen"), json={"reason": "Check the wind"}
        )
    )
    blocked = asyncio.create_task(wait_until_blocked())
    await asyncio.wait({reopening, blocked}, return_when=asyncio.FIRST_COMPLETED)
    blocked.cancel()
    proceed.set()
    accepted = await asyncio.wait_for(accepting, 20)
    reopened = await asyncio.wait_for(reopening, 20)

    assert (accepted.status_code, reopened.status_code) == (200, 409)
    assert (await send_tests._state_and_notes(observation))["state"] == "accepted"
    await superseded._publish(db_async)
    assert len(superseded._delivered(incoming)) == 1


# --- an observation the register does not have ----------------------------------


async def _forget_the_observation(db_async: AsyncSession, observation: str) -> str:
    """Point the queued file at an observation the register does not have."""
    unknown = uuid4()
    row = await superseded._wis2_row(db_async, observation)
    row.observation_id = unknown
    await db_async.commit()
    return str(unknown)


async def test_a_file_without_its_observation_backs_off_and_then_fails(
    send_client: Client,
    db_async: AsyncSession,
    incoming: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    observation = await superseded._accepted_with_queued_file(client)
    unknown = await _forget_the_observation(db_async, observation)

    row, waits = await _run_until_given_up(db_async, unknown, monkeypatch)

    assert waits == [60, 120, 240, 480]
    assert (row.status, row.attempts) == (STATUS_FAILED, 5)
    assert row.last_error == publisher.OBSERVATION_MISSING
    assert row.refused_by_policy is False
    assert superseded._delivered(incoming) == []


async def test_files_that_keep_failing_do_not_hold_back_a_newer_one(
    send_client: Client, db_async: AsyncSession, incoming: Path
) -> None:
    client, _ = send_client
    observation = await superseded._accepted_with_queued_file(client)
    good = await superseded._wis2_row(db_async, observation)
    batch = 20
    db_async.add_all(
        ERegisterSend(
            observation_id=uuid4(),
            station_id=good.station_id,
            observed_at=good.observed_at - timedelta(hours=number + 1),
            target=TARGET_WIS2,
            status=STATUS_QUEUED,
            detail={"key": f"missing-{number}.csv", "content": "x"},
            created_at=good.created_at - timedelta(hours=number + 1),
        )
        for number in range(batch)
    )
    await db_async.commit()

    # The first run is filled by the older rows; they are all due again at the next.
    assert (await superseded._publish(db_async)).handled == batch
    await _make_due(db_async)
    await superseded._publish(db_async)

    assert len(superseded._delivered(incoming)) == 1
    await db_async.refresh(good)
    assert good.status == STATUS_SENT


async def test_an_unreadable_register_never_uses_up_the_tries(
    send_client: Client,
    db_async: AsyncSession,
    incoming: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    observation = await superseded._accepted_with_queued_file(client)
    with monkeypatch.context() as outage:
        outage.setattr(publisher.register_database, "create_session", lambda: None)
        for _ in range(sends.wis2box_settings.WIS2BOX_MAX_ATTEMPTS + 2):
            assert (await superseded._publish(db_async)).failed == 1
            await _make_due(db_async)
    row = await superseded._wis2_row(db_async, observation)
    assert (row.status, row.attempts) == (STATUS_QUEUED, 0)

    await superseded._publish(db_async)
    assert len(superseded._delivered(incoming)) == 1


# --- a release lost in a crash --------------------------------------------------


async def _held_with_a_correction(
    client: httpx.AsyncClient, db_async: AsyncSession
) -> tuple[str, str]:
    original = await superseded._accepted_with_queued_file(client)
    correction = await send_tests._correction_of(client, original)
    row = await superseded._wis2_row(db_async, original)
    assert row.next_retry_at == sends.HELD_UNTIL
    return original, correction


async def _reject_and_crash_before_the_release(
    client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> str:
    """The register says accepted again, and the file is still held."""
    original, correction = await _held_with_a_correction(client, db_async)

    async def never_ran(*_args: object, **_kwargs: object) -> None:
        return None

    await send_tests.as_staff(db_async)
    with monkeypatch.context() as crash:
        crash.setattr(sends, "release_held_wis2", never_ran)
        rejected = await client.post(
            send_tests.qc_url(correction, "reject"), json={"reason": "Not needed"}
        )
    assert rejected.status_code == 200, rejected.text
    assert (await send_tests._state_and_notes(original))["state"] == "accepted"
    row = await superseded._wis2_row(db_async, original)
    assert row.next_retry_at == sends.HELD_UNTIL
    return original


async def test_a_release_lost_in_a_crash_is_made_up_by_the_next_run(
    send_client: Client,
    db_async: AsyncSession,
    incoming: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    original = await _reject_and_crash_before_the_release(client, db_async, monkeypatch)
    content = (await superseded._wis2_row(db_async, original)).detail["content"]

    await superseded._publish(db_async)

    assert superseded._delivered(incoming) == [content]
    row = await superseded._wis2_row(db_async, original)
    assert row.status == STATUS_SENT
    assert "held_for_correction" not in row.detail


async def test_a_file_stays_held_while_its_correction_is_pending(
    send_client: Client, db_async: AsyncSession, incoming: Path
) -> None:
    client, _ = send_client
    original, _ = await _held_with_a_correction(client, db_async)

    assert (await superseded._publish(db_async)).handled == 0

    assert superseded._delivered(incoming) == []
    row = await superseded._wis2_row(db_async, original)
    assert row.next_retry_at == sends.HELD_UNTIL


async def test_a_lost_release_past_the_window_is_not_sent(
    send_client: Client,
    db_async: AsyncSession,
    incoming: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An hour older than 31 days is never published by itself (#4291)."""
    client, _ = send_client
    original = await _reject_and_crash_before_the_release(client, db_async, monkeypatch)
    later = send_tests.OBSERVED + timedelta(days=missing_hours.MAX_DAYS, hours=1)
    monkeypatch.setattr(missing_hours, "_now", lambda: later)

    assert (await superseded._publish(db_async)).handled == 0

    assert superseded._delivered(incoming) == []
    row = await superseded._wis2_row(db_async, original)
    assert row.next_retry_at == sends.HELD_UNTIL


async def test_a_lost_release_leaves_a_busy_hour_for_the_next_run(
    send_client: Client,
    db_async: AsyncSession,
    incoming: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    original = await _reject_and_crash_before_the_release(client, db_async, monkeypatch)
    row = await superseded._wis2_row(db_async, original)
    sink = publisher.default_sink(sends.wis2box_settings)
    assert sink is not None
    async with async_session_factory() as other:
        await sends.lock_wis2_hour(other, row.station_id, send_tests.OBSERVED)
        run = await asyncio.wait_for(_publish_on_its_own_connection(sink), 20)
        assert run.handled == 0
        assert superseded._delivered(incoming) == []

    await superseded._publish(db_async)
    assert len(superseded._delivered(incoming)) == 1


async def test_an_unreadable_register_during_the_make_up_step_sends_nothing(
    send_client: Client,
    db_async: AsyncSession,
    incoming: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    original = await _reject_and_crash_before_the_release(client, db_async, monkeypatch)
    away = "ALTER TABLE register_observations RENAME TO register_observations_away"
    await send_tests.register_exec(away)

    assert (await superseded._publish(db_async)).handled == 0

    row = await superseded._wis2_row(db_async, original)
    assert row.next_retry_at == sends.HELD_UNTIL
    assert superseded._delivered(incoming) == []


# --- a correction made while the file is being sent -----------------------------


class SlowSink:
    """A wis2box that takes a file and does not finish until told to."""

    def __init__(self) -> None:
        self.started = threading.Event()
        self.finish = threading.Event()
        self.delivered: list[str] = []

    def __call__(self, _key: str, content: str) -> None:
        self.started.set()
        assert self.finish.wait(20), "the test never let the transfer finish"
        self.delivered.append(content)


async def _publish_on_its_own_connection(
    sink: publisher.Sink,
) -> publisher.PublicationRun:
    async with async_session_factory() as session:
        return await publisher.run_due_publications(
            session=session, sink=sink, config=sends.wis2box_settings
        )


def _pause_after_the_state_check(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[asyncio.Event, asyncio.Event]:
    """Stop the publisher between reading the state and starting the transfer."""
    checked, proceed = asyncio.Event(), asyncio.Event()
    real: Callable[..., Awaitable[Any]] = publisher._observation_state

    async def paused(*args: Any) -> Any:
        state = await real(*args)
        checked.set()
        await proceed.wait()
        return state

    monkeypatch.setattr(publisher, "_observation_state", paused)
    return checked, proceed


@pytest.mark.usefixtures("incoming")
@pytest.mark.parametrize("moment", ["after_the_state_check", "during_the_transfer"])
async def test_a_correction_waits_for_the_file_that_is_being_sent(
    send_client: Client,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    moment: str,
) -> None:
    """The reading is still the current one until its file has gone out."""
    client, _ = send_client
    original = await superseded._accepted_with_queued_file(client)
    content = (await superseded._wis2_row(db_async, original)).detail["content"]
    sink = SlowSink()
    checked, proceed = _pause_after_the_state_check(monkeypatch)
    publishing = asyncio.create_task(_publish_on_its_own_connection(sink))
    await asyncio.wait_for(checked.wait(), 10)
    if moment == "during_the_transfer":
        proceed.set()
        await wait_until(sink.started.is_set)

    correcting = asyncio.create_task(send_tests._correction_of(client, original))
    await wait_until_blocked()
    waiting_state = (await send_tests._state_and_notes(original))["state"]
    proceed.set()
    sink.finish.set()
    run = await asyncio.wait_for(publishing, 20)
    correction = await asyncio.wait_for(correcting, 20)

    assert waiting_state == "accepted"
    assert (run.handled, run.failed) == (1, 0)
    assert sink.delivered == [content]
    assert (await superseded._wis2_row(db_async, original)).status == STATUS_SENT
    assert (await send_tests._state_and_notes(original))["state"] == "superseded"
    # The corrected file follows and is the last one wis2box gets.
    accepted = await client.post(send_tests.qc_url(correction, "accept"))
    assert accepted.status_code == 200, accepted.text
    await _publish_on_its_own_connection(sink)
    assert [superseded._air_temperature(text) for text in sink.delivered] == [
        "301.15",
        "302.15",
    ]


@pytest.mark.usefixtures("incoming")
async def test_a_busy_hour_does_not_hold_up_the_other_hours(
    send_client: Client, db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = send_client
    corrected = await superseded._accepted_with_queued_file(client)
    later = (send_tests.OBSERVED + timedelta(hours=1)).isoformat()
    other = await send_tests.save(
        client, {**send_tests.FULL_ROW, "time_utc": "13"}, observed_at=later
    )
    accepted = await client.post(send_tests.qc_url(other, "accept"))
    assert accepted.status_code == 200, accepted.text

    # The correction has committed and is about to hold the old file.
    committed, proceed = asyncio.Event(), asyncio.Event()
    real_hold = sends.hold_after_correction

    async def paused_hold(*args: Any, **kwargs: Any) -> None:
        committed.set()
        await proceed.wait()
        await real_hold(*args, **kwargs)

    monkeypatch.setattr(sends, "hold_after_correction", paused_hold)
    correcting = asyncio.create_task(send_tests._correction_of(client, corrected))
    await asyncio.wait_for(committed.wait(), 10)
    delivered: list[str] = []
    run = await asyncio.wait_for(
        _publish_on_its_own_connection(lambda key, _content: delivered.append(key)), 10
    )
    proceed.set()
    await asyncio.wait_for(correcting, 20)

    assert run.handled == 1
    assert [key.rsplit("_", 1)[-1] for key in delivered] == ["20260330T1300.csv"]
    assert (await superseded._wis2_row(db_async, other)).status == STATUS_SENT
    held = await superseded._wis2_row(db_async, corrected)
    assert (held.status, held.next_retry_at) == (STATUS_QUEUED, sends.HELD_UNTIL)


async def test_a_run_past_its_time_starts_no_other_file(
    send_client: Client,
    db_async: AsyncSession,
    incoming: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The worker would stop a long run mid-transfer, which frees the hour's lock."""
    client, _ = send_client
    await superseded._accepted_with_queued_file(client)
    later = (send_tests.OBSERVED + timedelta(hours=1)).isoformat()
    other = await send_tests.save(
        client, {**send_tests.FULL_ROW, "time_utc": "13"}, observed_at=later
    )
    accepted = await client.post(send_tests.qc_url(other, "accept"))
    assert accepted.status_code == 200, accepted.text
    monkeypatch.setattr(publisher, "RUN_SECONDS", 0)

    assert (await superseded._publish(db_async)).handled == 1
    assert len(superseded._delivered(incoming)) == 1
    assert (await superseded._publish(db_async)).handled == 1
    assert len(superseded._delivered(incoming)) == 2


@pytest.mark.usefixtures("incoming")
async def test_two_publishers_at_once_send_a_file_once(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    observation = await superseded._accepted_with_queued_file(client)
    sink = SlowSink()
    first = asyncio.create_task(_publish_on_its_own_connection(sink))
    await wait_until(sink.started.is_set)
    second = await asyncio.wait_for(_publish_on_its_own_connection(sink), 10)
    sink.finish.set()

    assert second.handled == 0
    assert (await asyncio.wait_for(first, 20)).handled == 1
    assert len(sink.delivered) == 1
    assert (await superseded._wis2_row(db_async, observation)).status == STATUS_SENT
