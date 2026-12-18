"""Pure encoders for the eRegister: SYNOP TAC and WIS2 CSV, BUFR, IWXXM METAR/SPECI and TAF.

One-way layer (#3003): encoders receive the workbook and the decoded values and return
text, bytes or a stored record. They never import ``rules``, ``public``, ``models``,
SQLAlchemy or FastAPI (``tests/test_eregister_encoders_boundary.py`` enforces it); the
validation step runs in ``eregister/encodings.py`` and hands the result in.
"""

from pathlib import Path

# The fetched IWXXM XSD and Schematron bundle (gitignored; ``scripts/fetch_iwxxm_schemas.py``
# installs it). It stays at ``src/eregister/iwxxm_xsd``, outside this package: one constant.
IWXXM_XSD_ROOT = Path(__file__).resolve().parents[1] / "iwxxm_xsd"
