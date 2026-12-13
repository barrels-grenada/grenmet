"""What the payments module adds to the app (ADR-0031 manifest).

Routers and permission keys so far (#2873): its models and registrations
are still wired in ``src/database.py``.
Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef

DOMAIN = Domain(
    name="payments",
    mounts=(Mount("payments.payments", "src.payments.router:router"),),
    permissions=(
        # Organisation API-key scopes (ADR-0029): the key is the scope.
        PermissionDef(
            "payments.read",
            "API key: read Barrels Payments data",
            binding="organisation",
            entitlement="payments",
        ),
        PermissionDef(
            "payments.write",
            "API key: change Barrels Payments data",
            binding="organisation",
            entitlement="payments",
        ),
        # One key per organisation action (#3424). Owners and admins hold them through
        # the role rule; distinct from the payments.read / payments.write API-key scopes.
        PermissionDef(
            "payments.intents.create",
            "Create a payment (collect money for something the organisation sells)",
            binding="organisation",
            entitlement="payments",
        ),
        PermissionDef(
            "payments.intents.read",
            "List and open the organisation's payments",
            binding="organisation",
            entitlement="payments",
        ),
        PermissionDef(
            "payments.balance.read",
            "See the organisation's payments balance",
            binding="organisation",
            entitlement="payments",
        ),
        PermissionDef(
            "payments.manual.record",
            "Record a cash, bank or cheque payment received outside the card rail",
            binding="organisation",
            entitlement="payments",
        ),
        PermissionDef(
            "payments.refunds.create",
            "Refund a card payment, in full or in part",
            binding="organisation",
            entitlement="payments",
        ),
        PermissionDef(
            "payments.merchant.read",
            "See the organisation's WiPay account settings",
            binding="organisation",
            entitlement="payments",
        ),
        PermissionDef(
            "payments.merchant.manage",
            "Change the organisation's WiPay account settings",
            binding="organisation",
            entitlement="payments",
        ),
        PermissionDef(
            "payments.merchant.test_checkout",
            "Start a WiPay test checkout for the organisation",
            binding="organisation",
            entitlement="payments",
        ),
        PermissionDef(
            "payments.team.manage",
            "Give and remove Payments roles for other members (needed to grant any payments key)",
            binding="organisation",
            entitlement="payments",
        ),
        # A refund made in WiPay's dashboard, recorded against the WiPay payment (WiPay has
        # no refund API; #1671 item 9). Owners and admins hold it through the role rule.
        PermissionDef(
            "payments.refund",
            "Record a refund made in the WiPay dashboard against a WiPay payment",
            binding="organisation",
            entitlement="payments",
        ),
        # Stripe Connect (ADR-0027, New Zealand, test mode): the business's own card
        # setup and its disputes. Owners and admins hold it through entitlement.
        PermissionDef(
            "payments.connect.manage",
            "Set up card payments for the organisation (Stripe onboarding and status) and see its disputes",
            binding="organisation",
            entitlement="payments",
        ),
        # Barrels-side: the platform fee on a business's card payments (superusers).
        PermissionDef(
            "payments.connect.fees",
            "Set the Barrels platform fee on an organisation's card payments (New Zealand only)",
        ),
        # Barrels-side, platform-wide (#3424 B5): were superuser-only. A superuser holds every
        # global key; elevated, so holders sign in with two-step verification.
        PermissionDef(
            "payments.admin.read",
            "See every organisation's payments, ledger, balances and reconciliation",
            risk="elevated",
        ),
        PermissionDef(
            "payments.payouts.create",
            "Record a payout to an organisation (needs a fresh step-up)",
            risk="elevated",
        ),
        # Barrels-side: switch a business's WiPay live payments on or off (the owner only;
        # approval needs a verified sandbox payment first; ADR-0027 amendment, 21 Nov 2026).
        PermissionDef(
            "payments.live.approve",
            "Approve or withdraw live online payments for an organisation (owner only)",
        ),
    ),
)
