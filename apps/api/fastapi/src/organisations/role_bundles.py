"""Product-owned role bundles for organisation membership grants (ADR-0044).

A bundle maps a ``role_key`` (stored in ``org.membership_grant``) to
organisation-bound permission keys, which each product declares in its manifest
(``src/<module>/register.py``, collected in ``src/auth/permissions.py``); the
bundles below are the product's to edit. A registry test requires every key to
exist with ``binding="organisation"``.

Owners and admins need explicit grants for grant-only keys (see
``grants.effective_keys``).
"""

from types import MappingProxyType

from src.auth.permissions import ENTITLEMENT_OF_KEY

_MAINTENANCE_OFFICER = frozenset(
    {
        "workorders.orders.report",
        "workorders.orders.read",
        "workorders.assets.read",
        "workorders.templates.read",
        "workorders.schedules.read",
        "workorders.orders.start",
        "workorders.orders.pause",
        "workorders.orders.complete",
        "workorders.checks.tick",
        "workorders.comments.create",
        "workorders.lines.create",
        "workorders.photos.attach",
    }
)

ROLE_BUNDLES: MappingProxyType[str, frozenset[str]] = MappingProxyType(
    {
        "purchasing-preparer": frozenset(
            {
                "purchasing.orders.read",
                "purchasing.orders.write",
                "purchasing.orders.submit",
                "purchasing.orders.withdraw",
            }
        ),
        "purchasing-signer": frozenset(
            {"purchasing.orders.read", "purchasing.orders.decide"}
        ),
        "purchasing-policy": frozenset(
            {
                "purchasing.settings.manage",
                "purchasing.orders.read",
                "purchasing.orders.recover",
            }
        ),
        "purchasing-reader": frozenset({"purchasing.orders.read"}),
        # Events (ADR-0044 decision 3). Refunds and team management are separate
        # roles so a manager can see settlement without issuing refunds.
        # Default for every Bookings member (#3424 B7): the private customer notes, which
        # any signed-in member could use before they had keys. An admin can take the
        # grant away from a member.
        "bookings-member": frozenset(
            {"bookings.notes.read", "bookings.notes.write", "bookings.customers.read"}
        ),
        # Default for every member of an organisation with Rewards or Contacts (#4346):
        # the read views any member could open before they had keys.
        "rewards-member": frozenset(
            {
                "rewards.venues.read",
                "rewards.trails.read",
                "rewards.achievements.read",
                "rewards.leaderboard.read",
                "rewards.challenges.read",
                "rewards.entries.read",
                "rewards.redemptions.read",
            }
        ),
        "contacts-member": frozenset(
            {"contacts.contacts.read", "contacts.consents.read"}
        ),
        # Bookings studio actions (#3424 B7): one key each, so a member can be given
        # exactly one. Owners and admins hold them all without a grant.
        "bookings-bookings-create": frozenset({"bookings.bookings.create"}),
        "bookings-bookings-confirm": frozenset({"bookings.bookings.confirm"}),
        "bookings-bookings-reschedule": frozenset({"bookings.bookings.reschedule"}),
        "bookings-bookings-decline": frozenset({"bookings.bookings.decline"}),
        "bookings-bookings-cancel": frozenset({"bookings.bookings.cancel"}),
        "bookings-bookings-no-show": frozenset({"bookings.bookings.no_show"}),
        "bookings-bookings-complete": frozenset({"bookings.bookings.complete"}),
        "bookings-profile-update": frozenset({"bookings.profile.update"}),
        "bookings-payment-settings-update": frozenset(
            {"bookings.payment_settings.update"}
        ),
        "bookings-gallery-add": frozenset({"bookings.gallery.add"}),
        "bookings-gallery-reorder": frozenset({"bookings.gallery.reorder"}),
        "bookings-gallery-remove": frozenset({"bookings.gallery.remove"}),
        "bookings-services-create": frozenset({"bookings.services.create"}),
        "bookings-services-update": frozenset({"bookings.services.update"}),
        "bookings-providers-create": frozenset({"bookings.providers.create"}),
        "bookings-providers-update": frozenset({"bookings.providers.update"}),
        "bookings-provider-offers-set": frozenset({"bookings.provider_offers.set"}),
        "bookings-provider-offers-clear": frozenset({"bookings.provider_offers.clear"}),
        "bookings-hours-replace": frozenset({"bookings.hours.replace"}),
        "bookings-exceptions-create": frozenset({"bookings.exceptions.create"}),
        "bookings-exceptions-delete": frozenset({"bookings.exceptions.delete"}),
        "bookings-closures-create": frozenset({"bookings.closures.create"}),
        "bookings-closures-delete": frozenset({"bookings.closures.delete"}),
        "bookings-calendar-read": frozenset({"bookings.calendar.read"}),
        "bookings-calendar-feed-create": frozenset({"bookings.calendar_feed.create"}),
        "bookings-calendar-feed-rotate": frozenset({"bookings.calendar_feed.rotate"}),
        "bookings-external-calendars-create": frozenset(
            {"bookings.external_calendars.create"}
        ),
        "bookings-external-calendars-update": frozenset(
            {"bookings.external_calendars.update"}
        ),
        "bookings-external-calendars-delete": frozenset(
            {"bookings.external_calendars.delete"}
        ),
        "bookings-external-calendars-refresh": frozenset(
            {"bookings.external_calendars.refresh"}
        ),
        "events-door": frozenset({"events.door.scan"}),
        "events-till": frozenset({"events.tickets.sell"}),
        "events-manager": frozenset(
            {
                "events.listings.manage",
                "events.listings.cancel",
                "events.listings.cancel_refund",
                "events.door.scan",
                "events.tickets.sell",
                "events.settlement.view",
                "events.scans.audit",
            }
        ),
        "events-refunds": frozenset({"events.refunds.issue", "events.orders.cancel"}),
        "events-team": frozenset({"events.team.manage"}),
        # Webhooks (#3424): one bundle per key; owners and admins hold them all.
        "webhooks-endpoints-read": frozenset({"webhooks.endpoints.read"}),
        "webhooks-endpoints-create": frozenset({"webhooks.endpoints.create"}),
        "webhooks-endpoints-update": frozenset({"webhooks.endpoints.update"}),
        "webhooks-endpoints-delete": frozenset({"webhooks.endpoints.delete"}),
        "webhooks-secret-rotate": frozenset({"webhooks.secret.rotate"}),
        "webhooks-endpoints-test": frozenset({"webhooks.endpoints.test"}),
        "webhooks-deliveries-read": frozenset({"webhooks.deliveries.read"}),
        "webhooks-team": frozenset({"webhooks.team.manage"}),
        # Payments (#3424). Owners and admins hold every payments key through the role
        # rule; one bundle per key lets an organisation hand out a single action.
        "payments-team": frozenset({"payments.team.manage"}),
        "payments-intents-create": frozenset({"payments.intents.create"}),
        "payments-intents-read": frozenset({"payments.intents.read"}),
        "payments-balance-read": frozenset({"payments.balance.read"}),
        "payments-refund": frozenset({"payments.refund"}),
        "payments-manual-record": frozenset({"payments.manual.record"}),
        "payments-refunds-create": frozenset({"payments.refunds.create"}),
        "payments-merchant-read": frozenset({"payments.merchant.read"}),
        "payments-merchant-manage": frozenset({"payments.merchant.manage"}),
        "payments-merchant-test-checkout": frozenset(
            {"payments.merchant.test_checkout"}
        ),
        # Contacts (#3424): one bundle per write key; owners and admins hold them all.
        "contacts-team": frozenset({"contacts.team.manage"}),
        "contacts-contacts-create": frozenset({"contacts.contacts.create"}),
        "contacts-contacts-update": frozenset({"contacts.contacts.update"}),
        "contacts-consents-write": frozenset({"contacts.consents.write"}),
        "contacts-contacts-merge": frozenset({"contacts.contacts.merge"}),
        "contacts-contacts-erase": frozenset({"contacts.contacts.erase"}),
        # Printix (ADR-0060 organiser amendment). The organiser sets up events; the
        # gate lead only makes and cancels gate codes on event night.
        "ticketing-organiser": frozenset(
            {"ticketing.events.manage", "ticketing.gates.manage"}
        ),
        "ticketing-gate-lead": frozenset({"ticketing.gates.manage"}),
        # Operations log (ADR-0067). Writers keep the log; supervisors also see
        # private entries and set up logs and categories.
        "opslog-writer": frozenset(
            {"opslog.entries.read", "opslog.entries.write", "opslog.entries.edit"}
        ),
        "opslog-supervisor": frozenset(
            {
                "opslog.entries.read",
                "opslog.entries.write",
                "opslog.entries.edit",
                "opslog.entries.private",
                "opslog.settings.manage",
            }
        ),
        "workorders-reporter": frozenset({"workorders.orders.report"}),
        "workorders-officer": _MAINTENANCE_OFFICER,
        "workorders-manager": _MAINTENANCE_OFFICER
        | frozenset(
            {
                "workorders.orders.assign",
                "workorders.orders.edit",
                "workorders.lines.hide",
                "workorders.orders.close",
                "workorders.orders.reopen",
                "workorders.orders.cancel",
                "workorders.assets.create",
                "workorders.assets.update",
                "workorders.templates.create",
                "workorders.schedules.create",
                "workorders.schedules.update",
                "workorders.schedules.end",
            }
        ),
        # The daily report, its projects and the action list (#1873). Its own role, given
        # by hand: people who were supervisors before did not get these keys unasked.
        "opslog-report-writer": frozenset(
            {
                "opslog.entries.read",
                "opslog.people.read",
                "opslog.actions.assign",
                "opslog.actions.drop",
                "opslog.reports.read",
                "opslog.reports.write",
                "opslog.reports.submit",
                "opslog.projects.manage",
                "opslog.projects.write",
            }
        ),
        # Management reads the daily report and the actions behind it, no more.
        "opslog-report-reader": frozenset(
            {"opslog.entries.read", "opslog.reports.read"}
        ),
        # Tenancies (ADR-0067, #1898): grant-only, also for owners and admins.
        # Tenancies (#1898). Small grant-only roles; none contains another.
        "tenancies-viewer": frozenset(
            {
                "tenancies.units.read",
                "tenancies.tenants.read",
                "tenancies.leases.read",
            }
        ),
        "tenancies-register": frozenset(
            {
                "tenancies.units.read",
                "tenancies.units.create",
                "tenancies.units.update",
                "tenancies.units.delete",
                "tenancies.tenants.read",
                "tenancies.tenants.create",
                "tenancies.tenants.update",
            }
        ),
        "tenancies-contacts": frozenset(
            {
                "tenancies.tenants.read",
                "tenancies.contacts.read",
                "tenancies.contacts.update",
            }
        ),
        "tenancies-drafter": frozenset(
            {
                "tenancies.units.read",
                "tenancies.tenants.read",
                "tenancies.leases.create",
            }
        ),
        "tenancies-decider": frozenset(
            {
                "tenancies.leases.read",
                "tenancies.leases.activate",
                "tenancies.leases.notice",
                "tenancies.leases.end",
            }
        ),
        "tenancies-documents": frozenset(
            {
                "tenancies.leases.read",
                "tenancies.documents.read",
                "tenancies.documents.attach",
            }
        ),
        "tenancies-document-withdrawal": frozenset(
            {
                "tenancies.leases.read",
                "tenancies.documents.read",
                "tenancies.documents.withdraw",
            }
        ),
        "tenancies-handovers": frozenset(
            {
                "tenancies.leases.read",
                "tenancies.templates.read",
                "tenancies.handovers.read",
                "tenancies.handovers.create",
                "tenancies.handovers.update",
            }
        ),
        "tenancies-handover-confirmer": frozenset(
            {
                "tenancies.leases.read",
                "tenancies.handovers.read",
                "tenancies.handovers.confirm",
            }
        ),
        "tenancies-handover-lists": frozenset(
            {
                "tenancies.templates.read",
                "tenancies.templates.create",
            }
        ),
        "tenancies-key-desk": frozenset(
            {
                "tenancies.leases.read",
                "tenancies.items.read",
                "tenancies.items.issue",
                "tenancies.items.return",
                "tenancies.items.lost",
            }
        ),
        "tenancies-reminders": frozenset(
            {
                "tenancies.leases.read",
                "tenancies.reminders.receive",
            }
        ),
        "tenancies-person-export": frozenset(
            {
                "tenancies.people.export",
            }
        ),
        # Passes (#1888). Applying is ordinary. The security team's roles are grant-only.
        "passes-applicant": frozenset(
            {
                "passes.levels.read",
                "passes.applications.submit",
                "passes.applications.resubmit",
                "passes.applications.export",
            }
        ),
        "passes-security-manager": frozenset(
            {
                "passes.levels.save",
                "passes.applications.read",
                "passes.applications.approve",
                "passes.applications.return",
                "passes.applications.refuse",
                "passes.cards.revoke",
                "passes.history.read",
            }
        ),
        "passes-security-desk": frozenset(
            {
                "passes.applications.read",
                "passes.cards.issue",
                "passes.cards.lost",
                "passes.cards.check",
                "passes.cards.return",
                "passes.visitors.issue",
                "passes.visitors.return",
                "passes.visitors.read",
            }
        ),
        # Security shifts. A ladder: each role holds the one before it. All grant-only.
        "guarding-officer": frozenset(
            {
                "guarding.board.read",
                "guarding.duties.write",
                "guarding.rounds.write",
                "guarding.reports.write",
            }
        ),
        "guarding-supervisor": frozenset(
            {
                "guarding.board.read",
                "guarding.duties.write",
                "guarding.rounds.write",
                "guarding.reports.write",
                "guarding.duties.assign",
                "guarding.people.read",
                "guarding.reports.read",
                "guarding.reports.link",
                "guarding.reports.close",
                "guarding.shifts.start",
                "guarding.shifts.handover",
                "guarding.shifts.accept",
            }
        ),
        "guarding-manager": frozenset(
            {
                "guarding.board.read",
                "guarding.duties.write",
                "guarding.rounds.write",
                "guarding.reports.write",
                "guarding.duties.assign",
                "guarding.people.read",
                "guarding.reports.read",
                "guarding.reports.link",
                "guarding.reports.close",
                "guarding.shifts.start",
                "guarding.shifts.handover",
                "guarding.shifts.accept",
                "guarding.setup.read",
                "guarding.setup.manage",
                "guarding.history.read",
            }
        ),
        # Keys and vehicles (#1873). Ordinary keys; only what a key opens is grant-only,
        # so that role stands alone.
        "fleet-driver": frozenset(
            {
                "fleet.vehicles.read",
                "fleet.vehicles.check",
                "fleet.defects.report",
                "fleet.keys.hand_over",
            }
        ),
        "fleet-key-places": frozenset({"fleet.key_places.read"}),
        "fleet-keys-officer": frozenset(
            {
                "fleet.keys.read",
                "fleet.keys.write",
                "fleet.keys.sign_out",
                "fleet.keys.hand_over",
                "fleet.keys.take_back",
                "fleet.keys.report_lost",
                "fleet.keys.retire",
            }
        ),
        "fleet-workshop": frozenset(
            {
                "fleet.vehicles.read",
                "fleet.defects.read",
                "fleet.defects.repair",
                "fleet.defects.order",
            }
        ),
        "fleet-manager": frozenset(
            {
                "fleet.keys.read",
                "fleet.keys.write",
                "fleet.keys.sign_out",
                "fleet.keys.hand_over",
                "fleet.keys.take_back",
                "fleet.keys.report_lost",
                "fleet.keys.retire",
                "fleet.vehicles.read",
                "fleet.vehicles.write",
                "fleet.vehicles.check",
                "fleet.vehicles.block",
                "fleet.vehicles.release",
                "fleet.vehicles.retire",
                "fleet.defects.read",
                "fleet.defects.report",
                "fleet.defects.repair",
                "fleet.defects.order",
            }
        ),
        "fleet-team": frozenset({"fleet.team.manage"}),
        # Incidents (ADR-0067). Responders report and work an incident. Managers
        # also close, reopen, read private notes and set up categories.
        "incidents-responder": frozenset(
            {"incidents.incidents.read", "incidents.incidents.write"}
        ),
        "incidents-manager": frozenset(
            {
                "incidents.incidents.read",
                "incidents.incidents.write",
                "incidents.incidents.private",
                "incidents.incidents.manage",
                "incidents.incidents.close",
                "incidents.incidents.reopen",
                "incidents.settings.manage",
            }
        ),
        # Incident report comments: one bundle for the person who writes the
        # department's comment and one for the safety office. Held by no other bundle.
        "incidents-department-commenter": frozenset(
            {"incidents.incidents.read", "incidents.department.comment"}
        ),
        "incidents-safety-office": frozenset(
            {"incidents.incidents.read", "incidents.safety.comment"}
        ),
        # Inspections (#1881). Inspectors do them; supervisors own the checklists and
        # plans and decide on findings; viewers read.
        "inspections-inspector": frozenset(
            {
                "inspections.templates.read",
                "inspections.plans.read",
                "inspections.inspections.read",
                "inspections.inspections.write",
                "inspections.inspections.finish",
                "inspections.findings.read",
                "inspections.findings.write",
            }
        ),
        "inspections-supervisor": frozenset(
            {
                "inspections.templates.read",
                "inspections.templates.write",
                "inspections.templates.publish",
                "inspections.plans.read",
                "inspections.plans.write",
                "inspections.inspections.read",
                "inspections.inspections.write",
                "inspections.inspections.finish",
                "inspections.inspections.correct",
                "inspections.persons.read",
                "inspections.findings.read",
                "inspections.findings.write",
                "inspections.findings.order",
                "inspections.findings.verify",
                "inspections.findings.accept",
                "inspections.results.read",
            }
        ),
        "inspections-viewer": frozenset(
            {
                "inspections.templates.read",
                "inspections.plans.read",
                "inspections.inspections.read",
                "inspections.findings.read",
            }
        ),
        # Reads every inspection and finding, also those about a person's work, and changes
        # nothing. Given by name for the time of an audit, never by default, together with
        # "workorders-auditor" (a role belongs to one product).
        "inspections-auditor": frozenset(
            {
                "inspections.templates.read",
                "inspections.plans.read",
                "inspections.inspections.read",
                "inspections.persons.read",
                "inspections.findings.read",
                "inspections.results.read",
            }
        ),
        "workorders-auditor": frozenset(
            {
                "workorders.orders.read",
                "workorders.assets.read",
                "workorders.templates.read",
                "workorders.schedules.read",
            }
        ),
        # Requests (#1892). The desk works the inbox; assistance, approval and one
        # person's data are separate roles, so nobody gets them by accident.
        "requests-officer": frozenset(
            {
                "requests.requests.read",
                "requests.requests.progress",
                "requests.requests.assign",
                "requests.requests.complete",
                "requests.requests.decline",
                "requests.notes.write",
                "requests.found_items.read",
                "requests.found_items.write",
                "requests.found_items.match",
                "requests.found_items.release",
                "requests.settings.read",
            }
        ),
        "requests-assistance": frozenset(
            {
                "requests.requests.read",
                "requests.assistance.read",
                "requests.requests.progress",
                "requests.requests.assign",
                "requests.requests.complete",
                "requests.requests.decline",
                "requests.notes.write",
            }
        ),
        "requests-approver": frozenset(
            {
                "requests.requests.read",
                "requests.requests.approve",
                "requests.notes.write",
            }
        ),
        "requests-manager": frozenset(
            {
                "requests.requests.read",
                "requests.requests.assign",
                "requests.requests.reopen",
                "requests.notes.write",
                "requests.found_items.read",
                "requests.found_items.dispose",
                "requests.settings.read",
                "requests.settings.manage",
            }
        ),
        "requests-privacy": frozenset(
            {"requests.people.export", "requests.people.erase"}
        ),
        "requests-team": frozenset({"requests.team.manage"}),
        # Barrels Parking: who walks the car parks, and who looks after the list.
        "carpark-attendant": frozenset(
            {"carpark.car_parks.read", "carpark.fullness.record"}
        ),
        "carpark-manager": frozenset(
            {
                "carpark.car_parks.read",
                "carpark.car_parks.create",
                "carpark.car_parks.update",
                "carpark.fullness.record",
            }
        ),
        "carpark-team": frozenset({"carpark.team.manage"}),
        # Aviation met (ADR-0079). Forecasters draft, issue, cancel and amend; checkers give the
        # second-person check and cannot issue what they checked.
        "aviationmet-forecaster": frozenset(
            {
                "aviationmet.warnings.read",
                "aviationmet.warnings.write",
                "aviationmet.warnings.issue",
                "aviationmet.warnings.cancel",
                "aviationmet.warnings.amend",
                "aviationmet.tafs.read",
                "aviationmet.tafs.write",
                "aviationmet.tafs.issue",
                "aviationmet.tafs.cancel",
                "aviationmet.tafs.amend",
                "aviationmet.briefings.read",
                "aviationmet.briefings.write",
                "aviationmet.sigmet_log.read",
                "aviationmet.sigmet_log.write",
            }
        ),
        "aviationmet-checker": frozenset(
            {
                "aviationmet.warnings.read",
                "aviationmet.warnings.check",
                "aviationmet.tafs.read",
                "aviationmet.tafs.check",
                "aviationmet.briefings.read",
                "aviationmet.sigmet_log.read",
            }
        ),
        # Given to everybody who works a Met Office shift, beside any other role: the
        # handover and nothing else.
        "aviationmet-shift": frozenset(
            {
                "aviationmet.handovers.read",
                "aviationmet.handovers.write",
                "aviationmet.handovers.accept",
                "aviationmet.sent_reports.record",
            }
        ),
        # Ops picture (ADR-0079). Readers see the organisation's current picture.
        "opspicture-reader": frozenset({"opspicture.read"}),
        # Safety (ADR-0069). Officers work cases; managers also accept risk,
        # verify actions, close cases and set the risk grid.
        "safety-officer": frozenset({"safety.cases.read", "safety.cases.write"}),
        # Gives the roles of the safety programme that the holder also holds.
        "safety-team": frozenset({"safety.team.manage"}),
        # Reports without sign-in (ADR-0069 decisions 3 and 9).
        "safety-report-places": frozenset({"safety.report_places.manage"}),
        "safety-report-remover": frozenset({"safety.reports.delete"}),
        "safety-report-sorter": frozenset(
            {"safety.reports.read", "safety.reports.sort"}
        ),
        # A grant-only key stands alone in its bundle: the grant is the only way to it.
        "safety-report-contacts": frozenset({"safety.reports.contact"}),
        # Hazard register (ADR-0069 decision 7): three steps, none held by the roles above.
        "safety-hazard-reader": frozenset({"safety.hazards.read"}),
        "safety-hazard-officer": frozenset(
            {"safety.hazards.read", "safety.hazards.write"}
        ),
        "safety-hazard-manager": frozenset(
            {
                "safety.hazards.read",
                "safety.hazards.write",
                "safety.hazards.retire",
            }
        ),
        # Salesbus (ADR-0063, #2670). A driver works only their own run and reads
        # the product list; route set-up, sales, voids, catalogue writes and
        # settings stay with owners and admins. Never a default or self-service grant.
        "commerce-van-driver": frozenset(
            {"commerce.vans.drive", "commerce.catalogue.read"}
        ),
        "safety-manager": frozenset(
            {
                "safety.cases.read",
                "safety.cases.write",
                "safety.cases.approve",
                "safety.risk.accept",
                "safety.investigation.approve",
                "safety.cases.close",
                "safety.actions.verify",
                "safety.settings.manage",
            }
        ),
    }
)

#: Bundles granted to every member of an organisation that holds the product, once
#: (``grants.ensure_default_grants``): invitation accepted, member added, product
#: switched on, and a data migration for members who already exist. An organisation
#: admin can still revoke one from a member; it is then not granted again (any grant row
#: of that bundle, live or ended, counts as already granted).
DEFAULT_BUNDLES: MappingProxyType[str, str] = MappingProxyType(
    {
        "bookings": "bookings-member",
        "rewards": "rewards-member",
        "contacts": "contacts-member",
    }
)

#: Human copy for each bundle: ``(label, description)``. One source of truth for
#: every screen that lists roles; a registry test requires an entry per bundle.
BUNDLE_COPY: MappingProxyType[str, tuple[str, str]] = MappingProxyType(
    {
        "purchasing-reader": (
            "Purchase order reader",
            "Read department orders and print approved orders.",
        ),
        "purchasing-preparer": (
            "Purchase order preparer",
            "Prepare, submit and withdraw orders for your department.",
        ),
        "purchasing-signer": (
            "Purchase order signer",
            "Approve, return or reject orders at your assigned step.",
        ),
        "purchasing-policy": (
            "Purchase policy administrator",
            "Set department approval levels and return blocked orders for revision.",
        ),
        "bookings-member": (
            "Customer notes and list",
            "See the customer list and read and write the private notes about customers. "
            "Customer contact details stay visible through the contacts bundle too.",
        ),
        "rewards-member": (
            "See rewards activity",
            "See the organisation's venues, trails, achievements, leaderboard, challenges, ledger entries and redemptions.",
        ),
        "contacts-member": (
            "See the contact book",
            "See the contact list, one contact and its consent history.",
        ),
        "bookings-bookings-create": (
            "Create bookings",
            "Create a booking for a customer.",
        ),
        "bookings-bookings-confirm": ("Confirm bookings", "Confirm pending bookings."),
        "bookings-bookings-reschedule": (
            "Reschedule bookings",
            "Move bookings to another time.",
        ),
        "bookings-bookings-decline": ("Decline bookings", "Decline pending bookings."),
        "bookings-bookings-cancel": ("Cancel bookings", "Cancel bookings."),
        "bookings-bookings-no-show": ("Mark no-shows", "Mark bookings as no-shows."),
        "bookings-bookings-complete": (
            "Complete bookings",
            "Mark bookings as completed.",
        ),
        "bookings-profile-update": (
            "Edit the studio's public page",
            "Edit the studio's public page: name, hours rules, about text and contact "
            "details. Money, link, alert, booking-address and on/off changes need "
            "Payment settings too.",
        ),
        "bookings-payment-settings-update": (
            "Change the studio's payment settings",
            "Change how the studio takes money (deposit rules and payment link, late "
            "fees, currency, cancellation cutoff, confirmation of requests and how long they wait, booking "
            "policy), the booking address, the manage link, the alert email and "
            "the online booking switch. Works together with Edit the studio's public "
            "page.",
        ),
        "bookings-gallery-add": (
            "Add a photo to the studio gallery",
            "Add a photo to the studio gallery.",
        ),
        "bookings-gallery-reorder": (
            "Reorder the studio gallery",
            "Reorder the studio gallery.",
        ),
        "bookings-gallery-remove": (
            "Remove a photo from the studio gallery",
            "Remove a photo from the studio gallery.",
        ),
        "bookings-services-create": (
            "Add a service",
            "Add a service with its price. Setting a deposit on it, or turning on new clients only, needs Payment "
            "settings too.",
        ),
        "bookings-services-update": (
            "Edit, hide or retire a service",
            "Edit, hide or retire a service, including its price. Changing its deposit "
            "or new clients only needs Payment settings too.",
        ),
        "bookings-providers-create": ("Add a provider", "Add a provider."),
        "bookings-providers-update": (
            "Edit or retire a provider",
            "Edit or retire a provider.",
        ),
        "bookings-provider-offers-set": (
            "Set which services a provider offers and at what price",
            "Set which services a provider offers and at what price.",
        ),
        "bookings-provider-offers-clear": (
            "Clear a provider's own price and length",
            "Clear a provider's own price and length for a service, so the service "
            "price applies again.",
        ),
        "bookings-hours-replace": (
            "Replace a provider's weekly working hours",
            "Replace a provider's weekly working hours.",
        ),
        "bookings-exceptions-create": (
            "Add a day off or special hours for a provider",
            "Add a day off or special hours for a provider.",
        ),
        "bookings-exceptions-delete": (
            "Remove a provider's day off or special hours",
            "Remove a provider's day off or special hours.",
        ),
        "bookings-closures-create": (
            "Close the studio on a date",
            "Close the studio on a date.",
        ),
        "bookings-closures-delete": (
            "Reopen the studio on a closed date",
            "Reopen the studio on a closed date.",
        ),
        "bookings-calendar-read": (
            "See whether the studio calendar feed is on",
            "See whether the studio calendar feed is on.",
        ),
        "bookings-calendar-feed-create": (
            "Turn on the studio calendar feed",
            "Turn on the studio calendar feed.",
        ),
        "bookings-calendar-feed-rotate": (
            "Rotate the studio calendar feed address",
            "Rotate the studio calendar feed address.",
        ),
        "bookings-external-calendars-create": (
            "Connect an external calendar",
            "Connect an external calendar.",
        ),
        "bookings-external-calendars-update": (
            "Edit a connected external calendar",
            "Edit a connected external calendar.",
        ),
        "bookings-external-calendars-delete": (
            "Disconnect an external calendar",
            "Disconnect an external calendar.",
        ),
        "bookings-external-calendars-refresh": (
            "Refresh a connected external calendar now",
            "Refresh a connected external calendar now.",
        ),
        "events-door": ("Door staff", "Scan tickets at the door."),
        "events-till": ("Ticket seller", "Sell tickets at the till."),
        "events-manager": (
            "Events manager",
            "Manage and cancel listings, scan and sell tickets, and view settlement.",
        ),
        "events-refunds": (
            "Refunds",
            "Issue refunds on ticket sales and cancel orders.",
        ),
        "events-team": ("Team manager", "Give and remove Events roles for others."),
        "webhooks-endpoints-read": (
            "See webhook endpoints",
            "List webhook endpoints and the event types they can listen to.",
        ),
        "webhooks-endpoints-create": (
            "Add webhook endpoints",
            "Register a new webhook endpoint.",
        ),
        "webhooks-endpoints-update": (
            "Edit webhook endpoints",
            "Change a webhook endpoint's URL, events or status.",
        ),
        "webhooks-endpoints-delete": (
            "Delete webhook endpoints",
            "Delete a webhook endpoint.",
        ),
        "webhooks-secret-rotate": (
            "Rotate webhook secrets",
            "Replace a webhook endpoint's signing secret.",
        ),
        "webhooks-endpoints-test": (
            "Test webhook endpoints",
            "Send a test event to a webhook endpoint.",
        ),
        "webhooks-deliveries-read": (
            "See webhook deliveries",
            "See what was sent to a webhook endpoint and how it answered.",
        ),
        "webhooks-team": (
            "Webhooks team manager",
            "Give and remove Webhooks roles for others.",
        ),
        "payments-team": (
            "Payments team manager",
            "Give and remove Payments roles for others.",
        ),
        "payments-intents-create": (
            "Create payments",
            "Create a payment to collect money for something the organisation sells.",
        ),
        "payments-intents-read": (
            "See payments",
            "List and open the organisation's payments.",
        ),
        "payments-balance-read": (
            "See payments balance",
            "See the organisation's payments balance.",
        ),
        "payments-refund": (
            "Record WiPay refunds",
            "Record a refund made in the WiPay dashboard against a WiPay payment.",
        ),
        "payments-manual-record": (
            "Record manual payments",
            "Record cash, bank or cheque money received outside the card rail.",
        ),
        "payments-refunds-create": (
            "Refund card payments",
            "Refund a card payment, in full or in part.",
        ),
        "payments-merchant-read": (
            "See WiPay settings",
            "See the organisation's WiPay account settings.",
        ),
        "payments-merchant-manage": (
            "Change WiPay settings",
            "Change the organisation's WiPay account settings.",
        ),
        "payments-merchant-test-checkout": (
            "Run WiPay test checkout",
            "Start a WiPay test checkout for the organisation.",
        ),
        "contacts-team": (
            "Contacts team manager",
            "Give and remove Contacts roles for others.",
        ),
        "contacts-contacts-create": (
            "Add contacts",
            "Add contacts to the contact book.",
        ),
        "contacts-contacts-update": (
            "Edit contacts",
            "Edit a contact's name and phone.",
        ),
        "contacts-consents-write": (
            "Record consents",
            "Record a contact's consent decisions.",
        ),
        "contacts-contacts-merge": (
            "Merge contacts",
            "Merge two contact records into one.",
        ),
        "contacts-contacts-erase": (
            "Erase contacts",
            "Erase a contact's personal data (irreversible).",
        ),
        "ticketing-organiser": (
            "Organiser",
            "Set up events, import tickets and make gate codes.",
        ),
        "ticketing-gate-lead": (
            "Gate lead",
            "Make and cancel gate QR codes on event night.",
        ),
        "opslog-writer": (
            "Log keeper",
            "Read the operations logs, write entries, edit your own and add updates.",
        ),
        "opslog-supervisor": (
            "Log supervisor",
            "Keep the logs, see private entries and set up logs and categories.",
        ),
        "opslog-report-writer": (
            "Daily report and actions",
            "Read the logs (not private entries), give and drop actions, write and send the daily report and keep its projects.",
        ),
        "opslog-report-reader": (
            "Daily report reader",
            "Read the sent daily reports, the projects, the actions and the logs (not private entries).",
        ),
        "workorders-reporter": ("Maintenance reporter", "Report a maintenance need."),
        "workorders-officer": (
            "Maintenance officer",
            "Read orders, perform work and record evidence.",
        ),
        "workorders-manager": (
            "Maintenance manager",
            "Assign, close, cancel and reopen work and maintain assets and schedules.",
        ),
        "tenancies-viewer": (
            "Property viewer",
            "See units, companies and tenancies. No contacts, documents, hand-overs or keys.",
        ),
        "tenancies-register": (
            "Unit and company register",
            "See, add and change units and companies, and remove a unit that was never rented. No contacts and no tenancies.",
        ),
        "tenancies-contacts": (
            "Company contacts",
            "See companies, and see and change their contact people.",
        ),
        "tenancies-drafter": (
            "Tenancy drafter",
            "See units and companies and draft a tenancy. Cannot start or end one.",
        ),
        "tenancies-decider": (
            "Tenancy decisions",
            "See tenancies, start them, record notice and end them. Cannot draft one.",
        ),
        "tenancies-documents": (
            "Tenancy documents",
            "See tenancies, and open and add their documents. Cannot withdraw one.",
        ),
        "tenancies-document-withdrawal": (
            "Document withdrawal",
            "See tenancies, open their documents and withdraw a wrong one with a reason.",
        ),
        "tenancies-handovers": (
            "Hand-over checks",
            "See tenancies, hand-over lists and hand-over checks, start a check and record the conditions. Cannot confirm one.",
        ),
        "tenancies-handover-confirmer": (
            "Hand-over confirmation",
            "See tenancies and hand-over checks, and confirm a check that somebody else recorded.",
        ),
        "tenancies-handover-lists": (
            "Hand-over lists",
            "See and make the lists of areas and items for hand-over checks.",
        ),
        "tenancies-key-desk": (
            "Key desk",
            "See tenancies and what is out, hand out and take back keys and equipment, and record a loss. No contacts or documents.",
        ),
        "tenancies-reminders": (
            "Property reminders",
            "See tenancies and get reminders before a tenancy or its insurance ends.",
        ),
        "tenancies-person-export": (
            "Personal data export",
            "Export what is held about one person. Needs two-step sign-in.",
        ),
        "passes-applicant": (
            "Pass applicant",
            "Apply, correct and export your own applications.",
        ),
        "passes-security-manager": (
            "Security manager",
            "Review applications, manage levels and revoke passes.",
        ),
        "passes-security-desk": (
            "Security desk",
            "Issue, check and receive passes and record losses and visits.",
        ),
        "guarding-officer": (
            "Security officer",
            "Take a post, walk patrol rounds and write security reports. The Security manager also chooses the airport.",
        ),
        "guarding-supervisor": (
            "Security supervisor",
            "Officer work, plus run and hand over shifts, place people and close reports. The Security manager also chooses the airport.",
        ),
        "guarding-manager": (
            "Security shift manager",
            "Supervisor work at every airport, plus set up posts and patrols, choose who works where and read the change history.",
        ),
        "fleet-driver": (
            "Driver",
            "Read and check vehicles, report faults and hand over your keys.",
        ),
        "fleet-key-places": ("Key places", "Sees what keys open"),
        "fleet-keys-officer": (
            "Keys officer",
            "Register keys and manage holders and returns.",
        ),
        "fleet-workshop": (
            "Workshop",
            "Read vehicles and defects, record repairs and request work orders.",
        ),
        "fleet-manager": (
            "Keys and vehicles manager",
            "Manage keys, vehicles and repairs.",
        ),
        "fleet-team": (
            "Team manager",
            "Manage key and vehicle roles within your permissions.",
        ),
        "incidents-responder": (
            "Responder",
            "Report incidents, record response actions and notes, tick checklists.",
        ),
        "incidents-manager": (
            "Incident manager",
            "Respond, close and reopen incidents (separate keys), read private notes and set up categories.",
        ),
        "incidents-department-commenter": (
            "Incident department comment",
            "Read incidents and write the department's comment on an incident report.",
        ),
        "incidents-safety-office": (
            "Incident safety office",
            "Read incidents and write the safety office's comment on an incident report.",
        ),
        "inspections-inspector": (
            "Inspector",
            "Do inspections, sign them and raise findings.",
        ),
        "inspections-supervisor": (
            "Inspection supervisor",
            "Set up checklists and plans, correct inspections, order work and close findings.",
        ),
        "inspections-viewer": (
            "Inspection viewer",
            "Read checklists, plans, inspections and findings.",
        ),
        "inspections-auditor": (
            "Inspection auditor",
            "Read every inspection and finding, also those about a person's work. Changes nothing.",
        ),
        "workorders-auditor": (
            "Work order auditor",
            "Read every work order, asset, template and schedule. Changes nothing.",
        ),
        "requests-officer": (
            "Requests officer",
            "Work the requests inbox and look after found items.",
        ),
        "requests-assistance": (
            "Passenger assistance",
            "See, assign and handle passenger assistance requests.",
        ),
        "requests-approver": (
            "Requests approver",
            "Decide on filming, late opening and cold storage requests.",
        ),
        "requests-manager": (
            "Requests manager",
            "Open forms, assign and reopen requests and dispose of found items.",
        ),
        "requests-privacy": (
            "Requests privacy officer",
            "Export or erase what is held about one sender.",
        ),
        "requests-team": (
            "Requests team manager",
            "Give members requests roles they hold themselves.",
        ),
        "carpark-attendant": (
            "Car park attendant",
            "See the car parks and record how full each one is.",
        ),
        "carpark-manager": (
            "Car park manager",
            "Do what an attendant does, add and change car parks and choose which ones the "
            "public sees.",
        ),
        "carpark-team": (
            "Parking team manager",
            "Give members parking roles they hold themselves.",
        ),
        "aviationmet-forecaster": (
            "Met forecaster",
            "Draft, edit, issue and cancel aerodrome and wind-shear warnings, and draft, issue, amend and cancel TAFs.",
        ),
        "aviationmet-checker": (
            "Met checker",
            "Read warnings and TAFs and give the second-person check on another person's draft.",
        ),
        "aviationmet-shift": (
            "Met shift staff",
            "Read, write and accept the Met Office shift handover.",
        ),
        "opspicture-reader": (
            "Ops picture reader",
            "Read the organisation's current operations picture.",
        ),
        "safety-officer": (
            "Safety officer",
            "Report and work safety cases, assess risk and manage corrective actions.",
        ),
        "safety-report-remover": (
            "Report remover",
            "Remove the whole content of a report sent without sign-in, with a reason.",
        ),
        "safety-report-places": (
            "Report places",
            "Set up the places and settings for reports without sign-in and replace a place's code.",
        ),
        "safety-report-sorter": (
            "Report sorter",
            "Read the reports sent without sign-in and sort them: make a case, link an incident, or close.",
        ),
        "safety-report-contacts": (
            "Report contacts",
            "See the name and contact left on a report sent without sign-in. Only an owner with two-step sign-in can give it, to somebody else; each reading is recorded. Give the report sorter role too, to read the reports themselves.",
        ),
        "safety-team": (
            "Safety team manager",
            "Give and remove the Safety roles you hold yourself.",
        ),
        "safety-hazard-reader": (
            "Hazard register reader",
            "Read the hazard register, its risk history, controls and overdue reviews.",
        ),
        "safety-hazard-officer": (
            "Hazard officer",
            "Enter and change hazards, review them, and keep their controls and links to cases.",
        ),
        "safety-hazard-manager": (
            "Hazard manager",
            "Everything the hazard officer does, and retire or reopen a hazard and end a control.",
        ),
        "commerce-van-driver": (
            "Van driver",
            "Start and work your own van run, record stop visits and read the product list.",
        ),
        "safety-manager": (
            "Safety manager",
            "Accept risk, approve investigations, verify actions, close and reopen cases and set the risk grid (each a separate key).",
        ),
    }
)


def bundle_copy(role_key: str) -> tuple[str, str]:
    """``(label, description)`` of a bundle; falls back to the role key."""
    return BUNDLE_COPY.get(role_key, (role_key, ""))


def bundle_keys(role_key: str) -> frozenset[str] | None:
    """The keys a role bundle holds, or ``None`` for an unknown ``role_key``."""
    return ROLE_BUNDLES.get(role_key)


def product_of_key(permission_key: str) -> str:
    """The entitlement of an organisation key (``events.door.scan`` -> ``events``).

    Read from the key's manifest declaration (``PermissionDef.entitlement``, ADR-0080);
    a key no manifest declares falls back to its first segment."""
    return ENTITLEMENT_OF_KEY.get(permission_key, permission_key.partition(".")[0])
