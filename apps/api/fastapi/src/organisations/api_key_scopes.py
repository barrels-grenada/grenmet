"""The scope vocabulary of organisation API keys (ADR-0029, PF5).

A scope is ``<product>.<read|write>`` for a platform product in
``entitlements.PRODUCTS`` (except ``NO_API_KEY_PRODUCTS``), and it is a permission key the product declares in
its manifest (collected in ``src/auth/permissions.py``). A pair missing from
that catalogue is not grantable. Scopes are product-level on purpose: they say which
product API a key may call, while the organisation's entitlement and the key's
creator role bound what it can ever hold.

Two lists (#2883): ``all_scopes`` holds the scopes of switched-on products (what
a new key may be granted); ``declared_scopes`` holds every scope a manifest
declares, switched on or not (what a route may name, and what is never an
organisation grant), so switching a product off never turns its scopes into
something else.
"""

from collections.abc import Collection

from src.auth.permissions import ALL_PERMISSION_KEYS, DECLARED_PERMISSIONS
from src.organisations import entitlements

_DECLARED_KEYS: frozenset[str] = frozenset(p.key for p in DECLARED_PERMISSIONS)

ACCESS_LEVELS: tuple[str, ...] = ("read", "write")


def _scopes(keys: Collection[str]) -> list[str]:
    return [
        scope
        for product in entitlements.PRODUCTS
        if product not in entitlements.NO_API_KEY_PRODUCTS
        for level in ACCESS_LEVELS
        if (scope := f"{product}.{level}") in keys
    ]


def all_scopes() -> list[str]:
    """Every grantable scope, in product then access order."""
    return _scopes(ALL_PERMISSION_KEYS)


def declared_scopes() -> list[str]:
    """Every scope a manifest declares, its product switched on or not."""
    return _scopes(_DECLARED_KEYS)


def is_valid(scope: str) -> bool:
    return scope in all_scopes()


def is_declared(scope: str) -> bool:
    return scope in declared_scopes()


def product_of(scope: str) -> str:
    """The entitlement key a scope belongs to (``bookings.read`` -> ``bookings``)."""
    return scope.partition(".")[0]
