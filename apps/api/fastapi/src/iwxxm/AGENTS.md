# iwxxm AGENTS.md

Platform module (ADR-0077, #4101): pure IWXXM 2025-2 encoders and checks used by
`eregister` (METAR/SPECI) and `aviationmet` (TAF). No tables, no routes, no I/O beyond
reading the fetched schema bundle; nothing here sends anything.

## Invariants

- Imports no product module, SQLAlchemy or FastAPI (`tests/test_iwxxm_boundary.py`, and the layer ratchet `tests/test_module_boundaries.py`). A product builds its own source values and calls in; this module never calls a product.
- `document.py` holds the XML helpers, the XSD check, the Schematron call and `stored_record` / `failed_record` (the `iwxxm` record shape); `taf.py` the TAF parser and encoder; `schematron_check.py` the SaxonC-HE runner; `aerodromes.py` the Grenada aerodrome reference.
- `aviation_rules.py` (METAR/SPECI/TAF coding rules, `validate_aviation`) and `aviation_changes.py` (SPECI and TAF change criteria) are pure advice shared by the message composer (`aviation_reports`) and the TAF desk (`aviationmet`). A finding never blocks. `tests/test_aviation_rules.py`; on real TAFs an `error` must appear on exactly the messages `taf.parse` refuses (`tests/test_aviation_real_corpus.py`).
- `taf_watch.py` holds a report against the TAF of its time by the same TAF limits, element by element; a TEMPO, PROB or unfinished BECMG that allows the value explains it (one with only VCSH or VCTS says nothing about the weather, as in the scores), an FM ends the groups before it, and what a report leaves out is named in `not_compared`, never read as agreement. `tests/test_taf_watch.py`.
- The fetched XSD bundle is `src/iwxxm/iwxxm_xsd` (gitignored; `python -m scripts.fetch_iwxxm_schemas`, checked against `iwxxm_schema_manifest.json`), named only by `IWXXM_XSD_ROOT`. `schematron/` is the vendored ISO skeleton (MIT).
- Behaviour is pinned by `tests/test_eregister_encoder_golden.py` (METAR/SPECI hashes), `tests/test_iwxxm_taf.py` and `tests/test_eregister_iwxxm.py`: gml ids and XML must not change by accident.
- Real messages are the reference (`tests/test_aviation_real_corpus.py`): the TAF reader is compared with the Aviation Weather Center decode of every recorded TAF, every accepted real TGPY TAF must pass the XSD and Schematron, and the real messages it refuses are listed in `tests/fixtures/aviation_corpus/baseline.json` (all malformed today). A reader change that moves that list needs each message read, never a blind re-baseline. Refresh the corpus with `python -m scripts.fetch_aviation_corpus`.
