# ISO Schematron reference skeleton

Vendored unchanged from https://github.com/Schematron/schematron
(commit 77dcd36c53d12ed786c144ece3b2af7694abdc56, `trunk/schematron/code/`), MIT licence
(`LICENSE-schematron-skeleton.txt`). `iwxxm_schematron.py` runs `iso_dsdl_include`,
`iso_abstract_expand` and `iso_svrl_for_xslt2` with SaxonC-HE to compile the WMO IWXXM
rules into XSLT 2.0. The IWXXM rules themselves are not committed; they come from the
pinned bundle (`scripts/fetch_iwxxm_schemas.py`).
