"""Pure encoders for the eRegister: SYNOP TAC and WIS2 CSV, BUFR and IWXXM METAR/SPECI.

One-way layer (#3003): encoders receive the workbook and the decoded values and return
text, bytes or a stored record. They never import ``rules``, ``public``, ``models``,
SQLAlchemy or FastAPI (``tests/test_eregister_encoders_boundary.py`` enforces it); the
validation step runs in ``eregister/encodings.py`` and hands the result in. The shared
IWXXM pieces (schema check, Schematron, TAF encoder) are the platform module
``src/iwxxm`` (#4101).
"""
