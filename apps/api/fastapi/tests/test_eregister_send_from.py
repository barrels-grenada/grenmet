"""The first hour eRegister may send for a station (``send_from``).

Earlier hours belong to the system that reported before: they are record only on every
send path, whatever their state or how they were entered.
"""

from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.browser import get_browser_or_token_user
from src.auth.models import User
from src.eregister import deliveries, missing_hours, publisher, recover, sends, stations
from src.eregister.models import ERegisterSend
from src.main import app
from src.notifications.models import OutboundEmail
from tests import test_eregister_late_email as mail_tests
from tests import test_eregister_send as send_tests
from tests import test_eregister_send_switch as switch_tests

send_client = send_tests.send_client
incoming = send_tests.incoming
recipients = send_tests.recipients
provider = mail_tests.provider
register = switch_tests.register

URL = "/api/v1/eregister/stations/78958/sending"
SETTINGS = "/api/v1/eregister/stations/78958/settings"
HOUR = send_tests.OBSERVED
LATER = HOUR + timedelta(hours=1)

Client = tuple[httpx.AsyncClient, User]


async def _switch(
    client: httpx.AsyncClient, enabled: bool, first: datetime | None = None
) -> httpx.Response:
    body: dict[str, object] = {"enabled": enabled}
    if first is not None:
        body["send_from"] = first.isoformat()
    return await client.put(URL, json=body)


async def _from(client: httpx.AsyncClient, first: datetime) -> None:
    """Switch off, then on with this first hour."""
    assert (await _switch(client, False)).status_code == 200
    on = await _switch(client, True, first)
    assert on.status_code == 200, on.text


async def _sends(client: httpx.AsyncClient, observation: str) -> list[dict[str, str]]:
    url = send_tests.qc_url(observation, "sends")
    return (await client.get(url)).json()["sends"]


async def test_switching_on_is_refused_without_a_first_hour(
    send_client: Client,
) -> None:
    client, _ = send_client
    assert (await _switch(client, False)).status_code == 200
    refused = await _switch(client, True)
    assert refused.status_code == 409, refused.text
    assert "first hour" in refused.text
    saved = (await client.get(SETTINGS)).json()
    assert (saved["sends_enabled"], saved["send_from"]) == (False, None)


async def test_the_first_hour_stays_through_a_pause_and_is_audited(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    await _from(client, HOUR)
    await _switch(client, False)
    on = await _switch(client, True)
    assert on.status_code == 200, on.text
    assert datetime.fromisoformat(on.json()["send_from"]) == HOUR
    entries = await db_async.scalars(
        select(AuditEntry).where(AuditEntry.entity_type == "eregister_station_settings")
    )
    changed = [
        (change["old"], change["new"])
        for entry in entries
        for change in entry.changes
        if change["field"] == "send_from"
    ]
    assert changed == [(None, HOUR.isoformat())]


async def test_the_first_hour_changes_only_while_sending_is_off(
    send_client: Client,
) -> None:
    client, _ = send_client
    await _from(client, HOUR)
    refused = await _switch(client, True, LATER)
    assert refused.status_code == 409, refused.text
    assert "Turn sending off" in refused.text
    # The same value again changes nothing and is no error.
    assert (await _switch(client, True, HOUR)).status_code == 200
    await _switch(client, False)
    on = await _switch(client, True, LATER)
    assert datetime.fromisoformat(on.json()["send_from"]) == LATER


@pytest.mark.parametrize(
    "value",
    [
        "2026-03-30T12:30:00Z",
        "2026-03-30T12:00:00",
        "9999-12-31T23:00:00-05:00",
        "soon",
    ],
)
async def test_the_first_hour_is_a_whole_hour_with_a_time_zone(
    send_client: Client, value: str
) -> None:
    client, _ = send_client
    response = await client.put(URL, json={"enabled": False, "send_from": value})
    assert response.status_code == 422, response.text


@pytest.mark.usefixtures("incoming", "recipients")
async def test_the_first_hour_itself_is_sent(send_client: Client) -> None:
    client, _ = send_client
    await _from(client, HOUR)
    observation = await send_tests.save(client)
    await client.post(send_tests.qc_url(observation, "accept"))
    assert {s["target"] for s in await _sends(client, observation)} == {"wis2", "email"}


@pytest.mark.usefixtures("incoming", "recipients")
async def test_approving_an_earlier_hour_records_it_only(send_client: Client) -> None:
    client, _ = send_client
    await _from(client, LATER)
    observation = await send_tests.save(client)
    accepted = await client.post(send_tests.qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    assert await _sends(client, observation) == []


@pytest.mark.usefixtures("incoming", "recipients")
@pytest.mark.parametrize("target", ["publish", "email"])
async def test_a_hand_send_of_an_earlier_hour_is_refused_and_audited(
    send_client: Client, db_async: AsyncSession, target: str
) -> None:
    client, _ = send_client
    await _from(client, LATER)
    observation = await send_tests.save(client, accepted=True)
    url = f"/api/v1/eregister/observations/{observation}/{target}"
    refused = await client.post(url)
    assert refused.status_code == 409, refused.text
    assert "recorded only" in refused.text
    assert await _sends(client, observation) == []
    entry = (
        await db_async.scalars(
            select(AuditEntry).where(AuditEntry.entity_id == observation)
        )
    ).one()
    reasons = [c["new"] for c in entry.changes if c["field"] == "reason"]
    assert reasons == ["the hour is before send_from"]


@pytest.mark.usefixtures("recipients")
async def test_the_publisher_drops_a_queued_file_of_an_earlier_hour(
    send_client: Client,
    db_async: AsyncSession,
    register: AsyncSession,
    incoming: Path,
) -> None:
    """A file queued before the station had a first hour (an older server)."""
    client, _ = send_client
    observation = await send_tests.save(client, accepted=True)
    assert (await client.post(send_tests.publish_url(observation))).status_code == 202
    await register.execute(
        text("UPDATE observations.stations SET send_from = :first"), {"first": LATER}
    )
    await register.commit()
    await publisher.run_due_publications(
        session=db_async, config=sends.wis2box_settings, register=register
    )
    assert not send_tests.found(incoming, "*.csv")
    row = (await db_async.scalars(select(ERegisterSend))).one()
    await db_async.refresh(row)
    assert (row.status, row.last_error) == ("failed", sends.BEFORE_SEND_FROM_ERROR)


def test_unsent_hours_before_the_first_one_are_not_counted_as_missing() -> None:
    first = datetime(2026, 3, 30, 12, tzinfo=UTC)
    now = datetime(2026, 3, 30, 15, tzinfo=UTC)
    (day,) = deliveries.summarise(
        [],
        now=now,
        days=1,
        off_periods=[(datetime.min.replace(tzinfo=UTC), first)],
    )
    assert (day.sending_off, day.missing) == (12, 3)


@pytest.mark.parametrize("enabled", [True, False])
async def test_a_save_based_on_an_older_first_hour_is_refused(
    send_client: Client, enabled: bool
) -> None:
    client, _ = send_client
    assert (await _switch(client, False, HOUR)).status_code == 200
    assert (await _switch(client, False, LATER)).status_code == 200
    body = {"enabled": enabled, "send_from": HOUR.isoformat()}

    for read in (HOUR.isoformat(), None):
        stale = await client.put(URL, json={**body, "expected_send_from": read})
        assert stale.status_code == 409, stale.text
        assert stations.FIRST_HOUR_MOVED_MESSAGE in stale.text

    stored = (await client.get(SETTINGS)).json()
    assert datetime.fromisoformat(stored["send_from"]) == LATER
    assert stored["sends_enabled"] is False
    current = await client.put(
        URL, json={**body, "expected_send_from": LATER.isoformat()}
    )
    assert current.status_code == 200, current.text


async def _later_first_hour(register: AsyncSession) -> None:
    """A later first hour with nothing cancelled: the switch-off step did not run."""
    await register.execute(
        text("UPDATE observations.stations SET send_from = :first"), {"first": LATER}
    )
    await register.commit()


async def _switched_off(register: AsyncSession) -> None:
    """Sending off with nothing cancelled, as above."""
    await register.execute(
        text("UPDATE observations.stations SET sends_enabled = false")
    )
    await register.commit()


@pytest.mark.parametrize("change", [_later_first_hour, _switched_off])
@pytest.mark.usefixtures("production_delivery", "recipients")
async def test_a_waiting_email_of_an_hour_now_record_only_is_not_delivered(
    send_client: Client,
    db_async: AsyncSession,
    register: AsyncSession,
    provider: mail_tests.Provider,
    superuser_token_headers_async: dict[str, str],
    change: Callable[[AsyncSession], Awaitable[None]],
) -> None:
    client, _ = send_client
    observation = await send_tests.save(client, accepted=True)
    url = send_tests.qc_url(observation, "email")
    assert (await client.post(url)).status_code == 202
    await change(register)
    provider.down = False

    await mail_tests._drain()

    assert provider.got == []
    mails = await db_async.scalars(
        select(OutboundEmail).execution_options(populate_existing=True)
    )
    assert {(m.status, m.last_error) for m in mails} == {
        ("skipped", sends.RECORD_ONLY_MAIL)
    }
    app.dependency_overrides.pop(get_browser_or_token_user)
    response = await client.get(
        send_tests.qc_url(observation, "sends"), headers=superuser_token_headers_async
    )
    assert response.status_code == 200, response.text
    (listed,) = response.json()["sends"]
    assert (listed["status"], listed["last_error"]) == (
        "failed",
        sends.RECORD_ONLY_MAIL,
    )
    row = (await db_async.scalars(select(ERegisterSend))).one()
    await db_async.refresh(row)
    assert row.refused_by_policy
    audited = (
        await db_async.scalars(
            select(AuditEntry).where(AuditEntry.entity_type == "eregister_send_refused")
        )
    ).one()
    assert audited.entity_id == str(row.observation_id)
    assert audited.actor_user_id is None


@pytest.mark.parametrize("failed_count", [0, 1])
@pytest.mark.usefixtures("recipients")
async def test_send_history_reports_partial_delivery(
    send_client: Client, db_async: AsyncSession, failed_count: int
) -> None:
    client, _ = send_client
    observation = await send_tests.save(client, accepted=True)
    assert (
        await client.post(send_tests.qc_url(observation, "email"))
    ).status_code == 202
    row = (await db_async.scalars(select(ERegisterSend))).one()
    delivered, stopped, *other = list(await db_async.scalars(select(OutboundEmail)))
    assert not other
    delivered.status = "sent"
    stopped.status, stopped.last_error = "skipped", sends.RECORD_ONLY_MAIL
    if failed_count:
        failed = OutboundEmail(
            to_email="unreached@example.test",
            subject="Observation",
            status="failed",
            attempts=100,
            last_error="Delivery failed",
        )
        db_async.add(failed)
        await db_async.flush()
        row.detail = {
            **row.detail,
            "email_ids": [*row.detail["email_ids"], str(failed.id)],
        }
        row.recipients += 1
    await db_async.commit()

    (listed,) = await _sends(client, observation)
    assert listed["status"] == "failed"
    outcome = "1 stopped, 1 failed" if failed_count else "1 stopped"
    assert listed["last_error"] == (
        f"Email reached 1 of {2 + failed_count} recipients ({outcome})"
    )
    audited = (
        await db_async.scalars(
            select(AuditEntry).where(AuditEntry.entity_type == "eregister_send_refused")
        )
    ).one()
    assert audited.actor_user_id is None
    await db_async.refresh(row)
    assert row.refused_by_policy is (not failed_count)


@pytest.mark.usefixtures("incoming")
async def test_recover_refuses_an_earlier_hour(
    send_client: Client, db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(recover, "MAX_AGE", timedelta(days=36500))
    client, _ = send_client
    await _from(client, LATER)
    await send_tests.save(client, accepted=True)
    response = await client.post(
        "/api/v1/eregister/org/missing-hours/recover",
        json={"station_id": "78958", "hour": HOUR.isoformat()},
    )
    assert response.status_code == 409, response.text
    assert "recorded only" in response.text
    assert list(await db_async.scalars(select(ERegisterSend))) == []


@pytest.mark.parametrize("sweep", [False, True])
@pytest.mark.usefixtures("incoming")
async def test_a_held_file_of_an_earlier_hour_is_retired_not_released(
    send_client: Client,
    db_async: AsyncSession,
    register: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    sweep: bool,
) -> None:
    """After a rejected correction, and by the sweep that repairs a missed release."""
    monkeypatch.setattr(missing_hours, "within_window", lambda *_, **__: True)
    client, _ = send_client
    observation = await send_tests.save(client, accepted=True)
    assert (await client.post(send_tests.publish_url(observation))).status_code == 202
    row = (await db_async.scalars(select(ERegisterSend))).one()
    observed = row.observed_at.replace(tzinfo=UTC)
    await sends.hold_after_correction(
        db_async,
        station_id=row.station_id,
        observed_at=observed,
        superseded_id=row.observation_id,
    )
    await _later_first_hour(register)
    if sweep:
        await sends.release_lost_holds(db_async, register)
    else:
        await sends.release_held_wis2(
            db_async,
            station_id=row.station_id,
            observed_at=observed,
            original_id=row.observation_id,
            register=register,
        )
    await db_async.refresh(row)
    assert (row.status, row.last_error) == ("failed", sends.BEFORE_SEND_FROM_ERROR)


@pytest.mark.usefixtures("recipients")
async def test_the_email_sweep_brings_nothing_back_for_an_earlier_hour(
    send_client: Client, db_async: AsyncSession, register: AsyncSession
) -> None:
    client, _ = send_client
    observation = await send_tests.save(client, accepted=True)
    url = send_tests.qc_url(observation, "email")
    assert (await client.post(url)).status_code == 202
    row = (await db_async.scalars(select(ERegisterSend))).one()
    stopped = row.detail["email_ids"]
    row.detail = {**row.detail, "replaced_email_ids": stopped}
    await db_async.commit()
    await _later_first_hour(register)

    await sends.return_lost_emails(db_async, register)
    await db_async.commit()

    await db_async.refresh(row)
    assert row.detail["replaced_email_ids"] == stopped


async def test_the_minute_before_the_first_hour_is_held_back(
    send_client: Client, register: AsyncSession
) -> None:
    await _from(send_client[0], LATER)
    minute = timedelta(minutes=1)
    held = await stations.record_only(register, "78958", LATER - minute)
    assert held is stations.RecordOnly.BEFORE_SEND_FROM
    assert await stations.record_only(register, "78958", LATER) is None


async def test_a_new_station_starts_with_sending_off(
    send_client: Client,
) -> None:
    client, _ = send_client
    added = await client.post(
        "/api/v1/eregister/stations",
        json={"station_id": "TEST1", "source_kind": "automatic"},
    )
    assert added.status_code == 201, added.text
    settings = (await client.get("/api/v1/eregister/stations/TEST1/settings")).json()
    assert (settings["sends_enabled"], settings["send_from"]) == (False, None)
