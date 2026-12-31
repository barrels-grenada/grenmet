"""Sign-in to the Bus phone app (ADR-0079 decision 2, #2894).

Browser-only, like the Janitor app: an emailed code, no client secret, no self
sign-up. ``bus-member`` grants sign-in only; ``transport.drive`` and
``transport.ride`` come from the transport roles. Which routes accept the app's
session is tested with the routes, in ``test_runs.py``.
"""

from src.auth import apps
from src.auth.permissions import DEFAULT_ROLES


def test_bus_is_a_browser_only_public_client() -> None:
    bus = apps.get_app("bus")
    assert bus.scope == "app"
    assert bus.methods == frozenset({"email_code"})
    assert bus.self_signup is False
    assert bus.public_client is True
    assert bus.client_secret == ""
    assert bus.default_role == "bus-member"
    assert bus.access_permission == "app.bus.access"
    assert bus.url == "https://bus.barrels.gd"


def test_the_bus_role_grants_sign_in_and_nothing_else() -> None:
    _, keys = DEFAULT_ROLES["bus-member"]
    assert keys == ("app.bus.access",)
