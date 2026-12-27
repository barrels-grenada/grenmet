"""The public report form after the second review: a required form id, another content
under a used id, two taps, the months shown, codes that cannot exist, no address in the
limiter, a photo that cannot be deleted, bells for sorters only (#1878)."""

import logging
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from botocore.exceptions import EndpointConnectionError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import Request

from src import outbox, rate_limit
from src.audit.models import AuditEntry
from src.auth.models import RoleAssignmentScope
from src.cases import (
    photo_discard,
    report_alerts,
    report_public,
    report_public_router,
    report_retention,
)
from src.notifications.models import Notification, NotificationSetting
from src.organisations.models import MembershipRole
from src.organisations.service import add_member
from src.outbox import Outbox
from src.rate_limit import limiter
from src.staff.models import Organisation
from src.storage import service as storage
from src.turnstile import VerificationFailedError
from src.utils.datetime import utc_now
from tests.cases.hazard_support import make_crew
from tests.cases.test_cases_safety import API
from tests.cases.test_public_reports import (
    SEEN_FROM,
    Shelf,
    good,
    jpeg_with_camera_data,
    open_place,
    route,
    send,
    stored,
)
from tests.cases.test_report_alerts import message
from tests.factories import assign_role, make_role_with_permission, make_user

pytestmark = [pytest.mark.asyncio, pytest.mark.usefixtures("asked")]

REPORTS = f"{API}/reports"


@pytest.fixture(autouse=True)
def shelf(monkeypatch: pytest.MonkeyPatch) -> Shelf:
    shelf = Shelf()
    monkeypatch.setattr(storage.storage_service, "put_object", shelf.put_object)
    monkeypatch.setattr(storage.storage_service, "delete_object", shelf.delete_object)
    return shelf


@pytest.fixture
def asked(monkeypatch: pytest.MonkeyPatch) -> list[str | None]:
    """Turnstile that always passes and remembers each time it was asked."""
    seen: list[str | None] = []

    async def fake(_request: Any, token: str | None, **_k: Any) -> None:
        seen.append(token)

    monkeypatch.setattr(report_public_router, "require_turnstile", fake)
    return seen


# --- the form id is required, and another content under it is refused ----------------


async def test_a_report_without_a_form_id_is_a_422_with_a_plain_sentence(
    async_client: httpx.AsyncClient, db_async: AsyncSession, asked: list[str | None]
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    fields = good()
    del fields["submission_id"]
    sent = await send(async_client, code, fields)
    assert sent.status_code == 422
    assert "submission_id" in sent.json()["detail"]
    assert await stored(db_async) == []
    assert asked == []


async def test_the_same_id_with_another_content_is_refused_after_the_bot_check(
    async_client: httpx.AsyncClient, db_async: AsyncSession, asked: list[str | None]
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    one = str(uuid.uuid4())
    first = await send(async_client, code, good(submission_id=one, words="First"))
    assert first.status_code == 202
    assert len(asked) == 1
    other = await send(
        async_client,
        code,
        good(submission_id=one, words="Another"),
        photo=jpeg_with_camera_data(),
    )
    assert other.status_code == 409
    assert other.json()["detail"] == (
        "This form was sent already. Open the form again to send another report."
    )
    assert "First" not in other.text
    assert len(asked) == 2  # it went the normal way through the bot check
    rows = await stored(db_async)
    assert [r.words for r in rows] == ["First"]
    # The same content is still answered as before, without the bot check.
    again = await send(async_client, code, good(submission_id=one, words="First"))
    assert again.status_code == 202
    assert len(asked) == 2


async def test_a_report_whose_words_were_removed_counts_as_the_same_form(
    async_client: httpx.AsyncClient, db_async: AsyncSession, asked: list[str | None]
) -> None:
    crew = await make_crew(db_async)
    owner = crew.h(crew.owner)
    code = await open_place(async_client, crew)
    one = str(uuid.uuid4())
    assert (await send(async_client, code, good(submission_id=one))).status_code == 202
    report = (await stored(db_async))[0].id
    done = await async_client.post(
        f"{REPORTS}/{report}/erase",
        headers=owner,
        json={"reason": "asked"},
    )
    assert done.status_code == 200
    again = await send(async_client, code, good(submission_id=one))
    assert again.status_code == 202
    assert len(asked) == 1


@pytest.mark.parametrize("refusal", ["turnstile", "hour"])
async def test_a_second_tap_refused_by_a_used_token_is_answered_as_saved(
    refusal: str,
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    one = str(uuid.uuid4())
    assert (await send(async_client, code, good(submission_id=one))).status_code == 202
    real = report_public.find_submission
    calls = {"n": 0}

    async def blind_first(*args: Any, **kwargs: Any) -> Any:
        # The second tap looked before the first one was saved.
        calls["n"] += 1
        return None if calls["n"] == 1 else await real(*args, **kwargs)

    monkeypatch.setattr(report_public, "find_submission", blind_first)

    async def used(*_a: Any, **_k: Any) -> None:
        raise VerificationFailedError

    async def over(*_a: Any, **_k: Any) -> bool:
        return False

    if refusal == "turnstile":
        monkeypatch.setattr(report_public_router, "require_turnstile", used)
    else:
        monkeypatch.setattr(report_public_router, "hit_within", over)
    second = await send(async_client, code, good(submission_id=one))
    assert second.status_code == 202, second.text
    assert second.json() == {"received": True}
    assert len(await stored(db_async)) == 1
    # Another content under that id is still refused for what it is.
    calls["n"] = 0
    other = await send(async_client, code, good(submission_id=one, words="Another"))
    assert other.status_code == (400 if refusal == "turnstile" else 429)


# --- the months the form showed -------------------------------------------------------


async def test_the_report_keeps_the_smaller_of_the_months_shown_and_the_setting(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)  # the setting is 12
    kept: dict[str, int] = {}
    for label, months in (("shown3", "3"), ("shown24", "24"), ("none", "")):
        extra = {"contact_kept_months": months} if months else {}
        sent = await send(async_client, code, good(words=label, **extra))
        assert sent.status_code == 202, sent.text
    for row in await stored(db_async):
        kept[row.words or ""] = row.contact_kept_months
    assert kept == {"shown3": 3, "shown24": 12, "none": 12}
    for bad in ("0", "61", "many"):
        refused = await send(async_client, code, good(contact_kept_months=bad))
        assert refused.status_code == 422, bad


# --- a code no place can have ----------------------------------------------------------


@pytest.mark.parametrize("code", ["abc", "bad code!", "a" * 7, "ünïcode-code-1"])
async def test_a_code_no_place_can_have_is_the_same_404_and_counts_for_the_limit(
    code: str,
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    patch_limiter_hit: Any,
) -> None:
    crew = await make_crew(db_async)
    real = await open_place(async_client, crew)
    unknown = await async_client.get(route("Zz" * 20))
    assert unknown.status_code == 404
    shaped = await async_client.get(route(code))
    assert (shaped.status_code, shaped.json()) == (404, unknown.json())
    posted = await send(async_client, code, good())
    assert posted.status_code == 404
    # It spends the visitor's limit like any other attempt.
    monkeypatch.setattr(limiter, "enabled", True)
    patch_limiter_hit(lambda *_a, **_k: False)
    assert (await async_client.get(route(code))).status_code == 429
    assert (await async_client.get(route(real))).status_code == 429


# --- no address in the limiter ---------------------------------------------------------


def a_request(address: str) -> Request:
    return Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/",
            "headers": [],
            "client": (address, 1234),
        }
    )


async def test_the_opaque_key_is_not_an_address_and_changes_each_day(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    one = rate_limit.opaque_visitor(a_request("203.0.113.5"))
    assert "203.0.113.5" not in one
    assert one == rate_limit.opaque_visitor(a_request("203.0.113.5"))
    assert one != rate_limit.opaque_visitor(a_request("203.0.113.6"))
    monkeypatch.setattr(
        rate_limit, "utc_now", lambda: datetime(2031, 1, 1, 12, tzinfo=UTC)
    )
    assert one != rate_limit.opaque_visitor(a_request("203.0.113.5"))


async def test_a_passed_limit_leaves_no_address_in_the_log_or_the_store(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    monkeypatch.setattr(
        rate_limit,
        "_trusted_visitor_ip",
        lambda _request, **_k: rate_limit._parse_visitor_ip(SEEN_FROM),
    )
    monkeypatch.setattr(limiter, "enabled", True)
    caplog.set_level(logging.DEBUG)
    kept = {"website": "x", **good()}
    statuses = [(await send(async_client, code, kept)).status_code for _ in range(21)]
    assert statuses[-1] == 429, statuses
    assert SEEN_FROM not in caplog.text
    store: Any = limiter.limiter.storage
    if hasattr(store.storage, "scan_iter"):  # Redis
        found = [
            key.decode() if isinstance(key, bytes) else str(key)
            for key in store.storage.scan_iter(match=f"{store.key_prefix}*")
        ]
    else:  # the in-memory fallback
        found = [
            str(key)
            for name in ("storage", "events", "expirations")
            for key in dict(getattr(store, name, {}))
        ]
    # The keys of the form's own limits (the application-wide limit is another matter).
    keys = " ".join(key for key in found if "cases-public-report" in key)
    assert "cases-public-report" in keys  # the counters are really in this store
    assert SEEN_FROM not in keys
    limiter.reset()


# --- a photo that cannot be deleted is deleted later ------------------------------------


async def test_a_photo_of_an_unsaved_report_that_cannot_be_deleted_is_queued(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    shelf: Shelf,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)

    def down(_key: str) -> None:
        raise EndpointConnectionError(endpoint_url="http://storage.example.com")

    async def switch_off(*_args: Any, **_kwargs: Any) -> Any:
        # The delete fails from here on, and the report is not saved.
        monkeypatch.setattr(storage.storage_service, "delete_object", down)
        raise report_public.PublicNotAvailableError

    monkeypatch.setattr(report_public, "save_report", switch_off)
    sent = await send(async_client, code, good(), photo=jpeg_with_camera_data())
    assert sent.status_code == 404
    (key,) = shelf.objects
    rows = (
        await db_async.scalars(
            select(Outbox).where(Outbox.topic == photo_discard.TOPIC)
        )
    ).all()
    assert [r.payload for r in rows] == [{"key": key}]
    assert rows[0].organisation_id == crew.org_id
    # The handler fails while the storage is down (the outbox retries), then deletes.
    queued = outbox.OutboxMessage(
        id=rows[0].id,
        organisation_id=crew.org_id,
        topic=photo_discard.TOPIC,
        payload=rows[0].payload,
        dedupe_key=rows[0].dedupe_key,
        attempts=0,
    )
    with pytest.raises(EndpointConnectionError):
        await photo_discard.discard(db_async, queued)
    monkeypatch.setattr(storage.storage_service, "delete_object", shelf.delete_object)
    await photo_discard.discard(db_async, queued)
    assert shelf.objects == {}
    assert shelf.deleted == [key]


# --- bells for sorters only ------------------------------------------------------------


async def test_a_role_in_the_notification_settings_that_cannot_sort_gets_no_bell(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    owner_id = crew.owner.id
    code = await open_place(async_client, crew)
    outsider = await make_user(db_async)
    outsider_id = outsider.id
    await add_member(
        db_async,
        organisation_id=crew.org_id,
        user_id=outsider.id,
        role=MembershipRole.MEMBER,
    )
    db_async.add(Organisation(id=crew.org_id, code=crew.org_id, name="Airport"))
    await db_async.commit()
    role, _ = await make_role_with_permission(db_async, "hr.leave.read")
    await assign_role(
        db_async,
        user=outsider,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id=crew.org_id,
    )
    for event in ("cases.report_arrived", "cases.place_busy"):
        db_async.add(
            NotificationSetting(
                organisation_id=crew.org_id,
                event_key=event,
                enabled=True,
                email_enabled=True,
                recipient_roles=[role.name],
            )
        )
    await db_async.commit()
    assert (await send(async_client, code, good())).status_code == 202
    report = (await stored(db_async))[0]
    await report_alerts.report_arrived(db_async, message(crew, report.id))
    await report_alerts.place_busy(
        db_async,
        outbox.OutboxMessage(
            id=uuid.uuid4(),
            organisation_id=crew.org_id,
            topic=report_alerts.BUSY_TOPIC,
            payload={"place_id": report.place_id, "hour": "2026122009"},
            dedupe_key="x",
            attempts=0,
        ),
    )
    await db_async.commit()
    told = {
        n.recipient_user_id
        for n in (
            await db_async.scalars(
                select(Notification).where(Notification.organisation_id == crew.org_id)
            )
        ).all()
    }
    assert owner_id in told
    assert outsider_id not in told


async def test_the_contract_gives_the_photo_as_a_file() -> None:
    from src.main import app

    form = app.openapi()["components"]["schemas"]["PublicReportForm"]
    photo = form["properties"]["photo"]
    file_part = photo["anyOf"][0]
    assert file_part["contentMediaType"] == "application/octet-stream"
    assert file_part["maxLength"] == report_public.MAX_PHOTO_BYTES
    assert "submission_id" in form["required"]


# --- a commit whose outcome is unknown ------------------------------------------------


@pytest.mark.parametrize("case", ["saved", "not saved", "look-up fails"])
async def test_after_an_unclear_commit_the_photo_goes_only_when_no_report_names_it(
    case: str,
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    shelf: Shelf,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    fields, photo = good(), jpeg_with_camera_data()
    real_save, real_find = report_public.save_report, report_public.find_submission

    async def save(session: AsyncSession, **kwargs: Any) -> Any:
        saved = await real_save(session, **kwargs)
        real_commit = session.commit

        async def commit() -> None:
            monkeypatch.setattr(session, "commit", real_commit)
            if case != "not saved":
                await real_commit()
            if case == "look-up fails":
                monkeypatch.setattr(report_public, "find_submission", broken)
            raise ConnectionResetError("the answer to the commit was lost")

        monkeypatch.setattr(session, "commit", commit)
        return saved

    async def broken(*_a: Any, **_k: Any) -> Any:
        raise ConnectionResetError("no connection")

    monkeypatch.setattr(report_public, "save_report", save)
    with pytest.raises(ConnectionResetError):
        await send(async_client, code, fields, photo=photo)
    rows = await stored(db_async)
    if case == "not saved":
        assert (rows, shelf.objects) == ([], {})
        return
    assert len(rows) == 1
    assert rows[0].photo_file_id is not None
    assert len(shelf.objects) == 1
    # The person sends it again: it is there, once.
    monkeypatch.setattr(report_public, "save_report", real_save)
    monkeypatch.setattr(report_public, "find_submission", real_find)
    again = await send(async_client, code, fields, photo=photo)
    assert again.status_code == 202
    assert len(await stored(db_async)) == 1
    assert len(shelf.objects) == 1


async def test_a_repeat_after_the_contact_was_removed_still_compares_the_photo(
    async_client: httpx.AsyncClient, db_async: AsyncSession, shelf: Shelf
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    fields, photo = good(), jpeg_with_camera_data()
    assert (await send(async_client, code, fields, photo=photo)).status_code == 202
    (row,) = await stored(db_async)
    assert row.photo_digest is not None
    row.created_at = utc_now() - timedelta(days=400)
    await db_async.commit()
    assert (await report_retention.remove_expired_contacts(db_async)).removed == 1
    (row,) = await stored(db_async)
    assert row.reporter_name is None
    assert row.photo_digest is not None
    assert len(shelf.objects) == 1
    assert (await send(async_client, code, fields, photo=photo)).status_code == 202
    assert (await send(async_client, code, fields)).status_code == 409
    assert len(await stored(db_async)) == 1
    trail = await db_async.scalars(
        select(AuditEntry).where(AuditEntry.record_type == "public_report")
    )
    assert "photo_digest" not in str([entry.changes for entry in trail])
