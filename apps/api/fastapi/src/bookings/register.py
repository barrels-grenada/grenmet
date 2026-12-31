"""What the bookings module adds to the app (ADR-0031 manifest).

Routers and permission keys so far (#2873): its models and registrations
are still wired in ``src/database.py``.
Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef, WorkerJob

DOMAIN = Domain(
    name="bookings",
    personal_data="src.bookings.personal_data:about",
    # Account deletion step (src/auth/account_deletion.py): A business whose last owner leaves closes online booking (ADR-0066 item 7).
    account_deletion=("src.bookings.owner_leaves:on_account_deleted",),
    account_closure=(
        "src.bookings.owner_pause:pause",
        "src.bookings.owner_pause:resume",
    ),
    mounts=(
        Mount("bookings.bookings", "src.bookings.router:router"),
        Mount("bookings.settings", "src.bookings.settings:router"),
    ),
    # Outbox handlers (deposit paid and refunded, waitlist slot opened); reminders
    # is imported at startup so a broken dependency stops the worker early.
    # Its reward source (rewards imports no Bookings code), and its plan page and
    # subscription status reaction (billing imports no Bookings code).
    registrations=(
        "src.bookings.rewards_source",
        "src.bookings.billing_hooks",
        "src.bookings.logins",
        # Daily booking counts for the analytics rollup (analytics imports no Bookings code).
        "src.bookings.analytics_source",
    ),
    worker_modules=("src.bookings.outbox_handlers", "src.bookings.reminders"),
    jobs=(
        # Booking reminders (24 hours ahead) and asked-for rebook reminders, hourly.
        WorkerJob("src.bookings.jobs:enqueue_booking_reminders", cron={"minute": {7}}),
        # External ICS calendars (#1977): busy time of each provider, every 15 minutes.
        WorkerJob(
            "src.bookings.jobs:refresh_external_calendars",
            cron={"minute": {3, 18, 33, 48}},
        ),
        # Unpaid deposit holds (each booking's snapshot of deposit_hold_minutes, else
        # BOOKINGS_DEPOSIT_HOLD_MINUTES) are cancelled, every 5 minutes.
        WorkerJob(
            "src.bookings.jobs:expire_unpaid_bookings",
            cron={"minute": set(range(2, 60, 5))},
        ),
        # Booking requests the business did not confirm in time expire (the
        # profile's pending_expiry_hours, or at the start), every 5 minutes.
        WorkerJob(
            "src.bookings.jobs:expire_pending_bookings",
            cron={"minute": set(range(4, 60, 5))},
        ),
        # Confirmed bookings that ended 48 hours ago are closed as completed, hourly.
        WorkerJob(
            "src.bookings.jobs:complete_finished_bookings", cron={"minute": {27}}
        ),
        # Waitlist entries past their date expire, closed ones are purged (#2054).
        WorkerJob("src.bookings.jobs:sweep_booking_waitlist", cron={"minute": {37}}),
        # Bookings without a reference (old-release inserts during a deploy), hourly.
        WorkerJob(
            "src.bookings.jobs:backfill_booking_references", cron={"minute": {40}}
        ),
        # Businesses whose trial and subscription ran out are paused, or resumed, daily
        # (ADR-0066; only acts while BOOKINGS_ACCESS_FOLLOWS_SUBSCRIPTION is on).
        WorkerJob(
            "src.bookings.jobs:evaluate_paused_businesses",
            cron={"hour": {5}, "minute": {17}},
        ),
        # Extra-login quantity of running Bookings subscriptions (#2898), every 10 min.
        # Here, not in billing: a platform module must not import the worker (ADR-0077).
        WorkerJob(
            "src.bookings.jobs:sync_bookings_seats",
            cron={"minute": {0, 10, 20, 30, 40, 50}},
        ),
        # Manage links of bookings that ended over 90 days ago stop working, daily
        # at 03:35 UTC (moved from the platform purge, which runs at 03:30).
        WorkerJob(
            "src.bookings.jobs:clear_old_booking_manage_tokens",
            cron={"hour": {3}, "minute": {35}},
        ),
    ),
    # Columns holding a storage upload id; the upload sweep keeps what they name.
    upload_references=(
        "src.bookings.models:BookingProfile.logo_file_id",
        "src.bookings.models:BookingProfile.cover_file_id",
        "src.bookings.models:GalleryPhoto.file_id",
    ),
    permissions=(
        # Organisation API-key scopes (ADR-0029): the key is the scope.
        PermissionDef(
            "bookings.read",
            "API key: read Barrels Bookings data",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.write",
            "API key: change Barrels Bookings data",
            binding="organisation",
            entitlement="bookings",
        ),
        # Organisation-bound keys (ADR-0044): held inside one organisation through
        # its membership, never through a staff role.
        PermissionDef(
            "bookings.agenda.read",
            "Read the agenda and bookings",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.bookings.manage",
            "Confirm, move, cancel and complete bookings",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.bookings.create",
            "Create a booking for a customer in the studio",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.bookings.confirm",
            "Confirm a pending booking",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.bookings.reschedule",
            "Move a booking to another time",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.bookings.decline",
            "Decline a pending booking",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.bookings.cancel",
            "Cancel a booking",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.bookings.no_show",
            "Mark a booking as a no-show",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.bookings.complete",
            "Mark a booking as completed",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.customers.read",
            "List the business's customers",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.notes.read",
            "Read the private notes about a customer and their history",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.notes.write",
            "Write the private notes about a customer",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.profile.update",
            "Edit the studio's public page: name, hours rules, about text and contact details",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.payment_settings.update",
            "Change how the studio takes money and where links and alerts go: deposit "
            "rules and payment link, late fees, currency, cancellation cutoff, "
            "confirmation of requests and how long they wait, booking policy, booking address, manage link, "
            "alert email, and the online booking switch",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.gallery.add",
            "Add a photo to the studio gallery",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.gallery.reorder",
            "Reorder the studio gallery",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.gallery.remove",
            "Remove a photo from the studio gallery",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.services.create",
            "Add a service, with its price (setting a deposit or new-clients-only also needs payment settings)",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.services.update",
            "Edit, hide or retire a service, including its price (changing its deposit or new-clients-only also needs payment settings)",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.providers.create",
            "Add a provider",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.providers.update",
            "Edit or retire a provider",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.provider_offers.set",
            "Set which services a provider offers and at what price",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.provider_offers.clear",
            "Clear a provider's own price and length for a service, so the service price applies again",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.hours.replace",
            "Replace a provider's weekly working hours",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.exceptions.create",
            "Add a day off or special hours for a provider",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.exceptions.delete",
            "Remove a provider's day off or special hours",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.closures.create",
            "Close the studio on a date",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.closures.delete",
            "Reopen the studio on a closed date",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.calendar.read",
            "See whether the studio calendar feed is on",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.calendar_feed.create",
            "Turn on the studio calendar feed",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.calendar_feed.rotate",
            "Rotate the studio calendar feed address",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.external_calendars.create",
            "Connect an external calendar",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.external_calendars.update",
            "Edit a connected external calendar",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.external_calendars.delete",
            "Disconnect an external calendar",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.external_calendars.refresh",
            "Refresh a connected external calendar now",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.deposits.manage",
            "Record a deposit paid to the business as received, and undo it",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.settings.manage",
            "Change services, staff hours and booking settings",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef(
            "bookings.team.manage",
            "Give organisation members Bookings roles you hold yourself",
            binding="organisation",
            entitlement="bookings",
        ),
        PermissionDef("app.bookings.access", "Sign in to Barrels Bookings"),
        PermissionDef(
            "bookings.listing.approve",
            "Approve or withdraw a Barrels Bookings business on the public home page listing",
        ),
    ),
)
