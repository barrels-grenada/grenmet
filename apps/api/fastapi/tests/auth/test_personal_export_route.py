"""POST /auth/users/me/export: the download of everything held about the person (#2921).

A fresh sign-in is needed (the check account deletion uses), five downloads in 24 hours
per account, one audit line with no content, and a file that is saved, never shown or
cached. The HTML is one plain page: every value escaped, no script, no other host.
"""

import asyncio
import json
import re
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import account_notices, service
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.utils import create_access_token
from src.notifications.models import OutboundEmail
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.personal_data.people import seed_person

EXPORT = "/api/v1/auth/users/me/export"


async def _headers(
    db: AsyncSession, user: User, *, old: bool = False, app: str = "account"
):
    db_session, _ = await service.create_session(
        session=db,
        user=user,
        client_type="web",
        app_name=app,
        enforce_approval=False,
    )
    if old:
        long_ago = utc_now() - timedelta(hours=1)
        db_session.signed_in_at = long_ago
        db_session.created_at = long_ago
        db.add(db_session)
        await db.commit()
    if app != "account":
        token = create_access_token(
            user.id,
            timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES),
            app=app,
            session_id=str(db_session.id),
        )
        return {"Authorization": f"Bearer {token}"}
    token, _ = service.issue_access_token_for_user(
        user=user,
        expires_delta=service.get_session_access_token_expires_delta(),
        db_session=db_session,
    )
    return {"Authorization": f"Bearer {token}"}


async def test_not_signed_in_gets_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    _ = db_async
    response = await async_client.post(EXPORT, json={"format": "json"})
    assert response.status_code == 401
    assert "first_name" not in response.text


async def test_a_stale_sign_in_is_refused_like_a_deletion(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    headers = await _headers(db_async, user, old=True)
    response = await async_client.post(EXPORT, json={"format": "json"}, headers=headers)
    assert response.status_code == 403
    assert response.json()["code"] == "recent_sign_in_required"
    assert "delet" not in response.text.lower()
    assert "download" in response.text.lower()
    assert user.email not in response.text


async def test_another_app_session_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    headers = await _headers(db_async, user, app="gms")
    response = await async_client.post(EXPORT, json={"format": "json"}, headers=headers)
    assert response.status_code in (401, 403)
    assert user.email not in response.text


async def test_the_download_is_a_file_that_is_not_cached_or_sniffed(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    headers = await _headers(db_async, user)
    response = await async_client.post(EXPORT, headers=headers)  # format left out
    assert response.status_code == 200
    assert response.headers["content-disposition"].startswith("attachment;")
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["content-type"].startswith("application/json")
    body = response.json()
    assert body["sections"][0]["rows"][0]["email"] == user.email


async def test_a_bad_format_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    headers = await _headers(db_async, user)
    response = await async_client.post(EXPORT, json={"format": "xml"}, headers=headers)
    assert response.status_code == 422


async def test_a_deleted_account_gets_no_file(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    email = user.email
    headers = await _headers(db_async, user)
    await service.delete_user(session=db_async, user=user)
    response = await async_client.post(EXPORT, json={"format": "json"}, headers=headers)
    assert response.status_code in (401, 403, 404)
    assert "sections" not in response.text
    assert email not in response.text


async def test_downloads_older_than_a_day_do_not_count(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = await make_user(db_async)
    headers = await _headers(db_async, user)
    for _ in range(5):
        assert (
            await async_client.post(EXPORT, json={"format": "json"}, headers=headers)
        ).status_code == 200
    # The audit table refuses UPDATE: age the lines by the clock the count reads.
    from src.auth import personal_export

    real_now = personal_export.utc_now
    monkeypatch.setattr(
        personal_export, "utc_now", lambda: real_now() + timedelta(hours=25)
    )
    again = await async_client.post(EXPORT, json={"format": "json"}, headers=headers)
    assert again.status_code == 200


async def test_two_requests_at_once_cannot_both_be_the_fifth(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    person = await seed_person(
        db_async
    )  # has a photo row: the read ends the transaction
    user = await db_async.get(User, person.user_id)
    assert user is not None
    headers = await _headers(db_async, user)
    for _ in range(4):
        assert (
            await async_client.post(EXPORT, json={"format": "json"}, headers=headers)
        ).status_code == 200
    first, second = await asyncio.gather(
        async_client.post(EXPORT, json={"format": "json"}, headers=headers),
        async_client.post(EXPORT, json={"format": "json"}, headers=headers),
    )
    assert sorted([first.status_code, second.status_code]) == [200, 429]


async def test_the_page_names_columns_with_spaces(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    headers = await _headers(db_async, user)
    response = await async_client.post(EXPORT, json={"format": "html"}, headers=headers)
    assert "<th>first name</th>" in response.text
    assert "<th>first_name</th>" not in response.text


async def test_the_sixth_download_in_a_day_waits(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    other = await make_user(db_async)
    headers = await _headers(db_async, user)
    other_headers = await _headers(db_async, other)
    statuses = [
        (
            await async_client.post(EXPORT, json={"format": "json"}, headers=headers)
        ).status_code
        for _ in range(6)
    ]
    assert statuses == [200] * 5 + [429]
    sixth = await async_client.post(EXPORT, json={"format": "json"}, headers=headers)
    assert int(sixth.headers["retry-after"]) > 0
    # One account's limit is not another's.
    again = await async_client.post(
        EXPORT, json={"format": "json"}, headers=other_headers
    )
    assert again.status_code == 200


async def test_another_accounts_data_is_never_in_the_file(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    first = await seed_person(db_async)
    second = await seed_person(db_async)
    user = await db_async.get(User, first.user_id)
    assert user is not None
    headers = await _headers(db_async, user)
    for fmt in ("json", "html"):
        response = await async_client.post(
            EXPORT, json={"format": fmt}, headers=headers
        )
        assert response.status_code == 200
        assert first.mark in response.text
        assert not [n for n in second.needles if n in response.text]
        assert str(second.user_id) not in response.text


async def test_one_audit_line_says_who_when_and_which_format_and_nothing_else(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    person = await seed_person(db_async)
    user = await db_async.get(User, person.user_id)
    assert user is not None
    headers = await _headers(db_async, user)
    response = await async_client.post(EXPORT, json={"format": "html"}, headers=headers)
    assert response.status_code == 200
    db_async.expire_all()
    rows = list(
        await db_async.scalars(
            select(AuditEntry).where(AuditEntry.record_type == "personal_export")
        )
    )
    assert len(rows) == 1
    row = rows[0]
    assert row.actor_user_id == person.user_id
    assert row.created_at is not None
    assert row.changes == [{"field": "format", "old": None, "new": "html"}]
    stored = json.dumps(row.changes) + row.entity_id + row.record_id + row.action
    assert person.mark not in stored
    assert person.email not in stored


async def _notices(db: AsyncSession, address: str) -> list[OutboundEmail]:
    return list(
        await db.scalars(
            select(OutboundEmail).where(
                OutboundEmail.to_email == address,
                OutboundEmail.subject
                == account_notices.SUBJECTS[account_notices.Change.DATA_DOWNLOADED],
            )
        )
    )


@pytest.mark.parametrize("form", ["json", "html"])
async def test_the_person_is_told_by_mail_without_the_content(
    async_client: httpx.AsyncClient, db_async: AsyncSession, form: str
) -> None:
    """Whoever took the file with a stolen sign-in, the holder of the account learns it."""
    person = await seed_person(db_async)
    user = await db_async.get(User, person.user_id)
    assert user is not None
    headers = await _headers(db_async, user)
    response = await async_client.post(EXPORT, json={"format": form}, headers=headers)
    assert response.status_code == 200
    db_async.expire_all()
    (mail,) = await _notices(db_async, person.email)
    assert mail.transactional  # a marketing opt-out never holds it back
    said = json.dumps(mail.props)
    assert not [needle for needle in person.needles if needle in said]
    assert "was downloaded" in said
    assert "If this was not you" in said


async def test_a_refused_download_sends_no_mail(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    email = user.email
    stale = await _headers(db_async, user, old=True)
    refused = await async_client.post(EXPORT, json={"format": "json"}, headers=stale)
    assert refused.status_code == 403
    assert await _notices(db_async, email) == []
    headers = await _headers(db_async, user)
    statuses = [
        (
            await async_client.post(EXPORT, json={"format": "json"}, headers=headers)
        ).status_code
        for _ in range(6)
    ]
    assert statuses == [200] * 5 + [429]
    assert len(await _notices(db_async, email)) == 5


async def test_the_html_escapes_every_value_and_has_no_script_or_other_host(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    person = await seed_person(db_async)
    user = await db_async.get(User, person.user_id)
    assert user is not None
    user.first_name = "<script>alert(1)</script>"
    user.last_name = 'Q"uote'
    await db_async.commit()
    headers = await _headers(db_async, user)
    response = await async_client.post(EXPORT, json={"format": "html"}, headers=headers)
    page = response.text
    assert response.headers["content-type"].startswith("text/html")
    assert "<script" not in page.lower()
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in page
    assert not re.search(r"https?://", page)
    assert "javascript:" not in page.lower()
    assert not re.search(r"\son\w+\s*=", page, re.I)


def test_a_quote_in_a_value_cannot_leave_an_attribute() -> None:
    from src.auth import personal_export_html

    made = {
        "made_at": "2027-01-01T00:00:00Z",
        "about_this_file": 'a "quoted" <b>text</b>',
        "sections": [
            {
                "key": "photo",
                "title": 'Photo " onload="x',
                "note": "",
                "rows": [
                    {
                        "alt_text": '" onerror="alert(1)',
                        "file_base64": "AAAA",
                        "content_type": "image/webp",
                    }
                ],
            }
        ],
        "not_included": [],
    }
    page = personal_export_html.render(made)
    assert 'alt="&quot; onerror=&quot;alert(1)"' in page
    assert 'onerror="alert' not in page
    assert "<b>" not in page
    assert "<script" not in page.lower()
