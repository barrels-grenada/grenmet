"""Organisation-scoped uploads (F8) against a fake object store.

Signing is real (local, no network); only the network calls (HEAD, DELETE) are
served from an in-memory dict.
"""

import io
import uuid
from collections.abc import Iterator
from datetime import timedelta
from types import SimpleNamespace
from typing import Any, cast
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from fastapi.security import HTTPAuthorizationCredentials
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.audit.models import AuditEntry
from src.auth.utils import create_access_token
from src.exceptions import NotFoundError
from src.organisations.models import MembershipRole, OrganisationApp
from src.storage import dependencies as storage_deps
from src.storage import service as storage
from src.storage import uploads
from src.storage.config import StorageConfig
from src.storage.models import OrgUpload
from src.storage.service import StorageService
from src.utils.datetime import utc_now
from tests.events.roles import user_with_role
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

UPLOADS = "/api/v1/storage/uploads"


class FakeStore(StorageService):
    def __init__(self) -> None:
        super().__init__(
            StorageConfig(
                STORAGE_ENDPOINT_URL="https://nyc3.digitaloceanspaces.com",
                STORAGE_REGION="nyc3",
                STORAGE_BUCKET="test-space",
                STORAGE_ACCESS_KEY_ID="AKIATESTKEY",
                STORAGE_SECRET_ACCESS_KEY="secretdummy",
            )
        )
        self.objects: dict[str, dict[str, Any]] = {}
        self.deleted: list[str] = []

    def head_object(self, key: str) -> dict[str, Any] | None:
        return self.objects.get(key)

    def get_object(self, _key: str) -> bytes:
        # Metadata-stripped purposes read the object: a real, tiny PNG is enough.
        buffer = io.BytesIO()
        Image.new("RGB", (8, 8), (10, 20, 30)).save(buffer, "PNG")
        return buffer.getvalue()

    def put_object(
        self, key: str, data: bytes, *, content_type: str | None = None
    ) -> None:
        self.objects[key] = {"ContentLength": len(data), "ContentType": content_type}

    def delete_object(self, key: str) -> None:
        self.deleted.append(key)
        self.objects.pop(key, None)


@pytest.fixture(autouse=True)
def store(monkeypatch: pytest.MonkeyPatch) -> Iterator[FakeStore]:
    fake = FakeStore()
    monkeypatch.setattr(storage, "storage_service", fake)
    return fake


def _body(**over: Any) -> dict[str, Any]:
    return {
        "app": "events",
        "purpose": "organiser-logo",
        "content_type": "image/png",
        "size_bytes": 1234,
    } | over


def _put(store: FakeStore, ticket: dict[str, Any], *, size: int, content_type: str):
    key = urlparse(ticket["url"]).path.removeprefix("/test-space/")
    store.objects[key] = {"ContentLength": size, "ContentType": content_type}
    return key


async def _owner(db: AsyncSession, name: str = "Alpha"):
    user = await make_user(db)
    org = await make_org(db, name, members=((user, MembershipRole.MEMBER),))
    return user, org


async def test_presign_returns_scoped_key_with_type_and_length_signed(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    user, org = await _owner(db_async)
    response = await async_client.post(
        UPLOADS, json=_body(), headers=headers_for(user, org.id)
    )
    assert response.status_code == 201, response.text
    ticket = response.json()
    parsed = urlparse(ticket["url"])
    assert parsed.path.startswith(f"/test-space/org/{org.id}/events/organiser-logo/")
    assert parsed.path.endswith(".png")
    query = parse_qs(parsed.query)
    assert query["X-Amz-SignedHeaders"] == ["content-length;content-type;host"]
    assert int(query["X-Amz-Expires"][0]) <= 900
    assert ticket["headers"] == {"Content-Type": "image/png"}
    assert ticket["max_bytes"] == 2 * 1024 * 1024
    row = await db_async.get(OrgUpload, ticket["id"])
    assert row is not None
    assert (row.status, row.organisation_id, row.created_by_user_id) == (
        "pending",
        org.id,
        user.id,
    )


@pytest.mark.parametrize(
    ("override", "message"),
    [
        ({"content_type": "image/gif"}, "Only JPEG, PNG and WebP"),
        ({"content_type": "application/pdf"}, "Only JPEG, PNG and WebP"),
        ({"size_bytes": 2 * 1024 * 1024 + 1}, "2 MB limit"),
        ({"purpose": "listing-image", "size_bytes": 5 * 1024 * 1024 + 1}, "5 MB"),
        ({"purpose": "secret-dump"}, "Unknown upload purpose"),
        ({"app": "gaa-admin"}, "does not belong"),
    ],
)
async def test_presign_rejects_disallowed_requests(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    override: dict[str, Any],
    message: str,
):
    user, org = await _owner(db_async)
    response = await async_client.post(
        UPLOADS, json=_body(**override), headers=headers_for(user, org.id)
    )
    assert response.status_code == 422
    assert message in response.json()["detail"]


async def test_size_must_be_positive(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    user, org = await _owner(db_async)
    response = await async_client.post(
        UPLOADS, json=_body(size_bytes=0), headers=headers_for(user, org.id)
    )
    assert response.status_code == 422


async def test_unconfigured_storage_is_503(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(
        storage,
        "storage_service",
        StorageService(
            StorageConfig(
                STORAGE_ENDPOINT_URL=None,
                STORAGE_BUCKET=None,
                STORAGE_ACCESS_KEY_ID=None,
                STORAGE_SECRET_ACCESS_KEY=None,
            )
        ),
    )
    user, org = await _owner(db_async)
    response = await async_client.post(
        UPLOADS, json=_body(), headers=headers_for(user, org.id)
    )
    assert response.status_code == 503
    assert response.json() == {
        "detail": "Uploads are not configured",
        "code": "UPLOADS_NOT_CONFIGURED",
    }


async def test_presign_needs_sign_in_header_and_membership(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    user, org = await _owner(db_async)
    outsider = await make_user(db_async)
    assert (await async_client.post(UPLOADS, json=_body())).status_code == 401
    assert (
        await async_client.post(UPLOADS, json=_body(), headers=headers_for(user))
    ).status_code == 400
    denied = await async_client.post(
        UPLOADS, json=_body(), headers=headers_for(outsider, org.id)
    )
    assert denied.status_code == 404


async def test_complete_verifies_object_then_marks_complete(
    async_client: httpx.AsyncClient, db_async: AsyncSession, store: FakeStore
):
    user, org = await _owner(db_async)
    headers = headers_for(user, org.id)
    ticket = (await async_client.post(UPLOADS, json=_body(), headers=headers)).json()
    url = f"{UPLOADS}/{ticket['id']}/complete"

    missing = await async_client.post(url, headers=headers)
    assert missing.status_code == 409
    assert "not been uploaded" in missing.json()["detail"]

    _put(store, ticket, size=1234, content_type="image/png")
    done = await async_client.post(url, headers=headers)
    assert done.status_code == 200, done.text
    body = done.json()
    assert body["status"] == "complete"
    assert body["public_path"] == f"/api/v1/storage/public/{ticket['id']}"
    again = await async_client.post(url, headers=headers)
    assert again.status_code == 200


@pytest.mark.parametrize(
    ("size", "content_type"), [(999, "image/png"), (1234, "image/jpeg")]
)
async def test_complete_rejects_and_deletes_mismatched_object(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    store: FakeStore,
    size: int,
    content_type: str,
):
    user, org = await _owner(db_async)
    headers = headers_for(user, org.id)
    ticket = (await async_client.post(UPLOADS, json=_body(), headers=headers)).json()
    key = _put(store, ticket, size=size, content_type=content_type)
    response = await async_client.post(
        f"{UPLOADS}/{ticket['id']}/complete", headers=headers
    )
    assert response.status_code == 422
    assert store.deleted == [key]
    await db_async.rollback()
    row = await db_async.get(OrgUpload, ticket["id"])
    assert row is not None
    assert row.status == "pending"


async def test_complete_after_expiry_is_409(
    async_client: httpx.AsyncClient, db_async: AsyncSession, store: FakeStore
):
    user, org = await _owner(db_async)
    headers = headers_for(user, org.id)
    ticket = (await async_client.post(UPLOADS, json=_body(), headers=headers)).json()
    _put(store, ticket, size=1234, content_type="image/png")
    row = await db_async.get(OrgUpload, ticket["id"])
    assert row is not None
    row.expires_at = utc_now() - timedelta(minutes=1)
    await db_async.commit()
    response = await async_client.post(
        f"{UPLOADS}/{ticket['id']}/complete", headers=headers
    )
    assert response.status_code == 409
    assert "expired" in response.json()["detail"]


async def test_private_read_is_short_lived_and_hides_pending_files(
    async_client: httpx.AsyncClient, db_async: AsyncSession, store: FakeStore
):
    user, org = await _owner(db_async)
    headers = headers_for(user, org.id)
    ticket = (await async_client.post(UPLOADS, json=_body(), headers=headers)).json()
    file_url = f"/api/v1/storage/files/{ticket['id']}"
    assert (await async_client.get(file_url, headers=headers)).status_code == 404
    _put(store, ticket, size=1234, content_type="image/png")
    await async_client.post(f"{UPLOADS}/{ticket['id']}/complete", headers=headers)
    response = await async_client.get(file_url, headers=headers)
    assert response.status_code == 200
    body = response.json()
    assert body["expires_in"] <= 300
    query = parse_qs(urlparse(body["url"]).query)
    assert int(query["X-Amz-Expires"][0]) == body["expires_in"]


async def test_no_cross_organisation_reads_or_completes(
    async_client: httpx.AsyncClient, db_async: AsyncSession, store: FakeStore
):
    user_a, org_a = await _owner(db_async, "A")
    user_b, org_b = await _owner(db_async, "B")
    headers_a = headers_for(user_a, org_a.id)
    ticket = (await async_client.post(UPLOADS, json=_body(), headers=headers_a)).json()
    _put(store, ticket, size=1234, content_type="image/png")
    await async_client.post(f"{UPLOADS}/{ticket['id']}/complete", headers=headers_a)

    # B, acting for B, cannot see A's file.
    headers_b = headers_for(user_b, org_b.id)
    assert (
        await async_client.get(
            f"/api/v1/storage/files/{ticket['id']}", headers=headers_b
        )
    ).status_code == 404
    assert (
        await async_client.post(f"{UPLOADS}/{ticket['id']}/complete", headers=headers_b)
    ).status_code == 404
    # B cannot claim to act for A either.
    claim = await async_client.get(
        f"/api/v1/storage/files/{ticket['id']}", headers=headers_for(user_b, org_a.id)
    )
    assert claim.status_code == 404


async def test_public_purposes_redirect_without_login_and_are_cacheable(
    async_client: httpx.AsyncClient, db_async: AsyncSession, store: FakeStore
):
    user, org = await _owner(db_async)
    headers = headers_for(user, org.id)
    ticket = (await async_client.post(UPLOADS, json=_body(), headers=headers)).json()
    public = f"/api/v1/storage/public/{ticket['id']}"
    assert (
        await async_client.get(public, follow_redirects=False)
    ).status_code == 404  # still pending
    _put(store, ticket, size=1234, content_type="image/png")
    await async_client.post(f"{UPLOADS}/{ticket['id']}/complete", headers=headers)
    response = await async_client.get(public, follow_redirects=False)
    assert response.status_code == 307
    assert response.headers["cache-control"].startswith("public, max-age=")
    assert (
        int(response.headers["cache-control"].rsplit("=", 1)[1])
        < uploads.PUBLIC_REDIRECT_SECONDS
    )
    assert "X-Amz-Signature" in response.headers["location"]


async def test_private_purposes_are_never_public(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    store: FakeStore,
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setitem(
        uploads.PURPOSES,
        "member-document",
        uploads.Purpose(app="events", max_bytes=1024 * 1024, public=False),
    )
    user, org = await _owner(db_async)
    headers = headers_for(user, org.id)
    ticket = (
        await async_client.post(
            UPLOADS, json=_body(purpose="member-document"), headers=headers
        )
    ).json()
    _put(store, ticket, size=1234, content_type="image/png")
    done = await async_client.post(
        f"{UPLOADS}/{ticket['id']}/complete", headers=headers
    )
    assert done.json()["public_path"] is None
    public = await async_client.get(
        f"/api/v1/storage/public/{ticket['id']}", follow_redirects=False
    )
    assert public.status_code == 404


async def test_events_scoped_token_uploads_for_events_only(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    user = await user_with_role(db_async, "events-organiser")
    org = await make_org(db_async, "Fete Co", members=((user, MembershipRole.OWNER),))
    token = create_access_token(user.id, timedelta(minutes=5), app="events")
    headers = {
        "Authorization": f"Bearer {token}",
        "X-Barrels-Organisation": org.id,
    }
    ok = await async_client.post(UPLOADS, json=_body(), headers=headers)
    assert ok.status_code == 201, ok.text
    # A token for another app cannot upload for events.
    other = create_access_token(user.id, timedelta(minutes=5), app="not-an-app")
    refused = await async_client.post(
        UPLOADS,
        json=_body(),
        headers={"Authorization": f"Bearer {other}", "X-Barrels-Organisation": org.id},
    )
    assert refused.status_code == 401


async def test_janitor_app_token_uploads_janitorial_photo_proof(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    """#2892: the cleaner signs in to the Janitor app (sign-in app ``janitor``) and
    uploads photo proof for the janitorial product; a token for another app cannot."""
    cleaner = await user_with_role(db_async, "janitor-member")
    org = await make_org(
        db_async, "Clean Co", members=((cleaner, MembershipRole.MEMBER),)
    )
    db_async.add(
        OrganisationApp(organisation_id=org.id, app_key="janitorial", enabled=True)
    )
    await db_async.commit()
    photo = _body(app="janitorial", purpose="janitorial-photo")

    def headers(app: str) -> dict[str, str]:
        token = create_access_token(cleaner.id, timedelta(minutes=5), app=app)
        return {"Authorization": f"Bearer {token}", "X-Barrels-Organisation": org.id}

    ok = await async_client.post(UPLOADS, json=photo, headers=headers("janitor"))
    assert ok.status_code == 201, ok.text
    complete = f"{UPLOADS}/{ok.json()['id']}/complete"
    # Completing passes the app check too (409 only because nothing was uploaded).
    waiting = await async_client.post(complete, headers=headers("janitor"))
    assert waiting.status_code == 409, waiting.text
    # Another app's token cannot complete the photo.
    other_app = await async_client.post(complete, headers=headers("events"))
    assert other_app.status_code in {401, 403}, other_app.text
    refused = await async_client.post(UPLOADS, json=photo, headers=headers("events"))
    assert refused.status_code in {401, 403}, refused.text
    # The Janitor token is not a general pass: it cannot upload another app's files.
    other = await async_client.post(UPLOADS, json=_body(), headers=headers("janitor"))
    assert other.status_code in {401, 403}, other.text


@pytest.mark.parametrize(
    ("token_app", "purpose", "allowed"),
    [
        (None, "janitorial-photo", True),
        ("janitorial", "janitorial-photo", True),
        ("janitor", "janitorial-photo", True),
        ("events", "janitorial-photo", False),
        ("janitor", "organiser-logo", False),
        ("events", "organiser-logo", True),
    ],
)
def test_token_app_check_names_the_sign_in_apps_a_purpose_accepts(
    token_app: str | None, purpose: str, allowed: bool
):
    """The app check on its own: only a purpose's own app, or a sign-in app it names,
    may upload it with an app-scoped token; a general account token may always."""
    context = cast("storage_deps.UploadContext", SimpleNamespace(token_app=token_app))
    check = uploads._require_token_app
    if allowed:
        check(context, uploads.PURPOSES[purpose])
    else:
        with pytest.raises(uploads.UploadAppError):
            check(context, uploads.PURPOSES[purpose])


async def test_events_token_caller_is_the_audit_actor(db_async: AsyncSession):
    """#478: an app-scoped caller is attributed like an account caller, so an
    audited change made in the same request names the user."""
    user = await user_with_role(db_async, "events-organiser")
    org = await make_org(db_async, "Fete Co", members=((user, MembershipRole.OWNER),))
    token = create_access_token(user.id, timedelta(minutes=5), app="events")
    credentials = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)

    caller = storage_deps.get_upload_context(db_async, credentials, organisation=org.id)
    context = await anext(caller)
    assert context.user.id == user.id
    assert context.token_app == "events"

    await audit_service.record_change(
        db_async,
        entity_type="platform_organisation",
        entity_id=org.id,
        record_type="upload_probe",
        record_id=str(uuid.uuid4()),
        action="create",
        changes={"purpose": (None, "organiser-logo")},
        organisation_id=org.id,
    )
    await db_async.commit()
    await caller.aclose()

    entry = await db_async.scalar(
        select(AuditEntry).where(AuditEntry.record_type == "upload_probe")
    )
    assert entry is not None
    assert entry.actor_user_id == user.id


async def test_authorised_link_refuses_a_purpose_outside_the_allowlist(
    db_async: AsyncSession,
):
    """#3727: a caller cannot sign a link for any purpose it likes."""
    with pytest.raises(ValueError, match="opslog-photo"):
        await uploads.authorised_private_link(
            uuid.uuid4(),
            organisation_id="org",
            purpose="opslog-photo",
            session=db_async,
            actor_id=uuid.uuid4(),
            subject="x",
        )


async def test_authorised_link_writes_one_audit_entry_per_issued_link(
    db_async: AsyncSession, store: FakeStore
):
    """#3727: who opened which proof photo is on record; a refused link writes nothing."""
    user, org = await _owner(db_async)
    row = OrgUpload(
        organisation_id=org.id,
        app="janitorial",
        purpose="janitorial-photo",
        object_key=f"org/{org.id}/janitorial/janitorial-photo/{uuid.uuid4()}.png",
        content_type="image/png",
        size_bytes=10,
        status="complete",
        expires_at=utc_now(),
        completed_at=utc_now(),
    )
    db_async.add(row)
    await db_async.commit()

    url = await uploads.authorised_private_link(
        row.id,
        organisation_id=org.id,
        purpose="janitorial-photo",
        session=db_async,
        actor_id=user.id,
        subject="janitorial.visit:42",
    )
    await db_async.commit()
    assert url
    with pytest.raises(NotFoundError):
        await uploads.authorised_private_link(
            row.id,
            organisation_id="another-org",
            purpose="janitorial-photo",
            session=db_async,
            actor_id=user.id,
            subject="janitorial.visit:42",
        )
    await db_async.commit()

    entries = (
        await db_async.scalars(
            select(AuditEntry).where(AuditEntry.entity_id == str(row.id))
        )
    ).all()
    assert len(entries) == 1
    entry = entries[0]
    assert entry.actor_user_id == user.id
    assert entry.record_type == "janitorial-photo"
    assert entry.action == "link_issued"
    assert entry.organisation_id == org.id
    assert entry.changes[0]["new"] == "janitorial.visit:42"
