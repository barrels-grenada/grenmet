"""Hours from before sending was switched on stay unsent (#3041)."""

import logging
import time
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy import select, update

from src.audit.models import AuditEntry
from src.auth.models import User
from src.database import async_session_factory
from src.eregister import recorded_only, recover
from src.eregister.models import ERegisterSend
from tests import test_eregister_send as send_tests

send_client = send_tests.send_client
incoming = send_tests.incoming
recipients = send_tests.recipients

Client = tuple[httpx.AsyncClient, User]
SWITCH = "/api/v1/eregister/stations/78958/sending"
RECOVER = "/api/v1/eregister/org/missing-hours/recover"
HOUR = send_tests.OBSERVED
STATED = {"old_system_did_not_send": True}

pytestmark = pytest.mark.usefixtures("incoming", "recipients")


def url(observation: str, target: str) -> str:
    return f"/api/v1/eregister/observations/{observation}/{target}"


async def switch(client: httpx.AsyncClient, *, enabled: bool) -> None:
    response = await client.put(SWITCH, json={"enabled": enabled})
    assert response.status_code == 200, response.text


async def accept(client: httpx.AsyncClient, observation: str) -> None:
    response = await client.post(url(observation, "accept"))
    assert response.status_code == 200, response.text


async def recorded_while_off(client: httpx.AsyncClient) -> str:
    """An hour approved with sending off; the switch is on again afterwards."""
    await switch(client, enabled=False)
    observation = await send_tests.save(client)
    await accept(client, observation)
    await switch(client, enabled=True)
    return observation


async def switch_entry(*, enabled: bool, at: datetime, old: bool | None = None) -> None:
    """A switch entry in the audit log at a chosen time (its rows cannot be changed)."""
    before = (not enabled) if old is None else old
    async with async_session_factory() as session:
        session.add(
            AuditEntry(
                entity_type="eregister_station_settings",
                entity_id="78958",
                record_type="eregister_station_settings",
                record_id="78958",
                action="update",
                changes=[{"field": "sends_enabled", "old": before, "new": enabled}],
                created_at=at.astimezone(UTC).replace(tzinfo=None),
            )
        )
        await session.commit()


async def queued(client: httpx.AsyncClient, observation: str) -> set[str]:
    sends = (await client.get(url(observation, "sends"))).json()["sends"]
    return {send["target"] for send in sends if send["status"] == "queued"}


async def correct(client: httpx.AsyncClient, observation: str) -> str:
    body = {
        **send_tests.FULL_ROW,
        "air_temp": "0291",
        "source": "eregister-workbook",
    }
    response = await client.post(
        url(observation, "correct"), json={"body": body, "reason": "typo"}
    )
    assert response.status_code == 201, response.text
    return str(response.json()["id"])


async def mark_sent() -> None:
    """Everything queued went out, so a switch-off has nothing left to cancel."""
    async with async_session_factory() as session:
        await session.execute(update(ERegisterSend).values(status="sent"))
        await session.commit()


async def statements() -> list[AuditEntry]:
    async with async_session_factory() as reader:
        rows = await reader.scalars(
            select(AuditEntry).where(
                AuditEntry.entity_type == "eregister_send_confirmed"
            )
        )
        return list(rows)


@pytest.mark.parametrize("target", ["publish", "email"])
async def test_a_hand_send_needs_the_statement_and_records_who_made_it(
    send_client: Client, target: str
) -> None:
    client, user = send_client
    actor_id = user.id
    observation = await recorded_while_off(client)

    for body in (None, {"resend": True}, {"old_system_did_not_send": False}):
        refused = await client.post(url(observation, target), json=body)
        assert refused.status_code == 409, refused.text
        assert refused.json()["before_sending_on"] is True
        assert "the old system may have reported it" in refused.json()["detail"]
    assert await queued(client, observation) == set()
    assert await statements() == []

    sent = await client.post(url(observation, target), json=STATED)
    assert sent.status_code == 202, sent.text
    (entry,) = await statements()
    assert (entry.actor_user_id, entry.entity_id) == (actor_id, observation)
    changes = {change["field"]: change["new"] for change in entry.changes}
    assert changes == {
        "station_id": "78958",
        "hour": f"{HOUR:%Y-%m-%dT%H:%MZ}",
        "target": "wis2" if target == "publish" else "email",
        "statement": recorded_only.STATEMENT,
    }


async def test_the_statement_does_not_pass_a_switch_that_is_off(
    send_client: Client,
) -> None:
    client, _ = send_client
    await switch(client, enabled=False)
    observation = await send_tests.save(client)
    await accept(client, observation)
    for target in ("publish", "email"):
        refused = await client.post(url(observation, target), json=STATED)
        assert refused.status_code == 409, refused.text
        assert "switched off" in refused.json()["detail"]
    assert await statements() == []


async def test_an_hour_of_the_off_time_approved_afterwards_is_not_sent(
    send_client: Client,
) -> None:
    """Keyed late from paper, or a leftover draft: the old system reported it."""
    client, _ = send_client
    await switch_entry(enabled=False, at=HOUR - timedelta(hours=1))
    await switch_entry(enabled=True, at=HOUR + timedelta(hours=1))
    observation = await send_tests.save(client)
    await accept(client, observation)
    sends = (await client.get(url(observation, "sends"))).json()["sends"]
    assert {send["status"] for send in sends} == {"failed"}
    assert await queued(client, observation) == set()


async def test_the_first_hour_after_the_switch_on_is_sent_on_approval(
    send_client: Client,
) -> None:
    client, _ = send_client
    await switch_entry(enabled=False, at=HOUR - timedelta(hours=3))
    await switch_entry(enabled=True, at=HOUR)
    observation = await send_tests.save(client)
    await accept(client, observation)
    assert await queued(client, observation) == {"wis2", "email"}


async def test_an_hour_from_before_the_switch_off_is_not_sent_either(
    send_client: Client,
) -> None:
    """Its own send failed or was cancelled, and the old system then reported it."""
    client, _ = send_client
    await switch_entry(enabled=False, at=HOUR + timedelta(minutes=1))
    await switch_entry(enabled=True, at=HOUR + timedelta(hours=1))
    observation = await send_tests.save(client)
    await accept(client, observation)
    assert await queued(client, observation) == set()
    refused = await client.post(url(observation, "publish"))
    assert refused.json()["before_sending_on"] is True


async def test_an_hour_after_a_switch_on_that_failed_is_not_sent(
    send_client: Client,
) -> None:
    """The entry is written first: the second "off" shows that it never was on."""
    client, _ = send_client
    await switch_entry(enabled=False, at=HOUR - timedelta(hours=3))
    await switch_entry(enabled=True, at=HOUR - timedelta(hours=1))
    await switch_entry(enabled=False, at=HOUR + timedelta(hours=1), old=False)
    await switch_entry(enabled=True, at=HOUR + timedelta(hours=2))
    observation = await send_tests.save(client)
    await accept(client, observation)
    assert await queued(client, observation) == set()


async def test_a_second_on_while_it_is_on_does_not_hold_the_hours_between(
    send_client: Client,
) -> None:
    client, _ = send_client
    await switch_entry(enabled=False, at=HOUR - timedelta(hours=3))
    await switch_entry(enabled=True, at=HOUR - timedelta(hours=1))
    await switch_entry(enabled=True, at=HOUR + timedelta(hours=1), old=True)
    observation = await send_tests.save(client)
    await accept(client, observation)
    assert await queued(client, observation) == {"wis2", "email"}


async def test_a_correction_of_such_an_hour_is_not_sent(send_client: Client) -> None:
    client, _ = send_client
    observation = await recorded_while_off(client)
    correction = await correct(client, observation)
    await accept(client, correction)
    assert await queued(client, correction) == set()
    refused = await client.post(url(correction, "publish"))
    assert refused.json()["before_sending_on"] is True


async def test_a_correction_follows_an_hour_that_was_sent_by_hand(
    send_client: Client,
) -> None:
    client, _ = send_client
    observation = await recorded_while_off(client)
    for target in ("publish", "email"):
        sent = await client.post(url(observation, target), json=STATED)
        assert sent.status_code == 202, sent.text
    correction = await correct(client, observation)
    await accept(client, correction)
    assert await queued(client, correction) == {"wis2", "email"}


@pytest.fixture
def grenada_clock(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Run on a machine set to Grenada time: approval times are still stored in UTC."""
    monkeypatch.setenv("TZ", "America/Grenada")
    time.tzset()
    yield
    monkeypatch.undo()
    time.tzset()


@pytest.mark.usefixtures("grenada_clock")
@pytest.mark.parametrize("target", ["publish", "email"])
async def test_a_correction_approved_while_off_needs_the_statement(
    send_client: Client, target: str
) -> None:
    """eRegister sent the original, but the old system reported this correction."""
    client, _ = send_client
    observation = await send_tests.save(client, accepted=True)
    for sent in ("publish", "email"):
        response = await client.post(url(observation, sent))
        assert response.status_code == 202, response.text
    await mark_sent()
    await switch(client, enabled=False)
    correction = await correct(client, observation)
    await accept(client, correction)
    await switch(client, enabled=True)
    refused = await client.post(url(correction, target))
    assert refused.status_code == 409, refused.text
    assert refused.json()["before_sending_on"] is True


async def test_an_hour_emailed_from_here_can_be_emailed_again_without_it(
    send_client: Client,
) -> None:
    client, _ = send_client
    observation = await send_tests.save(client, accepted=True)
    first = await client.post(url(observation, "email"))
    assert first.status_code == 202, first.text
    await mark_sent()
    await switch(client, enabled=False)
    await switch(client, enabled=True)
    again = await client.post(url(observation, "email"), json={"resend": True})
    assert again.status_code == 202, again.text
    assert await statements() == []


async def test_recover_refuses_such_an_hour(
    send_client: Client, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = send_client
    monkeypatch.setattr(recover, "MAX_AGE", timedelta(days=36500))
    observation = await recorded_while_off(client)
    refused = await client.post(
        RECOVER, json={"station_id": "78958", "hour": HOUR.isoformat()}
    )
    assert refused.status_code == 409, refused.text
    assert "the old system may have reported it" in refused.json()["detail"]
    assert await queued(client, observation) == set()


async def test_a_statement_for_any_other_hour_changes_nothing(
    send_client: Client,
) -> None:
    client, _ = send_client
    observation = await send_tests.save(client, accepted=True)
    sent = await client.post(url(observation, "publish"), json=STATED)
    assert sent.status_code == 202, sent.text
    assert await statements() == []


async def test_an_off_entry_that_never_took_effect_blocks_nothing_but_is_logged(
    send_client: Client, caplog: pytest.LogCaptureFixture
) -> None:
    """The entry is written before the switch, which then failed: sending stayed on."""
    client, _ = send_client
    await switch_entry(enabled=False, at=HOUR + timedelta(hours=1))
    observation = await send_tests.save(client)
    with caplog.at_level(logging.WARNING, logger=recorded_only.logger.name):
        await accept(client, observation)
    assert await queued(client, observation) == {"wis2", "email"}
    assert "the last audit entry switched it off" in caplog.text
