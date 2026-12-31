"""Draws the PDF of a published CAP warning for the ``cap`` module.

Installed from the wxproducts manifest's ``registrations`` (see
``src/warning_sheets.py``).
"""

from src import warning_sheets
from src.warning_sheets import PublishedWarning


def _draw(warning: PublishedWarning) -> bytes:
    # Imported when called: registration runs while ``src.database`` is loading.
    from .warning_pdf import draw

    return draw(warning)


def register() -> None:
    warning_sheets.register(_draw)
