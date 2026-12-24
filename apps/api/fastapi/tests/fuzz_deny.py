"""Which write operations the nightly fuzz must not send (#3074).

Two sources, both checked by tests/test_api_fuzz_deny.py:

* Every domain package that makes an outbound request (the INVENTORY in
  tests/test_outbound_http_inventory.py) is denied, unless it is listed in
  FUZZED_DESPITE_OUTBOUND with the reason it is safe.
* Routes whose effect is outside the domain's own package (email, file storage,
  refunds) are listed by path in EXTRA_DENIED.
"""

import re
from collections.abc import Callable
from typing import Any

from fastapi import FastAPI
from fastapi.routing import APIRoute

from src.config import settings
from src.domain_manifest import resolve_router
from src.domains import ordered_mounts
from tests.test_outbound_http_inventory import INVENTORY

# Domains that appear in the inventory but stay in the fuzz.
FUZZED_DESPITE_OUTBOUND = {
    "auth": "outbound calls are Google sign-in, Turnstile and the breached-password "
    "range query, all stopped by the network guard; mail routes are in EXTRA_DENIED",
    "eregister": "the only outbound call is the scheduled AWC fetch in the worker",
    "flights": "providers run in the worker, not from a route",
    "models_guidance": "providers run in the worker, not from a route",
}

EXTRA_DENIED = (
    r"^/api/v1/auth/(password/recovery|email-code|apps/[^/]+/email-code"
    r"|users/me/(email-change|password/code|confirm/code|security/2fa/code)"
    r"|onboarding/[^/]+/resend-verification|superuser-invitations)",
    r"^/api/v1/auth/users$",
    r"^/api/v1/bookings/public/[^/]+/(waitlist/)?email-code",
    # Owned by hazard_library since #3002; the fuzz skipped these while the routes
    # belonged to cap (an outbound domain), and still skips them.
    r"^/api/v1/cap/(hazard-profiles|ibf)(/|$)",
    r"^/api/v1/events/org/orders/[^/]+/refunds",
    r"^/api/v1/eregister/observations/[^/]+/email",
    r"^/api/v1/hr/documents",
    r"^/api/v1/hr/(me/read-sign|read-sign-documents)(/|$)",
    r"^/api/v1/organisations/(invitations|[^/]+/invitations)",
    r"^/api/v1/(billing|notifications|monitoring|utils|contact|contacts|profile-images|requests)(/|$)",
)
EXTRA_DENIED_RE = re.compile("|".join(EXTRA_DENIED))


def outbound_domains() -> set[str]:
    return {name.split("/")[0] for name in INVENTORY if "/" in name} - set(
        FUZZED_DESPITE_OUTBOUND
    )


def _collect(
    routes: list[Any], prefix: str, owners: dict[tuple[str, str], str]
) -> None:
    for route in routes:
        if isinstance(route, APIRoute):
            parts = route.endpoint.__module__.split(".")
            domain = parts[1] if len(parts) > 1 and parts[0] == "src" else ""
            for method in route.methods:
                owners[(method, prefix + route.path)] = domain
            continue
        # A router included into another router: FastAPI keeps its routes behind
        # a wrapper that carries the include prefix (this holds the cap
        # draft and ibf routers; the hazard-profiles routes are mounted by
        # hazard_library).
        inner = getattr(route, "original_router", None)
        context = getattr(route, "include_context", None)
        if inner is not None and context is not None:
            _collect(inner.routes, prefix + context.prefix, owners)


def operation_domains(app: FastAPI) -> dict[tuple[str, str], str]:
    """Map (METHOD, path) to the domain package that owns the handler.

    Read from the mounted routers (src.domains manifests), not app.routes, which
    holds opaque included-router wrappers. An operation missing here is denied
    (see is_denied), so the map failing to see a route never lets it through.
    """
    del app
    owners: dict[tuple[str, str], str] = {}
    for mount in ordered_mounts():
        prefix = settings.API_V1_STR if mount.versioned else ""
        _collect(resolve_router(mount.router).routes, prefix, owners)
    return owners


def is_denied(method: str, path: str, owners: dict[tuple[str, str], str]) -> bool:
    owner = owners.get((method.upper(), path))
    return bool(
        EXTRA_DENIED_RE.search(path) or owner is None or owner in outbound_domains()
    )


def deny_filter(app: FastAPI) -> Callable[[Any], bool]:
    """A Schemathesis `exclude(func=...)` predicate: True drops the operation."""
    owners = operation_domains(app)

    def predicate(ctx: Any) -> bool:
        return is_denied(ctx.operation.method, ctx.operation.path, owners)

    return predicate
