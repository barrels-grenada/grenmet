"""An accepted hour whose sends were never queued is told to duty staff, and an
unexpected error at the hand-off is recorded instead of losing both sends.

Acceptance commits in the register and the sends are queued in the application
database afterwards, so a stop between the two leaves no send row.
"""

from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.database import async_session_factory
from src.eregister import gms_sweeps, sends
from src.eregister.models import ERegisterSend
from src.notifications import gms
from src.notifications import gms_sweeps as shared_sweeps
from src.notifications.models import Notification
from src.utils.datetime import utc_now
from tests import test_eregister_send as send_tests
from tests.test_eregister_correction_sent import _replace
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


FIRST_HOUR = "2026-01-01T00:00:00Z"


async def _switch(
    client: httpx.AsyncClient, *, on: bool, first_hour: str | None = FIRST_HOUR
) -> None:
    body: dict[str, Any] = {"enabled": on}
    if on and first_hour:
        body["send_from"] = first_hour
    response = await client.put(SENDING, json=body)
    assert response.status_code == 200, response.text


async def _not_queued(db: AsyncSession, user: User) -> list[str]:
    return [text for text in await _told(db, user) if "not queued" in text]


async def _send_by_hand(client: httpx.AsyncClient, observation: str) -> None:
    for action in ("publish", "email"):
        sent = await client.post(send_tests.qc_url(observation, action))
        assert sent.status_code == 202, sent.text


async def _second_hour(client: httpx.AsyncClient) -> str:
    observation = await send_tests.save(
        client,
        {**send_tests.FULL_ROW, "time_utc": "13"},
        observed_at=(send_tests.OBSERVED + timedelta(hours=1)).isoformat(),
    )
    accepted = await client.post(send_tests.qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    return observation


@pytest.mark.usefixtures("incoming", "recipients")
async def test_the_first_switch_on_of_a_new_station_raises_nothing_for_earlier_hours(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession, duty: User
) -> None:
    client, _ = send_client
    # A station added through the registry starts off, with no audit entry.
    await send_tests.register_exec(
        "UPDATE observations.stations SET sends_enabled = false"
    )
    await _accept(client)
    await _switch(client, on=True)
    await _sweep()
    assert await _told(db_async, duty) == []


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_failed_row_of_an_earlier_approval_does_not_count_as_queued(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    duty: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client

    async def broken(**_: Any) -> None:
        raise RuntimeError("no")

    monkeypatch.setattr(sends, "queue_wis2", broken)
    monkeypatch.setattr(sends, "queue_email", broken)
    observation = await _accept(client)
    reopened = await client.post(
        send_tests.qc_url(observation, "reopen"), json={"reason": "check again"}
    )
    assert reopened.status_code == 200, reopened.text
    monkeypatch.setattr(sends, "dispatch_after_acceptance", _stopped)
    again = await client.post(send_tests.qc_url(observation, "accept"))
    assert again.status_code == 200, again.text
    await _sweep()
    assert len(await _not_queued(db_async, duty)) == 1


@pytest.mark.usefixtures("incoming", "recipients")
async def test_an_hour_lost_before_a_pause_is_reported_after_it(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    duty: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    monkeypatch.setattr(sends, "dispatch_after_acceptance", _stopped)
    await _accept(client)
    await _switch(client, on=False)
    await _sweep()
    assert await _told(db_async, duty) == []
    await _switch(client, on=True)
    await _sweep()
    assert len(await _not_queued(db_async, duty)) == 1


@pytest.mark.parametrize("pause_and_move", [False, True])
@pytest.mark.usefixtures("incoming", "recipients")
async def test_an_hour_before_the_first_hour_at_its_approval_is_not_reported(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    duty: User,
    pause_and_move: bool,
) -> None:
    client, _ = send_client
    later = (send_tests.OBSERVED + timedelta(hours=2)).isoformat()
    await _switch(client, on=False)
    await _switch(client, on=True, first_hour=later)
    await _accept(client)
    if pause_and_move:
        # Paused, then on again with an earlier first hour.
        await _switch(client, on=False)
        await _switch(client, on=True, first_hour=FIRST_HOUR)
    await _sweep()
    assert await _told(db_async, duty) == []


@pytest.mark.usefixtures("incoming", "recipients")
async def test_the_notice_says_the_register_can_explain_a_refusal(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    duty: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    monkeypatch.setattr(sends, "dispatch_after_acceptance", _stopped)
    await _accept(client)
    await _sweep()
    notices = await _not_queued(db_async, duty)
    assert "or read there why it cannot be sent" in notices[0]


@pytest.mark.usefixtures("incoming", "recipients")
async def test_one_run_reports_a_limited_number_of_hours_newest_first(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    duty: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    monkeypatch.setattr(shared_sweeps, "MAX_ROWS", 1)
    monkeypatch.setattr(sends, "dispatch_after_acceptance", _stopped)
    await _accept(client)
    await _second_hour(client)
    await _sweep()
    notices = await _not_queued(db_async, duty)
    assert len(notices) == 1, notices
    assert "13:00" in notices[0] or "1300" in notices[0]


@pytest.mark.usefixtures("incoming", "recipients")
async def test_hours_already_told_do_not_use_up_the_limit(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    duty: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    monkeypatch.setattr(shared_sweeps, "MAX_ROWS", 1)
    monkeypatch.setattr(sends, "dispatch_after_acceptance", _stopped)
    await _accept(client)
    await _second_hour(client)
    await _sweep()
    await _sweep()
    notices = await _not_queued(db_async, duty)
    assert len(notices) == 2, notices


@pytest.mark.usefixtures("incoming", "recipients")
async def test_handled_hours_do_not_use_up_the_limit(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    duty: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    monkeypatch.setattr(shared_sweeps, "MAX_ROWS", 1)
    with monkeypatch.context() as stopped:
        stopped.setattr(sends, "dispatch_after_acceptance", _stopped)
        await _accept(client)
    await _second_hour(client)
    await _sweep()
    assert len(await _not_queued(db_async, duty)) == 1


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_correction_that_was_never_queued_is_reported(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    duty: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    original = await _accept(client)
    fixed = await _replace(client, original, "270")
    monkeypatch.setattr(sends, "dispatch_after_acceptance", _stopped)
    accepted = await client.post(send_tests.qc_url(fixed, "accept"))
    assert accepted.status_code == 200, accepted.text
    await _sweep()
    assert len(await _not_queued(db_async, duty)) == 1


@pytest.mark.usefixtures("incoming", "recipients")
async def test_an_acceptance_older_than_a_day_is_left_alone(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    duty: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    monkeypatch.setattr(sends, "dispatch_after_acceptance", _stopped)
    await _accept(client)
    await _sweep(timedelta(hours=25))
    assert await _told(db_async, duty) == []


@pytest.mark.usefixtures("incoming", "recipients")
async def test_nothing_is_reported_once_a_person_has_sent(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    duty: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    monkeypatch.setattr(sends, "dispatch_after_acceptance", _stopped)
    observation = await _accept(client)
    await _send_by_hand(client, observation)
    await _sweep()
    assert await _told(db_async, duty) == []


@pytest.mark.usefixtures("send_client", "incoming", "recipients")
async def test_the_next_step_still_runs_when_this_check_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ran: list[str] = []

    async def failing(*_: Any, **__: Any) -> int:
        raise RuntimeError("no")

    async def recorded(*_: Any) -> None:
        ran.append("return_lost_emails")

    monkeypatch.setattr(gms_sweeps, "hand_off_missing", failing)
    monkeypatch.setattr(sends, "return_lost_emails", recorded)
    await _sweep()
    assert ran == ["return_lost_emails"]


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_second_approval_that_is_lost_is_told_again(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    duty: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    monkeypatch.setattr(sends, "dispatch_after_acceptance", _stopped)
    observation = await _accept(client)
    await _sweep()
    first = await _not_queued(db_async, duty)
    for action, body in (("reopen", {"reason": "check again"}), ("accept", None)):
        done = await client.post(
            send_tests.qc_url(observation, action), json=body or {}
        )
        assert done.status_code == 200, done.text
    await _sweep()
    assert len(await _not_queued(db_async, duty)) > len(first)


@pytest.mark.usefixtures("incoming", "recipients")
async def test_the_email_of_a_rejected_approval_does_not_count_as_queued(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    duty: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    observation = await _accept(client)
    # Only the email: a queued WIS2 file would refuse the reopen.
    await db_async.execute(delete(ERegisterSend).where(ERegisterSend.target != "email"))
    await db_async.commit()
    for action in ("reopen", "reject", "reopen"):
        done = await client.post(
            send_tests.qc_url(observation, action), json={"reason": "check again"}
        )
        assert done.status_code == 200, f"{action}: {done.text}"
    monkeypatch.setattr(sends, "dispatch_after_acceptance", _stopped)
    again = await client.post(send_tests.qc_url(observation, "accept"), json={})
    assert again.status_code == 200, again.text
    await _sweep()
    notices = await _not_queued(db_async, duty)
    assert len(notices) == 1, notices
    assert "observation email" in notices[0]
