"""What the stores module adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef, WorkerJob

DOMAIN = Domain(
    name="stores",
    registrations=("src.stores.audit", "src.stores.notifications"),
    account_deletion=("src.stores.account_deletion:on_account_deleted",),
    schemas=("stores",),
    model_modules=("src.stores.models",),
    mounts=(Mount("stores.stores", "src.stores.router:router"),),
    jobs=(
        WorkerJob(
            "src.stores.jobs:check_budget_signers", cron={"minute": {7, 22, 37, 52}}
        ),
    ),
    permissions=(
        # Owners need this control-plane key to give the first role. It opens no orders.
        PermissionDef(
            "purchasing.team.manage",
            "Manage purchasing roles",
            binding="organisation",
            entitlement="purchasing",
        ),
        *(
            PermissionDef(
                key,
                description,
                binding="organisation",
                entitlement="purchasing",
                grant_only=True,
            )
            for key, description in (
                ("purchasing.orders.read", "Read department purchase orders"),
                ("purchasing.orders.write", "Prepare a department purchase order"),
                ("purchasing.orders.submit", "Submit a purchase order for approval"),
                ("purchasing.orders.withdraw", "Withdraw a purchase order"),
                (
                    "purchasing.orders.decide",
                    "Sign, reject or return an assigned purchase order",
                ),
                (
                    "purchasing.orders.recover",
                    "Return a blocked purchase order for revision",
                ),
                (
                    "purchasing.settings.manage",
                    "Set purchase approval levels and deputies",
                ),
            )
        ),
        # Stores — internal supplies requisition
        PermissionDef(
            "stores.view",
            "View the stores catalogue, stock levels and own or department requisitions",
        ),
        PermissionDef("stores.request", "Raise stores requisitions for own department"),
        PermissionDef(
            "stores.approve",
            "Approve or reject submitted requisitions of departments in scope (never own)",
        ),
        PermissionDef(
            "stores.manage",
            "Keep the catalogue, store locations and stock; deliver approved requisitions",
        ),
        # Budget item requests, one action each
        PermissionDef(
            "stores.budget_request.read",
            "Read own budget requests and those of departments in scope",
        ),
        PermissionDef(
            "stores.budget_request.read_as_deputy",
            "Read only the budget requests that wait for you as the named deputy, or that you decided on",
        ),
        PermissionDef(
            "stores.budget_request.write",
            "Ask for a budget item and change own draft",
        ),
        PermissionDef(
            "stores.budget_request.submit",
            "Send own budget request for decision",
        ),
        PermissionDef(
            "stores.budget_request.approve_manager",
            "Sign the department manager step of budget requests of a department (never own)",
        ),
        PermissionDef(
            "stores.budget_request.approve_director",
            "Sign the director step of budget requests of a department (never own)",
        ),
        PermissionDef(
            "stores.budget_request.approve_general",
            "Sign the general manager step of budget requests of the organisation (never own)",
        ),
        PermissionDef(
            "stores.budget_request.receive",
            "Take over approved budget requests for the accounts office",
        ),
        PermissionDef(
            "stores.budget_deputy.manage",
            "See and set the deputy who signs the last budget step when its holder asks",
        ),
    ),
)
