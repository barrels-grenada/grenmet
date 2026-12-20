"""The kernel pinned GET refuses with a code and never carries the URL (#2873).

``tests/cap/test_safe_fetch.py`` and ``tests/test_outbound_ssrf.py`` cover the
connection itself through CAP's wrapper; this covers the codes other modules
(external booking calendars) depend on.
"""

import asyncio

import httpx
import pytest

from src.webhooks_out.pinned_fetch import PinnedFetchError, fetch_pinned

PUBLIC = "93.184.216.34"


def _client(status: int = 200, body: bytes = b"ok", headers: dict | None = None):
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, content=body, headers=headers or {})

    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


@pytest.mark.parametrize(
    ("url", "code"),
    [
        ("ftp://secret-host.example/a", "scheme"),
        ("http://secret-host.example/a", "scheme"),
        ("https:///a", "no_host"),
        ("https://secret-host.example:99999/a", "port"),
    ],
)
async def test_a_refused_url_gives_its_code_and_not_the_url(
    url: str, code: str
) -> None:
    async with _client() as client:
        with pytest.raises(PinnedFetchError) as caught:
            await fetch_pinned(client, url, address=PUBLIC, max_bytes=100)
    assert caught.value.code == code
    assert "secret-host" not in str(caught.value)


async def test_a_redirect_and_an_oversized_body_are_refused() -> None:
    async with _client(302, headers={"Location": "https://elsewhere.example/"}) as c:
        with pytest.raises(PinnedFetchError) as caught:
            await fetch_pinned(c, "https://a.example/", address=PUBLIC, max_bytes=100)
    assert caught.value.code == "redirect"

    async with _client(body=b"x" * 101) as c:
        with pytest.raises(PinnedFetchError) as caught:
            await fetch_pinned(c, "https://a.example/", address=PUBLIC, max_bytes=100)
    assert caught.value.code == "too_large"


async def test_a_transport_failure_names_only_the_exception_type() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("could not reach secret-host.example")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(PinnedFetchError) as caught:
            await fetch_pinned(
                client, "https://secret-host.example/", address=PUBLIC, max_bytes=100
            )
    assert caught.value.code == "transport"
    assert caught.value.detail == "ConnectError"
    assert "secret-host" not in str(caught.value)


async def test_a_source_slower_than_the_total_deadline_is_refused() -> None:
    async def handler(_request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(1)  # sleep-ok: stub that answers late
        return httpx.Response(200, content=b"late")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(PinnedFetchError) as caught:
            await fetch_pinned(
                client,
                "https://a.example/",
                address=PUBLIC,
                max_bytes=100,
                total_timeout=0.01,
            )
    assert caught.value.code == "deadline"
