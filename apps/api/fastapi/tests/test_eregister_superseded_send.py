"""A replaced reading is never sent to WIS2.

A correction commits in the register database before its queued file is held in the
application database. If the process dies in between, the publisher itself must see
from the register that the observation is superseded, and fail closed when it
cannot read it.
"""

import csv
import io
from datetime import timedelta
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.eregister import publisher, sends
from src.eregister.models import TARGET_WIS2, ERegisterSend
from src.utils.datetime import utc_now
from tests import test_eregister_send as send_tests

send_client = send_tests.send_client
incoming = send_tests.incoming
recipients = send_tests.recipients

pytestmark = pytest.mark.usefixtures("recipients")


async def _wis2_row(db_async: AsyncSession, observation: str) -> ERegisterSend:
    row = (
        await db_async.scalars(
            select(ERegisterSend).where(
                ERegisterSend.observation_id == UUID(observation),
                ERegisterSend.target == TARGET_WIS2,
            )
        )
    ).one()
    await db_async.refresh(row)
    return row


async def _accepted_with_queued_file(client: httpx.AsyncClient) -> str:
    observation = await send_tests.save(client)
    accepted = await client.post(send_tests.qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    return observation


async def _correct_and_crash_before_the_hold(
    client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[str, str]:
    """(original, correction): the register says superseded, the file is still queued."""
    original = await _accepted_with_queued_file(client)

    async def never_ran(*_args: object, **_kwargs: object) -> None:
        return None

    with monkeypatch.context() as crash:
        crash.setattr(sends, "hold_after_correction", never_ran)
        correction = await send_tests._correction_of(client, original)
    state = await send_tests._state_and_notes(original)
    assert state["state"] == "superseded"
    row = await _wis2_row(db_async, original)
    assert (row.status, row.next_retry_at) == ("queued", None)
    return original, correction


async def _publish(db_async: AsyncSession) -> publisher.PublicationRun:
    return await publisher.run_due_publications(
        session=db_async, config=sends.wis2box_settings
    )


def _delivered(incoming: Path) -> list[str]:
    return [path.read_bytes().decode() for path in send_tests.found(incoming, "*.csv")]


def _air_temperature(content: str) -> str:
    return next(csv.DictReader(io.StringIO(content)))["air_temperature"]


async def test_a_superseded_reading_is_held_not_delivered(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    incoming: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    original, _ = await _correct_and_crash_before_the_hold(
        client, db_async, monkeypatch
    )
    content = (await _wis2_row(db_async, original)).detail["content"]

    run = await _publish(db_async)

    assert _delivered(incoming) == []
    assert run.failed == 0
    row = await _wis2_row(db_async, original)
    assert row.status == "queued"
    assert row.next_retry_at == sends.HELD_UNTIL
    assert row.last_error == sends.HELD_NOTE
    assert row.detail["held_for_correction"] is True
    assert row.detail["content"] == content
    assert (await _publish(db_async)).handled == 0
    assert _delivered(incoming) == []


async def test_rejecting_the_correction_releases_the_held_file(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    incoming: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    original, correction = await _correct_and_crash_before_the_hold(
        client, db_async, monkeypatch
    )
    content = (await _wis2_row(db_async, original)).detail["content"]
    await _publish(db_async)
    assert _delivered(incoming) == []

    await send_tests.as_staff(db_async)
    rejected = await client.post(
        send_tests.qc_url(correction, "reject"), json={"reason": "Not needed"}
    )
    assert rejected.status_code == 200, rejected.text
    await _publish(db_async)

    assert _delivered(incoming) == [content]
    assert (await _wis2_row(db_async, original)).status == "sent"


async def test_accepting_the_correction_sends_only_the_corrected_file(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    incoming: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    original, correction = await _correct_and_crash_before_the_hold(
        client, db_async, monkeypatch
    )
    await _publish(db_async)
    assert _delivered(incoming) == []

    accepted = await client.post(send_tests.qc_url(correction, "accept"))
    assert accepted.status_code == 200, accepted.text
    content = (await _wis2_row(db_async, correction)).detail["content"]
    await _publish(db_async)

    assert _delivered(incoming) == [content]
    assert _air_temperature(content) == "302.15"
    old = await _wis2_row(db_async, original)
    assert (old.status, old.next_retry_at) == ("failed", None)
    assert "content" not in old.detail


async def _assert_deferred(
    db_async: AsyncSession, observation: str, incoming: Path
) -> ERegisterSend:
    """One publisher run that cannot read the state: nothing sent, retry in a minute."""
    before = utc_now()
    run = await _publish(db_async)
    after = utc_now()
    assert _delivered(incoming) == []
    assert run.failed == 1
    row = await _wis2_row(db_async, observation)
    assert row.status == "queued"
    assert row.next_retry_at is not None
    minute = timedelta(minutes=1)
    assert before + minute <= row.next_retry_at <= after + minute
    assert "content" in row.detail
    assert "held_for_correction" not in row.detail
    return row


async def test_an_unreadable_register_state_defers_the_file(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    incoming: Path,
) -> None:
    client, _ = send_client
    observation = await _accepted_with_queued_file(client)
    content = (await _wis2_row(db_async, observation)).detail["content"]
    await send_tests.register_exec(
        "ALTER TABLE register_observations RENAME TO register_observations_away"
    )
    # Only the observation's state is unreadable: the station switch still reads.
    assert await send_tests.register_rows(
        "SELECT sends_enabled FROM observations.stations WHERE station_id = '78958'"
    ) == [{"sends_enabled": True}]

    row = await _assert_deferred(db_async, observation, incoming)

    await send_tests.register_exec(
        "ALTER TABLE register_observations_away RENAME TO register_observations"
    )
    row.next_retry_at = utc_now() - timedelta(seconds=1)
    await db_async.commit()
    await _publish(db_async)
    assert _delivered(incoming) == [content]


async def test_an_observation_the_register_does_not_know_is_not_sent(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    incoming: Path,
) -> None:
    client, _ = send_client
    observation = await _accepted_with_queued_file(client)
    unknown = uuid4()
    row = await _wis2_row(db_async, observation)
    row.observation_id = unknown
    await db_async.commit()

    await _assert_deferred(db_async, str(unknown), incoming)


async def test_an_accepted_observations_file_is_still_delivered(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    incoming: Path,
) -> None:
    client, _ = send_client
    observation = await _accepted_with_queued_file(client)
    content = (await _wis2_row(db_async, observation)).detail["content"]

    run = await _publish(db_async)

    assert run.failed == 0
    assert _delivered(incoming) == [content]
    assert (await _wis2_row(db_async, observation)).status == "sent"
