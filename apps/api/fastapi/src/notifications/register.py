"""What the notifications module adds to the app (ADR-0031 manifest).

Routers and permission keys so far (#2873): its models and registrations
are still wired in ``src/database.py``.
Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, EventConsumer, Mount, PermissionDef

DOMAIN = Domain(
    name="notifications",
    # The audience roles Add Staff keeps at their scope (src.baseline.setup_hooks, #4255).
    registrations=("src.notifications.baseline_setup",),
    mounts=(Mount("notifications.notifications", "src.notifications.router:router"),),
    consumes=(
        # Tells the building's supervisors of a new problem report (#2892).
        EventConsumer(
            "janitorial.problem_reported",
            "src.notifications.janitorial_handlers:on_problem_reported",
        ),
    ),
    permissions=(
        PermissionDef(
            "notifications.manage",
            "Configure organisation notifications: on/off, recipients, wording, timings",
        ),
        PermissionDef(
            "notifications.notice.send",
            "Send a notice to a department or role of an organisation",
        ),
    ),
)
