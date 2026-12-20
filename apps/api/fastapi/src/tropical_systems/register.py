"""What the tropical_systems module adds to the app (ADR-0031 manifest).

Slice of the wxproducts split (#3001): the tracked tropical system routes. It
keeps using the wxproducts database and Alembic history (``src/wxproducts``),
and the permission keys ``wxproducts.systems.*`` stay in the wxproducts
manifest. Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount

DOMAIN = Domain(
    name="tropical_systems",
    mounts=(
        Mount(
            "tropical_systems.tropical_systems", "src.tropical_systems.router:router"
        ),
    ),
    registrations=("src.tropical_systems.hooks",),
)
