"""The forecasts side of the hooks the weather products use (#3001).

``register()`` runs once at start-up from the manifest's ``registrations``:
wxproducts then captures the alerts in force into every forecast it saves or
previews, without importing this module (see ``src/advisory_snapshot.py``).
"""

from src import advisory_snapshot

from . import advisories


def register() -> None:
    advisory_snapshot.register_capture(advisories.snapshot)
