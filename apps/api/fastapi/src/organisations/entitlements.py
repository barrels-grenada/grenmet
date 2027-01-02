"""What an organisation can be entitled to: registered apps plus platform products.

``org.organisation_app`` rows name one of these keys. Registered apps come from
``src/auth/apps.py`` (they have their own sign-in); products are platform APIs
that organisations use from their own sites and have no sign-in of their own.
``require_org_app`` (``dependencies.py``) enforces an entitlement per request.
"""

from dataclasses import dataclass

from src.auth import apps as auth_apps

#: Platform products an organisation may be entitled to (key -> label).
PRODUCTS: dict[str, str] = {
    "bookings": "Barrels Bookings",
    "rewards": "Barrels Rewards",
    "contacts": "Barrels Contacts",
    "commerce": "Barrels Commerce",
    "payments": "Barrels Payments",
    "webhooks": "Barrels Webhooks",
    "opslog": "Barrels Operations Log",
    "passes": "Barrels Passes",
    "guarding": "Barrels Security Shifts",
    "fleet": "Barrels Keys and Vehicles",
    "incidents": "Barrels Incidents",
    "purchasing": "Purchase orders",
    "workorders": "Barrels Work Orders",
    "inspections": "Barrels Inspections",
    "tenancies": "Barrels Tenancies",
    "requests": "Barrels Requests",
    "safety": "Barrels Safety",
    "janitorial": "Barrels Janitor",
    "aviationmet": "Barrels Aviation Met",
    "opspicture": "Barrels Operations Picture",
    "analytics": "Barrels Analytics",
    "carpark": "Barrels Parking",
}

#: Products no organisation API key can reach (no ``<product>.read`` or ``.write``
#: scope, no key declared for them). Aviation met issues regulated safety
#: products from a signed-in forecaster; an unattended key must not draft, check
#: or issue a warning. Its routes take session users with organisation keys only.
#: The ops picture is a read model for signed-in staff; its ``opspicture.read`` is a
#: member key, not an API-key scope.
#: Commerce is the shop's till and stock: no organisation API key reaches it (#3616).
NO_API_KEY_PRODUCTS: frozenset[str] = frozenset(
    {
        "aviationmet",
        "opspicture",
        "commerce",
        "analytics",
        "purchasing",
        "workorders",
        "inspections",
        "tenancies",
        "passes",
        "guarding",
        "fleet",
        "requests",
        "carpark",
    }
)


@dataclass(frozen=True)
class EntitlementOption:
    key: str
    label: str


def options() -> list[EntitlementOption]:
    """Every entitlement key once, registered apps first, in display order.

    A product that is also a registered app (Bookings has its own sign-in and is
    sold as a platform product) is listed once, as the app (#2817).
    """
    apps = [EntitlementOption(app.key, app.label) for app in auth_apps.all_apps()]
    app_keys = {option.key for option in apps}
    products = [
        EntitlementOption(key, label)
        for key, label in PRODUCTS.items()
        if key not in app_keys
    ]
    return [*apps, *products]


def is_known(key: str) -> bool:
    return key in PRODUCTS or auth_apps.is_registered(key)


#: Entitlements granted together with another (ADR-0028): an organisation that takes
#: bookings holds the people it books, so it gets the contact book (view, merge,
#: erase). Switching `bookings` off later leaves `contacts` alone; `contacts` is
#: still sold on its own.
#: The shop apps (Salesbus, Shop Keeper) read their business through the commerce
#: entitlement too (`commerce.service.list_my_organisations`), so switching either on
#: from the control plane switches commerce on in the same transaction (#3616).
BUNDLED_WITH: dict[str, tuple[str, ...]] = {
    "bookings": ("contacts",),
    "salesbus": ("commerce",),
    "shopkeeper": ("commerce",),
}
