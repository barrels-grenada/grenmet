"""What the wxproducts module adds to the app (ADR-0031 manifest).

Routers and permission keys so far (#2873): its models and registrations
are still wired in ``src/database.py``.
Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef

DOMAIN = Domain(
    name="wxproducts",
    mounts=(
        Mount("wxproducts.wxproducts", "src.wxproducts.router:router"),
        # After the public forecast and the sector outlook (``forecasts``), which
        # sat between the two; keeps the OpenAPI path order (#3001).
        Mount("wxproducts.wxproducts_drafts", "src.wxproducts.router:router_drafts"),
        # After the aviation check (``aviation_reports``), which sat between
        # the two halves; keeps the OpenAPI path order (#3001).
        Mount("wxproducts.wxproducts_tail", "src.wxproducts.router:router_tail"),
        # After the tracked tropical systems (``tropical_systems``), which sat
        # between the two; keeps the OpenAPI path order (#3001).
        Mount("wxproducts.wxproducts_end", "src.wxproducts.router:router_end"),
    ),
    # The aerodrome report source moved to ``aviation_reports`` (#3001).
    registrations=(
        # Day-ahead forecasts for forecast verification (#4102).
        "src.wxproducts.verification_source",
        # Saved GMS alert revisions for CAP escalation (#3249).
        "src.wxproducts.alert_source",
        # The current published outlook for the tropical systems module (#3001).
        "src.wxproducts.outlook_source",
        # The published products and the weather session for the forecasts module (#3001).
        "src.wxproducts.published_source",
        # Which products are published, for the Met Office shift handover.
        "src.wxproducts.shift_source",
        # The PDF of a published CAP warning.
        "src.wxproducts.warning_source",
    ),
    # Clears the name older aviation drafts kept for the person (#3423).
    account_deletion=("src.wxproducts.account_deletion:on_account_deleted",),
    worker_modules=("src.wxproducts.outbox_handlers",),
    permissions=(
        # GMS tropical systems: renaming or linking, merging, and closing or reopening a
        # tracked system, one key each (owner decision 29 Nov 2026; split #3424).
        # Separate from outlook access.
        PermissionDef(
            "wxproducts.systems.manage",
            "Rename a tracked tropical system or link its NHC identifiers (outlook access alone does not allow it)",
        ),
        PermissionDef(
            "wxproducts.systems.merge",
            "Merge a tracked tropical system into another (it is closed as merged)",
        ),
        PermissionDef(
            "wxproducts.systems.close",
            "Close or reopen a tracked tropical system",
        ),
        PermissionDef(
            "wxproducts.systems.create",
            "Start tracking a tropical system by hand (outlook access is also needed)",
        ),
        # One key per authoring action, required on top of the desk's grade policy
        # for the product kind (#3424 B1).
        PermissionDef(
            "wxproducts.products.draft",
            "Save a weather product or aviation draft (access to the product kind is also needed)",
        ),
        PermissionDef(
            "wxproducts.products.publish",
            "Publish a weather product (access to the product kind is also needed)",
        ),
        PermissionDef(
            "wxproducts.products.withdraw",
            "Withdraw a published weather product (access to the product kind is also needed)",
        ),
        PermissionDef(
            "wxproducts.products.export",
            "Download published weather products as CSV or JSON for a date range (names the forecasters)",
        ),
    ),
    # Time-based GMS notifications, every five minutes (run_gms_notification_sweeps).
    notification_sweeps=("src.wxproducts.gms_sweeps:run",),
)
