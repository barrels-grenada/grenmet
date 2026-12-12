"""What the nhc module adds to the app (ADR-0031 manifest).

The National Hurricane Center feed: workspace reads and durable operator
requests (``/wxwatch/nhc/*``). Its worker is ``src.nhc.worker`` (own ARQ
process, no manifest jobs). The tables stay in the wxwatch archive database and
Alembic history (#2997). Import paths only: ``src.database`` reads this file.
"""

from src.domain_manifest import Domain, Mount

DOMAIN = Domain(
    name="nhc",
    mounts=(Mount("nhc.nhc", "src.nhc.router:router"),),
)
