"""The first hour eRegister may send for a station (``send_from``).

Earlier hours belong to the system that reported before: they are record only on every
send path, whatever their state or how they were entered.
"""

from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import User
from src.eregister import deliveries, publisher, sends
from src.eregister.models import ERegisterSend
from tests import test_eregister_send as send_tests
from tests import test_eregister_send_switch as switch_tests

send_client = send_tests.send_client
incoming = send_tests.incoming
recipients = send_tests.recipients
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
    "value", ["2026-03-30T12:30:00Z", "2026-03-30T12:00:00", "soon"]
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
