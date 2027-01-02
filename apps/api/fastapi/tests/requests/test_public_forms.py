"""The public side: open forms, sending a request, looking up its state (#1892)."""

import json
import logging
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import turnstile
from src.notifications.models import OutboundEmail
from src.organisations.models import OrganisationStatus, PlatformOrganisation
from src.outbox import Outbox
from src.requests import kinds
from src.requests.public import MAX_CONFIRMATIONS_A_DAY
from src.utils.timezones import local_today
from tests.requests.support import API, COMING, DETAILS, PAST, form, open_desk, site_of


async def _mail(db: AsyncSession, address: str) -> list[OutboundEmail]:
    rows = await db.scalars(
        select(OutboundEmail).where(OutboundEmail.to_email == address)
    )
    return list(rows.all())


@pytest.mark.parametrize("kind", sorted(DETAILS))
async def test_every_kind_is_stored_and_answers_a_reference(
    async_client: httpx.AsyncClient, db_async: AsyncSession, kind: str
) -> None:
    desk = await open_desk(db_async, async_client)
    sent = await desk.send(kind)
    assert sent.status_code == 201, sent.text
    body = sent.json()
    assert set(body) == {"reference", "kind", "state", "received_at"}
    assert (body["kind"], body["state"]) == (kind, "new")
    reader = (
        await desk.member("requests-footage", "requests-approver")
        if kind == "footage"
        else desk.owner_headers
    )
    listed = await async_client.get(f"{API}/org/requests", headers=reader)
    (row,) = listed.json()["data"]
    assert row["reference"] == body["reference"]
    read = await async_client.get(f"{API}/org/requests/{row['id']}", headers=reader)
    details = read.json()["details"]
    assert {**DETAILS[kind], "kind": kind}.items() <= details.items()
    assert read.json()["needs_approval"] is (
        kind in {"filming", "late_opening", "cold_storage", "footage"}
    )


@pytest.mark.parametrize("kind", ["noise", "footage"])
async def test_occurrence_must_have_passed_but_a_retry_still_works(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
) -> None:
    desk = await open_desk(db_async, async_client)
    day = local_today()
    body = form(kind)
    body["details"]["occurred_on"] = day.isoformat()
    url = f"{API}/public/{desk.site_key}/requests"
    # 12:00 UTC is 08:00 in Grenada, before both fixture times.
    noon = datetime(day.year, day.month, day.day, 12, tzinfo=UTC)
    monkeypatch.setattr(kinds, "utc_now", lambda: noon)
    assert (await async_client.post(url, json=body)).status_code == 422
    monkeypatch.setattr(kinds, "utc_now", lambda: noon + timedelta(hours=2))
    sent = await async_client.post(url, json=body)
    assert sent.status_code == 201
    monkeypatch.setattr(kinds, "local_today", lambda: day + timedelta(days=366))
    assert (await async_client.post(url, json=body)).json() == sent.json()


async def test_the_sender_gets_the_reference_and_nobody_mails_the_senders_words(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    payload = form("lost_property", name="Mallory Visit-my-shop")
    sent = await desk.client.post(
        f"{API}/public/{desk.site_key}/requests", json=payload
    )
    reference = sent.json()["reference"]
    inbox = (await site_of(db_async, desk.site_key)).contact_recipient
    assert inbox is not None
    to_sender = await _mail(db_async, payload["email"])
    to_staff = await _mail(db_async, inbox)
    assert len(to_sender) == len(to_staff) == 1
    for mail in (*to_sender, *to_staff):
        text = mail.subject + json.dumps(mail.props)
        assert (reference in text) is (mail in to_sender)
        assert mail.dedupe_key is not None
        assert "Mallory" not in text
        assert "backpack" not in text
        assert mail.organisation_id == desk.org_id
    assert payload["email"] not in json.dumps(to_staff[0].props)
    assert "Lost property" not in to_staff[0].subject + json.dumps(to_staff[0].props)
    # The outbox names the mail by id and holds nothing of the sender.
    queued = await db_async.scalars(
        select(Outbox).where(
            Outbox.payload["outbound_email_id"].astext.in_(
                [str(mail.id) for mail in (*to_sender, *to_staff)]
            )
        )
    )
    payloads = json.dumps([row.payload for row in queued.all()])
    assert payload["email"] not in payloads
    assert "Mallory" not in payloads


async def test_one_address_is_not_flooded_with_confirmations(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    address = form()["email"]
    for _ in range(MAX_CONFIRMATIONS_A_DAY + 2):
        assert (await desk.send("feedback", email=address)).status_code == 201
    assert len(await _mail(db_async, address)) == MAX_CONFIRMATIONS_A_DAY


async def test_nothing_is_public_until_the_organisation_opens_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client, open_kinds=("feedback",))
    offered = await async_client.get(f"{API}/public/{desk.site_key}/forms")
    assert offered.json() == {
        "kinds": ["feedback"],
        "airports": [],
        "retention_days": 180,
    }
    assert (await desk.send("feedback")).status_code == 201
    for kind in ("filming", "noise", "footage"):
        assert (await desk.send(kind)).status_code == 404


async def test_a_site_that_takes_no_requests_is_404_on_every_route(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    not_entitled = await open_desk(db_async, async_client, apps=())
    no_contact = await open_desk(db_async, async_client, accepts_contact=False)
    suspended = await open_desk(db_async, async_client)
    organisation = await db_async.get(PlatformOrganisation, suspended.org_id)
    assert organisation is not None
    organisation.status = OrganisationStatus.SUSPENDED.value
    await db_async.commit()
    lookup = {"reference": "REQ-2222-2222-2222", "email": "a@example.com"}
    for key in (
        not_entitled.site_key,
        no_contact.site_key,
        suspended.site_key,
        "no-such-site",
    ):
        base = f"{API}/public/{key}"
        answers = (
            await async_client.get(f"{base}/forms"),
            await async_client.post(f"{base}/requests", json=form()),
            await async_client.post(f"{base}/status", json=lookup),
        )
        for answer in answers:
            assert answer.status_code == 404
            assert answer.json() == {"detail": "Site not found"}


async def test_the_airport_is_asked_only_where_there_is_a_choice(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    two = await open_desk(db_async, async_client, airports=("North", "South"))
    assert (await two.send("feedback", airport="North")).status_code == 201
    assert (await two.send("feedback")).status_code == 422
    assert (await two.send("feedback", airport="East")).status_code == 422
    one = await open_desk(db_async, async_client)
    assert (await one.send("feedback", airport="North")).status_code == 422


@pytest.mark.parametrize(
    ("kind", "change"),
    [
        ("noise", {"occurred_on": COMING}),
        ("noise", {"heard_at": "24:00"}),
        ("noise", {"frequency": " "}),
        ("noise", {"operator": "Example Air"}),
        ("footage", {"occurred_on": COMING}),
        ("footage", {"to_time": "09:46"}),
        ("footage", {"to_time": "08:45"}),
        ("footage", {"to_time": "08:44"}),
        ("footage", {"in_footage": ""}),
        ("footage", {"case_reference": "x" * 81}),
        ("footage", {"identity_document": "extra"}),
        ("lost_property", {"lost_on": COMING}),
        ("lost_property", {"description": "a\x00bcdef"}),
        ("assistance", {"travel_date": PAST}),
        ("assistance", {"needs": []}),
        ("assistance", {"diagnosis": "not asked for"}),
        ("assistance", {"note": "x" * 201}),
        ("filming", {"end_date": PAST}),
        ("late_opening", {"expected_time": "25:00"}),
        ("cold_storage", {"min_temperature_c": 10}),
        ("cold_storage", {"goods": "x" * 301}),
        # Invisible padding does not make an answer long enough.
        ("lost_property", {"description": "ab" + "\u200b" * 10}),
    ],
)
async def test_a_wrong_answer_is_refused_and_not_stored(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    kind: str,
    change: dict[str, Any],
) -> None:
    desk = await open_desk(db_async, async_client)
    refused = await desk.send(kind, details={"kind": kind, **DETAILS[kind], **change})
    assert refused.status_code == 422, refused.text
    listed = await async_client.get(f"{API}/org/requests", headers=desk.owner_headers)
    assert listed.json()["count"] == 0


@pytest.mark.parametrize(
    ("kind", "field", "sign"),
    [("lost_property", "lost_on", -1), ("assistance", "travel_date", 1)],
)
async def test_a_date_is_at_most_a_year_away(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    kind: str,
    field: str,
    sign: int,
) -> None:
    """The site's page has the same limit (``apps/web/mbia/src/lib/requests.ts``)."""
    desk = await open_desk(db_async, async_client)
    for days, status in ((365, 201), (366, 422)):
        day = (local_today() + timedelta(days=sign * days)).isoformat()
        details = {"kind": kind, **DETAILS[kind], field: day}
        answer = await desk.send(kind, details=details)
        assert answer.status_code == status, answer.text


async def test_lookup_answers_state_and_date_only(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    payload = form("assistance")
    url = f"{API}/public/{desk.site_key}"
    sent = await async_client.post(f"{url}/requests", json=payload)
    found = await async_client.post(
        f"{url}/status",
        json={
            "reference": sent.json()["reference"].lower(),
            "email": payload["email"].upper(),
        },
    )
    assert found.status_code == 200
    assert found.json() == {
        "state": "new",
        "decision": None,
        "state_changed_at": sent.json()["received_at"],
    }


async def test_lookup_never_confirms_a_reference_or_an_email(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    other = await open_desk(db_async, async_client)
    payload = form()
    url = f"{API}/public/{desk.site_key}"
    reference = (await async_client.post(f"{url}/requests", json=payload)).json()[
        "reference"
    ]
    probes = (
        (url, reference, "stranger@example.com"),
        (url, "REQ-2222-2222-2222", payload["email"]),
        (url, "REQ-2222-2222-2222", "stranger@example.com"),
        # The right pair on another organisation's site.
        (f"{API}/public/{other.site_key}", reference, payload["email"]),
    )
    answers = [
        await async_client.post(
            f"{base}/status", json={"reference": ref, "email": email}
        )
        for base, ref, email in probes
    ]
    assert {answer.status_code for answer in answers} == {404}
    assert len({answer.text for answer in answers}) == 1


async def test_the_bot_check_guards_sending_and_looking_up(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    desk = await open_desk(db_async, async_client)
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_ENABLED", True)
    monkeypatch.setattr(
        turnstile.turnstile_settings, "TURNSTILE_SECRET_KEY", "turnstile-test-secret-01"
    )
    monkeypatch.setattr(
        turnstile,
        "_transport",
        httpx.MockTransport(lambda _: httpx.Response(200, json={"success": False})),
    )
    base = f"{API}/public/{desk.site_key}"
    lookup = {"reference": "REQ-2222-2222-2222", "email": "a@example.com"}
    for path, body in (("requests", form()), ("status", lookup)):
        for token in ({}, {"turnstile_token": "bad"}):
            refused = await async_client.post(f"{base}/{path}", json={**body, **token})
            assert refused.status_code == 400
            assert refused.json() == {"detail": "Verification failed"}
    listed = await async_client.get(f"{API}/org/requests", headers=desk.owner_headers)
    assert listed.json()["count"] == 0


async def test_logs_hold_nothing_of_the_sender(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.requests import public

    records: list[logging.LogRecord] = []

    class Keep(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            records.append(record)

    logger = logging.getLogger("tests.requests.public")
    logger.setLevel(logging.DEBUG)
    logger.addHandler(Keep())
    monkeypatch.setattr(public, "logger", logger)
    desk = await open_desk(db_async, async_client)
    payload = form()
    sent = await async_client.post(
        f"{API}/public/{desk.site_key}/requests", json=payload
    )
    assert records
    written = " ".join(str(vars(record)) for record in records)
    for secret in (payload["email"], payload["name"], sent.json()["reference"]):
        assert secret not in written
