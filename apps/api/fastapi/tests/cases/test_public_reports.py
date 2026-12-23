"""The public report form: no sign-in, one 404, stranger's text, anonymous means anonymous
(#1878)."""

import hashlib
import io
import logging
from collections.abc import Callable
from typing import Any

import httpx
import pytest
from PIL import Image
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import rate_limit
from src.cases import report_public, report_public_router
from src.cases.hazard_models import PublicReport, ReportPlace
from src.organisations.models import OrganisationStatus, PlatformOrganisation
from src.rate_limit import _parse_visitor_ip, limiter
from src.storage import service as storage
from src.storage.models import OrgUpload
from tests.cases.hazard_support import Crew, make_crew
from tests.cases.test_cases_safety import API

pytestmark = pytest.mark.asyncio

SETTINGS = f"{API}/report-settings"
PLACES = f"{API}/report-places"
SEEN_FROM = "203.0.113.77"
AGENT = "ZzProbeBrowser/9.9 (unique-agent-text)"


@pytest.fixture(autouse=True)
def visitor_address(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        rate_limit,
        "_trusted_visitor_ip",
        lambda request, **_k: _parse_visitor_ip(
            request.headers.get("x-test-address", SEEN_FROM)
        ),
    )


class Shelf:
    """Fake object storage: records what was written and deleted."""

    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}
        self.deleted: list[str] = []

    def put_object(self, key: str, data: bytes, **_k: Any) -> None:
        self.objects[key] = data

    def delete_object(self, key: str) -> None:
        self.deleted.append(key)
        self.objects.pop(key, None)


@pytest.fixture
def shelf(monkeypatch: pytest.MonkeyPatch) -> Shelf:
    shelf = Shelf()
    monkeypatch.setattr(storage.storage_service, "put_object", shelf.put_object)
    monkeypatch.setattr(storage.storage_service, "delete_object", shelf.delete_object)
    return shelf


@pytest.fixture(autouse=True)
def turnstile(monkeypatch: pytest.MonkeyPatch) -> list[str | None]:
    seen: list[str | None] = []

    async def fake(_request: Any, token: str | None, **_k: Any) -> None:
        session = _k.get("session")
        if session is not None:
            assert not session.in_transaction(), "Turnstile asked inside a transaction"
        seen.append(token)

    monkeypatch.setattr(report_public_router, "require_turnstile", fake)
    return seen


async def open_place(
    client: httpx.AsyncClient, crew: Crew, *, anonymous: bool = False
) -> str:
    owner = crew.h(crew.owner)
    put = await client.put(
        SETTINGS,
        headers=owner,
        json={"allow_public": True, "allow_anonymous": anonymous},
    )
    assert put.status_code == 200, put.text
    made = await client.post(PLACES, headers=owner, json={"name": "Gate 1"})
    assert made.status_code == 201, made.text
    return str(made.json()["code"])


def route(code: str) -> str:
    return f"/api/v1/cases/public/report-places/{code}"


def good(**extra: str) -> dict[str, str]:
    return {
        "words": "Loose cable across the walkway",
        "name": "Test Person",
        "contact": "person@example.com",
        **extra,
    }


async def send(
    client: httpx.AsyncClient,
    code: str,
    fields: dict[str, str],
    *,
    photo: bytes | None = None,
    headers: dict[str, str] | None = None,
) -> httpx.Response:
    files: dict[str, Any] = {k: (None, v) for k, v in fields.items()}
    if photo is not None:
        files["photo"] = ("p.jpg", photo, "image/jpeg")
    return await client.post(
        f"{route(code)}/reports",
        files=files,
        headers={"user-agent": AGENT, **(headers or {})},
    )


async def stored(db: AsyncSession) -> list[PublicReport]:
    db.expire_all()
    return list((await db.scalars(select(PublicReport))).all())


def jpeg_with_camera_data() -> bytes:
    image = Image.new("RGB", (32, 24), "teal")
    exif = Image.Exif()
    exif[0x010F] = "CameraMakerZz"
    exif[0x8825] = {1: "N", 2: (12.0, 3.0, 4.0)}
    out = io.BytesIO()
    image.save(out, format="JPEG", exif=exif)
    return out.getvalue()


# --- the info route and the single 404 ------------------------------------------------


async def test_the_form_page_gives_only_what_the_form_needs(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    got = await async_client.get(route(code))
    assert got.status_code == 200, got.text
    body = got.json()
    assert set(body) == {
        "organisation_name",
        "place_name",
        "name_required",
        "photo_accepted",
    }
    assert body["place_name"] == "Gate 1"
    assert body["name_required"] is True
    assert isinstance(body["photo_accepted"], bool)


async def _same_404(response: httpx.Response, reference: httpx.Response) -> None:
    assert response.status_code == 404
    assert response.content == reference.content
    drop = {"date", "content-length", "x-request-id"}
    a = {k: v for k, v in response.headers.items() if k not in drop}
    b = {k: v for k, v in reference.headers.items() if k not in drop}
    assert a == b


async def test_every_reason_the_form_is_not_available_is_one_and_the_same_404(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    unknown = await async_client.get(route("A" * 22))
    assert unknown.status_code == 404
    unknown_post = await send(async_client, "A" * 22, good())

    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    owner = crew.h(crew.owner)

    async def both() -> None:
        await _same_404(await async_client.get(route(code)), unknown)
        await _same_404(await send(async_client, code, good()), unknown_post)

    # the place switched off
    place = (await async_client.get(PLACES, headers=owner)).json()[0]
    off = await async_client.patch(
        f"{PLACES}/{place['id']}", headers=owner, json={"is_active": False}
    )
    assert off.status_code == 200, off.text
    await both()
    await async_client.patch(
        f"{PLACES}/{place['id']}", headers=owner, json={"is_active": True}
    )
    assert (await async_client.get(route(code))).status_code == 200

    # reports without sign-in switched off
    await async_client.put(
        SETTINGS, headers=owner, json={"allow_public": False, "allow_anonymous": False}
    )
    await both()
    await async_client.put(
        SETTINGS, headers=owner, json={"allow_public": True, "allow_anonymous": False}
    )
    assert (await async_client.get(route(code))).status_code == 200

    # the organisation suspended
    org = await db_async.get(PlatformOrganisation, crew.org_id)
    assert org is not None
    org.status = OrganisationStatus.SUSPENDED.value
    await db_async.commit()
    await both()
    org.status = OrganisationStatus.ACTIVE.value
    await db_async.commit()
    assert (await async_client.get(route(code))).status_code == 200

    assert await stored(db_async) == []


async def test_an_entitlement_switched_off_gives_the_same_404(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    unknown = await async_client.get(route("B" * 22))
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    await db_async.execute(
        text(
            "UPDATE org.organisation_app SET enabled = false "
            "WHERE organisation_id = :o AND app_key = 'safety'"
        ),
        {"o": crew.org_id},
    )
    await db_async.commit()
    await _same_404(await async_client.get(route(code)), unknown)


# --- who is signed in is never asked ----------------------------------------------


async def test_an_authorization_header_changes_nothing(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    plain = await async_client.get(route(code))
    for header in (
        {"authorization": "Bearer not-a-token"},
        {"authorization": "Basic zzz"},
        {"authorization": ""},
    ):
        again = await async_client.get(route(code), headers=header)
        assert (again.status_code, again.json()) == (plain.status_code, plain.json())
        sent = await send(async_client, code, good(), headers=header)
        assert sent.status_code == 202, sent.text
    bad = await send(
        async_client, "C" * 22, good(), headers={"authorization": "Bearer x"}
    )
    assert bad.status_code == 404
    rows = await stored(db_async)
    assert len(rows) == 3
    assert all(row.sorted_at is None for row in rows)


# --- the fields -------------------------------------------------------------------


async def test_a_good_report_is_accepted_stored_to_sort_and_answers_only_received(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    turnstile: list[str | None],
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    sent = await send(
        async_client,
        code,
        good(where="Near the gate", when="2026-12-01T10:00:00Z", turnstile_token="tok"),
    )
    assert sent.status_code == 202, sent.text
    assert sent.json() == {"received": True}
    assert turnstile == ["tok"]
    (row,) = await stored(db_async)
    assert row.status == "to_sort"
    assert row.organisation_id == crew.org_id
    assert row.where_detail == "Near the gate"
    assert (row.reporter_name, row.reporter_contact) == (
        "Test Person",
        "person@example.com",
    )


@pytest.mark.parametrize(
    ("fields", "named"),
    [
        ({"words": ""}, "words"),
        ({"words": "x" * 5001}, "words"),
        ({"words": "<script>alert(1)</script>"}, "words"),
        ({"where": "<b>here</b>"}, "where"),
        ({"where": "y" * 201}, "where"),
        ({"contact": "not a contact"}, "contact"),
        ({"name": "<img src=x>"}, "name"),
        ({"when": "2999-01-01T00:00:00Z"}, "when"),
        ({"when": "yesterday-ish"}, "when"),
    ],
)
async def test_a_stranger_s_text_is_bounded_and_never_html(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    turnstile: list[str | None],
    fields: dict[str, str],
    named: str,
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    sent = await send(async_client, code, good(**fields))
    assert sent.status_code == 422, sent.text
    assert named in sent.text
    for value in fields.values():
        assert not value or value not in sent.text  # never repeats the value
    assert await stored(db_async) == []
    assert turnstile == []


async def test_a_name_and_contact_are_required_unless_anonymous_is_allowed(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew, anonymous=False)
    for fields in (
        {"words": "x words"},
        {"words": "x words", "name": "Test Person"},
        {"words": "x words", "anonymous": "true"},
    ):
        assert (await send(async_client, code, fields)).status_code == 422
    assert await stored(db_async) == []


async def test_an_anonymous_report_keeps_no_name_even_if_one_was_sent(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew, anonymous=True)
    caplog.set_level(logging.DEBUG)
    sent = await send(
        async_client,
        code,
        good(anonymous="true", turnstile_token="tok"),
        headers={"x-test-address": SEEN_FROM},
    )
    assert sent.status_code == 202, sent.text
    (row,) = await stored(db_async)
    assert (row.reporter_name, row.reporter_contact) == (None, None)

    everything = ""
    for table in (
        "cases.public_report",
        "org.upload",
        "audit_entry",
        "platform.outbox",
        "notification",
        "notification_occurrence",
        "notification_delivery",
    ):
        query = text(f"SELECT t::text FROM {table} t")  # noqa: S608
        rows = (await db_async.execute(query)).all()
        everything += "\n".join(r[0] for r in rows)
    everything += caplog.text
    for secret in (
        SEEN_FROM,
        AGENT,
        "ZzProbeBrowser",
        "Test Person",
        "person@example.com",
    ):
        assert secret not in everything, secret
    hashed = hashlib.sha256(SEEN_FROM.encode()).hexdigest()
    assert hashed not in everything


async def test_the_honeypot_answers_the_same_and_stores_nothing(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    turnstile: list[str | None],
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    sent = await send(async_client, code, good(website="http://spam.example.com"))
    assert sent.status_code == 202
    assert sent.json() == {"received": True}
    assert await stored(db_async) == []
    assert turnstile == []


# --- the body ---------------------------------------------------------------------


async def test_a_body_without_a_length_or_too_large_is_refused_before_it_is_read(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)

    async def chunks() -> Any:
        yield b"--x--"

    headers = {"content-type": "multipart/form-data; boundary=x"}
    chunked = await async_client.post(
        f"{route(code)}/reports", content=chunks(), headers=headers
    )
    assert chunked.status_code == 411
    big = await async_client.post(
        f"{route(code)}/reports",
        content=b"x" * (report_public.MAX_BODY_BYTES + 1),
        headers=headers,
    )
    assert big.status_code == 413
    assert await stored(db_async) == []


# --- Turnstile --------------------------------------------------------------------


async def test_turnstile_is_asked_after_the_place_with_no_transaction_open(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    turnstile: list[str | None],
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    assert (await send(async_client, "D" * 22, good())).status_code == 404
    assert turnstile == []  # an unknown code never reaches Turnstile
    assert (
        await send(async_client, code, good(turnstile_token="t1"))
    ).status_code == 202
    assert turnstile == ["t1"]


async def test_a_rejected_token_stores_nothing(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    shelf: Shelf,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.turnstile import VerificationFailedError

    async def refuse(*_a: Any, **_k: Any) -> None:
        raise VerificationFailedError

    monkeypatch.setattr(report_public_router, "require_turnstile", refuse)
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    sent = await send(async_client, code, good(), photo=jpeg_with_camera_data())
    assert sent.status_code == 400
    assert await stored(db_async) == []
    assert shelf.objects == {}


# --- the photo --------------------------------------------------------------------


async def test_a_photo_is_written_anew_without_place_or_camera_data(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    shelf: Shelf,
) -> None:
    raw = jpeg_with_camera_data()
    assert b"CameraMakerZz" in raw
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    sent = await send(async_client, code, good(), photo=raw)
    assert sent.status_code == 202, sent.text
    (key, data) = next(iter(shelf.objects.items()))
    assert b"CameraMakerZz" not in data
    assert not Image.open(io.BytesIO(data)).getexif()
    (row,) = await stored(db_async)
    upload = await db_async.get(OrgUpload, row.photo_file_id)
    assert upload is not None
    assert (upload.object_key, upload.status, upload.purpose) == (
        key,
        "complete",
        "safety-report-photo",
    )
    assert upload.created_by_user_id is None


async def test_a_file_that_is_not_a_picture_is_refused_and_nothing_is_stored(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    shelf: Shelf,
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    sent = await send(async_client, code, good(), photo=b"%PDF-1.4 not a picture")
    assert sent.status_code == 422, sent.text
    assert await stored(db_async) == []
    assert shelf.objects == {}


async def test_a_picture_with_too_many_pixels_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    shelf: Shelf,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from dataclasses import replace

    purposes = dict(report_public.uploads.PURPOSES)
    purposes["safety-report-photo"] = replace(
        purposes["safety-report-photo"], max_pixels=100
    )
    monkeypatch.setattr(report_public.uploads, "PURPOSES", purposes)
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    sent = await send(async_client, code, good(), photo=jpeg_with_camera_data())
    assert sent.status_code == 422, sent.text
    assert shelf.objects == {}
    assert await stored(db_async) == []


async def test_a_place_switched_off_meanwhile_gives_the_404_and_the_photo_goes(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    shelf: Shelf,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)

    async def switch_off(*_a: Any, **_k: Any) -> None:
        await db_async.execute(update(ReportPlace).values(is_active=False))
        await db_async.commit()

    monkeypatch.setattr(report_public_router, "require_turnstile", switch_off)
    sent = await send(async_client, code, good(), photo=jpeg_with_camera_data())
    assert sent.status_code == 404
    assert await stored(db_async) == []
    assert shelf.objects == {}
    assert len(shelf.deleted) == 1
    assert (await db_async.scalars(select(OrgUpload))).all() == []


# --- limits -----------------------------------------------------------------------


async def test_the_address_limit_is_enforced_before_any_work(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    turnstile: list[str | None],
    monkeypatch: pytest.MonkeyPatch,
    patch_limiter_hit: Callable[..., None],
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    monkeypatch.setattr(limiter, "enabled", True)
    patch_limiter_hit(lambda *_a, **_k: False)
    sent = await send(async_client, code, good())
    assert sent.status_code == 429
    assert (await async_client.get(route(code))).status_code == 429
    assert await stored(db_async) == []
    assert turnstile == []


async def test_the_form_declares_its_limits_and_keeps_the_code_out_of_the_store() -> (
    None
):
    declared = {
        str(item.limit)
        for limits in vars(limiter)["_route_limits"].values()
        for item in limits
        if item.scope and str(item.scope).startswith("cases-public-report")
    }
    # Per visitor only: colleagues behind one airport address share nothing else.
    assert declared == {"60 per 1 minute", "10 per 1 minute", "60 per 1 hour"}
    assert not hasattr(report_public_router, "place_key")


async def test_three_people_behind_one_address_at_one_place_all_get_through(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    for _ in range(3):
        sent = await send(
            async_client, code, good(), headers={"x-test-address": SEEN_FROM}
        )
        assert sent.status_code == 202, sent.text
    assert len(await stored(db_async)) == 3


async def test_a_place_takes_a_bounded_number_of_saved_reports_and_refusals_do_not_count(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    shelf: Shelf,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.turnstile import VerificationFailedError

    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    monkeypatch.setattr(report_public, "PLACE_SAVED_PER_HOUR", 2)
    good_check = report_public_router.require_turnstile

    async def refuse(*_a: Any, **_k: Any) -> None:
        raise VerificationFailedError

    monkeypatch.setattr(report_public_router, "require_turnstile", refuse)
    for _ in range(4):
        assert (await send(async_client, code, good())).status_code == 400
    monkeypatch.setattr(report_public_router, "require_turnstile", good_check)
    assert (await send(async_client, code, good())).status_code == 202
    assert (await send(async_client, code, good())).status_code == 202
    over = await send(async_client, code, good(), photo=jpeg_with_camera_data())
    assert over.status_code == 429
    assert len(await stored(db_async)) == 2
    assert shelf.objects == {}  # the photo of the refused report went
    assert len(shelf.deleted) == 1


async def test_a_photo_that_cannot_be_stored_gives_503_and_saves_nothing(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from botocore.exceptions import EndpointConnectionError

    def down(*_a: Any, **_k: Any) -> None:
        raise EndpointConnectionError(endpoint_url="http://storage.example.com")

    monkeypatch.setattr(storage.storage_service, "put_object", down)
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    sent = await send(async_client, code, good(), photo=jpeg_with_camera_data())
    assert sent.status_code == 503
    assert "without it" in sent.json()["detail"]
    assert await stored(db_async) == []
    assert (await send(async_client, code, good())).status_code == 202
