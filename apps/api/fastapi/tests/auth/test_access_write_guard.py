"""Every write that can give someone access asks a superuser for a recent code, or says why not.

``test_step_up.py`` finds superuser and admin routes by how they check the caller. That
misses a route any keyed manager may call which gives access all the same. This test looks
at what a route does instead, in every module. A write route counts when

* it names an account-administration key or a key that needs two-step sign-in, or
* its handler reaches code that creates a role assignment, a membership or an API key.

Each one is gated (ADR-0070 section 3), listed as ungated in ``test_step_up.py``, or
listed here with its reason. It follows plain functions of ``src`` four calls deep, so a
grant made through a method or a callback is not seen.
"""

import inspect
import re
import types
from collections.abc import Iterator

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
GRANT_CALL = re.compile(r"\b(?:UserRoleAssignment|UserRoleLink|Membership|ApiKey)\(")

UNGATED_ACCESS_WRITES: dict[tuple[str, str], str] = {
    (
        "POST",
        "/api/v1/auth/onboarding/accounts",
    ): "creates an account with no password, role or app access; the activation link that opens it is gated",
    (
        "POST",
        "/api/v1/auth/onboarding/{}/resend-verification",
    ): "sends mail only (ADR-0070 section 3)",
    (
        "DELETE",
        "/api/v1/auth/onboarding/{}/activation",
    ): "cancels a link: takes a way in away",
    (
        "DELETE",
        "/api/v1/auth/onboarding/{}/sign-in-setup",
    ): "cancels a link: takes a way in away",
    (
        "POST",
        "/api/v1/hr/organisations",
    ): "registers an employer's name and code; gives no membership or app access",
    ("PATCH", "/api/v1/hr/organisations/{}"): "changes a display name only",
    (
        "POST",
        "/api/v1/organisations/org/api-keys",
    ): "an owner's or admin's key for their own organisation, from apps that cannot step up",
    (
        "POST",
        "/api/v1/organisations/org/api-keys/{}/rotate",
    ): "replaces a key of the caller's own organisation; it gains no scope",
    (
        "POST",
        "/api/v1/organisations/invitations/accept",
    ): "the invited person accepts for themself; the invitation is where access is given",
}


def _source_functions(
    function: object, depth: int = 0, seen: set[object] | None = None
) -> Iterator[types.FunctionType]:
    """``function`` and the ``src`` functions it calls by name or as ``module.name``."""
    seen = set() if seen is None else seen
    if not isinstance(function, types.FunctionType) or function in seen:
        return
    seen.add(function)
    yield function
    if depth == 4:
        return
    names = function.__code__.co_names
    for name in names:
        value = function.__globals__.get(name)
        found = [value]
        if isinstance(value, types.ModuleType):
            found = [getattr(value, attribute, None) for attribute in names]
        for item in found:
            if getattr(item, "__module__", "").startswith("src."):
                yield from _source_functions(item, depth + 1, seen)


def _access_writes() -> set[tuple[str, str]]:
    found = set()
    for path, route in _api_routes(app.routes, ""):
        writes = (route.methods or set()) - {"GET", "HEAD", "OPTIONS"}
        if not writes:
            continue
        handlers = [route.endpoint, *_callables(route.dependant)]
        if _keys_named(route) & ACCESS_KEYS or any(
            GRANT_CALL.search(inspect.getsource(function))
            for handler in handlers
            for function in _source_functions(handler)
        ):
            found |= {(method, _template(path)) for method in writes}
    return found


def test_every_write_that_can_give_access_is_gated_or_listed_with_a_reason() -> None:
    found = _access_writes()
    # It must see routes of each kind, or it could pass for the wrong reason.
    assert {
        ("POST", "/api/v1/auth/role-assignments"),
        ("POST", "/api/v1/hr/org/staff"),
        ("POST", "/api/v1/auth/onboarding/{}/sign-in-setup"),
    } <= found
    gated = _gated_routes()
    listed = UNGATED_SUPERUSER_WRITES | set(WIDENED_UNGATED_WRITES)
    assert sorted(found - gated - listed - set(UNGATED_ACCESS_WRITES)) == []
    # An entry that is gone, gated now or listed twice is stale: keep the list honest.
    assert sorted(set(UNGATED_ACCESS_WRITES) - found) == []
    assert sorted(set(UNGATED_ACCESS_WRITES) & (gated | listed)) == []
