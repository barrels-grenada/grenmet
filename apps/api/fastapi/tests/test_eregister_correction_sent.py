"""The email says COR and CCA only when it corrects a report that went out (#3041).

The label itself is #4107. An entry that replaced a draft nobody received is the first
report of its hour and carries no label. A report that went out is found through every
entry that replaced it since, and the letter counts the reports readers got.
"""

import csv
import io
import re
from pathlib import Path
from uuid import UUID

import httpx
import pytest
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.eregister import publisher, sends
from src.eregister.models import TARGET_EMAIL, TARGET_WIS2, ERegisterSend
from src.notifications.models import OutboundEmail
from src.utils.datetime import utc_now
from tests import test_eregister_send as send_tests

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
        (("pending", False), ("pending", False), "COR CCA"),
        (("sent", False), ("failed", False), "COR CCA"),
        (("failed", True), ("failed", False), "COR CCA"),
        (("failed", False), ("failed", False), "plain"),
        (("skipped", False), ("skipped", False), "plain"),
    ],
    ids=["waits", "one-of-two-got-it", "tries-again", "nobody-got-it", "stopped"],
)
@pytest.mark.usefixtures("recipients")
async def test_an_email_counts_when_somebody_got_it_or_still_can(
    send_client: Client,
    db_async: AsyncSession,
    first: tuple[str, bool],
    second: tuple[str, bool],
    label: str,
) -> None:
    client, _ = send_client
    report = await send_tests.save(client)
    await _accept(client, report)
    mails = await _email_ids(db_async, report)
    for mail, (status, tries_again) in zip(mails, (first, second), strict=True):
        await db_async.execute(
            update(OutboundEmail)
            .where(OutboundEmail.id == mail)
            .values(status=status, next_retry_at=utc_now() if tries_again else None)
        )
    await db_async.commit()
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
