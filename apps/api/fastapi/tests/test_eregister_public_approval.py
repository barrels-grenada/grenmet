"""What the public sees through the real save, correct, accept, reject and reopen (#3041)."""

from contextlib import asynccontextmanager
from datetime import timedelta

import pytest

from src.eregister import cl1_import, public
from src.eregister.dependencies import get_session
from src.main import app
from tests import test_eregister_send as send_tests

send_client = send_tests.send_client
recipients = send_tests.recipients
incoming = send_tests.incoming

pytestmark = pytest.mark.usefixtures("recipients")

MARK = cl1_import.IMPORT_NOTE_PREFIX
EDITED = cl1_import.EDITED_NOTE_PREFIX


async def public_temperature() -> float | None:
    async with asynccontextmanager(app.dependency_overrides[get_session])() as session:
        seen = await public.latest(session, send_tests.OBSERVED + timedelta(hours=1))
    return None if seen is None else seen.temperature_c


async def test_a_rejected_correction_cannot_be_reopened_and_the_original_stays(
    send_client,
):
    client, _ = send_client
    original = await send_tests.save(client)
    accepted = await client.post(send_tests.qc_url(original, "accept"))
    assert accepted.status_code == 200, accepted.text
    before = await public_temperature()
    assert before is not None
    correction = await send_tests._correction_of(client, original)
    assert await public_temperature() == before  # a waiting correction hides nothing
    rejected = await client.post(
        send_tests.qc_url(correction, "reject"), json={"reason": "wrong"}
    )
    assert rejected.status_code == 200, rejected.text
    assert await public_temperature() == before
    reopened = await client.post(
        send_tests.qc_url(correction, "reopen"), json={"reason": "again"}
    )
    assert reopened.status_code == 409, reopened.text
    assert await public_temperature() == before


async def test_an_approved_then_reopened_correction_keeps_the_hour_off_the_page(
    send_client,
):
    client, _ = send_client
    original = await send_tests.save(client)
    await client.post(send_tests.qc_url(original, "accept"))
    before = await public_temperature()
    correction = await send_tests._correction_of(client, original)
    accepted = await client.post(send_tests.qc_url(correction, "accept"))
    assert accepted.status_code == 200, accepted.text
    assert await public_temperature() == 29.0
    reopened = await client.post(
        send_tests.qc_url(correction, "reopen"), json={"reason": "check"}
    )
    assert reopened.status_code == 200, reopened.text
    assert before != 29.0
    assert await public_temperature() is None


async def stored_notes(observation: str) -> str:
    [row] = await send_tests.register_rows(
        "SELECT body ->> 'notes' AS notes FROM register_observations WHERE id = :i",
        i=observation,
    )
    return row["notes"]


async def test_a_hand_saved_hour_loses_the_import_mark(send_client):
    client, _ = send_client
    observation = await send_tests.save(
        client,
        {**send_tests.FULL_ROW, "notes": f"{MARK}, row 4, 2026-03-30 08:00."},
    )
    notes = await stored_notes(observation)
    assert notes == f"{EDITED}, row 4, 2026-03-30 08:00."
    assert not cl1_import.is_imported(notes)
    # The importer no longer takes the row for its own, and the public does not show it.
    assert not cl1_import.may_update("draft", notes, None, supersedes_id=None)
    assert await public_temperature() is None


async def test_a_hand_made_correction_loses_the_import_mark(send_client):
    client, _ = send_client
    original = await send_tests.save(client, accepted=True)
    fixed = await client.post(
        send_tests.qc_url(original, "correct"),
        json={
            "body": {
                **send_tests.FULL_ROW,
                "air_temp": "0290",
                "source": "eregister-workbook",
                "notes": f"{MARK}, row 4.",
            },
            "reason": "typo",
        },
    )
    assert fixed.status_code == 201, fixed.text
    assert await stored_notes(fixed.json()["id"]) == f"{EDITED}, row 4."


def test_the_mark_is_replaced_only_at_the_start_and_the_input_is_kept():
    body = {"notes": f"{MARK}, row 1", "workbook": {"notes": f"{MARK}, row 2"}}
    changed = cl1_import.without_import_mark(body)
    assert changed == {
        "notes": f"{EDITED}, row 1",
        "workbook": {"notes": f"{EDITED}, row 2"},
    }
    assert body["notes"].startswith(MARK)
    assert len(EDITED) == len(MARK) - 1
    kept = {"notes": f"typed. {MARK}"}
    assert cl1_import.without_import_mark(kept) == kept
    assert cl1_import.without_import_mark({"air_temp": "1"}) == {"air_temp": "1"}
