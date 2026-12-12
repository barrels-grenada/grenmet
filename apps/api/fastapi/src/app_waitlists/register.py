"""What the app_waitlists module adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see ``src/domain_manifest.py``).
The routes keep the ``/subscriptions`` prefix and the ``subscriptions`` OpenAPI tag, and the
rows stay in ``list_subscription`` (owned by ``subscriptions``). The hooks that
make a ``app-open-<id>`` list special are installed by ``src.app_waitlists.hooks``.
"""

from src.domain_manifest import Domain, Mount, PermissionDef

DOMAIN = Domain(
    name="app_waitlists",
    mounts=(Mount("app_waitlists.app_waitlists", "src.app_waitlists.router:router"),),
    registrations=("src.app_waitlists.hooks",),
    worker_modules=("src.app_waitlists.app_open",),
    permissions=(
        # Was superuser-only with step-up (#3424). A superuser holds every global key.
        PermissionDef(
            "app_waitlists.app_open.send",
            "Send the now-open mail to a launched app's notify list",
            risk="elevated",
        ),
    ),
)
