"""IWXXM encoders and checks: a platform module (ADR-0077, #4101).

Pure document building and validation for the ICAO IWXXM 2025-2 XML products: the
shared XML helpers, XSD and Schematron check and stored record (``document``), the TAF
encoder (``taf``), the Schematron runner (``schematron_check``) and the Grenada aerodrome
reference (``aerodromes``). It imports no product module (eregister, aviationmet): each
product builds its own source values and calls this module. Nothing here does I/O beyond
reading the fetched schema bundle, and nothing sends anything.
"""

from pathlib import Path

# The fetched IWXXM XSD and Schematron bundle (gitignored; ``scripts/fetch_iwxxm_schemas.py``
# installs it). It lives at ``src/iwxxm/iwxxm_xsd``: this is the one constant that names it.
IWXXM_XSD_ROOT = Path(__file__).resolve().parent / "iwxxm_xsd"
