"""Stores of one station-hour run one after the other (#2597).

An observation and its correction write the same rows of the observation store. Each
test starts a store, stops it part-way, runs the other request at the same time on its
own connection, and checks that the last decision is the one that stays stored.
"""

import asyncio
from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.eregister import ingest, store
from src.eregister.schemas import SynopDecoded
from tests import test_eregister_send as send_tests
from tests.utils.lock_waits import wait_until_blocked

send_client = send_tests.send_client
Client = tuple[httpx.AsyncClient, User]

ORIGINAL_C, CORRECTED_C = 28.0, 29.0


@asynccontextmanager
async def _register() -> AsyncGenerator[AsyncSession]:
    session = ingest_sessions()
    async with session:
        yield session


def ingest_sessions() -> AsyncSession:
    session = send_tests.register_database.create_session()
    assert session is not None
    return session


async def _store_again(observation: str) -> int:
    """The store step of an acceptance, on a connection of its own."""
    async with _register() as register:
        return await ingest.record_accepted(register, UUID(observation))


async def _stored() -> dict[str, float]:
    return {
        row["element"]: row["value"]
        for row in await send_tests.register_rows(
            "SELECT element, value FROM observations.observations"
        )
    }


async def _accept(client: httpx.AsyncClient, observation: str) -> None:
    accepted = await client.post(send_tests.qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text


async def _other_is_waiting_or_done(other: Awaitable[Any]) -> None:
    """Return once ``other`` finished, or waits on a lock in the register."""
    waiting = asyncio.create_task(wait_until_blocked(session_factory=_register))
    done, _ = await asyncio.wait(
        {asyncio.ensure_future(other), waiting}, return_when=asyncio.FIRST_COMPLETED
    )
    if waiting in done:
        waiting.result()
    else:
        waiting.cancel()


def _pause_first_write_of(
    monkeypatch: pytest.MonkeyPatch, value: float
) -> tuple[asyncio.Event, asyncio.Event]:
    """Stop the store that is about to write the air temperature ``value``, once."""
    reached, proceed = asyncio.Event(), asyncio.Event()
    real: Callable[..., Awaitable[None]] = store.upsert_observation

    async def paused(register: AsyncSession, **kwargs: Any) -> None:
        ours = kwargs["element"] == "air_temperature" and kwargs["value"] == value
        if ours and not reached.is_set():
            reached.set()
            await proceed.wait()
        await real(register, **kwargs)

    monkeypatch.setattr(store, "upsert_observation", paused)
    return reached, proceed


async def test_a_slow_store_of_an_original_does_not_overwrite_its_correction(
    send_client: Client, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = send_client
    original = await send_tests.save(client)
    await _accept(client, original)
    reached, proceed = _pause_first_write_of(monkeypatch, ORIGINAL_C)
    slow = asyncio.create_task(_store_again(original))
    await asyncio.wait_for(reached.wait(), 10)

    correction = await send_tests._correction_of(client, original)
    accepting = asyncio.create_task(_accept(client, correction))
    await _other_is_waiting_or_done(accepting)
    proceed.set()
    await asyncio.wait_for(asyncio.gather(slow, accepting), 20)

    assert (await _stored())["air_temperature"] == CORRECTED_C


async def test_a_store_that_waited_reads_the_state_again(
    send_client: Client,
) -> None:
    """Accepted when it started to wait, replaced when its turn comes."""
    client, _ = send_client
    original = await send_tests.save(client)
    await _accept(client, original)
    async with _register() as correcting:
        await ingest._lock_hour(correcting, "78958", send_tests.OBSERVED)
        waiting = asyncio.create_task(_store_again(original))
        await wait_until_blocked(session_factory=_register)
        correction = await send_tests._correction_of(client, original)
        await send_tests.set_state(correction, "accepted")
        assert await ingest._store_accepted(correcting, UUID(correction)) > 0
        await correcting.commit()

    assert await asyncio.wait_for(waiting, 20) == 0
    assert (await _stored())["air_temperature"] == CORRECTED_C


@pytest.mark.parametrize("original_accepted", [True, False])
async def test_a_slow_store_of_a_correction_does_not_outlive_its_rejection(
    send_client: Client,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    original_accepted: bool,
) -> None:
    """The original's values come back; an original never accepted has none."""
    client, _ = send_client
    original = await send_tests.save(client)
    if original_accepted:
        await _accept(client, original)
    correction = await send_tests._correction_of(client, original)
    await _accept(client, correction)
    assert (await _stored())["air_temperature"] == CORRECTED_C
    reached, proceed = _pause_first_write_of(monkeypatch, CORRECTED_C)
    slow = asyncio.create_task(_store_again(correction))
    await asyncio.wait_for(reached.wait(), 10)

    await send_tests.as_staff(db_async)
    reason = {"reason": "Not needed"}
    reopened = await client.post(send_tests.qc_url(correction, "reopen"), json=reason)
    assert reopened.status_code == 200, reopened.text
    rejecting = asyncio.create_task(
        client.post(send_tests.qc_url(correction, "reject"), json=reason)
    )
    await _other_is_waiting_or_done(rejecting)
    proceed.set()
    await asyncio.wait_for(asyncio.gather(slow, rejecting), 20)

    assert rejecting.result().status_code == 200
    left = (await _stored()).get("air_temperature")
    assert left == (ORIGINAL_C if original_accepted else None)


async def test_two_stores_of_one_hour_cannot_lock_each_other_out(
    send_client: Client,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Each store wrote one row and then removes the row the other one wrote."""
    client, _ = send_client
    original = await send_tests.save(client)
    await _accept(client, original)
    assert {"air_temperature", "dew_point"} <= set(await _stored())
    correction_c = pytest.approx(CORRECTED_C + ingest.KELVIN)

    def one_element_each(decoded: SynopDecoded) -> list[tuple[str, str, float]]:
        if decoded.air_temperature_k == correction_c:
            return [("dew_point", "degC", 21.0)]
        return [("air_temperature", "degC", ORIGINAL_C)]

    monkeypatch.setattr(ingest, "station_values", one_element_each)
    wrote: list[asyncio.Event] = [asyncio.Event(), asyncio.Event()]
    accepting: asyncio.Task[None] | None = None
    accept_started = asyncio.Event()
    real_drop = ingest._drop_other_elements
    calls = 0

    async def drop_after_both_wrote(*args: Any) -> None:
        nonlocal calls
        mine, calls = calls, calls + 1
        wrote[mine].set()
        if mine == 0:
            await accept_started.wait()
            assert accepting is not None
            second = asyncio.create_task(wrote[1].wait())
            blocked = asyncio.create_task(wait_until_blocked(session_factory=_register))
            await asyncio.wait({second, blocked}, return_when=asyncio.FIRST_COMPLETED)
            second.cancel()
            blocked.cancel()
        await real_drop(*args)

    monkeypatch.setattr(ingest, "_drop_other_elements", drop_after_both_wrote)
    storing = asyncio.create_task(_store_again(original))
    await asyncio.wait_for(wrote[0].wait(), 10)
    correction = await send_tests._correction_of(client, original)
    accepting = asyncio.create_task(_accept(client, correction))
    accept_started.set()
    await asyncio.wait_for(asyncio.gather(storing, accepting), 20)

    assert "Storing accepted observation" not in caplog.text
    assert await _stored() == {"dew_point": 21.0}
