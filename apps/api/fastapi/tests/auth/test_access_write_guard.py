"""Writes seen giving someone access ask a superuser for a recent code, or say why not.

``test_step_up.py`` finds superuser and admin routes by how they check the caller. That
misses a route any keyed manager may call which gives access all the same. This test looks
at what a route does instead, in every module. A write route counts when

* it names an account-administration key or a key that needs two-step sign-in, or
* its handler reaches code that writes one of ``GRANT``: a role assignment, a membership
  or its role, a grant (any class named ``...Grant``), an invitation, an app switched on,
  a product's access policy, an API key, a scanner's pass or pairing, a role's
  permissions, superuser status or an approved registration.

Each one it finds is gated (ADR-0070 section 3), listed as ungated in
``test_step_up.py``, or listed here with its reason.

A pass is not proof that no other write gives access. The test does not see

* a grant whose class or field is not in ``GRANT``: besides classes named ``...Grant``
  that is a fixed list of names, so another class counts only once it is added there;
* a key named inside ``service.function()`` or read as ``module.CONSTANT``: keys are
  looked for in the handler, its dependencies and the helpers they call by bare name,
  three calls deep;
* a grant made through a method, a callback, ``setattr`` or plain SQL: grants are
  followed through ``src`` functions called as ``name`` or ``module.name``, four calls
  deep, through decorators, nested functions and imports made inside a function.

Check a route like that by hand.
"""

import inspect
import re
import sys
import types
from collections.abc import Callable, Iterable, Iterator
from typing import Any

from fastapi.routing import APIRoute

from src.auth.permissions import TWO_STEP_PERMISSION_KEYS, USER_ADMIN_KEYS
from src.main import app
from tests.auth.test_step_up import (
    UNGATED_SUPERUSER_WRITES,
    WIDENED_UNGATED_WRITES,
    _api_routes,
    _gated_routes,
    _template,
)
from tests.test_permission_matrix import _callables, _keys_named

#: Named by every app sign-in route, to refuse people the console does not admit.
CONSOLE_SIGN_IN_KEY = "app.barrels-admin.access"
ACCESS_KEYS = {*USER_ADMIN_KEYS, *TWO_STEP_PERMISSION_KEYS} - {CONSOLE_SIGN_IN_KEY}
GRANT = re.compile(
    r"\b(?:UserRoleAssignment|UserRoleLink|RolePermissionLink|Membership|\w+Grant"
    r"|Invitation|SuperuserInvitation|OrganisationApp|ProductAccessPolicy|ApiKey"
    r"|TicketingPairing|ScanVolunteerInvite)\("
    r"|\b(?:membership|existing)\.role\s*=[^=]|\brole\.permissions\s*=[^=]"
    r"|\.is_superuser\s*=\s*True|\.registration_pending\s*=\s*False"
)
CALLS_DEEP = 4

OWN_SIGN_IN = "the person signing in gets the app's own basic role, for themself only"
OWN_ORGANISATION = (
    "an owner, admin or team manager acts in their own organisation; the membership is "
    "required, a superuser has no shortcut, and these apps cannot step up"
)
OWN_EVENT = (
    "someone with the event organisation's door permission, or Barrels staff given the "
    "events door role, lets a phone scan tickets for that one event until it is over; a "
    "superuser has no shortcut"
)
NEW_ORGANISATION = "the person registers a business of their own and becomes its owner"
LINK_CANCELLED = "cancels a link: takes a way in away"

UNGATED_ACCESS_WRITES: dict[tuple[str, str], str] = {
    (
        "POST",
        "/api/v1/auth/closed-account/wipe",
    ): "the owner deletes their own closed account for good; clearing the approval mark on the emptied row gives nobody access",
    (
        "POST",
        "/api/v1/auth/onboarding/accounts",
    ): "creates an account with no role or app access; only the address owner, or a link that is itself gated, can open it",
    (
        "POST",
        "/api/v1/auth/onboarding/{}/resend-verification",
    ): "sends mail only (ADR-0070 section 3)",
    ("DELETE", "/api/v1/auth/onboarding/{}/activation"): LINK_CANCELLED,
    ("DELETE", "/api/v1/auth/onboarding/{}/sign-in-setup"): LINK_CANCELLED,
    (
        "POST",
        "/api/v1/hr/organisations",
    ): "registers an employer's name and code; gives no membership or app access",
    ("PATCH", "/api/v1/hr/organisations/{}"): "changes a display name only",
    (
        "POST",
        "/api/v1/organisations/invitations/accept",
    ): "the invited person accepts for themself; the invitation is where access is given",
    (
        "POST",
        "/api/v1/auth/superuser-invitations/accept",
    ): "the invited person accepts for themself; sending the invitation is gated",
    ("POST", "/api/v1/bookings/me/organisations"): NEW_ORGANISATION,
    ("POST", "/api/v1/events/manage/organiser"): NEW_ORGANISATION,
    ("POST", "/api/v1/auth/account/apps/{}/join"): OWN_SIGN_IN,
    ("POST", "/api/v1/events/org/events/{}/scan-jobs"): OWN_EVENT,
    (
        "POST",
        "/api/v1/events/org/events/{}/scan-jobs/{}/volunteer-invites",
    ): OWN_EVENT,
    **{
        ("POST", f"/api/v1/auth/apps/{{}}/{step}"): OWN_SIGN_IN
        for step in (
            "email-code/verify",
            "google/finish",
            "handoff",
            "handoff/redeem",
            "login",
            "phone-code/verify",
        )
    },
    **{
        (method, f"/api/v1/{path}"): OWN_ORGANISATION
        for method, path in (
            ("PUT", "analytics/org/dashboard-switch"),
            ("POST", "organisations/org/api-keys"),
            ("POST", "organisations/org/api-keys/{}/rotate"),
            ("POST", "organisations/org/grants/{}/revoke"),
            ("POST", "organisations/org/members/{}/grants"),
            ("POST", "organisations/{}/invitations"),
            ("POST", "organisations/{}/join-requests/{}/decision"),
            ("PATCH", "organisations/{}/members/{}"),
            ("POST", "ticketing/org/events/{}/pairings"),
        )
    },
}


def _names(code: types.CodeType) -> set[str]:
    """Every global, attribute and import a function names, nested functions included."""
    names = set(code.co_names)
    for constant in code.co_consts:
        if isinstance(constant, types.CodeType):
            names |= _names(constant)
    return names


def _calls(function: types.FunctionType) -> Iterator[types.FunctionType]:
    """The ``src`` functions ``function`` names, as ``name`` or as ``module.name``."""
    names = _names(function.__code__)
    imported = {sys.modules[name] for name in names if name in sys.modules}
    values = [function.__globals__.get(name) for name in names]
    values += [getattr(module, name, None) for module in imported for name in names]
    modules = imported | {v for v in values if isinstance(v, types.ModuleType)}
    values += [getattr(module, name, None) for module in modules for name in names]
    for value in values:
        target = inspect.unwrap(value) if callable(value) else value
        if isinstance(target, types.FunctionType) and target.__module__.startswith(
            "src."
        ):
            yield target


def _reached(handlers: Iterable[Callable[..., Any]]) -> set[types.FunctionType]:
    """The handlers and what they call, nearest first so no path is cut short."""
    level = {inspect.unwrap(handler) for handler in handlers}
    level = {f for f in level if isinstance(f, types.FunctionType)}
    seen = set(level)
    for _ in range(CALLS_DEEP):
        level = {called for function in level for called in _calls(function)} - seen
        seen |= level
    return seen


def _gives_access(route: APIRoute) -> bool:
    handlers = [route.endpoint, *_callables(route.dependant)]
    in_body = _names_a_key(inspect.unwrap(route.endpoint))
    return (
        in_body
        or bool(_keys_named(route) & ACCESS_KEYS)
        or any(GRANT.search(inspect.getsource(f)) for f in _reached(handlers))
    )


def _names_a_key(handler: Callable[..., Any]) -> bool:
    """A rate-limited handler is wrapped, so its own text is read for keys too."""
    source = inspect.getsource(handler)
    return any(f'"{key}"' in source for key in ACCESS_KEYS)


def _access_writes() -> set[tuple[str, str]]:
    return {
        (method, _template(path))
        for path, route in _api_routes(app.routes, "")
        if (writes := (route.methods or set()) - {"GET", "HEAD", "OPTIONS"})
        and _gives_access(route)
        for method in writes
    }


def test_every_write_that_can_give_access_is_gated_or_listed_with_a_reason() -> None:
    found = _access_writes()
    # It must see routes of each kind, or it could pass for the wrong reason: a plain
    # handler, a rate-limited one, and one whose grant is made in another module.
    assert {
        ("POST", "/api/v1/auth/role-assignments"),
        ("POST", "/api/v1/hr/org/staff"),
        ("POST", "/api/v1/auth/onboarding/{}/sign-in-setup"),
        ("POST", "/api/v1/bookings/me/organisations"),
        ("POST", "/api/v1/organisations/{}/invitations"),
        ("POST", "/api/v1/janitorial/grants"),
    } <= found
    gated = _gated_routes()
    listed = UNGATED_SUPERUSER_WRITES | set(WIDENED_UNGATED_WRITES)
    assert sorted(found - gated - listed - set(UNGATED_ACCESS_WRITES)) == []
    # An entry that is gone, gated now or listed twice is stale: keep the list honest.
    assert sorted(set(UNGATED_ACCESS_WRITES) - found) == []
    assert sorted(set(UNGATED_ACCESS_WRITES) & (gated | listed)) == []
