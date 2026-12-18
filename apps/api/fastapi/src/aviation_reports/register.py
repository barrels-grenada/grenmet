"""What the aviation_reports module adds to the app (ADR-0031 manifest).

First slice of the wxproducts split (#3001): the coded-message check
(``POST /wxproducts/aviation/drafts/validate``). The URL and tag stay
``wxproducts``. It reads no database. Import paths only: ``src.database``
reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount

DOMAIN = Domain(
    name="aviation_reports",
    mounts=(
        Mount("aviation_reports.validation", "src.aviation_reports.router:router"),
    ),
)
