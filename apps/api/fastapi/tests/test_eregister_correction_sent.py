"""The email says COR and CCA only when it corrects a report that went out (#3041).

The label itself is #4107. An entry that replaced a draft nobody received is the first
report of its hour and carries no label. Every other report of the hour that went out
counts, also one that was rejected since, and readers never get one letter twice.
"""

import asyncio
import csv
import io
import re
from collections.abc import Awaitable, Callable
from datetime import datetime
from pathlib import Path
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import delete, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.browser import get_browser_or_token_user
from src.auth.models import User
from src.database import async_session_factory
from src.eregister import publisher, sends
from src.eregister.dependencies import get_session
from src.eregister.models import TARGET_EMAIL, TARGET_WIS2, ERegisterSend
from src.main import app
from src.notifications.models import OutboundEmail
from src.utils.datetime import utc_now
from tests import test_eregister_send as send_tests
from tests.utils.lock_waits import wait_until_blocked

send_client = send_tests.send_client
incoming = send_tests.incoming
recipients = send_tests.recipients

Client = tuple[httpx.AsyncClient, User]


async def _accept(client: httpx.AsyncClient, observation: str) -> None:
    accepted = await client.post(send_tests.qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text


async def _replace(client: httpx.AsyncClient, observation: str, air_temp: str) -> str:
    body = {**send_tests.FULL_ROW, "air_temp": air_temp, "source": "eregister-workbook"}
    fixed = await client.post(
        send_tests.qc_url(observation, "correct"), json={"body": body, "reason": "typo"}
    )
    assert fixed.status_code == 201, fixed.text
    return str(fixed.json()["id"])


async def _email_again(client: httpx.AsyncClient, observation: str) -> None:
    again = await client.post(
        send_tests.qc_url(observation, "email"), json={"resend": True}
    )
    assert again.status_code == 202, again.text


async def _email_ids(db: AsyncSession, observation: str) -> list[UUID]:
    rows = await db.scalars(
        select(ERegisterSend).where(
            ERegisterSend.observation_id == UUID(observation),
            ERegisterSend.target == TARGET_EMAIL,
        )
    )
    return [UUID(value) for row in rows for value in row.detail.get("email_ids", [])]


async def _settle(
    db: AsyncSession, observation: str, *states: tuple[str, bool, int]
) -> None:
    """Give the mails of one observation a status, another try to come, and tries."""
    mails = await _email_ids(db, observation)
    for mail, (status, tries_again, attempts) in zip(mails, states, strict=True):
        await db.execute(
            update(OutboundEmail)
            .where(OutboundEmail.id == mail)
            .values(
                status=status,
                next_retry_at=utc_now() if tries_again else None,
                attempts=attempts,
            )
        )
    await db.commit()


async def _reject(
    client: httpx.AsyncClient, db: AsyncSession, user: User, observation: str
) -> None:
    """Take back an approved report whose email is out (no WIS2 file holds it)."""
    await send_tests.as_staff(db)
    for action in ("reopen", "reject"):
        done = await client.post(
            send_tests.qc_url(observation, action), json={"reason": "Not needed"}
        )
        assert done.status_code == 200, done.text
    app.dependency_overrides[get_browser_or_token_user] = lambda: user


async def _labels(
    client: httpx.AsyncClient, db: AsyncSession, observation: str
) -> list[str]:
    """The label of each email of one observation, oldest first: ``COR CCA`` or
    ``plain``. What the API tells, the subject and the text have to agree."""
    listed = await client.get(send_tests.qc_url(observation, "sends"))
    labels = []
    for sent in reversed(listed.json()["sends"]):
        row = await db.get(ERegisterSend, UUID(sent["id"]))
        assert row is not None
        ids = [UUID(value) for value in row.detail.get("email_ids", [])]
        if not ids:
            continue
        mails = (
            await db.scalars(select(OutboundEmail).where(OutboundEmail.id.in_(ids)))
        ).all()
        [(subject, html)] = {(mail.subject, mail.html or "") for mail in mails}
        shown = re.search(r"<pre[^>]*>(CC[A-Z])?\s*AAXX ", html)
        assert shown is not None, html
        indicator = shown[1]
        assert sent["correction_indicator"] == indicator
        assert sent["is_correction"] is (indicator is not None)
        assert subject.startswith("COR SYNOP " if indicator else "SYNOP ")
        labels.append(f"COR {indicator}" if indicator else "plain")
    return labels


@pytest.mark.usefixtures("recipients")
async def test_an_entry_that_replaced_a_draft_carries_no_label(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    draft = await send_tests.save(client)
    report = await _replace(client, draft, "0290")
    await _accept(client, report)

    assert await _labels(client, db_async, report) == ["plain"]


@pytest.mark.usefixtures("recipients")
async def test_a_report_that_went_out_by_email_only_is_corrected_with_the_label(
    send_client: Client, db_async: AsyncSession
) -> None:
    """No WIS2 here, so nobody ever held the hour: the holder cannot decide it."""
    client, _ = send_client
    report = await send_tests.save(client)
    await _accept(client, report)
    correction = await _replace(client, report, "0290")
    await _accept(client, correction)

    assert await _labels(client, db_async, report) == ["plain"]
    assert await _labels(client, db_async, correction) == ["COR CCA"]


@pytest.mark.parametrize(("delivered", "label"), [(True, "COR CCA"), (False, "plain")])
async def test_a_report_that_went_to_wis2_only_counts_when_it_was_delivered(
    send_client: Client,
    db_async: AsyncSession,
    incoming: Path,
    monkeypatch: pytest.MonkeyPatch,
    delivered: bool,
    label: str,
) -> None:
    """The approval of the correction takes a file that still waits out of the queue."""
    client, _ = send_client
    monkeypatch.setattr(sends.eregister_settings, "OBS_RECIPIENTS", "")
    report = await send_tests.save(client)
    await _accept(client, report)
    if delivered:
        await publisher.process_due_publications(
            session=db_async, config=sends.wis2box_settings
        )
        assert len(send_tests.found(incoming, "*.csv")) == 1
    monkeypatch.setattr(sends.eregister_settings, "OBS_RECIPIENTS", "a@gms.test")
    correction = await _replace(client, report, "0290")
    await _accept(client, correction)

    assert await _labels(client, db_async, correction) == [label]


@pytest.mark.usefixtures("incoming")
async def test_a_file_held_back_for_the_correction_did_not_go_out(
    send_client: Client, db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Emailed before its approval, where the settings allow that."""
    client, _ = send_client
    monkeypatch.setattr(sends.eregister_settings, "OBS_RECIPIENTS", "")
    report = await send_tests.save(client)
    await _accept(client, report)
    monkeypatch.setattr(sends.eregister_settings, "OBS_RECIPIENTS", "a@gms.test")
    monkeypatch.setattr(sends.eregister_settings, "SEND_REQUIRE_ACCEPTED", False)
    replacement = await _replace(client, report, "0290")
    assert await sends.has_held_wis2(db_async, UUID(report))
    await _email_again(client, replacement)

    assert await _labels(client, db_async, replacement) == ["plain"]


@pytest.mark.usefixtures("recipients")
async def test_a_sent_report_is_found_through_an_entry_that_never_went_out(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    report = await send_tests.save(client)
    await _accept(client, report)
    never_approved = await _replace(client, report, "0290")
    correction = await _replace(client, never_approved, "0291")
    await _accept(client, correction)

    assert await _labels(client, db_async, never_approved) == []
    # The first correction anybody gets, so the first letter.
    assert await _labels(client, db_async, correction) == ["COR CCA"]


@pytest.mark.usefixtures("incoming", "recipients")
async def test_the_number_in_the_wis2_file_counts_every_replaced_entry(
    send_client: Client, db_async: AsyncSession
) -> None:
    """The one place where the two differ, on purpose. Readers of the email get their
    first correction. The number in the file is the count of replaced entries, and the
    check of WMO's network looks for that number (``network_seen``)."""
    client, _ = send_client
    report = await send_tests.save(client)
    await _accept(client, report)
    await publisher.process_due_publications(
        session=db_async, config=sends.wis2box_settings
    )
    never_approved = await _replace(client, report, "0290")
    correction = await _replace(client, never_approved, "0291")
    await _accept(client, correction)

    assert await _labels(client, db_async, correction) == ["COR CCA"]
    file = (
        await db_async.scalars(
            select(ERegisterSend).where(
                ERegisterSend.observation_id == UUID(correction),
                ERegisterSend.target == TARGET_WIS2,
            )
        )
    ).one()
    assert file.detail["correction"] is True
    assert file.detail["correction_indicator"] == "CCB"
    [values] = csv.DictReader(io.StringIO(file.detail["content"]))
    assert values["update_sequence_number"] == "2"


@pytest.mark.usefixtures("incoming", "recipients")
async def test_the_letter_counts_the_reports_that_went_out(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    draft = await send_tests.save(client)
    report = await _replace(client, draft, "0290")
    await _accept(client, report)
    first = await _replace(client, report, "0291")
    await _accept(client, first)
    second = await _replace(client, first, "0292")
    await _accept(client, second)

    assert await _labels(client, db_async, report) == ["plain"]
    assert await _labels(client, db_async, first) == ["COR CCA"]
    assert await _labels(client, db_async, second) == ["COR CCB"]


@pytest.mark.usefixtures("recipients")
async def test_a_resend_keeps_the_label_of_the_first_time(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    report = await send_tests.save(client)
    await _accept(client, report)
    await _email_again(client, report)
    assert await _labels(client, db_async, report) == ["plain", "plain"]

    correction = await _replace(client, report, "0290")
    await _accept(client, correction)
    await _email_again(client, correction)
    assert await _labels(client, db_async, correction) == ["COR CCA", "COR CCA"]


@pytest.mark.parametrize(
    ("first", "second", "label"),
    [
        (("pending", False, 0), ("pending", False, 0), "COR CCA"),
        (("sent", False, 1), ("failed", False, 1), "COR CCA"),
        (("failed", True, 2), ("failed", False, 1), "COR CCA"),
        # One of the tries can have arrived although each ended in an error.
        (("failed", False, 6), ("failed", False, 1), "COR CCA"),
        (("failed", False, 1), ("failed", False, 1), "COR CCA"),
        (("failed", False, 0), ("failed", False, 0), "plain"),
        (("skipped", False, 0), ("skipped", False, 0), "plain"),
    ],
    ids=[
        "waits",
        "one-got-it",
        "tries-again",
        "given-up",
        "unknown",
        "never-tried",
        "stopped",
    ],
)
@pytest.mark.usefixtures("recipients")
async def test_an_email_counts_when_somebody_got_it_or_still_can(
    send_client: Client,
    db_async: AsyncSession,
    first: tuple[str, bool, int],
    second: tuple[str, bool, int],
    label: str,
) -> None:
    client, _ = send_client
    report = await send_tests.save(client)
    await _accept(client, report)
    await _settle(db_async, report, first, second)
    correction = await _replace(client, report, "0290")
    await _accept(client, correction)

    assert await _labels(client, db_async, correction) == [label]


@pytest.mark.usefixtures("recipients")
async def test_an_email_whose_record_was_cleaned_up_counts_as_sent(
    send_client: Client, db_async: AsyncSession
) -> None:
    """Nobody can tell any more. Two reports for one hour without the label are worse."""
    client, _ = send_client
    report = await send_tests.save(client)
    await _accept(client, report)
    await db_async.execute(
        delete(OutboundEmail).where(
            OutboundEmail.id.in_(await _email_ids(db_async, report))
        )
    )
    await db_async.commit()
    correction = await _replace(client, report, "0290")
    await _accept(client, correction)

    assert await _labels(client, db_async, correction) == ["COR CCA"]


async def test_an_approved_report_that_could_not_be_handed_over_does_not_count(
    send_client: Client, db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = send_client
    monkeypatch.setattr(sends.eregister_settings, "OBS_RECIPIENTS", "")
    report = await send_tests.save(client)
    await _accept(client, report)
    monkeypatch.setattr(sends.eregister_settings, "OBS_RECIPIENTS", "a@gms.test")
    correction = await _replace(client, report, "0290")
    await _accept(client, correction)

    assert await _labels(client, db_async, correction) == ["plain"]


# --- a letter is never used twice -------------------------------------------------------


@pytest.mark.usefixtures("recipients")
async def test_the_letter_goes_on_after_a_label_of_the_old_rule(
    send_client: Client, db_async: AsyncSession
) -> None:
    """Before #3041 a report that replaced an unsent draft went out as CCA."""
    client, _ = send_client
    draft = await send_tests.save(client)
    report = await _replace(client, draft, "0290")
    await _accept(client, report)
    row = (
        await db_async.scalars(
            select(ERegisterSend).where(
                ERegisterSend.observation_id == UUID(report),
                ERegisterSend.target == TARGET_EMAIL,
            )
        )
    ).one()
    row.detail = {**row.detail, "correction": True, "correction_indicator": "CCA"}
    await db_async.commit()

    correction = await _replace(client, report, "0291")
    await _accept(client, correction)

    assert await _labels(client, db_async, correction) == ["COR CCB"]


@pytest.mark.usefixtures("recipients")
async def test_a_first_report_that_fails_later_does_not_give_its_letter_back(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    report = await send_tests.save(client)
    await _accept(client, report)
    first = await _replace(client, report, "0290")
    await _accept(client, first)
    assert await _labels(client, db_async, first) == ["COR CCA"]
    # The first report waited when it was corrected. Now it is refused everywhere.
    await _settle(db_async, report, ("failed", False, 1), ("failed", False, 1))

    await _email_again(client, first)
    assert await _labels(client, db_async, first) == ["COR CCA", "COR CCA"]
    second = await _replace(client, first, "0291")
    await _accept(client, second)
    assert await _labels(client, db_async, second) == ["COR CCB"]


@pytest.mark.usefixtures("recipients")
async def test_a_correction_that_was_emailed_and_then_rejected_counts(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, user = send_client
    report = await send_tests.save(client)
    await _accept(client, report)
    rejected = await _replace(client, report, "0290")
    await _accept(client, rejected)
    assert await _labels(client, db_async, rejected) == ["COR CCA"]
    await _reject(client, db_async, user, rejected)
    state = await send_tests._state_and_notes(report)
    assert state["state"] == "accepted"

    correction = await _replace(client, report, "0291")
    await _accept(client, correction)

    assert await _labels(client, db_async, correction) == ["COR CCB"]


@pytest.mark.usefixtures("recipients")
async def test_a_new_entry_after_a_rejected_report_that_went_out_corrects_it(
    send_client: Client, db_async: AsyncSession
) -> None:
    """Nothing links the two in the register. Readers still get two reports."""
    client, user = send_client
    report = await send_tests.save(client)
    await _accept(client, report)
    await _reject(client, db_async, user, report)
    new_entry = await send_tests.save(client)
    await _accept(client, new_entry)

    assert new_entry != report
    assert await _labels(client, db_async, new_entry) == ["COR CCA"]


@pytest.mark.parametrize(
    ("air_temp", "label"),
    [("0290", "COR CCA"), (None, "plain")],
    ids=["edited", "unchanged"],
)
@pytest.mark.usefixtures("recipients")
async def test_a_second_email_of_an_entry_keeps_the_label_only_with_the_same_report(
    send_client: Client, db_async: AsyncSession, air_temp: str | None, label: str
) -> None:
    """An email that one address refused counts as failed, so the entry can be opened
    again, edited in place and approved. Whoever got the first one gets another report."""
    client, user = send_client
    report = await send_tests.save(client)
    await _accept(client, report)
    await _settle(db_async, report, ("sent", False, 1), ("failed", False, 1))
    assert await _labels(client, db_async, report) == ["plain"]
    await send_tests.as_staff(db_async)
    opened = await client.post(
        send_tests.qc_url(report, "reopen"), json={"reason": "Look again"}
    )
    assert opened.status_code == 200, opened.text
    app.dependency_overrides[get_browser_or_token_user] = lambda: user
    if air_temp:
        body = {**send_tests.FULL_ROW, "air_temp": air_temp}
        edited = await client.post(
            send_tests.OBS_URL,
            json=send_tests.record(body={**body, "source": "eregister-workbook"}),
        )
        assert (edited.status_code, edited.json().get("id")) == (200, report)
    await _accept(client, report)
    assert await _labels(client, db_async, report) == ["plain", label]

    await _email_again(client, report)
    assert await _labels(client, db_async, report) == ["plain", label, label]


# --- what happens at the same moment ----------------------------------------------------


Change = Callable[[str], Awaitable[None]]


async def _replaced(observation: str) -> None:
    await send_tests.set_state(observation, "superseded")


async def _edited(observation: str) -> None:
    body: dict[str, Any] = {**send_tests.FULL_ROW, "air_temp": "0290"}
    await send_tests.set_body(observation, body)


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        (_replaced, "A superseded observation cannot be sent"),
        (_edited, "The observation changed while it was being queued"),
    ],
    ids=["replaced", "edited"],
)
@pytest.mark.usefixtures("recipients")
async def test_an_email_that_waited_looks_at_its_report_again(
    send_client: Client, db_async: AsyncSession, change: Change, reason: str
) -> None:
    client, _ = send_client
    report = await send_tests.save(client, accepted=True)
    # Somebody works on this hour, as a correction being saved does.
    await sends.lock_wis2_hour(db_async, "78958", send_tests.OBSERVED)
    emailing = asyncio.create_task(client.post(send_tests.qc_url(report, "email")))
    await wait_until_blocked()
    await change(report)
    await db_async.commit()
    answer = await asyncio.wait_for(emailing, 20)

    assert answer.status_code == 409, answer.text
    assert answer.json()["detail"] == reason
    assert (await db_async.scalars(select(OutboundEmail))).all() == []


@pytest.mark.usefixtures("incoming", "recipients")
async def test_an_approval_that_waited_too_long_says_what_did_not_go_out(
    send_client: Client, db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The approval is saved, so it answers as such and the history holds the rest."""
    client, _ = send_client
    report = await send_tests.save(client)
    lock = sends.lock_wis2_hour

    async def little_patience(
        session: AsyncSession, station_id: str, observed_at: datetime
    ) -> None:
        await session.execute(text("SET LOCAL statement_timeout = '100ms'"))
        await lock(session, station_id, observed_at)

    # Somebody works on this hour for longer than a query may take.
    await lock(db_async, "78958", send_tests.OBSERVED)
    with monkeypatch.context() as busy:
        busy.setattr(sends, "lock_wis2_hour", little_patience)
        await _accept(client, report)
    await db_async.commit()

    listed = await client.get(send_tests.qc_url(report, "sends"))
    history = {
        sent["target"]: (sent["status"], sent["last_error"])
        for sent in listed.json()["sends"]
    }
    stopped = ("failed", sends.HAND_OFF_STOPPED_MESSAGE)
    assert history == {"wis2": stopped, "email": stopped}
    assert (await send_tests._state_and_notes(report))["state"] == "accepted"
    assert (await db_async.scalars(select(OutboundEmail))).all() == []
    by_hand = await client.post(send_tests.qc_url(report, "email"))
    assert by_hand.status_code == 202, by_hand.text


@pytest.mark.usefixtures("incoming")
async def test_a_file_that_was_delivered_meanwhile_counts(
    send_client: Client, db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The session can hold the send rows from before the delivery."""
    client, _ = send_client
    monkeypatch.setattr(sends.eregister_settings, "OBS_RECIPIENTS", "")
    monkeypatch.setattr(sends.eregister_settings, "SEND_REQUIRE_ACCEPTED", False)
    report = await send_tests.save(client)
    await _accept(client, report)
    waiting = (
        await db_async.scalars(
            select(ERegisterSend).where(
                ERegisterSend.observation_id == UUID(report),
                ERegisterSend.target == TARGET_WIS2,
            )
        )
    ).one()
    assert waiting.status == "queued"
    async with async_session_factory() as worker:
        await worker.execute(
            update(ERegisterSend)
            .where(ERegisterSend.id == waiting.id)
            .values(status="sent")
        )
        await worker.commit()
    correction = await _replace(client, report, "0290")
    register = await anext(app.dependency_overrides[get_session]())
    item = await sends.load_sendable(register, UUID(correction))

    label = await sends.email_indicator(db_async, item, UUID(correction), "AAXX")

    assert label == "CCA"


@pytest.mark.usefixtures("recipients")
async def test_a_mail_that_left_meanwhile_is_not_marked_as_stopped(
    send_client: Client, db_async: AsyncSession
) -> None:
    """Switching a station off stops only what still waits."""
    client, _ = send_client
    report = await send_tests.save(client)
    await _accept(client, report)
    left, waits = await _email_ids(db_async, report)
    row = (
        await db_async.scalars(
            select(ERegisterSend).where(
                ERegisterSend.observation_id == UUID(report),
                ERegisterSend.target == TARGET_EMAIL,
            )
        )
    ).one()
    # The session holds both mails as they were before the worker sent the first.
    held = (
        await db_async.scalars(
            select(OutboundEmail).where(OutboundEmail.id.in_([left, waits]))
        )
    ).all()
    assert {mail.status for mail in held} == {"pending"}
    async with async_session_factory() as worker:
        await worker.execute(
            update(OutboundEmail)
            .where(OutboundEmail.id == left)
            .values(status="sent", sent_at=utc_now())
        )
        await worker.commit()

    await sends._skip_undelivered_mail(db_async, row)
    await db_async.commit()

    stored = await db_async.execute(
        select(OutboundEmail.id, OutboundEmail.status).where(
            OutboundEmail.id.in_([left, waits])
        )
    )
    assert dict(stored.tuples().all()) == {left: "sent", waits: "skipped"}
