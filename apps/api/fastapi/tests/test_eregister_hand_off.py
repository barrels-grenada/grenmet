"""An accepted hour whose sends were never queued is told to duty staff, and an
unexpected error at the hand-off is recorded instead of losing both sends.

Acceptance commits in the register and the sends are queued in the application
database afterwards, so a stop between the two leaves no send row.
"""

from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.database import async_session_factory
from src.eregister import gms_sweeps, sends
from src.eregister.models import ERegisterSend
from src.notifications import gms
from src.notifications.models import Notification
from src.utils.datetime import utc_now
from tests import test_eregister_send as send_tests
from tests.test_eregister_late_email import duty

send_client = send_tests.send_client
incoming = send_tests.incoming
recipients = send_tests.recipients

__all__ = ["duty"]

LATER = timedelta(minutes=11)
SENDING = "/api/v1/eregister/stations/78958/sending"


async def _stopped(**_: Any) -> None:
    """The process ended after the acceptance was saved."""


async def _accept(client: httpx.AsyncClient) -> str:
    observation = await send_tests.save(client)
    accepted = await client.post(send_tests.qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    return observation


async def _sweep(after: timedelta = LATER) -> None:
    async with async_session_factory() as session:
        await gms_sweeps.run(session, now=utc_now() + after)


async def _told(db: AsyncSession, user: User) -> list[str]:
    rows = await db.scalars(
        select(Notification).where(
            Notification.recipient_user_id == user.id,
            Notification.event_key == gms.SEND_FAILED,
        )
    )
    return [f"{row.title} | {row.body}" for row in rows]


async def _states(db: AsyncSession) -> set[tuple[str, str]]:
    return {
        (log.target, log.status)
        for log in (await db.scalars(select(ERegisterSend))).all()
    }


@pytest.mark.usefixtures("incoming", "recipients")
async def test_duty_hears_once_of_an_accepted_hour_that_was_never_queued(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    duty: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    monkeypatch.setattr(sends, "dispatch_after_acceptance", _stopped)
    await _accept(client)
    await _sweep(timedelta(minutes=5))
    assert await _told(db_async, duty) == []

    await _sweep()
    await _sweep()
    notices = await _told(db_async, duty)
    assert len(notices) == 1, notices
    assert "WIS2 publication and observation email" in notices[0]
    assert "78958" in notices[0]
    # It tells a person; it sends nothing itself.
    assert await _states(db_async) == set()


@pytest.mark.usefixtures("incoming", "recipients")
async def test_the_notice_names_only_the_send_that_is_missing(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    duty: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    monkeypatch.setattr(sends, "dispatch_after_acceptance", _stopped)
    observation = await _accept(client)
    emailed = await client.post(f"/api/v1/eregister/observations/{observation}/email")
    assert emailed.status_code == 202, emailed.text
    await _sweep()
    notices = await _told(db_async, duty)
    assert len(notices) == 1, notices
    assert "WIS2 publication" in notices[0]
    assert "observation email" not in notices[0]


@pytest.mark.usefixtures("incoming", "recipients")
async def test_an_hour_that_was_queued_is_not_reported(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession, duty: User
) -> None:
    client, _ = send_client
    await _accept(client)
    await _sweep()
    assert await _told(db_async, duty) == []


@pytest.mark.parametrize("switched_on_again", [False, True])
@pytest.mark.usefixtures("incoming", "recipients")
async def test_an_hour_accepted_while_sending_was_off_is_not_reported(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    duty: User,
    switched_on_again: bool,
) -> None:
    client, _ = send_client
    await client.put(SENDING, json={"enabled": False})
    await _accept(client)
    if switched_on_again:
        on = {"enabled": True, "send_from": "2026-01-01T00:00:00Z"}
        assert (await client.put(SENDING, json=on)).status_code == 200
    await _sweep()
    assert await _told(db_async, duty) == []


@pytest.mark.usefixtures("incoming", "recipients")
async def test_an_unexpected_error_in_one_send_does_not_lose_either(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client

    async def broken(**_: Any) -> None:
        raise RuntimeError("secret detail")

    monkeypatch.setattr(sends, "queue_wis2", broken)
    await _accept(client)
    assert await _states(db_async) == {("wis2", "failed"), ("email", "queued")}
    failed = (
        await db_async.scalars(
            select(ERegisterSend).where(ERegisterSend.target == "wis2")
        )
    ).one()
    assert failed.last_error == sends.HAND_OFF_FAILED_MESSAGE
    assert failed.refused_by_policy is False
