"""Guard: outbound httpx clients carry an explicit, named timeout, never httpx's default."""

import contextlib

import httpx
import pytest

from src import email as email_module
from src.bookings import external_calendar
from src.cap import service as cap_service
from src.cap.publish import dispatch, publishers
from src.webhooks_out import delivery


@pytest.mark.parametrize(
    ("client_factory", "expected"),
    [
        (external_calendar.client, external_calendar.FEED_CLIENT_TIMEOUT),
        (delivery._client, delivery.DELIVERY_TIMEOUT),
        (publishers._new_webhook_client, publishers.WEBHOOK_CLIENT_TIMEOUT),
    ],
)
@pytest.mark.asyncio
async def test_client_factories_use_their_named_timeout(
    client_factory, expected
) -> None:
    async with client_factory() as client:
        assert client.timeout == expected


def test_named_timeouts_are_no_looser_than_ten_seconds() -> None:
    for timeout in (
        cap_service.IMPORT_CLIENT_TIMEOUT,
        dispatch.JOB_CLIENT_TIMEOUT,
        external_calendar.FEED_CLIENT_TIMEOUT,
        delivery.DELIVERY_TIMEOUT,
        publishers.WEBHOOK_CLIENT_TIMEOUT,
    ):
        assert all(
            value is not None and value <= 10.0
            for value in (timeout.connect, timeout.read, timeout.write, timeout.pool)
        )


@pytest.mark.asyncio
async def test_render_remote_passes_an_explicit_timeout(monkeypatch) -> None:
    seen: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["timeout"] = request.extensions["timeout"]
        return httpx.Response(
            200, json={"html": "<p>x</p>", "text": "x", "subject": "s"}
        )

    real = httpx.AsyncClient

    def factory(**kwargs):
        seen["client_timeout"] = kwargs.get("timeout")
        return real(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(
        email_module.email_settings, "EMAIL_RENDER_URL", "http://render.test"
    )
    monkeypatch.setattr(email_module.httpx, "AsyncClient", factory)
    with contextlib.suppress(KeyError, TypeError):  # response shape is not under test
        await email_module.render_remote("t", {}, timeout_seconds=7.0)
    assert isinstance(seen["client_timeout"], httpx.Timeout)
    assert seen["timeout"] == {"connect": 5.0, "read": 7.0, "write": 5.0, "pool": 5.0}
