"""What the nhc module adds to the app (ADR-0031 manifest).

The National Hurricane Center feed: workspace reads and durable operator
requests (``/wxwatch/nhc/*``). Its worker is ``src.nhc.worker`` (own ARQ
process, no manifest jobs). The tables stay in the wxwatch archive database and
Alembic history (#2997). Import paths only: ``src.database`` reads this file.
"""

from src.domain_manifest import Domain, Mount, PermissionDef

DOMAIN = Domain(
    name="nhc",
    mounts=(Mount("nhc.nhc", "src.nhc.router:router"),),
    # The source check the authoring desk asks for (#2873).
    registrations=("src.nhc.guidance_provider",),
    # One key per operator action, required on top of the grade policy (#3424 B1).
    permissions=(
        PermissionDef(
            "nhc.pulls.create",
            "Queue an on-demand pull of the latest NHC guidance (product access to a tropical or marine kind is also needed)",
        ),
        PermissionDef(
            "nhc.points.sample",
            "Queue nearest-cell sampling of an NHC grid at a point (product access to a tropical or marine kind is also needed)",
        ),
    ),
)
