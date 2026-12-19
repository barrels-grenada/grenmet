"""What the climate_bulletins module adds to the app (ADR-0031 manifest).

Slice of the wxproducts split (#3001): the Grenada National Climate Bulletin
sheet. No routes: the kind is still written, validated, stored and served
through ``/wxproducts``; this module only draws its PDF. Import paths only:
``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain

DOMAIN = Domain(
    name="climate_bulletins",
    registrations=("src.climate_bulletins.sheet", "src.climate_bulletins.rules"),
)
