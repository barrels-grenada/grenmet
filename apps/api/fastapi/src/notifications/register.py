"""What the notifications module adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, EventConsumer, Mount, PermissionDef

DOMAIN = Domain(
    name="notifications",
    personal_data="src.notifications.personal_data:about",
    # The audience roles Add Staff keeps at their scope (src.baseline.setup_hooks, #4255).
    registrations=(
        "src.notifications.gms",
        "src.notifications.notices",
        "src.notifications.baseline_setup",
        "src.notifications.aviationmet_handlers",
    ),
    mounts=(Mount("notifications.notifications", "src.notifications.router:router"),),
    consumes=(
        # Tells the building's supervisors of a new problem report (#2892).
        EventConsumer(
            "janitorial.problem_reported",
            "src.notifications.janitorial_handlers:on_problem_reported",
        ),
        *(
            EventConsumer(
                f"aviationmet.{kind}_warning_{step}",
                "src.notifications.aviationmet_handlers:on_warning",
                warning_priority=True,
            )
            for kind in ("aerodrome", "wind_shear")
            for step in ("issued", "amended", "cancelled", "expired")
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
