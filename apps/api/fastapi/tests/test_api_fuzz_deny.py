"""The write fuzz deny list covers every route with an outside effect (#3074)."""

import pytest

from src.main import app
from tests.fuzz_deny import (
    FUZZED_DESPITE_OUTBOUND,
    is_denied,
    operation_domains,
    outbound_domains,
)
from tests.test_outbound_http_inventory import INVENTORY

OWNERS = operation_domains(app)

NAMED_ROUTES = [
    ("POST", "/api/v1/cap/alerts/{alert_id}/emergency-publish"),
    ("POST", "/api/v1/events/org/orders/{order_id}/refunds"),
    ("POST", "/api/v1/eregister/observations/{observation_id}/email"),
    ("POST", "/api/v1/auth/password/recovery"),
    ("POST", "/api/v1/hr/documents"),
    ("POST", "/api/v1/organisations/{organisation_id}/invitations"),
    ("POST", "/api/v1/auth/users"),
    ("POST", "/api/v1/auth/users/me/password/code"),
    ("POST", "/api/v1/auth/users/me/confirm/code"),
    ("POST", "/api/v1/auth/users/me/security/2fa/code"),
    ("POST", "/api/v1/auth/onboarding/{user_id}/resend-verification"),
    ("POST", "/api/v1/cap/hazard-profiles/{profile_id}/approve"),
    ("POST", "/api/v1/payments/org/intents/{intent_id}/refunds"),
]


def test_every_inventory_domain_is_denied_or_justified() -> None:
    domains = {name.split("/")[0] for name in INVENTORY if "/" in name}
    assert domains - outbound_domains() == set(FUZZED_DESPITE_OUTBOUND) & domains
    assert all(FUZZED_DESPITE_OUTBOUND.values())


def test_every_route_of_an_outbound_domain_is_denied() -> None:
    owned = [key for key, domain in OWNERS.items() if domain in outbound_domains()]
    assert owned, "no route belongs to an outbound domain: the mapping is broken"
    assert all(is_denied(method, path, OWNERS) for method, path in owned)


@pytest.mark.parametrize(("method", "path"), NAMED_ROUTES)
def test_named_routes_with_outside_effects_are_denied(method: str, path: str) -> None:
    assert (method, path) in OWNERS, f"{method} {path} is not a route any more"
    assert is_denied(method, path, OWNERS)


def test_every_write_operation_resolves_to_an_owner() -> None:
    missing = sorted(
        f"{method.upper()} {path}"
        for path, operations in app.openapi()["paths"].items()
        for method in operations
        if method.upper() in {"POST", "PUT", "PATCH", "DELETE"}
        and (method.upper(), path) not in OWNERS
    )
    assert not missing, f"no owner found for: {missing[:10]}"
