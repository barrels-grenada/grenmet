"""An observation email that does not get through, and one whose report was replaced.

The email is useful for one hour. Duty staff hear after about 15 minutes of failed tries,
and again when it was not sent. A correction stops the waiting email of the report it
replaces, and never so that an address gets neither.
"""

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import httpx
import pytest
from resend.exceptions import ResendError, ValidationError
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import email as email_module
from src import outbox
from src import recipients as mail_recipients
from src.auth.models import RoleAssignmentScope, User
from src.database import async_session_factory
from src.email_config import email_settings
from src.eregister import gms_sweeps, sends
from src.eregister.models import TARGET_EMAIL, ERegisterSend
from src.notifications import dispatch, gms, usefulness
from src.notifications import service as notification_service
from src.notifications.models import Notification, OutboundEmail
from src.outbox import Outbox
from src.utils.datetime import utc_now
from tests import test_eregister_send as send_tests
from tests.factories import assign_role, make_role_with_permission, make_user
from tests.test_eregister_correction_sent import _accept, _labels, _replace

send_client = send_tests.send_client
recipients = send_tests.recipients

Client = tuple[httpx.AsyncClient, User]
pytestmark = pytest.mark.usefixtures("production_delivery", "recipients")
TOPICS = [notification_service.EMAIL_DELIVER]


class Provider:
    """Takes mail, or is down."""

    def __init__(self) -> None:
        self.down = True
        self.got: list[tuple[str, str]] = []
        self.texts: list[str] = []

    def __call__(self, **mail: Any) -> None:
        if self.down:
            raise ResendError(500, "HttpClientError", "timed out", "")
        self.got.append((mail["email_to"], mail["subject"].split()[0]))
        self.texts.append(mail["html_content"])


@pytest.fixture
def provider(monkeypatch: pytest.MonkeyPatch) -> Provider:
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "noreply@example.com")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    taker = Provider()
    monkeypatch.setattr(email_module, "send_email", taker)
    return taker


@pytest.fixture
async def duty(db_async: AsyncSession) -> User:
    role, _ = await make_role_with_permission(db_async, "eregister.send")
    user = await make_user(db_async)
    await assign_role(db_async, user=user, role=role, scope=RoleAssignmentScope.ALL)
    await db_async.commit()
    return user


async def _emailed(client: httpx.AsyncClient, db: AsyncSession) -> ERegisterSend:
    observation = await send_tests.save(client, accepted=True)
    answer = await client.post(send_tests.qc_url(observation, "email"))
    assert answer.status_code == 202, answer.text
    return await _log(db, observation)


async def _log(db: AsyncSession, observation: str) -> ERegisterSend:
    row = await db.scalar(
        select(ERegisterSend)
        .where(
            ERegisterSend.observation_id == UUID(observation),
            ERegisterSend.target == TARGET_EMAIL,
        )
        .execution_options(populate_existing=True)
    )
    assert row is not None
    return row


async def _mails(db: AsyncSession, log: ERegisterSend) -> list[OutboundEmail]:
    ids = [UUID(value) for value in log.detail["email_ids"]]
    rows = await db.scalars(
        select(OutboundEmail)
        .where(OutboundEmail.id.in_(ids))
        .order_by(OutboundEmail.to_email)
        .execution_options(populate_existing=True)
    )
    return list(rows)


async def _age(db: AsyncSession, log: ERegisterSend, minutes: int) -> None:
    """The email was queued so many minutes ago."""
    await db.refresh(log)
    queued = utc_now() - timedelta(minutes=minutes)
    until = queued + timedelta(hours=1)
    log.created_at = queued
    log.detail = {**log.detail, "useful_until": until.isoformat()}
    for message in await db.scalars(
        select(Outbox)
        .where(Outbox.dedupe_key.in_(log.detail["email_ids"]))
        .execution_options(populate_existing=True)
    ):
        message.payload = {**message.payload, **usefulness.entry(until)}
    await db.commit()


async def _sweep() -> None:
    """As the worker does it, in a session of its own."""
    async with async_session_factory() as session:
        await gms_sweeps.observation_email_waiting(session)
        await session.commit()
        await gms_sweeps.send_failed(session)
        await session.commit()


async def _told(db: AsyncSession, user: User) -> list[tuple[str, str]]:
    rows = await db.scalars(
        select(Notification)
        .where(
            Notification.recipient_user_id == user.id,
            Notification.event_key == gms.SEND_FAILED,
        )
        .order_by(Notification.created_at)
    )
    return [(row.title, row.body) for row in rows]


async def _drain(now: datetime | None = None) -> None:
    moment = now or utc_now() + timedelta(seconds=1)
    async with async_session_factory() as session:
        await outbox.drain(session, now=moment, only_topics=TOPICS)


async def test_an_observation_email_is_useful_for_the_time_of_the_setting(
    send_client: Client, db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sends.eregister_settings, "OBS_EMAIL_USEFUL_MINUTES", 90)
    log = await _emailed(send_client[0], db_async)

    messages = await db_async.scalars(
        select(Outbox).where(Outbox.dedupe_key.in_(log.detail["email_ids"]))
    )
    limits = {usefulness.from_payload(message.payload) for message in messages}
    assert limits == {sends.useful_until(log)}
    [limit] = limits
    assert limit is not None
    assert timedelta(minutes=89) < limit - utc_now() <= timedelta(minutes=90)


async def test_duty_hears_while_the_tries_go_on_and_again_when_not_sent(
    send_client: Client, db_async: AsyncSession, provider: Provider, duty: User
) -> None:
    log = await _emailed(send_client[0], db_async)
    await _drain()
    await _age(db_async, log, 14)
    await _sweep()
    assert await _told(db_async, duty) == []

    await _age(db_async, log, 16)
    for _ in range(2):  # the second run says nothing new
        await _sweep()
        [(title, body)] = await _told(db_async, duty)
    assert title == "Send failed: observation email, still trying"
    until = sends.useful_until(log)
    assert until is not None
    assert f"keeps trying until {until:%H:%M} UTC" in body
    assert "retry" not in body
    assert (await _log(db_async, str(log.observation_id))).status == "queued"

    # The hour is over, and the outbox has not come round to these mails since.
    await _age(db_async, log, 66)
    for _ in range(2):
        await _sweep()
        [_, (title, body)] = await _told(db_async, duty)
    assert title == "Send failed: observation email"
    assert "was NOT sent, and the system has stopped trying." in body
    assert "climate record" in body
    assert "choose Email observation" in body

    # And it stays so: a provider that is back gets nothing.
    provider.down = False
    await _drain(utc_now() + timedelta(hours=5))
    assert provider.got == []


async def test_an_email_that_got_through_is_not_reported(
    send_client: Client, db_async: AsyncSession, provider: Provider, duty: User
) -> None:
    provider.down = False
    log = await _emailed(send_client[0], db_async)
    await _drain()
    await _age(db_async, log, 66)

    await _sweep()

    assert (await _log(db_async, str(log.observation_id))).status == "sent"
    assert await _told(db_async, duty) == []


@pytest.mark.parametrize("refused", [False, True], ids=["timeout", "refusal"])
async def test_the_correction_label_after_a_single_failed_attempt(
    send_client: Client,
    db_async: AsyncSession,
    provider: Provider,
    monkeypatch: pytest.MonkeyPatch,
    refused: bool,
) -> None:
    client, _ = send_client
    original = await _emailed(client, db_async)
    await _age(db_async, original, 59)
    provider.down = False

    def failed(**mail: Any) -> None:
        if refused:
            raise ValidationError("Invalid recipient", "validation_error", 422)
        provider(**mail)
        raise httpx.ReadTimeout("The provider did not answer in time")

    with monkeypatch.context() as patch:
        patch.setattr(email_module, "send_email", failed)
        await _drain()

    assert sorted(provider.got) == (
        [] if refused else [("a@gms.test", "SYNOP"), ("b@gms.test", "SYNOP")]
    )
    assert {
        (mail.status, mail.attempts) for mail in await _mails(db_async, original)
    } == {("failed", 1)}
    correction = await _replace(client, str(original.observation_id), "0290")
    await _accept(client, correction)

    assert await _labels(client, db_async, correction) == [
        "plain" if refused else "COR CCA"
    ]


async def test_the_notice_counts_the_addresses_that_got_nothing(
    send_client: Client, db_async: AsyncSession, duty: User
) -> None:
    log = await _emailed(send_client[0], db_async)
    first, second = await _mails(db_async, log)
    first.status, first.sent_at = "sent", utc_now()
    second.status, second.last_error = "failed", "Delivery failed: ValidationError"
    await db_async.commit()

    await _sweep()

    [(_, body)] = await _told(db_async, duty)
    assert "Email reached 1 of 2 recipients (1 failed)" in body
    assert "It then goes to every address again." in body
    assert "@" not in body


async def test_an_email_a_test_environment_holds_is_no_fault(
    send_client: Client, db_async: AsyncSession, duty: User
) -> None:
    log = await _emailed(send_client[0], db_async)
    for mail in await _mails(db_async, log):
        mail.status, mail.last_error = "skipped", mail_recipients.HELD
    await db_async.commit()

    await _sweep()

    row = await _log(db_async, str(log.observation_id))
    assert (row.status, row.refused_by_policy) == ("failed", True)
    assert row.last_error == mail_recipients.HELD
    assert await _told(db_async, duty) == []


# ── A correction and the waiting email of the report it replaces ──────────────


async def _original_and_correction(client: httpx.AsyncClient) -> tuple[str, str]:
    """Both approved, the original's email still waiting after a failed try."""
    original = await send_tests.save(client)
    await _accept(client, original)
    await _drain()
    correction = await _replace(client, original, "0290")
    return original, correction


async def test_a_correction_stops_the_waiting_original(
    send_client: Client, db_async: AsyncSession, provider: Provider, duty: User
) -> None:
    client, _ = send_client
    original, correction = await _original_and_correction(client)
    # Not approved yet: the original is still the report of this hour.
    assert "replaced_email_ids" not in (await _log(db_async, original)).detail

    await _accept(client, correction)
    provider.down = False
    await _drain(utc_now() + timedelta(minutes=30))

    assert sorted(provider.got) == [("a@gms.test", "COR"), ("b@gms.test", "COR")]
    old = await _log(db_async, original)
    assert {mail.status for mail in await _mails(db_async, old)} == {"skipped"}
    await _age(db_async, old, 66)
    await _sweep()
    old = await _log(db_async, original)
    assert (old.status, old.last_error) == ("failed", sends.REPLACED_MAIL)
    assert old.refused_by_policy
    # WIS2 is not configured in this test, and that is told as always.
    assert {title for title, _ in await _told(db_async, duty)} == {
        "Send failed: WIS2 publication"
    }


async def test_a_correction_stops_a_base_format_original(
    send_client: Client, db_async: AsyncSession, provider: Provider
) -> None:
    client, _ = send_client
    original = await send_tests.save(client)
    await _accept(client, original)
    old = await _log(db_async, original)
    for mail in await _mails(db_async, old):
        mail.dedupe_key = None
    old.detail = {
        k: v for k, v in old.detail.items() if k not in {"report", "useful_until"}
    }
    queued = await db_async.scalars(
        select(Outbox).where(Outbox.dedupe_key.in_(old.detail["email_ids"]))
    )
    for message in queued:
        message.payload = {
            k: v for k, v in message.payload.items() if k != "useless_after"
        }
    await db_async.commit()
    correction = await _replace(client, original, "0290")
    async with async_session_factory() as worker:
        # A running worker prevents the hand-off from holding the outbox rows.
        locked = await worker.scalars(
            select(Outbox.id)
            .where(Outbox.dedupe_key.in_(old.detail["email_ids"]))
            .with_for_update()
        )
        assert len(locked.all()) == 2
        await _accept(client, correction)

    provider.down = False
    await _drain()
    assert len(provider.got) == 2
    assert {mail.status for mail in await _mails(db_async, old)} == {"skipped"}
    current = await _log(db_async, correction)
    assert {mail.status for mail in await _mails(db_async, current)} == {"sent"}


# ── Emails that a server from before the time limit left in the queue ─────────


WARMER = {**send_tests.FULL_ROW, "air_temp": "0290"}


async def _queued_before(
    db: AsyncSession,
    observation: str,
    *,
    minutes: int,
    label: str = "first",
    row: dict[str, str] | None = None,
    to: tuple[str, ...] = ("a@gms.test", "b@gms.test"),
) -> ERegisterSend:
    """An email as that server queued it, for an observation of so many minutes ago:
    no limit, no key of its own, and no note on other emails of the hour."""
    report = sends.encode.synop_tac(
        sends.encode.workbook_from_body(row or send_tests.FULL_ROW)
    )
    mails = [
        notification_service.enqueue_email(
            session=db,
            to_email=address,
            kind="broadcast",
            subject=f"{label} 78958",
            transactional=True,
            html=report,
        )
        for address in to
    ]
    await db.flush()
    ids = [str(mail.id) for mail in mails]
    for message in await db.scalars(select(Outbox).where(Outbox.dedupe_key.in_(ids))):
        message.payload = {
            k: v for k, v in message.payload.items() if k != "useless_after"
        }
    log = ERegisterSend(
        observation_id=UUID(observation),
        station_id="78958",
        observed_at=utc_now() - timedelta(minutes=minutes),
        target=TARGET_EMAIL,
        status="queued",
        recipients=len(mails),
        detail={
            "email_ids": ids,
            "correction": False,
            "correction_indicator": None,
            "report": report,
        },
    )
    db.add(log)
    await db.commit()
    return log


@pytest.mark.parametrize("minutes", [55, 61])
async def test_an_email_without_a_limit_counts_from_the_observation(
    send_client: Client,
    db_async: AsyncSession,
    provider: Provider,
    duty: User,
    minutes: int,
) -> None:
    observation = await send_tests.save(send_client[0], accepted=True)
    log = await _queued_before(db_async, observation, minutes=minutes)
    provider.down = False
    await _drain()
    await _sweep()

    await db_async.refresh(log)
    told = await _told(db_async, duty)
    if minutes < 60:
        assert sorted(provider.got) == [
            ("a@gms.test", "first"),
            ("b@gms.test", "first"),
        ]
        assert (log.status, told) == ("sent", [])
    else:
        assert provider.got == []
        assert (log.status, log.last_error) == ("failed", sends.OUT_OF_TIME)
        [(_, body)] = told
        assert "was NOT sent" in body


async def test_an_email_without_a_limit_ends_when_the_register_cannot_be_read(
    send_client: Client,
    db_async: AsyncSession,
    provider: Provider,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    observation = await send_tests.save(send_client[0], accepted=True)
    await _queued_before(db_async, observation, minutes=61)

    async def fails(*_: Any) -> None:
        raise RuntimeError("no register")

    monkeypatch.setattr(sends, "_observation_state", fails)
    provider.down = False
    await _drain()
    assert provider.got == []


@pytest.mark.parametrize("to", [("a@gms.test", "b@gms.test"), ("a@gms.test",)])
async def test_an_original_stops_when_its_correction_was_queued_without_a_note(
    send_client: Client,
    db_async: AsyncSession,
    provider: Provider,
    duty: User,
    monkeypatch: pytest.MonkeyPatch,
    to: tuple[str, ...],
) -> None:
    client, _ = send_client
    original = await send_tests.save(client, accepted=True)
    old = await _queued_before(db_async, original, minutes=30)
    correction = await _replace(client, original, "0290")
    await _accept_without_email(client, correction, monkeypatch)
    await _queued_before(
        db_async, correction, minutes=30, label="second", row=WARMER, to=to
    )
    provider.down = False
    async with async_session_factory() as other:
        await sends.lock_wis2_hour(other, "78958", old.observed_at.replace(tzinfo=UTC))
        await _drain()
        # Somebody has the hour: the old values wait.
        assert ("a@gms.test", "first") not in provider.got
    await _drain(utc_now() + timedelta(minutes=30))
    await _sweep()

    left = {"b@gms.test"} - set(to)
    assert sorted(provider.got) == sorted(
        [(address, "second") for address in to] + [(a, "first") for a in left]
    )
    await db_async.refresh(old)
    assert old.last_error == (
        "Email reached 1 of 2 recipients (1 stopped)" if left else sends.REPLACED_MAIL
    )
    assert old.refused_by_policy
    # Only the approval that found no recipients is told.
    told = [body for title, body in await _told(db_async, duty) if "email" in title]
    assert all(sends.NO_RECIPIENTS_MESSAGE in body for body in told)


async def test_an_edited_entry_stops_its_own_email_queued_without_a_note(
    send_client: Client, db_async: AsyncSession, provider: Provider
) -> None:
    entry = await send_tests.save(send_client[0], accepted=True)
    await _queued_before(db_async, entry, minutes=30)
    await send_tests.set_body(entry, WARMER)
    await _queued_before(db_async, entry, minutes=30, label="second", row=WARMER)
    provider.down = False
    await _drain()
    assert sorted(provider.got) == [("a@gms.test", "second"), ("b@gms.test", "second")]


async def test_duty_hears_of_a_correction_that_was_queued_too_late(
    send_client: Client,
    db_async: AsyncSession,
    provider: Provider,
    duty: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    original = await send_tests.save(client, accepted=True)
    old = await _queued_before(db_async, original, minutes=61)
    # The hour of the register entry, which is long over too.
    old.observed_at = send_tests.OBSERVED.replace(tzinfo=None)
    await db_async.commit()
    correction = await _replace(client, original, "0290")
    await _accept_without_email(client, correction, monkeypatch)
    provider.down = False
    await _drain()
    await _drain()
    await _sweep()

    assert provider.got == []
    rows = await db_async.scalars(
        select(ERegisterSend)
        .where(ERegisterSend.observation_id == UUID(correction))
        .execution_options(populate_existing=True)
    )
    [new] = [row for row in rows if row.detail.get("email_ids")]
    assert (new.status, new.refused_by_policy) == ("failed", False)
    await db_async.refresh(old)
    assert old.last_error == sends.REPLACED_MAIL
    # One notice for the correction; the approval without recipients has its own.
    told = [
        body
        for title, body in await _told(db_async, duty)
        if "email" in title and sends.NO_RECIPIENTS_MESSAGE not in body
    ]
    assert len(told) == 1
    assert "was NOT sent" in told[0]


async def test_a_correction_nobody_emailed_takes_the_place_of_an_email_without_a_limit(
    send_client: Client,
    db_async: AsyncSession,
    provider: Provider,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    original = await send_tests.save(client, accepted=True)
    old = await _queued_before(db_async, original, minutes=30)
    correction = await _replace(client, original, "0290")
    await _accept_without_email(client, correction, monkeypatch)
    provider.down = False
    await _drain()
    await _drain()

    assert len(provider.got) == 2
    assert all("29.0 °C" in text for text in provider.texts)
    rows = await db_async.scalars(
        select(ERegisterSend).where(ERegisterSend.observation_id == UUID(correction))
    )
    [new] = [row for row in rows if row.detail.get("email_ids")]
    assert sends.useful_until(new) == old.observed_at + timedelta(minutes=60)


async def test_a_hand_off_that_stopped_halfway_is_done_by_the_next_try(
    send_client: Client,
    provider: Provider,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    _, correction = await _original_and_correction(client)
    replace_waiting = sends._replace_waiting_emails

    async def breaks(*args: Any) -> None:
        await replace_waiting(*args)
        raise sends.AppException("stopped before the commit", 409)

    with monkeypatch.context() as patch:
        patch.setattr(sends, "_replace_waiting_emails", breaks)
        await _accept(client, correction)
        provider.down = False
        await _drain(utc_now() + timedelta(minutes=30))
        assert provider.got == []  # still broken: the old values wait
    await _drain(utc_now() + timedelta(minutes=50))
    await _drain()

    assert sorted(provider.got) == [("a@gms.test", "COR"), ("b@gms.test", "COR")]


async def _accept_without_email(
    client: httpx.AsyncClient, observation: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The approval stands, but its email could not be queued."""
    with monkeypatch.context() as patch:
        patch.setattr(sends.eregister_settings, "OBS_RECIPIENTS", "")
        await _accept(client, observation)


@pytest.mark.parametrize("on_the_list", ["a@gms.test,b@gms.test", "a@gms.test"])
async def test_a_retry_sends_the_correction_that_was_never_emailed(
    send_client: Client,
    db_async: AsyncSession,
    provider: Provider,
    monkeypatch: pytest.MonkeyPatch,
    on_the_list: str,
) -> None:
    client, _ = send_client
    original, correction = await _original_and_correction(client)
    await _accept_without_email(client, correction, monkeypatch)
    monkeypatch.setattr(sends.eregister_settings, "OBS_RECIPIENTS", on_the_list)
    provider.down = False
    await _drain(utc_now() + timedelta(minutes=30))
    await _drain()

    # Each address once, also one that left the list while its email waited.
    assert sorted(provider.got) == [("a@gms.test", "COR"), ("b@gms.test", "COR")]
    assert all("29.0 °C" in text for text in provider.texts)
    old = await _log(db_async, original)
    assert {mail.status for mail in await _mails(db_async, old)} == {"skipped"}
    rows = await db_async.scalars(
        select(ERegisterSend).where(
            ERegisterSend.observation_id == UUID(correction),
            ERegisterSend.target == TARGET_EMAIL,
        )
    )
    [new] = [row for row in rows if row.detail.get("email_ids")]
    # The hour counts from the first email.
    assert new.detail["useful_until"] == old.detail["useful_until"]
    assert new.created_by == old.created_by


async def test_a_retry_sends_an_entry_that_was_edited_and_not_emailed_again(
    send_client: Client, provider: Provider
) -> None:
    client, _ = send_client
    entry = await send_tests.save(client)
    await _accept(client, entry)
    await _drain()
    await send_tests.set_body(entry, {**send_tests.FULL_ROW, "air_temp": "0290"})
    provider.down = False
    await _drain(utc_now() + timedelta(minutes=30))
    await _drain()

    assert sorted(provider.got) == [("a@gms.test", "COR"), ("b@gms.test", "COR")]
    assert all("29.0 °C" in text for text in provider.texts)


async def test_a_correction_nobody_approved_leaves_the_original_as_it_is(
    send_client: Client, provider: Provider
) -> None:
    await _original_and_correction(send_client[0])
    provider.down = False
    await _drain(utc_now() + timedelta(minutes=30))
    assert {label for _, label in provider.got} == {"SYNOP"}


async def test_the_old_values_wait_while_the_correction_is_being_corrected(
    send_client: Client, provider: Provider, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = send_client
    _, correction = await _original_and_correction(client)
    await _accept_without_email(client, correction, monkeypatch)
    second = await _replace(client, correction, "0280")
    provider.down = False
    await _drain(utc_now() + timedelta(minutes=30))
    assert provider.got == []

    await _accept_without_email(client, second, monkeypatch)
    await _drain(utc_now() + timedelta(minutes=50))
    await _drain()
    assert sorted(provider.got) == [("a@gms.test", "COR"), ("b@gms.test", "COR")]
    assert all("28.0 °C" in text for text in provider.texts)


async def test_the_old_values_wait_while_the_correction_cannot_be_queued(
    send_client: Client,
    db_async: AsyncSession,
    provider: Provider,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    original, correction = await _original_and_correction(client)
    await _accept_without_email(client, correction, monkeypatch)
    provider.down = False
    async with async_session_factory() as other:
        log = await _log(db_async, original)
        moment = log.observed_at.replace(tzinfo=UTC)
        await sends.lock_wis2_hour(other, log.station_id, moment)
        await _drain(utc_now() + timedelta(minutes=30))
        assert provider.got == []
    await _drain(utc_now() + timedelta(minutes=50))
    await _drain()
    assert sorted(provider.got) == [("a@gms.test", "COR"), ("b@gms.test", "COR")]


async def test_a_correction_found_after_the_hour_is_not_sent(
    send_client: Client,
    db_async: AsyncSession,
    provider: Provider,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    original, correction = await _original_and_correction(client)
    await _accept_without_email(client, correction, monkeypatch)
    await _age(db_async, await _log(db_async, original), 61)
    provider.down = False
    await _drain(utc_now() + timedelta(minutes=30))
    await _drain()
    assert provider.got == []


async def test_an_address_the_correction_does_not_go_to_keeps_the_original(
    send_client: Client,
    provider: Provider,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    _, correction = await _original_and_correction(client)
    monkeypatch.setattr(sends.eregister_settings, "OBS_RECIPIENTS", "a@gms.test")
    await _accept(client, correction)
    provider.down = False
    await _drain(utc_now() + timedelta(minutes=30))

    assert sorted(provider.got) == [("a@gms.test", "COR"), ("b@gms.test", "SYNOP")]


@pytest.mark.parametrize(
    ("arrives", "expected"), [(True, ["SYNOP", "COR"]), (False, ["COR"])]
)
async def test_an_original_being_sent_goes_out_and_a_failed_try_is_its_last(
    send_client: Client,
    db_async: AsyncSession,
    provider: Provider,
    monkeypatch: pytest.MonkeyPatch,
    arrives: bool,
    expected: list[str],
) -> None:
    """The correction is approved during the call to the provider. That email may arrive;
    when it does not, it is not tried again."""
    client, _ = send_client
    original = await send_tests.save(client)
    await _accept(client, original)
    old = await _log(db_async, original)
    correction = await _replace(client, original, "0290")
    monkeypatch.setattr(sends.eregister_settings, "OBS_RECIPIENTS", "a@gms.test")
    await db_async.execute(  # the second mail is of the same report, still waiting
        update(OutboundEmail)
        .where(OutboundEmail.id.in_([UUID(i) for i in old.detail["email_ids"]]))
        .values(to_email="a@gms.test")
    )
    await db_async.commit()
    run_send = email_module.run_send
    tries: list[str] = []

    async def during_the_send(sender: Any, **mail: Any) -> None:
        tries.append(mail["subject"].split()[0])
        if not await mail.pop("before_send")():  # the last check is behind us
            return
        if len(tries) == 1:
            await _accept(client, correction)
        provider.down = not arrives
        await run_send(sender, **mail)

    monkeypatch.setattr(email_module, "run_send", during_the_send)
    await _drain()  # the correction is queued after this run chose its mail
    # The first was on its way and got its try. The other was stopped before its own.
    assert tries == ["SYNOP"]

    arrives = True
    await _drain(utc_now() + timedelta(minutes=30))
    assert provider.got == [("a@gms.test", label) for label in expected]


async def test_a_check_that_fails_sends_the_email(
    send_client: Client,
    db_async: AsyncSession,
    provider: Provider,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _emailed(send_client[0], db_async)

    async def broken(*_args: Any) -> str | None:
        raise RuntimeError

    monkeypatch.setattr(sends, "replaced_reason", broken)
    provider.down = False
    await _drain()
    assert len(provider.got) == 2


async def _reject_after_reopening(client: httpx.AsyncClient, observation: str) -> None:
    for action in ("reopen", "reject"):
        answer = await client.post(
            send_tests.qc_url(observation, action), json={"reason": "Wrong after all"}
        )
        assert answer.status_code == 200, answer.text


@pytest.mark.parametrize("stop", ["reject", "replace"])
async def test_an_old_worker_cannot_claim_a_withdrawn_observation_email(
    send_client: Client, db_async: AsyncSession, stop: str
) -> None:
    client, _ = send_client
    original = await send_tests.save(client)
    await _accept(client, original)
    old = await _log(db_async, original)
    if stop == "reject":
        await _reject_after_reopening(client, original)
    else:
        correction = await _replace(client, original, "0290")
        await _accept(client, correction)

    async with async_session_factory() as worker:
        claimed = await worker.scalar(
            select(Outbox.id)
            .where(
                Outbox.topic == notification_service.EMAIL_DELIVER,
                Outbox.dedupe_key.in_(old.detail["email_ids"]),
                Outbox.status == "pending",
                Outbox.next_attempt_at <= utc_now() + timedelta(seconds=1),
            )
            .with_for_update(skip_locked=True)
        )
    assert claimed is None


async def test_reaccepting_a_rejected_observation_queues_new_mail(
    send_client: Client, provider: Provider, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = send_client
    monkeypatch.setattr(sends.eregister_settings, "OBS_RECIPIENTS", "a@gms.test")
    observation = await send_tests.save(client)
    await _accept(client, observation)
    await _reject_after_reopening(client, observation)
    reopened = await client.post(
        send_tests.qc_url(observation, "reopen"), json={"reason": "Checked again"}
    )
    assert reopened.status_code == 200, reopened.text
    await _accept(client, observation)

    provider.down = False
    await _drain()
    assert provider.got == [("a@gms.test", "SYNOP")]


async def _never_ran(*_args: object, **_kwargs: object) -> None:
    return None


@pytest.mark.parametrize("recovery", ["normal", "after sweep", "before sweep"])
async def test_a_rejected_correction_is_not_emailed_after_the_original_went_out(
    send_client: Client,
    db_async: AsyncSession,
    provider: Provider,
    monkeypatch: pytest.MonkeyPatch,
    recovery: str,
) -> None:
    client, _ = send_client
    original = await _emailed(client, db_async)
    provider.down = False
    await _drain()
    assert {mail.status for mail in await _mails(db_async, original)} == {"sent"}

    correction = await _replace(client, str(original.observation_id), "0290")
    await _accept(client, correction)
    with monkeypatch.context() as patch:
        if recovery != "normal":
            patch.setattr(sends, "release_held_wis2", _never_ran)
        await _reject_after_reopening(client, correction)

    if recovery == "after sweep":
        async with async_session_factory() as session:
            await gms_sweeps.run(session)
        # The sweep must stop it independently of the worker's register check.
        assert (await _log(db_async, correction)).detail.get("rejected") is True

    await _drain()
    assert sorted(provider.got) == [("a@gms.test", "SYNOP"), ("b@gms.test", "SYNOP")]
    rejected = await _log(db_async, correction)
    assert {mail.status for mail in await _mails(db_async, rejected)} == {"skipped"}


async def test_an_observation_rejected_while_its_email_is_prepared_is_not_sent(
    send_client: Client,
    db_async: AsyncSession,
    provider: Provider,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    log = await _emailed(send_client[0], db_async)
    render = dispatch._render_outbound

    async def rejected_meanwhile(row: OutboundEmail) -> tuple[str, str, str | None]:
        await send_tests.set_state(str(log.observation_id), "rejected")
        return await render(row)

    monkeypatch.setattr(dispatch, "_render_outbound", rejected_meanwhile)
    provider.down = False
    await _drain()

    assert provider.got == []
    assert {(mail.status, mail.last_error) for mail in await _mails(db_async, log)} == {
        ("skipped", sends.REJECTED_MAIL)
    }


async def test_a_correction_rejected_during_a_send_is_not_retried(
    send_client: Client,
    db_async: AsyncSession,
    provider: Provider,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    original = await _emailed(client, db_async)
    provider.down = False
    await _drain()
    correction = await _replace(client, str(original.observation_id), "0290")
    await _accept(client, correction)
    attempts: list[str] = []

    async def reject_during_send(_sender: object, **mail: Any) -> None:
        attempts.append(mail["email_to"])
        if len(attempts) == 1:
            # The drain holds the delivery row in one session. The reject commits
            # in the request's sessions without waiting for this provider call.
            await _reject_after_reopening(client, correction)
        raise httpx.ReadTimeout("The provider did not answer in time")

    monkeypatch.setattr(email_module, "run_send", reject_during_send)
    await _drain()
    await _drain(utc_now() + timedelta(minutes=30))

    assert len(attempts) == 1
    rejected = await _log(db_async, correction)
    assert {mail.status for mail in await _mails(db_async, rejected)} == {"skipped"}


@pytest.mark.parametrize("crash", [False, True])
async def test_a_rejected_correction_gives_the_waiting_original_its_place_back(
    send_client: Client,
    db_async: AsyncSession,
    provider: Provider,
    monkeypatch: pytest.MonkeyPatch,
    crash: bool,
) -> None:
    """Also when the server stops right after the register has saved the reject."""
    client, _ = send_client
    original, correction = await _original_and_correction(client)
    await _accept(client, correction)

    async with async_session_factory() as session:  # approved: nothing to return
        await gms_sweeps.run(session)
    assert "replaced_email_ids" in (await _log(db_async, original)).detail

    with monkeypatch.context() as patch:
        if crash:
            patch.setattr(sends, "release_held_wis2", _never_ran)
        await _reject_after_reopening(client, correction)
    if crash:
        async with async_session_factory() as session:
            await gms_sweeps.run(session)
    provider.down = False
    await _drain(utc_now() + timedelta(minutes=30))

    assert sorted(provider.got) == [("a@gms.test", "SYNOP"), ("b@gms.test", "SYNOP")]
    assert "replaced_email_ids" not in (await _log(db_async, original)).detail


@pytest.mark.parametrize("settled", [False, True])
async def test_duty_decides_when_the_original_was_already_stopped(
    send_client: Client,
    db_async: AsyncSession,
    provider: Provider,
    duty: User,
    settled: bool,
) -> None:
    """The correction went out and is rejected afterwards. Nobody has the right report."""
    client, _ = send_client
    original, correction = await _original_and_correction(client)
    await _accept(client, correction)
    provider.down = False
    await _drain(utc_now() + timedelta(minutes=30))
    if settled:
        await _sweep()
        assert (await _log(db_async, original)).refused_by_policy

    await _reject_after_reopening(client, correction)
    await _sweep()

    row = await _log(db_async, original)
    assert (row.status, row.refused_by_policy) == ("failed", False)
    told = [body for title, body in await _told(db_async, duty) if "email" in title]
    assert len(told) == 1
    assert "was NOT sent, and" in told[0]


@pytest.mark.usefixtures("provider")
async def test_duty_hears_of_an_address_the_correction_does_not_go_to(
    send_client: Client,
    db_async: AsyncSession,
    duty: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    original, correction = await _original_and_correction(client)
    monkeypatch.setattr(sends.eregister_settings, "OBS_RECIPIENTS", "a@gms.test")
    await _accept(client, correction)
    await _age(db_async, await _log(db_async, original), 16)
    await _sweep()
    titles = [title for title, _ in await _told(db_async, duty)]
    assert titles.count("Send failed: observation email, still trying") == 1


async def test_an_unknown_outcome_is_not_told_as_not_sent(
    send_client: Client, db_async: AsyncSession, duty: User
) -> None:
    log = await _emailed(send_client[0], db_async)
    for mail in await _mails(db_async, log):
        await db_async.delete(mail)
    await db_async.commit()

    await _sweep()

    [(_, body)] = await _told(db_async, duty)
    assert body.startswith("It is not known whether")
    assert "NOT sent" not in body


async def test_an_edited_original_returns_with_its_newest_report_only(
    send_client: Client, db_async: AsyncSession, provider: Provider
) -> None:
    """The first report was replaced by the edited one before the correction came."""
    client, _ = send_client
    original = await send_tests.save(client)
    await _accept(client, original)
    await _drain()
    await send_tests.set_body(original, {**send_tests.FULL_ROW, "air_temp": "0275"})
    again = await client.post(
        send_tests.qc_url(original, "email"), json={"resend": True}
    )
    assert again.status_code == 202, again.text
    correction = await _replace(client, original, "0290")
    await _accept(client, correction)
    await _reject_after_reopening(client, correction)

    provider.down = False
    await _drain(utc_now() + timedelta(minutes=30))

    assert len(provider.got) == 2  # one for each address
    rows = await db_async.scalars(
        select(ERegisterSend)
        .where(
            ERegisterSend.observation_id == UUID(original),
            ERegisterSend.target == TARGET_EMAIL,
        )
        .order_by(ERegisterSend.created_at)
        .execution_options(populate_existing=True)
    )
    first, second = rows.all()
    assert {mail.status for mail in await _mails(db_async, first)} == {"skipped"}
    assert {mail.status for mail in await _mails(db_async, second)} == {"sent"}


async def test_a_mail_stopped_before_any_try_reached_nobody(
    send_client: Client, db_async: AsyncSession
) -> None:
    log = await _emailed(send_client[0], db_async)
    for attempts, reason, received in (
        (1, sends.REPLACED_MAIL, []),
        (2, sends.REPLACED_MAIL, [log.id]),
        (0, sends.SWITCHED_OFF_ERROR, []),
        (1, sends.SWITCHED_OFF_ERROR, [log.id]),
    ):
        for mail in await _mails(db_async, log):
            mail.status, mail.attempts = "skipped", attempts
            mail.last_error = reason
        await db_async.flush()
        assert [row.id for row in await sends._received(db_async, [log])] == received


async def _edit_and_email(client: httpx.AsyncClient, entry: str, temp: str) -> None:
    await send_tests.set_body(entry, {**send_tests.FULL_ROW, "air_temp": temp})
    again = await client.post(send_tests.qc_url(entry, "email"), json={"resend": True})
    assert again.status_code == 202, again.text


@pytest.mark.parametrize("corrected", [False, True])
async def test_an_entry_edited_back_to_its_first_text_goes_out_once(
    send_client: Client, provider: Provider, corrected: bool
) -> None:
    client, _ = send_client
    entry = await send_tests.save(client)
    await _accept(client, entry)
    await _drain()
    await _edit_and_email(client, entry, "0275")
    await _edit_and_email(client, entry, send_tests.FULL_ROW["air_temp"])
    if corrected:
        correction = await _replace(client, entry, "0290")
        await _accept(client, correction)
        await _reject_after_reopening(client, correction)

    async with async_session_factory() as session:
        await gms_sweeps.run(session)
    provider.down = False
    await _drain(utc_now() + timedelta(minutes=30))

    assert sorted(address for address, _ in provider.got) == [
        "a@gms.test",
        "b@gms.test",
    ]


async def test_a_refused_hand_off_does_not_hide_the_original(
    send_client: Client, db_async: AsyncSession, provider: Provider
) -> None:
    client, _ = send_client
    original, correction = await _original_and_correction(client)
    log = await _log(db_async, original)
    db_async.add(
        ERegisterSend(
            observation_id=log.observation_id,
            station_id=log.station_id,
            observed_at=log.observed_at,
            target=TARGET_EMAIL,
            status="failed",
            detail={"refused": True, "policy": True},
            refused_by_policy=True,
            created_by=log.created_by,
        )
    )
    await db_async.commit()
    await _accept(client, correction)
    await _reject_after_reopening(client, correction)

    provider.down = False
    await _drain(utc_now() + timedelta(minutes=30))

    assert sorted(provider.got) == [("a@gms.test", "SYNOP"), ("b@gms.test", "SYNOP")]


async def test_a_new_correction_right_after_the_reject_keeps_its_place(
    send_client: Client,
    db_async: AsyncSession,
    provider: Provider,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """It is approved between the reject and the return of the original's emails."""
    client, _ = send_client
    original, first = await _original_and_correction(client)
    await _accept(client, first)
    release = sends.release_held_wis2

    async def after_a_new_correction(*args: Any, **kwargs: Any) -> None:
        monkeypatch.setattr(sends, "release_held_wis2", release)
        await _accept(client, await _replace(client, original, "0275"))
        await release(*args, **kwargs)

    monkeypatch.setattr(sends, "release_held_wis2", after_a_new_correction)
    await _reject_after_reopening(client, first)
    provider.down = False
    await _drain(utc_now() + timedelta(minutes=30))

    assert sorted(provider.got) == [("a@gms.test", "COR"), ("b@gms.test", "COR")]
    assert "replaced_email_ids" in (await _log(db_async, original)).detail
