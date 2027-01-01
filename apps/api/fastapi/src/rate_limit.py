"""
Rate limiting for auth and sensitive endpoints.

- Login, password-recovery, and reset-password are rate limited (e.g. 5–10/minute per IP).
- Returns 429 Too Many Requests when the limit is exceeded.
- Uses Redis (REDIS_URL) with short timeouts; checks run off the event loop, and a Redis failure falls back to per-process limits (fail open).
"""

import asyncio
import functools
import hashlib
import hmac
import inspect
import ipaddress
import logging
import sys
import threading
import time
from collections.abc import Callable
from typing import Any, cast

import sentry_sdk
from fastapi import Request
from fastapi.routing import iter_route_contexts
from limits import parse
from limits.storage import MemoryStorage
from sentry_sdk.integrations.logging import ignore_logger
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import _should_exempt
from slowapi.util import get_remote_address
from starlette.routing import Match
from starlette.types import ASGIApp, Receive, Scope, Send

from src.config import settings
from src.redis_config import redis_config
from src.utils import signed_token
from src.utils.datetime import utc_now
from src.utils.email_hash import get_pepper

VISITOR_IP_HEADER = "X-Visitor-IP"
VISITOR_SECRET_HEADER = "X-Visitor-Secret"
MIN_TRUSTED_SECRET_LENGTH = 32

logger = logging.getLogger(__name__)


def warn_if_secret_too_short() -> bool:
    """Log (never the value) when TRUSTED_WEB_SECRET is set but too short to use."""
    short = 0 < len(settings.TRUSTED_WEB_SECRET) < MIN_TRUSTED_SECRET_LENGTH
    if short:
        logger.warning(
            "TRUSTED_WEB_SECRET is shorter than 32 characters and is ignored; "
            "rate limits key on the connecting address"
        )
    return short


warn_if_secret_too_short()


def _trusted_secret() -> bytes | None:
    secret = settings.TRUSTED_WEB_SECRET
    if len(secret) < MIN_TRUSTED_SECRET_LENGTH:
        return None
    return secret.encode("utf-8")


def _parse_visitor_ip(
    claimed: str,
) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    """The claimed address as an IP (IPv4-mapped IPv6 unwrapped), or None.

    Scope IDs are rejected."""
    text = claimed.strip()
    if "%" in text:
        return None
    try:
        ip = ipaddress.ip_address(text)
    except ValueError:
        return None
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        return ip.ipv4_mapped
    return ip


def _is_auth_path(request: Request) -> bool:
    prefix = f"{settings.API_V1_STR}/auth"
    path = request.url.path
    return path == prefix or path.startswith(prefix + "/")


def _trusted_visitor_ip(
    request: Request,
    *,
    allow_auth: bool = False,
) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    secret = _trusted_secret()
    presented = request.headers.get(VISITOR_SECRET_HEADER)
    claimed = request.headers.get(VISITOR_IP_HEADER)
    if not (secret and presented and claimed):
        return None
    if _is_auth_path(request) and not allow_auth:
        return None
    try:
        matches = hmac.compare_digest(presented.encode("utf-8"), secret)
    except UnicodeEncodeError, TypeError:
        return None
    return _parse_visitor_ip(claimed) if matches else None


def connecting_ip(request: Request) -> str:
    """The address of whoever connected through the edge proxies, unmasked.

    For records that store one address (sign-in sessions) and services that
    need one (Turnstile); rate limits use ``connecting_address``.

    uvicorn (``--proxy-headers``, trusting the compose network) already resolves
    the right-most ``X-Forwarded-For`` entry: the peer Traefik saw. Behind
    Cloudflare's proxy that peer is a Cloudflare edge, so with
    ``VISITOR_IP_PROXY_HOPS`` = 2 the visitor is the entry Cloudflare appended,
    one further left. Entries further left are visitor-controlled and never
    read. A missing or malformed entry falls back to uvicorn's address, as do
    server-side calls from the web hosts (they send no ``X-Forwarded-For``).
    """
    fallback = get_remote_address(request)
    hops = settings.VISITOR_IP_PROXY_HOPS
    if hops <= 1:
        return fallback
    forwarded = ",".join(request.headers.getlist("x-forwarded-for"))
    entries = [entry.strip() for entry in forwarded.split(",")] if forwarded else []
    if len(entries) < hops:
        return fallback
    ip = _parse_visitor_ip(entries[-hops])
    return str(ip) if ip is not None else fallback


def _bucket(address: str) -> str:
    """IPv6 addresses share one bucket per /64 (one subscriber can rotate
    through it); IPv4 and non-IP values (test clients) are returned as is."""
    ip = _parse_visitor_ip(address)
    if isinstance(ip, ipaddress.IPv6Address):
        return str(ipaddress.ip_network(f"{ip}/64", strict=False))
    return str(ip) if ip is not None else address


def connecting_address(request: Request) -> str:
    """The rate-limit key for the connecting address: ``connecting_ip``, with
    IPv6 grouped per /64 as on the trusted web-host path."""
    return _bucket(connecting_ip(request))


def request_ip(request: Request) -> str | None:
    """The address to record on a sign-in session, or None when none is known.

    The visitor that a trusted web host names, unmasked: a web app on Cloudflare
    Workers connects from an address of Cloudflare, on every sign-in and token
    exchange. Without a valid pair, ``connecting_ip``. For the record and the
    new sign-in alert only: no limit, lock or access decision reads it."""
    ip = _trusted_visitor_ip(request, allow_auth=True)
    if ip is not None:
        return str(ip)
    return connecting_ip(request) if request.client else None


def visitor_ip(request: Request) -> str:
    """The real client address, unmasked: for services that need an IP (Turnstile).

    The validated ``X-Visitor-IP`` from a trusted web host, else the connecting
    address."""
    ip = _trusted_visitor_ip(request)
    return str(ip) if ip is not None else connecting_ip(request)


def visitor_address(request: Request) -> str:
    """The address to rate-limit on.

    Next.js hosts call this API server-side, so the connecting address is the
    host's, shared by every visitor. A host that presents the shared
    ``TRUSTED_WEB_SECRET`` may name the real visitor in ``X-Visitor-IP``. Without
    the secret (unset, shorter than 32 characters, missing or wrong), with an
    unusable address, or on ``/auth`` routes (sign-in and OTP limits must not be
    choosable by a secret holder) the header is ignored and the connecting
    address is used. Any malformed header fails open to the connecting address.
    IPv6 visitors share a bucket per /64 (one subscriber can rotate through it).
    """
    ip = _trusted_visitor_ip(request)
    if ip is None:
        return connecting_address(request)
    return _bucket(str(ip))


_OPAQUE_INFO = b"rate-limit-opaque-visitor-v1"
_OPAQUE_LENGTH = 24


def opaque_visitor(request: Request) -> str:
    """A rate-limit key that is not an address: a keyed hash of ``visitor_address``, the
    application's hashing secret (``EMAIL_HASH_PEPPER``, as for other keyed hashes) and the current UTC day, shortened.

    For routes whose visitors are strangers (the report form): the limiter writes its key
    to its store and, when a limit is passed, to a warning, so a key that held the address
    would keep it there. The day is part of the key: the same visitor cannot be followed
    from one day to the next, and a limit window that crosses midnight starts again."""
    key = signed_token.derive_key(get_pepper(), info=_OPAQUE_INFO)
    day = utc_now().date().isoformat()
    return "visitor:" + signed_token.tag(
        key,
        f"{day}:{visitor_address(request)}".encode(),
        length=_OPAQUE_LENGTH,
        encoding="hex",
    )


# --- Rate-limit store alert (#2342) ------------------------------------------
# Every limit fails open when Redis is down, so an outage silently removes them. The
# first failure of an outage is logged at error level and reported to Sentry once per
# source; the source is marked recovered when its store answers again. Only the source
# name is sent, never a key, an address or an email.
STORE_UNAVAILABLE_MESSAGE = (
    "Rate-limit store (Redis) is unavailable: limits and lockouts are failing open"
)
store_logger = logging.getLogger("src.rate_limit.store")
# Reported explicitly below; the logging integration would make a second issue.
ignore_logger(store_logger.name)
_stores_down: set[str] = set()
_stores_lock = threading.Lock()


def report_store_unavailable(source: str) -> bool:
    """Alert that ``source`` lost its rate-limit store; True only for the first call
    of an outage (later calls stay quiet until ``store_recovered``)."""
    with _stores_lock:
        if source in _stores_down:
            return False
        _stores_down.add(source)
    store_logger.error("%s (source=%s)", STORE_UNAVAILABLE_MESSAGE, source)
    sentry_sdk.capture_message(
        STORE_UNAVAILABLE_MESSAGE,
        level="error",
        tags={"rate_limit_source": source},
        fingerprint=["rate-limit-store-unavailable", source],
    )
    return True


def store_recovered(source: str) -> None:
    """The store answered again: the next failure is a new outage and alerts again."""
    if source not in _stores_down:
        return
    with _stores_lock:
        was_down = source in _stores_down
        _stores_down.discard(source)
    if was_down:
        store_logger.warning("Rate-limit store recovered (source=%s)", source)


def report_missing_store(warning: str | None) -> bool:
    """Alert at startup when no store is configured outside local work.

    ``warning`` comes from ``src.auth.lockout.rate_limit_store_warning``."""
    if not warning:
        return False
    store_logger.error(warning)
    sentry_sdk.capture_message(
        warning,
        level="error",
        tags={"rate_limit_source": "configuration"},
        fingerprint=["rate-limit-store-unconfigured"],
    )
    return True


# Bound every Redis round trip: a hung Redis must not stall a request (#1419 does
# the same for the other request-path clients).
REDIS_TIMEOUT_SECONDS = 0.25


def _name_fallback_error(record: logging.LogRecord) -> bool:
    """Add the exception's class name to slowapi's fallback warning, which names none.

    slowapi logs it inside its ``except`` block, so the exception is still current.
    Only the class name is kept: the message can hold the store's address."""
    error = sys.exception()
    if error is not None and str(record.msg).startswith("Rate limit storage"):
        record.error_type = type(error).__name__
    return True


logging.getLogger("slowapi").addFilter(_name_fallback_error)


class AsyncSafeLimiter(Limiter):
    """slowapi limiter that never blocks the event loop.

    slowapi checks the limit synchronously inside ``async def`` routes, and the
    ``limits`` Redis client is synchronous. For coroutine routes the check runs in
    a worker thread first; slowapi's own check is then skipped. A Redis failure
    falls back to per-process limits (``in_memory_fallback_enabled``) and, if even
    that fails, the request is allowed (``swallow_errors``): fail open, like
    ``src/auth/lockout.py``.
    """

    STORE_SOURCE = "request rate limits"

    def _check_request_limit(
        self,
        request: Request,
        endpoint_func: Callable[..., Any] | None,
        in_middleware: bool = True,
    ) -> None:
        """slowapi's check, plus an alert when it falls back to per-process limits."""
        # slowapi's decorator reads this after the route has run, and a swallowed
        # store error leaves it unset: the request would answer 500 after its work.
        request.state.view_rate_limit = None
        was_dead = self._storage_dead
        try:
            super()._check_request_limit(request, endpoint_func, in_middleware)
        finally:
            if self._storage_dead and not was_dead:
                report_store_unavailable(self.STORE_SOURCE)
            elif was_dead and not self._storage_dead:
                store_recovered(self.STORE_SOURCE)

    def limit(
        self, *args: Any, scope: str | None = None, **kwargs: Any
    ) -> Callable[..., Any]:
        """``@limiter.limit(...)`` plus an optional fixed ``scope``.

        slowapi keys a route's limit by its request path unless a scope is set. A
        path that carries a secret (a feed token) would then be stored in Redis, so
        such a route names a scope that holds no path."""
        decorate = super().limit(*args, **kwargs)

        def decorator(func: Callable[..., Any]) -> Callable[..., Any]:
            decorated: Callable[..., Any] = decorate(func)
            if scope is not None:
                registered = self._route_limits.get(
                    f"{func.__module__}.{func.__name__}", []
                )
                # slowapi exposes ``scope`` read-only and keeps it name-mangled, so
                # it is set in the instance dictionary. The key test
                # (tests/bookings/test_calendar_feed.py) fails if this stops taking
                # effect after a slowapi upgrade.
                for item in registered:
                    vars(item)["_Limit__scope"] = scope
            if not inspect.iscoroutinefunction(func):
                return decorated
            positional = list(inspect.signature(func).parameters).index("request")

            @functools.wraps(func)
            async def wrapper(*a: Any, **kw: Any) -> Any:
                request = kw.get(
                    "request", a[positional] if len(a) > positional else None
                )
                if (
                    self.enabled
                    and isinstance(request, Request)
                    and not getattr(request.state, "_rate_limiting_complete", False)
                ):
                    await asyncio.to_thread(
                        self._check_request_limit, request, func, False
                    )
                    request.state._rate_limiting_complete = True
                return await decorated(*a, **kw)

            return wrapper

        return decorator


# Use a shared Redis store when REDIS_URL is configured (required for correct
# rate limiting across multiple app instances); otherwise fall back to in-memory.
limiter = AsyncSafeLimiter(
    key_func=visitor_address,
    storage_uri=redis_config.REDIS_URL,
    # A fixed window resets at its boundary, which allows twice the limit across it and
    # made tests flake; a moving window counts the last period (NIST CSF 2.0: Protect).
    strategy="moving-window",
    # slowapi types the options as str, but redis-py needs numbers
    storage_options=cast(
        "dict[str, str]",
        {
            "socket_timeout": REDIS_TIMEOUT_SECONDS,
            "socket_connect_timeout": REDIS_TIMEOUT_SECONDS,
        },
    ),
    in_memory_fallback_enabled=True,
    swallow_errors=True,
    # One shared budget per client address across every route without its own limit.
    application_limits=(
        [f"{settings.DEFAULT_RATE_LIMIT_PER_MINUTE}/minute"]
        if settings.DEFAULT_RATE_LIMIT_MODE != "off"
        and settings.DEFAULT_RATE_LIMIT_PER_MINUTE > 0
        else []
    ),
)

# Route path templates never counted against the default limit: probes, provider
# callbacks (Stripe, Resend, payment providers) and the CMS-to-API hook. Matched on the
# route that handled the request, with the API prefix removed, so a path parameter that
# happens to read "ready" or "webhooks" never exempts anything.
DEFAULT_LIMIT_EXEMPT_TEMPLATES = frozenset(
    {
        "/utils/health-check/",
        "/utils/ready/",
        "/wxwatch/ready",
        "/webhooks/resend",
        "/billing/webhooks/stripe",
        "/payments/public/webhooks/{provider}",
        "/payments/public/webhooks/stripe-connect",
        "/content-distribution/internal/posts",
        # Public warning and forecast reads. Refusing one on a storm day is worse
        # than serving it: many people can share one address (a mobile carrier, an
        # office, a web app on Cloudflare Workers). Cloudflare takes the floods.
        "/api/cap/warnings",
        "/api/cap/latest-active",
        "/api/cap/alerts",
        "/api/cap/past",
        "/api/cap/alerts/{identifier}",
        "/api/cap/alerts.geojson",
        "/api/cap/active-map",
        "/api/cap/rss.xml",
        "/api/cap/{identifier}.xml",
        "/api/cap/event-icons",
        "/wxproducts/public/forecast",
        "/wxproducts/public/products",
        "/wxproducts/public/products/{product_id}",
        "/wxproducts/public/issued-products",
    }
)
LOG_INTERVAL_SECONDS = 60.0
LOG_KEYS_MAX = 512

logger_default = logging.getLogger("src.rate_limit.default")


async def _unmatched_endpoint() -> None:
    """Stand-in handler so unmatched paths and 405s are counted (slowapi skips none)."""


def _first_segment(path: str) -> str | None:
    """The first path segment after the API prefix, or None when it is a parameter
    (or the path is empty): such routes are tried for every request."""
    rest = _template(path)
    segment = rest.lstrip("/").split("/", 1)[0]
    if not segment or "{" in segment:
        return None
    return segment


def _template(route_path: str) -> str:
    prefix = settings.API_V1_STR
    if route_path.startswith(prefix + "/"):
        return route_path[len(prefix) :]
    return route_path


def _internal_network() -> ipaddress.IPv4Network | ipaddress.IPv6Network | None:
    try:
        return ipaddress.ip_network(settings.INTERNAL_CALLER_NETWORK, strict=False)
    except ValueError:
        return None


def _is_internal_call(request: Request) -> bool:
    """A direct call on the internal Docker network, not one that came through Traefik.

    Everything from outside passes Traefik, which always adds ``X-Forwarded-For``, and
    uvicorn trusts that header only from the compose network (``--forwarded-allow-ips``)
    and then reports the visitor as the client. Our web containers call ``http://api:8000``
    with no forwarding header, so uvicorn reports the container's own address. So: no
    forwarding header of any kind, and a client address inside the compose network.
    """
    headers = request.headers
    if any(name in headers for name in ("x-forwarded-for", "forwarded", "x-real-ip")):
        return False
    network = _internal_network()
    if network is None or request.client is None:
        return False
    try:
        address = ipaddress.ip_address(request.client.host)
    except ValueError:
        return False
    return address in network


def _presents_trusted_secret_without_visitor(request: Request) -> bool:
    """A trusted web host's call that names no usable visitor (or hits /auth)."""
    secret = _trusted_secret()
    presented = request.headers.get(VISITOR_SECRET_HEADER)
    if not (secret and presented):
        return False
    try:
        trusted = hmac.compare_digest(presented.encode("utf-8"), secret)
    except UnicodeEncodeError, TypeError:
        return False
    return trusted and _trusted_visitor_ip(request) is None


class DefaultRateLimitMiddleware:
    """Applies the limiter's application limit to routes with no limit of their own.

    Pure ASGI. ``DEFAULT_RATE_LIMIT_MODE``: ``off`` does nothing, ``log`` counts and logs
    what would have been limited but never answers 429, ``enforce`` answers 429. With a
    Redis store the check runs in a worker thread (the client is synchronous) and fails
    open like the decorator; the in-memory store is checked inline. Skipped: routes with
    ``@limiter.limit`` or ``@limiter.exempt``, the templates in
    ``DEFAULT_LIMIT_EXEMPT_TEMPLATES``, direct calls on the internal network, and trusted
    web-host calls that name no visitor. Unmatched paths and 405s are counted.
    """

    def __init__(self, app: ASGIApp, *, limiter: Limiter) -> None:
        self.app = app
        self.limiter = limiter
        self._index: (
            tuple[Any, int, dict[str, list[tuple[int, Any]]], list[tuple[int, Any]]]
            | None
        ) = None
        # (route template, bucket kind) -> [window start, events suppressed in window]
        self._logged: dict[tuple[str, str], list[float]] = {}

    def _routes_index(
        self, app: Any
    ) -> tuple[dict[str, list[tuple[int, Any]]], list[tuple[int, Any]]]:
        """Routes grouped by first static path segment (API prefix removed).

        Built once per app (and again if routes are added), so a request only tries the
        few routes that share its first segment plus the routes that start with a path
        parameter, not every route, and nothing is cached per request path.

        ``app.routes`` holds one entry per included router, with no path or endpoint of
        its own, so the routes inside are read through ``iter_route_contexts``."""
        count = len(app.routes)
        index = self._index
        if index is None or index[0] is not app or index[1] != count:
            by_segment: dict[str, list[tuple[int, Any]]] = {}
            wild: list[tuple[int, Any]] = []
            for position, route in enumerate(iter_route_contexts(app.routes)):
                segment = _first_segment(route.path or "")
                if segment is None:
                    wild.append((position, route))
                else:
                    by_segment.setdefault(segment, []).append((position, route))
            index = (app, count, by_segment, wild)
            self._index = index
        return index[2], index[3]

    def _resolve(
        self, app: Any, method: str, path: str
    ) -> tuple[Callable[..., Any] | None, str]:
        by_segment, wild = self._routes_index(app)
        segment = _first_segment(path)
        candidates = sorted(
            by_segment.get(segment or "", []) + wild, key=lambda r: r[0]
        )
        scope = {"type": "http", "method": method, "path": path, "root_path": ""}
        for _, route in candidates:
            match, _child = route.matches(scope)
            if match == Match.FULL and route.endpoint is not None:
                return route.endpoint, _template(route.path or "")
        return None, ""

    def _log_would_limit(self, kind: str, template: str) -> None:
        """One line per (route template, bucket kind) a minute, with the count skipped."""
        key = (template, kind)
        now = time.monotonic()
        entry = self._logged.get(key)
        if entry is not None and now - entry[0] < LOG_INTERVAL_SECONDS:
            entry[1] += 1
            return
        suppressed = int(entry[1]) if entry is not None else 0
        if entry is None and len(self._logged) >= LOG_KEYS_MAX:
            self._logged.clear()
        self._logged[key] = [now, 0]
        logger_default.warning(
            "default rate limit would apply bucket_kind=%s route=%s suppressed=%d",
            kind,
            template or "unmatched",
            suppressed,
            # Sentry drops text values from a log line; these two are code names.
            extra={"bucket_kind": kind, "route_template": template or "unmatched"},
        )

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        app = scope.get("app")
        mode = settings.DEFAULT_RATE_LIMIT_MODE
        if (
            scope["type"] != "http"
            or app is None
            or mode == "off"
            or not self.limiter.enabled
            or not self.limiter._application_limits
        ):
            await self.app(scope, receive, send)
            return
        request = Request(scope, receive=receive, send=send)
        if _is_internal_call(request) or _presents_trusted_secret_without_visitor(
            request
        ):
            await self.app(scope, receive, send)
            return
        handler, template = self._resolve(app, scope["method"], scope["path"])
        if handler is not None and (
            template in DEFAULT_LIMIT_EXEMPT_TEMPLATES
            or _should_exempt(self.limiter, handler)
        ):
            await self.app(scope, receive, send)
            return
        endpoint = handler or _unmatched_endpoint
        try:
            if isinstance(self.limiter._storage, MemoryStorage):
                self.limiter._check_request_limit(request, endpoint, True)
            else:
                await asyncio.to_thread(
                    self.limiter._check_request_limit, request, endpoint, True
                )
        except RateLimitExceeded as exc:
            if mode == "log":
                kind = (
                    "visitor"
                    if _trusted_visitor_ip(request) is not None
                    else "connecting"
                )
                self._log_would_limit(kind, template)
            else:
                response = _rate_limit_exceeded_handler(request, exc)
                await response(scope, receive, send)
                return
        await self.app(scope, receive, send)


async def hit_within(limit: str, scope: str, key: str) -> bool:
    """Count one event against ``limit`` (for example ``"60/hour"``) from inside a route
    and say whether it is still within it.

    For a limit that must count only some requests, such as those that passed a bot
    check, which a decorator cannot do: it counts before the route runs. The check runs
    in a worker thread. A store failure, or limits switched off, allows the event (fail
    open, like the decorators). ``key`` must not hold a secret."""
    if not limiter.enabled:
        return True
    try:
        return bool(
            await asyncio.to_thread(limiter.limiter.hit, parse(limit), scope, key)
        )
    except Exception:
        logger.warning("rate limit check failed (scope=%s)", scope)
        return True


def remember_account(request: Request, account_id: object) -> None:
    """Name the signed-in account whose attempts a route's limit counts.

    Called from a dependency: the limiter reads the key after dependencies have run
    and before the route body, so the account is known in time (see ``account_address``).
    """
    request.state.limit_account = str(account_id)


def account_address(request: Request) -> str:
    """The rate-limit key for a signed-in route: one bucket per account.

    Falls back to ``visitor_address`` when no account was remembered. Web hosts call
    the API server-side, so the visitor address is shared by every user of a host;
    keying on the account stops one person's attempts using up another's.
    """
    account = getattr(request.state, "limit_account", None)
    return f"account:{account}" if account else visitor_address(request)


def remember_session(request: Request, session_token: str) -> None:
    """Name the session whose requests a route's limit counts, by a hash that is not the
    stored one: the limiter writes its key to its store and to a warning. Called from a
    dependency, as ``remember_account`` is."""
    digest = hashlib.sha256(b"rate-limit-session:" + session_token.encode()).hexdigest()
    request.state.limit_session = digest[:24]


def session_address(request: Request) -> str:
    """The rate-limit key for a route that takes a session secret: one bucket per session.

    A staff app asks from its own server, so its address is shared by everybody at work.
    Falls back to ``visitor_address`` when no session was remembered."""
    remembered = getattr(request.state, "limit_session", None)
    return f"session:{remembered}" if remembered else visitor_address(request)


def sign_in_address(request: Request) -> str:
    """The client address that password sign-in failures are counted against (#2342).

    The connecting address (``connecting_address``), never a claimed ``X-Visitor-IP``:
    a sign-in lock must not be choosable by whoever holds the web secret. The auth web
    app calls this API server-side but copies the visitor's ``X-Forwarded-For``, and
    ``VISITOR_IP_PROXY_HOPS`` (2 behind Cloudflare, set by ``render-env.py``) picks the
    visitor out of it. A wrong hop count would put every visitor on one address, so
    five wrong passwords would lock that email for everyone; the account-wide lock is
    unaffected either way.
    """
    return connecting_address(request)


def handoff_redeem_address(request: Request) -> str:
    """The bucket for redeeming a single sign-on code (``/auth/apps/<app>/handoff/redeem``).

    A web app that runs on Cloudflare Workers reaches this API from Cloudflare
    addresses shared with other sites, so one visitor spamming its callback
    would use up the connecting address's limit for everyone. A host holding the
    shared secret may name the real visitor in ``X-Visitor-IP``, and this honours
    it on this route only. The redeem still needs the app's client secret and a
    single-use code, so a caller who can choose the key gains no way to guess
    codes. Without a valid pair the connecting address is used, as before.
    """
    ip = _trusted_visitor_ip(request, allow_auth=True)
    if ip is None:
        return connecting_address(request)
    return _bucket(str(ip))


def mail_limit_address(request: Request) -> str:
    """The bucket for limits on requests that send mail (email codes, setup links).

    The auth web app calls the API server-side, so the connecting address is the
    web host's and shared by every visitor. A host holding the shared secret may
    name the real visitor in ``X-Visitor-IP``, and this honours it on these mail
    routes only: they grant no sign-in, only mail. Without a valid pair the
    connecting address is used. Spoofed ``X-Forwarded-For`` entries are never read.
    """
    ip = _trusted_visitor_ip(request, allow_auth=True)
    if ip is None:
        return connecting_address(request)
    return _bucket(str(ip))
