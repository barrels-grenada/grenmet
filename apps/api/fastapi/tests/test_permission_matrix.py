"""Permission matrix: a signed-in caller without the key is refused on every ``org``
and ``admin`` route (ADR-0025 zones).

``tests/test_routes_require_auth.py`` already proves the logged-out half for every
non-public route. This file proves the other half from the live route table, so a new
route is covered the day it is mounted:

* Every route whose path has an ``org`` or ``admin`` zone segment is called as a
  signed-in account with no role, no grant and no global permission. For ``org``
  routes the account is a plain ``member`` of an organisation entitled to every
  product, so the membership and entitlement checks pass and only the key can refuse.
  The answer must be 403.
* A route that answers anything else is either a gap or listed in ``EXCEPTIONS`` with
  the reason. The list is a ratchet: a listed route that now answers 403 fails the
  test (delete the line), and so does a listed route that no longer exists. Never add
  a route to make the test pass: give it its permission key.
* Each route is also matched to the declared permission keys its handler or
  dependencies name (``_keys_named``), so a new route naming no key at all fails even
  when it happens to answer 403.

Path parameters get dummy values and write methods an empty JSON body. A permission
check inside the handler body runs after FastAPI validates the request, so a route
that checks late answers 422 to a caller who lacks the key; those routes are listed
under ``VALIDATES_FIRST`` (they leak only the request schema, but the ordering is a
finding).
"""

import re
import types
from collections.abc import Callable, Iterator
from typing import Any

import httpx
import pytest
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute, iter_route_contexts
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.permissions import ALL_PERMISSION_KEYS
from src.config import settings
from src.dependencies import get_current_active_superuser
from src.main import app
from src.organisations.entitlements import PRODUCTS
from src.organisations.models import MembershipGrant, MembershipRole
from tests import test_routes_require_auth as anonymous_sweep
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

API = settings.API_V1_STR
ZONES = frozenset({"org", "admin"})
KNOWN_VALUES = {"programme": "safety", "app": "events"}

#: Same fixture as the logged-out sweep: switches on what answers before auth.
configured = anonymous_sweep.configured

#: Marker standing for "superuser only" next to the permission keys a route names.
SUPERUSER_GATE = "<superuser>"

#: A caller whose only fault is the missing key must see 403.
REFUSED = 403

# --- Reviewed exceptions -------------------------------------------------------------
# (method, path template relative to the API prefix) -> reason. This list may only
# shrink; never add a route to make the test pass.

FLAG_OFF = (
    "answers 404 because its feature flag is off in tests (the flag dependency runs "
    "before the key check)"
)
BOOKINGS_READS = (
    "documented as served to any active member or an API key with the bookings.read "
    "scope (src/bookings/AGENTS.md, API keys); bookings.read is an API-key scope, not "
    "an organisation key"
)
MACHINE = (
    "machine credential route: the caller is a probe or API key, not a signed-in "
    "account"
)
SEPARATE_DB = (
    "answers 503 in tests because the separate eregister database is not configured, "
    "so the key check is not reached here"
)
VALIDATES_FIRST = (
    "the key is checked inside the handler body, after FastAPI validates the request, "
    "so a caller without the key sees 422 for a bad body or query"
)

EXCEPTIONS: dict[tuple[str, str], str] = {
    ("GET", "/organisations/org/key-info"): MACHINE,
    ("GET", "/monitoring/admin/freshness/probe"): MACHINE,
    ("GET", "/eregister/org/qms-metrics"): SEPARATE_DB,
    ("GET", "/eregister/org/missing-hours"): SEPARATE_DB,
    ("POST", "/eregister/org/missing-hours/recover"): SEPARATE_DB,
    ("GET", "/eregister/org/qc-limits"): SEPARATE_DB,
    ("PUT", "/eregister/org/qc-limits/{element}"): SEPARATE_DB,
    ("GET", "/eregister/org/qc-flags"): SEPARATE_DB,
    ("GET", "/auth/org/roles"): VALIDATES_FIRST,
    ("PATCH", "/auth/admin/people/{user_id}/username"): VALIDATES_FIRST,
    ("PUT", "/auth/admin/people/{user_id}/date-of-birth"): VALIDATES_FIRST,
    ("POST", "/subscriptions/admin/newsletter/test"): VALIDATES_FIRST,
}

#: Self-service reads that name no key on purpose (#4346): each answers only about the
#: caller or hands out what every member of the organisation may already see.
MEMBER_ROUTES: tuple[tuple[str, str, str], ...] = (
    (
        "GET",
        "/organisations/org/team/me",
        "the caller's own team capabilities (role, products they may manage); a plain "
        "member gets an empty list, so the answer is about themselves and a key would "
        "only hide the screen that explains why they have none (a `me`-zone read in "
        "all but name; moving it is an API change, left for its own task)",
    ),
    (
        "GET",
        "/feature-flags/org/evaluate",
        "flags the product marks exposed, evaluated for the caller in their own "
        "organisation: client-visible by design, the same on/off any page of the "
        "product shows (a `me`-zone read in all but name; moving it is an API change)",
    ),
    (
        "GET",
        "/profile-images/org/{user_id}",
        "visibility is decided per photo in the service (the person, superusers and "
        "people who share an organisation or HR organisation with them, else 404); "
        "there is no organisation-wide action to key, the path segment is a zone name "
        "only",
    ),
)
EXCEPTIONS.update({(method, path): why for method, path, why in MEMBER_ROUTES})

#: Organisation routes still served by membership alone (#4346). Rewards, Contacts and
#: the Bookings customer list left this list for their own keys; the Bookings reads
#: below remain, and may only shrink.

#: Bookings reads served to a member or an ``bookings.read`` API key (#4346).
BOOKINGS_READ_ROUTES: tuple[tuple[str, str], ...] = tuple(
    ("GET", f"/bookings/org/{tail}")
    for tail in (
        "profile",
        "setup-checklist",
        "gallery",
        "services",
        "providers",
        "providers/{provider_id}/offers",
        "providers/{provider_id}/hours",
        "providers/{provider_id}/exceptions",
        "bookings",
        "bookings/search",
        "bookings/{booking_id}",
        "closures",
        "external-calendars",
        "agenda",
        "settings",
    )
)
EXCEPTIONS.update(dict.fromkeys(BOOKINGS_READ_ROUTES, BOOKINGS_READS))

FLAG_OFF_ROUTES: tuple[tuple[str, str], ...] = (
    ("POST", "/payments/org/connect/onboarding-links"),
    ("GET", "/payments/org/connect"),
    ("GET", "/payments/org/disputes"),
)
EXCEPTIONS.update(dict.fromkeys(FLAG_OFF_ROUTES, FLAG_OFF))


# Routes the static walk finds no declared key for, though the matrix proves each refuses
# a caller without a key (they answer 403). They are guarded by an organisation role
# (``require_org_role`` / ``require_org_app`` with a minimum role) or by a check inside
# the handler or service that the walk does not follow, not by a registered key. Per the
# owner rule each should get its own key (#4346). This list may only shrink.
UNKEYED_ROUTES: tuple[tuple[str, str], ...] = (
    ("DELETE", "/profile-images/org/{user_id}"),
    ("GET", "/audit/admin/entries"),
    ("GET", "/auth/admin/people"),
    ("GET", "/auth/admin/people/{user_id}"),
    ("GET", "/billing/org/subscriptions"),
    ("GET", "/bookings/admin/businesses/{organisation_id}/listing"),
    ("GET", "/bookings/admin/listing-reviews"),
    ("GET", "/events/admin/events"),
    ("GET", "/events/admin/organisers"),
    ("GET", "/monitoring/admin/freshness"),
    ("GET", "/organisations/org/api-key-scopes"),
    ("GET", "/organisations/org/api-keys"),
    ("GET", "/organisations/org/members/{membership_id}/grants"),
    ("GET", "/organisations/org/members/{membership_id}/issued-grants"),
    ("GET", "/organisations/org/role-bundles"),
    ("GET", "/organisations/org/sites"),
    ("GET", "/organisations/org/team/members"),
    ("GET", "/rewards/org/venues/{venue_id}/qr-token"),
    ("PATCH", "/rewards/org/trails/{trail_id}"),
    ("POST", "/billing/org/portal-session"),
    ("POST", "/billing/org/subscriptions/checkout"),
    ("POST", "/bookings/admin/businesses/{organisation_id}/listing/approve"),
    ("POST", "/bookings/admin/businesses/{organisation_id}/listing/withdraw"),
    ("POST", "/bookings/org/bookings/{booking_id}/manual-deposit"),
    ("POST", "/organisations/org/api-keys"),
    ("POST", "/organisations/org/api-keys/{key_id}/revoke"),
    ("POST", "/organisations/org/api-keys/{key_id}/rotate"),
    ("POST", "/organisations/org/grants/{grant_id}/revoke"),
    ("POST", "/organisations/org/members/{membership_id}/grants"),
    ("POST", "/rewards/org/achievements"),
    ("POST", "/rewards/org/challenges"),
    ("POST", "/rewards/org/challenges/{challenge_id}/pause"),
    ("POST", "/rewards/org/challenges/{challenge_id}/resume"),
    ("POST", "/rewards/org/programs/{program_id}/pause"),
    ("POST", "/rewards/org/programs/{program_id}/resume"),
    ("POST", "/rewards/org/trails"),
    ("POST", "/rewards/org/trails/{trail_id}/stops"),
    ("POST", "/rewards/org/venues"),
    ("PUT", "/analytics/org/dashboard-switch"),
)


# --- The route table -----------------------------------------------------------------


def _zone_segments(path: str) -> list[str]:
    return [segment for segment in path.split("/") if segment][3:]


def _callables(dependant: Dependant) -> Iterator[Callable[..., Any]]:
    if dependant.call is not None:
        yield dependant.call
    for child in dependant.dependencies:
        yield from _callables(child)


def _strings_in(function: Callable[..., Any], depth: int = 0) -> Iterator[str]:
    """String constants, closure cells and named module constants a function uses,
    following helper functions of ``src`` up to three calls deep."""
    code = getattr(function, "__code__", None)
    if code is None:
        return
    yield from (c for c in code.co_consts if isinstance(c, str))
    for cell in function.__closure__ or ():
        try:
            value = cell.cell_contents
        except ValueError:
            continue
        if isinstance(value, str):
            yield value
            # a key suffix a factory completes with the programme (``cases``)
            yield f"{KNOWN_VALUES['programme']}.{value}"
        elif isinstance(value, tuple | frozenset):
            yield from (item for item in value if isinstance(item, str))
        elif isinstance(value, types.FunctionType) and depth < 3:
            yield from _strings_in(value, depth + 1)
    namespace = getattr(function, "__globals__", {})
    for name in code.co_names:
        value = namespace.get(name)
        if isinstance(value, str):
            yield value
        elif (
            isinstance(value, types.FunctionType)
            and depth < 3
            and value.__module__.startswith("src.")
        ):
            yield from _strings_in(value, depth + 1)


def _keys_named(route: APIRoute) -> frozenset[str]:
    """Declared permission keys the route's handler or dependencies name."""
    found: set[str] = set()
    for function in [route.endpoint, *_callables(route.dependant)]:
        found.update(s for s in _strings_in(function) if s in ALL_PERMISSION_KEYS)
    return frozenset(found)


def _superuser_gated(route: APIRoute) -> bool:
    """The route sits behind the shared superuser dependency (``AdminUser`` and the
    MFA and step-up variants that build on it). A superuser holds every key, so the
    gate refuses everyone else; such a route names no key by design."""
    return get_current_active_superuser in set(_callables(route.dependant))


def _url(route: APIRoute, path: str) -> str:
    def value(match: re.Match[str]) -> str:
        name = match.group(1)
        return KNOWN_VALUES.get(name) or anonymous_sweep._dummy(route, name)

    return anonymous_sweep.PARAMETER.sub(value, path)


def _routes() -> list[tuple[str, str, str, frozenset[str]]]:
    """(method, template, url, keys the code names) for every org/admin route."""
    found = []
    for context in iter_route_contexts(app.routes):
        route = context.original_route
        path = context.path_format
        if not isinstance(route, APIRoute) or path is None:
            continue
        if not path.startswith(f"{API}/") or not ZONES & set(_zone_segments(path)):
            continue
        keys = _keys_named(route)
        if _superuser_gated(route):
            keys = keys | {SUPERUSER_GATE}
        found.extend(
            (method, path, _url(route, path), keys)
            for method in sorted(context.methods or set())
            if method not in {"HEAD", "OPTIONS"}
        )
    return found


ROUTES = _routes()


def _relative(template: str) -> str:
    return template.removeprefix(API)


# --- Tests ---------------------------------------------------------------------------


def test_the_walk_finds_both_zones() -> None:
    assert len(ROUTES) > 300
    zones = {
        zone
        for _method, path, _url_, _keys in ROUTES
        for zone in ZONES & set(_zone_segments(path))
    }
    assert zones == ZONES


def test_exceptions_name_only_existing_routes() -> None:
    existing = {(method, _relative(path)) for method, path, _url_, _keys in ROUTES}
    stale = sorted((set(EXCEPTIONS) | set(UNKEYED_ROUTES)) - existing)
    assert stale == [], f"Exceptions for routes that no longer exist: {stale}"
    assert all(reason.strip() for reason in EXCEPTIONS.values())


def test_no_org_or_admin_route_escapes_the_logged_out_sweep() -> None:
    """The logged-out half lives in tests/test_routes_require_auth.py; a route that
    file lets through unauthenticated must not sit in an org or admin zone."""
    swept = {(method, template) for method, template, _url_ in anonymous_sweep.CASES}
    skipped = sorted(
        f"{method} {path}"
        for method, path, _url_, _keys in ROUTES
        if (method, path) not in swept
    )
    assert skipped == [], "org/admin routes the logged-out sweep skips:\n" + "\n".join(
        skipped
    )


def test_every_org_and_admin_route_names_a_permission_key() -> None:
    """A route naming no declared key checks none: it needs one, or a reviewed
    exception (the member-only and machine routes above)."""
    unkeyed = sorted(
        f"{method} {_relative(path)}"
        for method, path, _url_, keys in ROUTES
        if not keys
        and (method, _relative(path)) not in EXCEPTIONS
        and (method, _relative(path)) not in UNKEYED_ROUTES
    )
    assert unkeyed == [], "Routes naming no permission key:\n" + "\n".join(unkeyed)


def test_unkeyed_list_only_holds_routes_that_still_name_no_key() -> None:
    """A route that now names a key leaves ``UNKEYED_ROUTES``."""
    named = {(method, _relative(path)) for method, path, _url_, keys in ROUTES if keys}
    fixed = sorted(set(UNKEYED_ROUTES) & named)
    assert fixed == [], f"Remove from UNKEYED_ROUTES, they name a key now: {fixed}"


@pytest.mark.usefixtures("configured")
async def test_a_signed_in_caller_without_the_key_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    organisation = await make_org(
        db_async,
        "Permission matrix",
        members=((user, MembershipRole.MEMBER),),
        apps=tuple(PRODUCTS),
    )
    # Joining an organisation with Bookings grants the default ``bookings-member``
    # bundle (``role_bundles.DEFAULT_BUNDLES``); strip it so the caller holds no key.
    await db_async.execute(
        delete(MembershipGrant).where(
            MembershipGrant.organisation_id == organisation.id
        )
    )
    await db_async.commit()
    headers = headers_for(user, organisation.id)

    gaps: list[str] = []
    stale: list[str] = []
    for method, path, url, keys in ROUTES:
        body = {"json": {}} if method in {"POST", "PUT", "PATCH"} else {}
        response = await async_client.request(method, url, headers=headers, **body)
        listed = (method, _relative(path)) in EXCEPTIONS
        label = f"{method} {_relative(path)} -> {response.status_code}"
        if response.status_code == REFUSED and listed:
            stale.append(label)
        elif response.status_code != REFUSED and not listed:
            named = sorted(keys) or "none"
            gaps.append(f"{label} (expected 403; keys named: {named})")

    assert gaps == [], "Routes that did not refuse a caller without the key:\n" + (
        "\n".join(gaps)
    )
    assert stale == [], "Listed exceptions that now answer 403, delete them:\n" + (
        "\n".join(stale)
    )
