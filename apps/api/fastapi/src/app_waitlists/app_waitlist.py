"""Notify-me sign-ups for coming-soon Barrels apps (#2475).

Each coming-soon app has one mailing list, keyed ``app-open-<app id>``, in the
existing ``list_subscription`` table. Sign-up, double opt-in, one-list
unsubscribe, preferences and the pending-row purge all come from the
subscriptions module.

The app ids and names here mirror the shared catalogue: ``status: "soon"`` in
``packages/ui/src/lib/app-status.ts`` and the ``name`` in
``packages/ui/src/lib/app-catalogue.ts``. The drift check is
``scripts/guardrails/app-waitlist-parity.test.mjs``, which fails when they differ.
Change both files together. When an app goes live, move it in the same change:
remove it from ``COMING_SOON_APP_NAMES`` and add it to ``LAUNCHED_APPS`` with its
name and public URL. The drift check forces both edits.

``LAUNCHED_APPS`` keeps the name of an app whose notify list still has subscribers,
so their unsubscribe and preferences pages keep the real name after launch, and it
holds the public URL the "now open" mail links to. Both come from the catalogue.
"""

import uuid
from typing import NamedTuple, Protocol

LIST_KEY_PREFIX = "app-open-"

# The store that shows the coming-soon apps. Its public site (``barrels``)
# supplies the origin for confirm and unsubscribe redirects.
STORE_SITE_KEY = "barrels"

COMING_SOON_APP_NAMES: dict[str, str] = {
    "automotive": "Automotive",
    "shop-keeper": "Shop Keeper",
    "salesbus": "Salesbus",
    "janitor": "Janitor",
    "barrels-shop": "Barrels Shop",
    "homegrown": "Homegrown",
    "delivery": "Delivery",
    "barrels-business": "Barrels Business",
    "model-dashboard": "Model dashboard",
    "met-phone-app": "Met Service phone app",
    "evidence-library": "Evidence library",
    "surface": "Climate database (SURFACE)",
    "wis2box": "Data exchange (wis2box)",
    "hr": "HR",
    "jobs": "Barrels Jobs",
    "education": "Learn",
    "gaa": "Airports Authority",
    "knowledge": "Barrels Knowledge",
    "daily-home": "Barrels daily home",
    "passport": "Barrels Passport",
    "community": "Community app",
    "streaming": "Streaming and media",
    "health": "Barrels Health",
    "subscriptions": "App subscriptions",
}


class LaunchedApp(NamedTuple):
    """A live app that once had a notify list: its display name and public URL."""

    name: str
    url: str


# Live apps that left COMING_SOON_APP_NAMES. Empty until the first app launches.
LAUNCHED_APPS: dict[str, LaunchedApp] = {}


def launched_app(app_id: str) -> LaunchedApp | None:
    return LAUNCHED_APPS.get(app_id)


def launched_name(list_key_value: str) -> str | None:
    """Display name of a launched app's notify list, or None for any other list."""
    if not list_key_value.startswith(LIST_KEY_PREFIX):
        return None
    launched = LAUNCHED_APPS.get(list_key_value[len(LIST_KEY_PREFIX) :])
    return launched.name if launched is not None else None


def app_id_for(list_key_value: str) -> str | None:
    """The app id of a notify-me list, or None for any other list."""
    if not list_key_value.startswith(LIST_KEY_PREFIX):
        return None
    return list_key_value[len(LIST_KEY_PREFIX) :] or None


def is_coming_soon(app_id: str) -> bool:
    return app_id in COMING_SOON_APP_NAMES


def list_key(app_id: str) -> str:
    """The mailing list of one coming-soon app."""
    return f"{LIST_KEY_PREFIX}{app_id}"


def site_key_for(list_key_value: str) -> str:
    """The public site whose origin a list's links use.

    Notify-me lists have no site of their own, so they use the store's."""
    if list_key_value.startswith(LIST_KEY_PREFIX):
        return STORE_SITE_KEY
    return list_key_value


def mailing_lists() -> dict[str, tuple[str, str]]:
    """List key -> (key, display name) for every coming-soon app."""
    return {
        list_key(app_id): (list_key(app_id), name)
        for app_id, name in COMING_SOON_APP_NAMES.items()
    }


class ListRow(Protocol):
    """The two fields of a subscription row that the release needs."""

    @property
    def id(self) -> uuid.UUID: ...
    @property
    def list_key(self) -> str: ...
