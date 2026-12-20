"""What the forecasts module adds to the app (ADR-0031 manifest).

Slice of the wxproducts split (#3001): the public forecast, the sector outlook
and the alerts-in-force snapshot. It keeps reading the wxproducts database
through ``src/published_products.py``. Import paths only: ``src.database`` reads
this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount

DOMAIN = Domain(
    name="forecasts",
    mounts=(Mount("forecasts.forecasts", "src.forecasts.router:router"),),
    registrations=(
        # The alerts-in-force snapshot wxproducts stores with each forecast.
        "src.forecasts.hooks",
        # The forecast lines of the daily climate newsletter (#2873).
        "src.forecasts.newsletter_source",
    ),
)
