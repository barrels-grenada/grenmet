"""What the contact forms module adds to the app (ADR-0031 manifest).

Routers only so far (#2873): any models and registrations are still
wired in ``src/database.py``.
Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount

DOMAIN = Domain(
    name="contact_forms",
    personal_data="src.contact_forms.personal_data:about",
    mounts=(Mount("contact_forms.contact_forms", "src.contact_forms.router:router"),),
)
