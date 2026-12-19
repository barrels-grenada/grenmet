"""What the approvals module adds to the app (ADR-0031 manifest).

Import paths only: src.database reads this file (see src/domain_manifest.py).
"""

from src.domain_manifest import Domain, Mount

DOMAIN = Domain(
    name="approvals",
    mounts=(Mount("approvals.org", "src.approvals.router:router"),),
)
