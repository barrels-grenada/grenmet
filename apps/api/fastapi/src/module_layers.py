"""Which layer each package under ``src/`` belongs to (ADR-0077).

Three layers, each allowed to import only from the layers below it:

1. **Kernel**: the shared plumbing in ``src/*.py`` and ``src/utils`` (database,
   orm, pagination, rate limits, email transport, outbox, request context). It
   imports no module.
2. **Platform modules**: the fundamentals every product builds on. They may use
   the kernel and other platform modules, never a product module.
3. **Product modules**: one business capability each. They may use the kernel
   and the platform, never another product module. Two products that must
   react to each other use the outbox, or a hook that a platform module defines
   and the product registers.

The composition roots (``main.py``, ``domains.py``, ``database.py``) wire every
module into the app and may import anything.

Plain data only: this file imports nothing, so anything can read it.
``tests/test_module_boundaries.py`` enforces the rules and fails when a package
is missing from both sets below.
"""

from __future__ import annotations

# Kernel files allowed to import any module because they assemble the app.
COMPOSITION_ROOTS: frozenset[str] = frozenset({"main.py", "domains.py", "database.py"})

# Kernel packages (directories under src/ that are plumbing, not modules).
KERNEL_PACKAGES: frozenset[str] = frozenset({"utils"})

# Fundamentals any product may use. Keep this list short: a module belongs here
# only when several unrelated products need it and it knows no product.
PLATFORM_MODULES: frozenset[str] = frozenset(
    {
        "analytics",
        "approvals",
        "audit",
        "auth",
        "baseline",
        "billing",
        "cases",
        "commerce",
        "contact_forms",
        "contacts",
        "content_distribution",
        "environmental",
        "feature_flags",
        "feedback",
        "flights",
        "gmspro",
        "hazard_library",
        "iwxxm",
        "monitoring",
        "notifications",
        "operations",
        "opspicture",
        "organisations",
        "payments",
        "profile_images",
        "push",
        "rewards",
        "rewards_gamification",
        "rewards_social",
        "staff",
        "storage",
        "subscriptions",
        "webhooks",
        "webhooks_out",
        "worker",
    }
)

# One business capability each; never import one another.
PRODUCT_MODULES: frozenset[str] = frozenset(
    {
        "almanac",
        "app_waitlists",
        "aviation_reports",
        "aviationmet",
        "bookings",
        "cap",
        "carpark",
        "climate_bulletins",
        "eregister",
        "events",
        "fleet",
        "forecasts",
        "forecast_verification",
        "guarding",
        "hr",
        "incidents",
        "inspections",
        "janitorial",
        "models_guidance",
        "nhc",
        "opslog",
        "passes",
        "requests",
        "salesbus",
        "staff_tickets",
        "stores",
        "tenancies",
        "ticketing",
        "transport",
        "tropical_systems",
        "workorders",
        "wxproducts",
        "wxwatch",
    }
)

# Products taken out on purpose. To take one out, add its name here and delete its
# folder in the same change; it stays in PRODUCT_MODULES. ``src/domains.py`` stops
# the API and the workers when a product folder is missing and not named here, so
# a packaging mistake never starts with routes missing. Not usable yet:
# tests/test_product_removal.py lists what must be settled before the first name
# goes in.
REMOVED_PRODUCTS: frozenset[str] = frozenset()

# Imports that are never allowed, whatever the layers say, with no allowlist.
# HR and the staff directory never read safety cases or incidents: ICAO Annex 19
# protects safety reports from being used against the people who file them
# (ADR-0079 decision 9, #2889).
NEVER_IMPORTS: dict[str, frozenset[str]] = {
    "hr": frozenset({"cases", "incidents"}),
    "staff": frozenset({"cases", "incidents"}),
}
