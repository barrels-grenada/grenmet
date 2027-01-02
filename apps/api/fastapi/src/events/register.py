"""What the events module adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef, WorkerJob

DOMAIN = Domain(
    name="events",
    personal_data="src.events.personal_data:about",
    mounts=(
        Mount("events.events", "src.events.router:router"),
        Mount("events.moderation", "src.events.moderation_router:router"),
        Mount("events.org", "src.events.org_router:router"),
        Mount("events.scan", "src.events.scan_router:router"),
        Mount("events.scan_volunteer", "src.events.scan_volunteer_router:router"),
        Mount("events.staff", "src.events.staff_router:router"),
        # The account's tickets on the Barrels ID page, under /rewards (#2873).
        Mount("events.account_tickets", "src.events.account_tickets_router:router"),
    ),
    # Its reward source and badges (rewards imports no Events code, #2873), and its
    # daily totals for the analytics rollup (analytics imports no Events code).
    registrations=(
        "src.events.analytics_source",
        "src.events.notifications",
        "src.events.rewards_sources",
        "src.events.organisation_hooks",
    ),
    # Account deletion step (src/auth/account_deletion.py): the member profile and
    # social rows go, shared messages keep a placeholder (#1318).
    account_deletion=("src.events.account_deletion:on_account_deleted",),
    # Outbox handlers (events.notify, order paid, refunded, refund requested).
    worker_modules=(
        "src.events.outbox",
        "src.events.payment_handlers",
        # The check of a waiting reminder right before it is sent.
        "src.events.reminders",
    ),
    jobs=(
        # Event reminders (events starting in 23-24 hours), hourly; one per member
        # and event start time.
        WorkerJob("src.events.jobs:enqueue_event_reminders", cron={"minute": {12}}),
        # Unpaid paid-tier orders (EVENTS_ORDER_HOLD_MINUTES, default 30) are
        # cancelled and their stock released, every 5 minutes.
        WorkerJob(
            "src.events.jobs:expire_unpaid_event_orders",
            cron={"minute": set(range(3, 60, 5))},
        ),
        # Buyer contacts backfilled from old orders, every 10 minutes.
        WorkerJob(
            "src.events.jobs:backfill_event_buyer_contacts",
            cron={"minute": set(range(0, 60, 10))},
        ),
        # Used and expired Scan grant links deleted daily at 03:40 UTC (#4002).
        WorkerJob(
            "src.events.jobs:purge_scan_grants", cron={"hour": {3}, "minute": {40}}
        ),
    ),
    # Columns holding a storage upload id; the upload sweep keeps what they name.
    upload_references=(
        "src.events.models:Organiser.logo_file_id",
        "src.events.models:Listing.image_file_id",
    ),
    permissions=(
        # Was superuser-only with step-up (#3424). A superuser holds every global key.
        PermissionDef(
            "events.organisers.approve",
            "Approve an organiser so they can publish events",
            risk="elevated",
        ),
        # Barrels Events — app access is a permission; module keys narrow it further
        PermissionDef("app.events.access", "Sign in to Barrels Events"),
        PermissionDef(
            "events.member.write",
            "RSVP, save, follow, join groups, connect and message on Barrels Events",
        ),
        PermissionDef(
            "events.organiser.manage", "Create and manage events as an organiser"
        ),
        PermissionDef(
            "events.moderate", "Review reports and resident event suggestions"
        ),
        # Barrels staff operations on any organiser's events (ADR-0050). Global keys
        # held through a role assignment only (``policy.has_role_permission``); a
        # superuser has none implicitly and there is no staff team-management key.
        PermissionDef(
            "events.ops.door",
            "Staff: admit tickets and see the door list for any organiser's event",
        ),
        PermissionDef(
            "events.ops.till",
            "Staff: take payments at the till for any organiser's event (needs two-step sign-in)",
        ),
        PermissionDef(
            "events.ops.refunds",
            "Staff: refund orders for any organiser's event, including the refund of an order cancel (with events.ops.cancel) or of an event cancel with paid online sales (with events.ops.listings) (needs two-step sign-in)",
        ),
        PermissionDef(
            "events.ops.cancel",
            "Staff: cancel orders for any organiser's event; a cancel that refunds money also needs events.ops.refunds (needs two-step sign-in)",
        ),
        PermissionDef(
            "events.ops.settlement",
            "Staff: read orders and settlement for any organiser's event (needs two-step sign-in)",
        ),
        PermissionDef(
            "events.ops.listings",
            "Staff: cancel any organiser's event (needs two-step sign-in)",
        ),
        # Organisation-bound keys (ADR-0044): held inside one organisation through
        # its membership, never through a staff role. Role bundles arrive in S1.
        PermissionDef(
            "events.listings.manage",
            "Create, edit, publish and postpone the organisation's events. No route checks it now; it stays in the events-manager bundle (cancelling is events.listings.cancel)",
            binding="organisation",
            entitlement="events",
        ),
        PermissionDef(
            "events.listings.cancel",
            "Cancel the organisation's events",
            binding="organisation",
            entitlement="events",
        ),
        PermissionDef(
            "events.listings.cancel_refund",
            "Cancel an event that has paid sales, which refunds its buyers (also needs events.listings.cancel)",
            binding="organisation",
            entitlement="events",
        ),
        PermissionDef(
            "events.door.scan",
            "Admit tickets at the door and see the door manifest",
            binding="organisation",
            entitlement="events",
        ),
        PermissionDef(
            "events.scans.audit",
            "Download the scan log of the organisation's events (who was admitted, when, by which Scan job)",
            binding="organisation",
            entitlement="events",
        ),
        PermissionDef(
            "events.tickets.sell",
            "Sell tickets for cash at the outlet and run your own till",
            binding="organisation",
            entitlement="events",
        ),
        PermissionDef(
            "events.refunds.issue",
            "Record manual refunds of outlet tickets and refund online orders, including the refund of an order cancel (cancelling an order is events.orders.cancel)",
            binding="organisation",
            entitlement="events",
        ),
        PermissionDef(
            "events.orders.cancel",
            "Cancel the organisation's ticket orders; a cancel that refunds money also needs events.refunds.issue",
            binding="organisation",
            entitlement="events",
        ),
        PermissionDef(
            "events.settlement.view",
            "View event settlement and download the settlement CSV",
            binding="organisation",
            entitlement="events",
        ),
        PermissionDef(
            "events.team.manage",
            "Give organisation members Events roles you hold yourself",
            binding="organisation",
            entitlement="events",
        ),
    ),
)
