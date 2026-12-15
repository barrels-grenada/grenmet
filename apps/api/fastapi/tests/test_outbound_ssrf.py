"""Server-side request forgery review of outbound fetches (#2353).

Every outbound request to a URL a user or customer chose goes through one address rule
(``src.utils.safe_url``), checked after DNS resolution, and never follows a redirect.
These tests hold each fetcher to it: outbound webhooks, CAP webhooks, CAP import and
feeds, and external booking calendars. No network: DNS answers and receivers are fakes.

``tests/test_outbound_http_inventory.py`` lists every module that makes an outbound
HTTP request and says why its URL is safe.
"""

import socket
import uuid
from typing import Any

import httpx
import pytest

from src.bookings import external_calendar
from src.cap import safe_fetch, validation
from src.cap import service as cap_service
from src.cap.exceptions import CapFeedUrlError, CapImportError
from src.cap.publish import publishers
from src.webhooks_out import pinned_post, ssrf

PUBLIC = "93.184.216.34"
METADATA_REDIRECT = "http://169.254.169.254/latest/meta-data/"

#: Addresses a DNS answer may give that every fetcher must refuse. The first group was
#: already refused; the second passed one guard or the other before #2353.
RESOLVED_TO = {
    "loopback": "127.0.0.1",
    "private": "10.0.0.5",
    "link-local metadata": "169.254.169.254",
    "CGNAT metadata": "100.100.100.200",
    "IPv6 loopback": "::1",
    "IPv6 unique local (AWS metadata)": "fd00:ec2::254",
    "IPv6 link-local": "fe80::1",
    "IPv4-mapped loopback": "::ffff:127.0.0.1",
    "multicast": "224.0.0.1",
    "IPv6 multicast": "ff02::1",
    "IPv6 site-local": "fec0::1",
    "IPv4-compatible loopback": "::127.0.0.1",
    "NAT64 metadata": "64:ff9b::a9fe:a9fe",
    "NAT64 loopback": "64:ff9b::7f00:1",
}
CASES = pytest.mark.parametrize("address", RESOLVED_TO.values(), ids=RESOLVED_TO.keys())


def _resolve_to(monkeypatch: pytest.MonkeyPatch, *addresses: str) -> None:
    """Both resolvers answer ``addresses`` for every name."""

    async def resolve(_host: str) -> list[str]:
        return list(addresses)

    def getaddrinfo(*_args: object, **_kwargs: object) -> list[Any]:
        family = socket.AF_INET
        return [(family, socket.SOCK_STREAM, 6, "", (a, 0)) for a in addresses]

    monkeypatch.setattr(ssrf, "resolve_host", resolve)
    monkeypatch.setattr(socket, "getaddrinfo", getaddrinfo)


# --- After DNS resolution ---------------------------------------------------------


@CASES
async def test_webhook_targets_resolving_to_a_non_public_address_are_refused(
    monkeypatch: pytest.MonkeyPatch, address: str
) -> None:
    """Outbound webhooks, CAP webhooks and booking calendars share this check."""
    _resolve_to(monkeypatch, address)
    with pytest.raises(ssrf.UnsafeTargetError):
        await ssrf.check_url("https://hooks.example.com/in")


@CASES
async def test_one_bad_address_in_the_answer_refuses_the_host(
    monkeypatch: pytest.MonkeyPatch, address: str
) -> None:
    _resolve_to(monkeypatch, PUBLIC, address)
    with pytest.raises(ssrf.UnsafeTargetError):
        await ssrf.check_url("https://hooks.example.com/in")


@CASES
async def test_cap_import_hosts_resolving_to_a_non_public_address_are_refused(
    monkeypatch: pytest.MonkeyPatch, address: str
) -> None:
    _resolve_to(monkeypatch, address)
    with pytest.raises(CapImportError):
        await validation.ensure_public_host("feeds.example.com")


@CASES
async def test_cap_import_literal_non_public_addresses_are_refused(
    address: str,
) -> None:
    host = f"[{address}]" if ":" in address else address
    with pytest.raises(CapImportError):
        validation.validate_import_url(f"https://{host}/cap.xml")


@CASES
async def test_external_calendars_resolving_to_a_non_public_address_are_never_read(
    monkeypatch: pytest.MonkeyPatch, address: str
) -> None:
    _resolve_to(monkeypatch, address)
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, content=b"BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n")

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(handler), trust_env=False
    ) as http:
        with pytest.raises(external_calendar.FeedFetchError) as caught:
            await external_calendar._fetch_body(
                "https://calendar.example.com/busy.ics", http
            )
    assert caught.value.code == external_calendar.ERROR_UNSAFE_URL
    assert seen == []


@CASES
async def test_cap_webhook_posts_never_reach_a_non_public_address(
    monkeypatch: pytest.MonkeyPatch, address: str
) -> None:
    _resolve_to(monkeypatch, address)
    seen: list[httpx.Request] = []

    def client() -> httpx.AsyncClient:
        return httpx.AsyncClient(
            transport=httpx.MockTransport(
                lambda request: seen.append(request) or httpx.Response(200)
            ),
            follow_redirects=False,
            trust_env=False,
        )

    monkeypatch.setattr(publishers, "webhook_client_factory", client)
    result = await publishers._deliver_to_hook(
        url="https://hooks.example.com/cap",
        secret_ref=None,
        body=b"{}",
        event_id=str(uuid.uuid4()),
    )
    assert result == "unsafe webhook target"
    assert seen == []


@pytest.mark.parametrize(
    "host",
    ["printer.local", "metadata.google.internal", "localhost.", "api.localhost"],
)
def test_local_only_names_are_refused_before_any_lookup(host: str) -> None:
    with pytest.raises(ssrf.UnsafeTargetError):
        ssrf.parse_url(f"https://{host}/in")
    with pytest.raises(CapImportError):
        validation.validate_import_url(f"https://{host}/cap.xml")


# --- Redirects to private addresses -------------------------------------------------


def _redirecting(seen: list[httpx.Request]) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(302, headers={"Location": METADATA_REDIRECT})

    return httpx.MockTransport(handler)


async def test_cap_import_does_not_follow_a_redirect_to_the_metadata_address(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def public(_host: str) -> str:
        return PUBLIC

    monkeypatch.setattr(cap_service, "ensure_public_host", public)
    seen: list[httpx.Request] = []
    async with httpx.AsyncClient(transport=_redirecting(seen)) as http:
        with pytest.raises(CapImportError, match="redirects are not followed"):
            await cap_service._fetch_document(
                "https://feeds.example.com/cap.xml", http_client=http
            )
    assert [request.url.host for request in seen] == [PUBLIC]


async def test_cap_webhook_does_not_follow_a_redirect_to_the_metadata_address(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _resolve_to(monkeypatch, PUBLIC)
    seen: list[httpx.Request] = []
    monkeypatch.setattr(
        publishers,
        "webhook_client_factory",
        lambda: httpx.AsyncClient(
            transport=_redirecting(seen), follow_redirects=False, trust_env=False
        ),
    )
    result = await publishers._deliver_to_hook(
        url="https://hooks.example.com/cap",
        secret_ref=None,
        body=b"{}",
        event_id=str(uuid.uuid4()),
    )
    assert isinstance(result, httpx.Response)
    assert result.status_code == 302
    assert [request.url.host for request in seen] == [PUBLIC]


async def test_external_calendar_does_not_follow_a_redirect_to_the_metadata_address(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _resolve_to(monkeypatch, PUBLIC)
    seen: list[httpx.Request] = []
    async with httpx.AsyncClient(transport=_redirecting(seen), trust_env=False) as http:
        with pytest.raises(external_calendar.FeedFetchError):
            await external_calendar._fetch_body(
                "https://calendar.example.com/busy.ics", http
            )
    assert [request.url.host for request in seen] == [PUBLIC]


def test_guarded_clients_never_follow_redirects_or_read_proxy_settings() -> None:
    """The clients the guarded fetchers build themselves."""
    from src.webhooks_out import delivery

    for build in (publishers._new_webhook_client, delivery._client):
        client = build()
        assert client.follow_redirects is False
        assert client.trust_env is False
    calendar = external_calendar.client()
    assert calendar.follow_redirects is False
    assert calendar.trust_env is False


#: URLs whose host one parser reads differently from another, or that hide a host in
#: credentials (#2389). The httpx fetchers must refuse them at the URL check, and the
#: URL httpx actually connects to is built from the checked address alone.
_PARSER_TRICKS = [
    "https://evil.example\\@example.com/x",
    "https://EVIL.EXAMPLE\\@EXAMPLE.COM/x",
    "https://evil.example%5C@example.com/x",
    "https://example.com@evil.example/",
    "https://evil.example\t@example.com/x",
    "https://example.com\\@169.254.169.254/x",
]


@pytest.mark.parametrize("url", _PARSER_TRICKS)
def test_url_checks_refuse_parser_tricks(url: str) -> None:
    with pytest.raises(ssrf.UnsafeTargetError):
        ssrf.parse_url(url)
    with pytest.raises(CapImportError):
        validation.validate_import_url(url)
    with pytest.raises(CapFeedUrlError):
        validation.validate_feed_url(url)


@pytest.mark.parametrize(
    "url",
    [
        *_PARSER_TRICKS,
        "https://example.com/a\\@evil.example",
        "https://example.com/a\\b?c=@evil.example",
    ],
)
def test_the_pinned_url_httpx_connects_to_is_the_checked_address(url: str) -> None:
    """Even a URL that passed the checks connects only to the checked address: the
    pinned URL is rebuilt from urlsplit's parts with the address as its host."""
    assert httpx.URL(pinned_post.pinned_url(url, PUBLIC)).host == PUBLIC


async def test_fetch_pinned_connects_to_the_checked_address_only() -> None:
    seen: list[httpx.URL] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url)
        return httpx.Response(200, content=b"ok")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        await safe_fetch.fetch_pinned(
            client,
            "https://example.com/a\\@evil.example",
            address=PUBLIC,
            max_bytes=100,
        )
    assert [url.host for url in seen] == [PUBLIC]
