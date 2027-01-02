"""Every module that makes an outbound network request is listed, with why it is safe (#2353).

A new HTTP client (or raw connection, or cloud SDK client) in a module not listed here
fails this test. Before listing it, decide whether a user, customer or organisation can
influence the URL. If they can, the request must go through the shared address rule
after DNS resolution (``src.utils.safe_url``, through ``src.webhooks_out.ssrf.check_url``
or ``src.cap.validation.ensure_public_host``), connect to the checked address
(``src.webhooks_out.pinned_post`` or ``src.webhooks_out.pinned_fetch``) and never follow a redirect.
``tests/test_outbound_ssrf.py`` tests those fetchers.

Detection reads each module's syntax tree. Import aliases are resolved, so
``import httpx as h``, ``from httpx import AsyncClient`` and ``from urllib import
request`` all count. A module counts when it calls a sender below, or passes one to a
call (``functools.partial(httpx.AsyncClient, ...)``, ``factory=AsyncClient``). Simple
name assignments anywhere in the module are followed too (``factory =
httpx.AsyncClient; factory()``, ``h = httpx; h.get(...)``, chains of them), and so is a
class built on a sender (``class S(requests.Session)``; ``S()``). Importing only
exception or type names (``botocore.exceptions``) does not count. Not followed:
relative re-exports (``from .shared import AsyncClient``), star imports, dynamic
imports and attribute targets (``self.factory = ...``); review those by hand.
"""

import ast
from collections.abc import Iterator
from pathlib import Path

import pytest

SRC = Path(__file__).resolve().parents[1] / "src"

#: Fully qualified callables that open a connection or build a client that does.
SENDERS = frozenset(
    {
        *(
            f"httpx.{name}"
            for name in (
                "AsyncClient",
                "Client",
                "AsyncHTTPTransport",
                "HTTPTransport",
                "get",
                "post",
                "put",
                "patch",
                "delete",
                "head",
                "options",
                "request",
                "stream",
            )
        ),
        *(
            f"requests.{name}"
            for name in (
                "get",
                "post",
                "put",
                "patch",
                "delete",
                "head",
                "options",
                "request",
                "Session",
                "session",
            )
        ),
        "requests.sessions.Session",
        "aiohttp.ClientSession",
        "aiohttp.request",
        "urllib.request.urlopen",
        "urllib.request.build_opener",
        "urllib.request.urlretrieve",
        "urllib3.PoolManager",
        "urllib3.ProxyManager",
        "urllib3.HTTPConnectionPool",
        "urllib3.HTTPSConnectionPool",
        "urllib3.request",
        "urllib3.connection_from_url",
        "http.client.HTTPConnection",
        "http.client.HTTPSConnection",
        "socket.create_connection",
        "socket.socket",
        "asyncio.open_connection",
        "pywebpush.webpush",
        "pywebpush.WebPusher",
        "boto3.client",
        "boto3.resource",
        "boto3.Session",
        "boto3.session.Session",
        "botocore.session.get_session",
        "botocore.session.Session",
    }
)

GUARDED = "user or customer URL: safe_url rule after DNS, pinned, no redirects"
CONFIG = "fixed or operator-configured URL; no user input in the host"

INVENTORY: dict[str, str] = {
    # User or customer chosen URLs.
    "webhooks_out/delivery.py": GUARDED,
    "cap/publish/publishers.py": GUARDED,  # CAP webhooks
    "cap/service.py": GUARDED,  # CAP import from URL and registered feeds
    "bookings/external_calendar.py": GUARDED,
    "push/service.py": (
        "browser push endpoint: host must be a listed push service, https only "
        "(push.schemas.endpoint_is_allowed, checked when the subscription is saved "
        "and again before every send); redirects are never followed"
    ),
    # Fixed providers or settings only operators set.
    "auth/modern_service.py": CONFIG,  # Google sign-in
    "turnstile.py": CONFIG,  # Cloudflare Turnstile
    "monitoring/uptime.py": CONFIG,  # uptime probes of operator-set URLs; redirects stay on the same host
    "email.py": CONFIG,  # EMAIL_RENDER_URL (the auth web app)
    "operational_metrics.py": CONFIG,  # WORKER_HEARTBEAT_URL
    # Host api.pwnedpasswords.com, GET /range/{5 hex chars} of a new password's SHA-1
    # (k-anonymity, #2422). Fixed host; no redirects; environment proxies ignored.
    # PostHog's own API (a fixed list of two hosts): POST persons/bulk_delete for
    # deleted accounts. The ids are ours; no redirects.
    "analytics/erasure.py": "fixed PostHog host: erase deleted accounts (ADR-0075)",
    "auth/breached_passwords.py": (
        "fixed host api.pwnedpasswords.com: breached-password range query (#2422)"
    ),
    "payments/providers/stripe.py": CONFIG,
    "payments/providers/wipay.py": CONFIG,
    "content_distribution/meta_graph.py": CONFIG,  # graph.facebook.com
    "flights/providers.py": CONFIG,  # OpenSky
    "models_guidance/providers.py": CONFIG,  # NOAA GFS
    "aviationmet/report_lookup.py": (
        "aviationweather.gov data API (constant address, two requests every ten "
        "minutes): no user input in the URL, redirects never followed, environment "
        "proxies ignored, explicit timeouts, payload capped"
    ),
    "eregister/awc.py": (
        "aviationweather.gov data API (AWC_BASE_URL, one station every 30 minutes): "
        "fixed host, no user input in the URL, redirects never followed"
    ),
    "eregister/wis2_replay.py": (
        "wis2-grep.weather.gc.ca WIS2 Global Replay (constant address, at most two "
        "requests every ten minutes): no user input in the URL, links in the answer "
        "never followed, redirects never followed, environment proxies ignored, "
        "explicit timeouts, payload capped (#4756)"
    ),
    "environmental/nasa_power.py": (
        "power.larc.nasa.gov daily point API (NASA_POWER_BASE_URL, four fixed points "
        "once a day): fixed host, no user input in the URL, redirects never "
        "followed, environment proxies ignored, explicit timeouts (#2425)"
    ),
    "forecast_verification/open_meteo.py": (
        "api.open-meteo.com forecast API (OPEN_METEO_BASE_URL, one request a day for "
        "the MBIA point): fixed host, no user input in the URL, redirects never "
        "followed, environment proxies ignored, explicit timeouts, payload capped "
        "(#2426)"
    ),
    "environmental/usgs_quakes.py": (
        "earthquake.usgs.gov FDSN event API (USGS_QUAKES_BASE_URL, one request an "
        "hour): fixed host, no user input in the URL, redirects never followed, "
        "environment proxies ignored, explicit timeouts (#2430)"
    ),
    "environmental/eonet_events.py": (
        "eonet.gsfc.nasa.gov events API (EONET_BASE_URL, one request every three "
        "hours): fixed host, no user input in the URL, redirects never followed, "
        "environment proxies ignored, explicit timeouts (#2430)"
    ),
    "environmental/swpc_space_weather.py": (
        "services.swpc.noaa.gov products JSON (SWPC_BASE_URL, two requests every "
        "15 minutes): fixed host checked against the SWPC prefixes, no user input in "
        "the URL, redirects never followed, environment proxies ignored, explicit "
        "timeouts (#2430)"
    ),
    "subscriptions/newsletter.py": CONFIG,  # NEWSLETTER_POSTS_FEED_URL
    "storage/service.py": CONFIG,  # S3 client: STORAGE_ENDPOINT_URL, server-chosen keys
    "cap/publish/dispatch.py": (
        "shared client handed to job handlers; no handler sends it a user URL "
        "(CAP webhooks build their own pinned client)"
    ),
}


def _dotted(node: ast.expr) -> str | None:
    parts: list[str] = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if not isinstance(node, ast.Name):
        return None
    parts.append(node.id)
    return ".".join(reversed(parts))


def _aliases(tree: ast.Module) -> dict[str, str]:
    """Local name -> fully qualified name, for every import in the module."""
    names: dict[str, str] = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.asname:
                    names[alias.asname] = alias.name
                else:
                    head = alias.name.split(".", 1)[0]
                    names[head] = head
        elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
            for alias in node.names:
                names[alias.asname or alias.name] = f"{node.module}.{alias.name}"
    return names


def _qualified(node: ast.expr, aliases: dict[str, str]) -> str | None:
    dotted = _dotted(node)
    if dotted is None:
        return None
    head, _, rest = dotted.partition(".")
    if head not in aliases:
        return None
    return f"{aliases[head]}.{rest}" if rest else aliases[head]


def _bindings(tree: ast.Module) -> Iterator[tuple[str, ast.expr, bool]]:
    """Every simple ``name = value`` binding at any depth, and every class base
    (``(class name, base, True)``).

    Scopes are merged: a name bound in one function and called in another still
    counts. That can only over-report, which is the safe direction here."""
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name):
                    yield target.id, node.value, False
        elif isinstance(node, (ast.AnnAssign, ast.NamedExpr)):
            if isinstance(node.target, ast.Name) and node.value is not None:
                yield node.target.id, node.value, False
        elif isinstance(node, ast.ClassDef):
            for base in node.bases:
                yield node.name, base, True


def _with_assignments(tree: ast.Module, aliases: dict[str, str]) -> dict[str, str]:
    """``aliases`` plus local names bound to an imported name, followed to a fixpoint
    (``a = httpx.Client; b = a`` resolves ``b``). A class counts only when a base is
    itself a sender, so ``class Failed(httpx.HTTPError)`` is not one.

    A name keeps its first meaning unless a later binding makes it a sender, so a
    re-binding never hides a sender, and the loop ends (a name changes at most
    twice: unbound, then any name, then a sender)."""
    names = dict(aliases)
    bindings = list(_bindings(tree))
    changed = True
    while changed:
        changed = False
        for name, value, is_class in bindings:
            target = _qualified(value, names)
            if target is None or (is_class and target not in SENDERS):
                continue
            current = names.get(name)
            if current is None or (current not in SENDERS and target in SENDERS):
                names[name] = target
                changed = True
    return names


def senders_in(source: str) -> set[str]:
    """The senders a module's source calls or passes to a call."""
    tree = ast.parse(source)
    aliases = _with_assignments(tree, _aliases(tree))
    found: set[str] = set()
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        candidates = [node.func, *node.args, *(k.value for k in node.keywords)]
        for candidate in candidates:
            name = _qualified(candidate, aliases)
            if name in SENDERS:
                found.add(name)
    return found


def _modules() -> Iterator[tuple[str, str]]:
    for path in SRC.rglob("*.py"):
        yield path.relative_to(SRC).as_posix(), path.read_text(encoding="utf-8")


def _outbound_modules() -> set[str]:
    return {name for name, source in _modules() if senders_in(source)}


def test_every_outbound_module_is_reviewed() -> None:
    unlisted = sorted(_outbound_modules() - INVENTORY.keys())
    assert not unlisted, (
        "Outbound network request in a module not reviewed for request forgery: "
        + ", ".join(unlisted)
        + ". Read this file's docstring, then add it to INVENTORY."
    )


def test_the_inventory_names_no_module_that_stopped_sending() -> None:
    stale = sorted(INVENTORY.keys() - _outbound_modules())
    assert not stale, "Remove from INVENTORY: " + ", ".join(stale)


@pytest.mark.parametrize(
    "source",
    [
        "import httpx\nhttpx.AsyncClient()",
        "import httpx as h\nh.get('u')",
        "from httpx import AsyncClient\nAsyncClient()",
        "from httpx import Client as C\nC()",
        "import functools, httpx\nfunctools.partial(httpx.AsyncClient, timeout=1)",
        "from httpx import AsyncClient\nmake(factory=AsyncClient)",
        "import requests\nrequests.post('u')",
        "import aiohttp\naiohttp.ClientSession()",
        "import urllib.request\nurllib.request.urlopen('u')",
        "from urllib import request\nrequest.urlopen('u')",
        "from urllib.request import urlopen\nurlopen('u')",
        "import urllib3\nurllib3.PoolManager()",
        "import http.client\nhttp.client.HTTPSConnection('h')",
        "from http.client import HTTPConnection\nHTTPConnection('h')",
        "import socket\nsocket.create_connection(('h', 80))",
        "from socket import create_connection\ncreate_connection(('h', 80))",
        "import asyncio\nasyncio.open_connection('h', 80)",
        "from pywebpush import webpush\nwebpush({})",
        "import boto3\nboto3.client('s3')",
        "from boto3 import resource\nresource('s3')",
        "import botocore.session\nbotocore.session.get_session()",
        # Name assignments of a sender (#2389).
        "import httpx\nfactory = httpx.AsyncClient\nfactory()",
        "from httpx import AsyncClient\ndef f():\n    make = AsyncClient\n    make()",
        "import httpx\nfactory = httpx.AsyncClient\nmake(factory=factory)",
        "import httpx\na = httpx.Client\nb = a\nb()",
        "import httpx\nh = httpx\nh.post('u')",
        "import typing, httpx\nfactory: typing.Any = httpx.AsyncClient\nfactory()",
        "import httpx\nif (f := httpx.Client):\n    f()",
        "import requests\nclass S(requests.Session):\n    pass\nS()",
        "import requests\nclass S(requests.Session):\n    pass\nT = S\nT()",
        "import httpx\na = httpx.Client\na = httpx.get\na()",
        "import httpx\nh = httpx\nh = httpx.Client\nh()",
    ],
)
def test_every_way_of_writing_a_request_is_detected(source: str) -> None:
    assert senders_in(source)


@pytest.mark.parametrize(
    "source",
    [
        "import httpx\ndef f(c: httpx.AsyncClient) -> None: ...",
        "import httpx\ntry:\n    pass\nexcept httpx.HTTPError:\n    pass",
        "from botocore.exceptions import ClientError\nraise ClientError({}, 'op')",
        "import socket\nsocket.getaddrinfo('h', None)",
        "client.get('u')",
        "import httpx\nerror = httpx.HTTPError\nraise error('x')",
        "import httpx\nclass Failed(httpx.HTTPError):\n    pass\nraise Failed('x')",
    ],
)
def test_types_exceptions_and_lookups_are_not_requests(source: str) -> None:
    assert not senders_in(source)
