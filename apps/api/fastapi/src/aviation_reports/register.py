"""What the aviation_reports module adds to the app (ADR-0031 manifest).

Slices of the wxproducts split (#3001): the coded-message check
(``POST /wxproducts/aviation/drafts/validate``, no database) and the
observations list (``GET /wxproducts/observations``) with the aerodrome report
source. The URLs and tag stay ``wxproducts``. Observations are read through the
kernel weather session hook (``src.alert_sources``). Import paths only:
``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount

DOMAIN = Domain(
    name="aviation_reports",
    mounts=(
        Mount(
            "aviation_reports.observations",
            "src.aviation_reports.router:observations_router",
        ),
        Mount("aviation_reports.validation", "src.aviation_reports.router:router"),
    ),
    # The source of aerodrome reports for other modules (#2888).
    registrations=(
        "src.aviation_reports.aerodrome_reports",
        # METARs and SPECIs for TAF verification (#4102).
        "src.aviation_reports.verification_source",
    ),
)
