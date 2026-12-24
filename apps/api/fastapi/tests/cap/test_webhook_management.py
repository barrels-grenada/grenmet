"""CAP webhook management: create and update (permission, SSRF refusal, secret once).

DNS is replaced: hostnames resolve from a table, and IP literals resolve to
themselves, the way ``getaddrinfo`` does. Nothing touches the network.
"""

import re
import socket
import uuid
from collections.abc import Callable

import httpx
import pytest
from cryptography.fernet import Fernet
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.cap import service as cap_service
from src.cap.exceptions import CapWebhookNotFoundError, CapWebhookUrlError
from src.cap.models import (
    CapAuditEvent,
    CapIntegrationStatus,
    CapJobEvent,
    CapWebhook,
)
from src.cap.publish import publishers
from src.cap.publish.publishers import PublishError, publish_webhooks
from src.cap.schemas import CapWebhookCreate, CapWebhookUpdate
from src.exceptions import AuthorizationError
from src.organisations.config import organisations_settings
from src.utils import secret_box
from src.webhooks_out import ssrf
from tests.factories import make_user

pytestmark = pytest.mark.usefixtures("production_delivery")

HOOK_URL = "https://hooks.test/cap"
DNS = {
    "hooks.test": ["93.184.216.34"],
    "rebind.hooks.test": ["10.0.0.7"],
}


# Only numeric host forms (IPv4 in decimal, hex or octal, IPv6 with an embedded
# IPv4) are sent to the real resolver: they need no DNS query.
_NUMERIC_HOST = re.compile(r"[0-9a-fA-Fx.:]+")


@pytest.fixture(autouse=True)
def _secret_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        organisations_settings,
        "ORG_SECRET_ENCRYPTION_KEYS",
        [Fernet.generate_key().decode()],
    )


@pytest.fixture(autouse=True)
def _table_dns(monkeypatch: pytest.MonkeyPatch) -> None:
    async def resolve(host: str) -> list[str]:
        if host in DNS:
            return DNS[host]
        if _NUMERIC_HOST.fullmatch(host):
            try:
                infos = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
            except OSError:
                return []
            return list(dict.fromkeys(str(info[4][0]) for info in infos))
        return []

    monkeypatch.setattr(ssrf, "resolve_host", resolve)


async def _create(db: AsyncSession, user: User, url: str = HOOK_URL) -> object:
    return await cap_service.create_webhook(
        session=db,
        current_user=user,
        payload=CapWebhookCreate(name="Partner", url=url),
    )


async def test_create_requires_permission_and_writes_nothing(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    with pytest.raises(AuthorizationError):
        await _create(db_async, user)
    rows = await db_async.execute(select(CapWebhook))
    assert rows.scalars().first() is None


async def test_create_returns_the_secret_once_and_listing_never_does(
    db_async: AsyncSession,
) -> None:
    su = await make_user(db_async, superuser=True)
    created = await _create(db_async, su)

    assert len(created.signing_secret) >= 32
    stored = await db_async.get(CapWebhook, created.id)
    assert stored is not None
    # Stored sealed, never plain; the once-only response still carries the secret.
    assert stored.secret_ref is not None
    assert stored.secret_ref != created.signing_secret
    assert (
        secret_box.decrypt(
            stored.secret_ref, organisations_settings.ORG_SECRET_ENCRYPTION_KEYS
        )
        == created.signing_secret
    )
    assert stored.status == CapIntegrationStatus.ACTIVE

    listing = await cap_service.list_integrations(session=db_async, current_user=su)
    assert created.signing_secret not in repr(listing)
    assert "secret" not in repr(listing["webhooks"])


async def test_update_response_never_carries_the_secret(
    db_async: AsyncSession,
) -> None:
    su = await make_user(db_async, superuser=True)
    created = await _create(db_async, su)
    updated = await cap_service.update_webhook(
        session=db_async,
        current_user=su,
        webhook_id=created.id,
        payload=CapWebhookUpdate(name="Renamed"),
    )
    assert updated.name == "Renamed"
    assert not hasattr(updated, "signing_secret")
    assert "signing_secret" not in updated.model_dump()


@pytest.mark.parametrize(
    "url",
    [
        "http://hooks.test/cap",  # plain http
        "https://localhost/cap",  # name
        "https://127.0.0.1/cap",  # loopback literal
        "https://10.1.2.3/cap",  # private literal
        "https://169.254.169.254/latest/meta-data",  # link-local metadata
        "https://[::1]/cap",  # IPv6 loopback
        "https://user:pw@hooks.test/cap",  # credentials
        "https://rebind.hooks.test/cap",  # name that resolves to a private address
        "https://nowhere.test/cap",  # does not resolve
        "https://0x7f000001/cap",  # loopback, hex
        "https://2130706433/cap",  # loopback, decimal
        "https://0177.0.0.1/cap",  # loopback, octal
        "https://[::ffff:127.0.0.1]/cap",  # IPv4-mapped loopback
        "https://[::ffff:10.0.0.1]/cap",  # IPv4-mapped private
    ],
)
async def test_create_refuses_unsafe_targets_with_a_generic_422(
    db_async: AsyncSession, url: str
) -> None:
    su = await make_user(db_async, superuser=True)
    with pytest.raises(CapWebhookUrlError) as raised:
        await _create(db_async, su, url=url)

    assert raised.value.status_code == 422
    assert url not in str(raised.value)
    rows = await db_async.execute(select(CapWebhook))
    assert rows.scalars().first() is None


async def test_update_refuses_an_unsafe_url_and_keeps_the_stored_one(
    db_async: AsyncSession,
) -> None:
    su = await make_user(db_async, superuser=True)
    created = await _create(db_async, su)
    with pytest.raises(CapWebhookUrlError):
        await cap_service.update_webhook(
            session=db_async,
            current_user=su,
            webhook_id=created.id,
            payload=CapWebhookUpdate(url="https://127.0.0.1/steal"),
        )
    stored = await db_async.get(CapWebhook, created.id)
    assert stored is not None
    assert stored.url == HOOK_URL


async def test_update_permission_and_unknown_id(db_async: AsyncSession) -> None:
    su = await make_user(db_async, superuser=True)
    created = await _create(db_async, su)
    plain = await make_user(db_async)
    with pytest.raises(AuthorizationError):
        await cap_service.update_webhook(
            session=db_async,
            current_user=plain,
            webhook_id=created.id,
            payload=CapWebhookUpdate(name="x"),
        )
    with pytest.raises(CapWebhookNotFoundError):
        await cap_service.update_webhook(
            session=db_async,
            current_user=su,
            webhook_id=uuid.UUID(int=1),
            payload=CapWebhookUpdate(name="x"),
        )


async def test_disabling_a_webhook_stops_delivery(db_async: AsyncSession) -> None:
    su = await make_user(db_async, superuser=True)
    created = await _create(db_async, su)
    await cap_service.update_webhook(
        session=db_async,
        current_user=su,
        webhook_id=created.id,
        payload=CapWebhookUpdate(status=CapIntegrationStatus.INACTIVE),
    )
    received: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        received.append(request)
        return httpx.Response(200)

    job = CapJobEvent(
        id=uuid.uuid4(), kind="publish.webhooks", payload={"event": "published"}
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await publish_webhooks(session=db_async, job=job, http_client=client)

    assert received == []
    assert result == {"delivered": [], "count": 0}


async def test_delivery_refuses_a_row_that_resolves_to_a_private_address(
    db_async: AsyncSession,
) -> None:
    # A row written before the save-time guard existed is checked again on delivery.
    db_async.add(
        CapWebhook(
            name="legacy",
            url="https://rebind.hooks.test/cap",
            status=CapIntegrationStatus.ACTIVE,
        )
    )
    await db_async.commit()
    received: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        received.append(request)
        return httpx.Response(200)

    job = CapJobEvent(
        id=uuid.uuid4(), kind="publish.webhooks", payload={"event": "published"}
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(PublishError) as raised:
            await publish_webhooks(session=db_async, job=job, http_client=client)

    assert received == []
    assert raised.value.details["failures"][0]["error"] == "unsafe webhook target"


async def test_the_route_creates_with_201_and_refuses_unsafe_urls_with_422(
    async_client: httpx.AsyncClient, superuser_token_headers_async: dict[str, str]
) -> None:
    created = await async_client.post(
        "/api/v1/cap/webhooks",
        json={"name": "Partner", "url": HOOK_URL},
        headers=superuser_token_headers_async,
    )
    assert created.status_code == 201
    body = created.json()
    assert body["signing_secret"]
    assert body["url"] == HOOK_URL

    refused = await async_client.post(
        "/api/v1/cap/webhooks",
        json={"name": "Bad", "url": "https://127.0.0.1/x"},
        headers=superuser_token_headers_async,
    )
    assert refused.status_code == 422
    assert "127.0.0.1" not in refused.text

    updated = await async_client.patch(
        f"/api/v1/cap/webhooks/{body['id']}",
        json={"status": "INACTIVE"},
        headers=superuser_token_headers_async,
    )
    assert updated.status_code == 200
    assert "signing_secret" not in updated.json()
    assert updated.json()["status"] == "INACTIVE"


async def test_the_route_refuses_a_user_without_the_permission(
    async_client: httpx.AsyncClient, normal_user_token_headers_async: dict[str, str]
) -> None:
    response = await async_client.post(
        "/api/v1/cap/webhooks",
        json={"name": "Partner", "url": HOOK_URL},
        headers=normal_user_token_headers_async,
    )
    assert response.status_code == 403


async def _route_created_id(
    async_client: httpx.AsyncClient, headers: dict[str, str]
) -> tuple[str, str]:
    created = await async_client.post(
        "/api/v1/cap/webhooks",
        json={"name": "Partner", "url": HOOK_URL},
        headers=headers,
    )
    assert created.status_code == 201
    body = created.json()
    return body["id"], body["signing_secret"]


async def test_the_rotate_route_returns_a_new_secret_and_keeps_the_old_one_for_a_while(
    async_client: httpx.AsyncClient, superuser_token_headers_async: dict[str, str]
) -> None:
    webhook_id, first_secret = await _route_created_id(
        async_client, superuser_token_headers_async
    )

    rotated = await async_client.post(
        f"/api/v1/cap/webhooks/{webhook_id}/rotate-secret",
        json={},
        headers=superuser_token_headers_async,
    )

    assert rotated.status_code == 200
    body = rotated.json()
    assert body["signing_secret"]
    assert body["signing_secret"] != first_secret
    assert body["previous_secret_expires_at"] is not None


async def test_the_rotate_route_with_zero_overlap_drops_the_previous_secret(
    async_client: httpx.AsyncClient, superuser_token_headers_async: dict[str, str]
) -> None:
    webhook_id, _ = await _route_created_id(async_client, superuser_token_headers_async)

    rotated = await async_client.post(
        f"/api/v1/cap/webhooks/{webhook_id}/rotate-secret",
        json={"overlap_hours": 0},
        headers=superuser_token_headers_async,
    )

    assert rotated.status_code == 200
    assert rotated.json()["signing_secret"]
    assert rotated.json()["previous_secret_expires_at"] is None


async def test_the_rotate_route_refuses_a_user_without_the_permission(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    normal_user_token_headers_async: dict[str, str],
) -> None:
    webhook_id, _ = await _route_created_id(async_client, superuser_token_headers_async)

    response = await async_client.post(
        f"/api/v1/cap/webhooks/{webhook_id}/rotate-secret",
        json={},
        headers=normal_user_token_headers_async,
    )

    assert response.status_code == 403


async def test_the_rotate_route_returns_404_for_an_unknown_webhook(
    async_client: httpx.AsyncClient, superuser_token_headers_async: dict[str, str]
) -> None:
    response = await async_client.post(
        f"/api/v1/cap/webhooks/{uuid.uuid4()}/rotate-secret",
        json={},
        headers=superuser_token_headers_async,
    )

    assert response.status_code == 404


def _client_for(
    handler: Callable[[httpx.Request], httpx.Response],
) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.MockTransport(handler),
        follow_redirects=False,
        trust_env=False,
    )


async def _active_hook(db: AsyncSession, url: str) -> CapWebhook:
    hook = CapWebhook(name="hook", url=url, status=CapIntegrationStatus.ACTIVE)
    db.add(hook)
    await db.commit()
    await db.refresh(hook)
    return hook


async def test_the_post_goes_to_the_address_that_was_validated(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The first resolution is public (the check). A second answer would be private;
    # the request must still go to the validated public address.
    answers = iter([["93.184.216.34"], ["10.0.0.7"]])

    async def rebinding(_host: str) -> list[str]:
        return next(answers, ["10.0.0.7"])

    monkeypatch.setattr(ssrf, "resolve_host", rebinding)
    await _active_hook(db_async, "https://hooks.test/cap")
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200)

    monkeypatch.setattr(
        publishers,
        "webhook_client_factory",
        lambda: _client_for(handler),
    )
    job = CapJobEvent(
        id=uuid.uuid4(), kind="publish.webhooks", payload={"event": "published"}
    )
    result = await publish_webhooks(
        session=db_async, job=job, http_client=_client_for(handler)
    )

    assert result["count"] == 1
    assert len(seen) == 1
    assert seen[0].url.host == "93.184.216.34"
    assert seen[0].headers["Host"] == "hooks.test"


async def test_the_webhook_post_does_not_follow_redirects_or_read_the_environment(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _active_hook(db_async, "https://hooks.test/cap")
    built: list[dict[str, object]] = []

    def factory() -> httpx.AsyncClient:
        built.append({})
        return _client_for(lambda _r: httpx.Response(302, headers={"Location": "/x"}))

    monkeypatch.setattr(publishers, "webhook_client_factory", factory)
    job = CapJobEvent(
        id=uuid.uuid4(), kind="publish.webhooks", payload={"event": "published"}
    )
    with pytest.raises(PublishError) as raised:
        await publish_webhooks(
            session=db_async,
            job=job,
            http_client=httpx.AsyncClient(),
        )

    assert built  # the dedicated factory was used, not the shared client
    assert raised.value.details["failures"][0]["error"] == "redirect not followed"


async def test_failure_records_hold_the_class_or_status_never_the_url(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    secret_url = "https://hooks.test/cap?token=supersecret"
    await _active_hook(db_async, secret_url)

    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused to " + str(request.url))

    monkeypatch.setattr(
        publishers, "webhook_client_factory", lambda: _client_for(refuse)
    )
    job = CapJobEvent(
        id=uuid.uuid4(), kind="publish.webhooks", payload={"event": "published"}
    )
    with pytest.raises(PublishError) as raised:
        await publish_webhooks(
            session=db_async, job=job, http_client=httpx.AsyncClient()
        )

    failures = raised.value.details["failures"]
    assert failures[0]["error"] == "ConnectError"
    assert "supersecret" not in repr(raised.value.details)
    assert "hooks.test" not in repr(raised.value.details)


async def test_a_5xx_is_recorded_as_its_status(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _active_hook(db_async, "https://hooks.test/cap?token=supersecret")
    monkeypatch.setattr(
        publishers,
        "webhook_client_factory",
        lambda: _client_for(lambda _r: httpx.Response(503)),
    )
    job = CapJobEvent(
        id=uuid.uuid4(), kind="publish.webhooks", payload={"event": "published"}
    )
    with pytest.raises(PublishError) as raised:
        await publish_webhooks(
            session=db_async, job=job, http_client=httpx.AsyncClient()
        )

    assert raised.value.details["failures"][0]["error"] == "HTTP 503"
    assert "supersecret" not in repr(raised.value.details)


async def test_each_change_writes_an_audit_event_without_the_secret_or_url(
    db_async: AsyncSession,
) -> None:
    su = await make_user(db_async, superuser=True)
    url = "https://hooks.test/cap?token=supersecret"
    created = await _create(db_async, su, url=url)
    await cap_service.update_webhook(
        session=db_async,
        current_user=su,
        webhook_id=created.id,
        payload=CapWebhookUpdate(name="Renamed"),
    )
    await cap_service.update_webhook(
        session=db_async,
        current_user=su,
        webhook_id=created.id,
        payload=CapWebhookUpdate(status=CapIntegrationStatus.INACTIVE),
    )

    rows = (
        (
            await db_async.execute(
                select(CapAuditEvent)
                .where(CapAuditEvent.action.like("webhook.%"))
                .order_by(CapAuditEvent.created_at)
            )
        )
        .scalars()
        .all()
    )
    actions = [row.action for row in rows]
    assert actions == ["webhook.create", "webhook.update", "webhook.disable"]
    assert rows[0].payload == {
        "webhook_id": str(created.id),
        "changed": ["name", "url"],
        "host": "hooks.test",
    }
    assert rows[1].payload["changed"] == ["name"]
    assert rows[2].payload["changed"] == ["status"]
    everything = repr([row.payload for row in rows])
    assert created.signing_secret not in everything
    assert "supersecret" not in everything
    assert "token" not in everything
