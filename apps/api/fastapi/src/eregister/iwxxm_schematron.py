"""WMO IWXXM 2025-2 Schematron rules, run with SaxonC-HE (XSLT 2.0).

The rules are ``IWXXM/rule/iwxxm.sch`` from the pinned WMO bundle that
``scripts/fetch_iwxxm_schemas.py`` installs (not committed: see its docstring). The
ISO Schematron reference skeleton (MIT, vendored in ``schematron/``) turns the rules
into an XSLT 2.0 stylesheet once per process; each document is then transformed to an
SVRL report and every ``failed-assert`` or ``successful-report`` becomes one error
line. The stylesheet is compiled with the rule directory as its base, so the code-list
``document('codes.wmo.int-...rdf')`` lookups in the rules resolve to the bundle.

SaxonC is not thread-safe per processor: one lock serialises compile and runs (a run
is milliseconds once compiled). Nothing here does network I/O.
"""

import threading
from pathlib import Path
from typing import Any

from defusedxml import ElementTree as safe_et
from saxonche import PySaxonProcessor

HERE = Path(__file__).resolve().parent
SKELETON_DIR = HERE / "schematron"
RULE_DIR = HERE / "iwxxm_xsd" / "2025-2" / "IWXXM" / "rule"
RULES = RULE_DIR / "iwxxm.sch"
PIPELINE = ("iso_dsdl_include", "iso_abstract_expand", "iso_svrl_for_xslt2")
SVRL_NAMESPACE = "http://purl.oclc.org/dsdl/svrl"
MESSAGE_LIMIT = 300

_lock = threading.Lock()
_processor: Any = None
_validator: Any = None


def rules_installed() -> bool:
    return RULES.is_file()


def _compile(processor: Any) -> Any:
    xslt = processor.new_xslt30_processor()
    current = RULES.read_text(encoding="utf-8")
    for step in PIPELINE:
        executable = xslt.compile_stylesheet(
            stylesheet_file=str(SKELETON_DIR / f"{step}.xsl")
        )
        node = processor.parse_xml(xml_text=current, base_uri=RULES.as_uri())
        current = executable.transform_to_string(xdm_node=node)
        if current is None:
            raise RuntimeError(f"Schematron step {step} failed: {xslt.error_message}")
    # The working directory is the base of the stylesheet's relative document() calls.
    xslt.set_cwd(str(RULE_DIR))
    return xslt.compile_stylesheet(stylesheet_text=current)


def _ensure() -> tuple[Any, Any]:
    global _processor, _validator
    if _validator is None:
        _processor = PySaxonProcessor(license=False)
        _validator = _compile(_processor)
    return _processor, _validator


def schematron_errors(xml_text: str) -> list[str]:
    """Schematron failures for an IWXXM document (empty when every rule holds)."""
    with _lock:
        processor, validator = _ensure()
        node = processor.parse_xml(xml_text=xml_text)
        svrl = validator.transform_to_string(xdm_node=node)
    if svrl is None:
        raise RuntimeError("Schematron run produced no report")
    root = safe_et.fromstring(svrl)
    found: list[str] = []
    for element in root.iter():
        if element.tag not in (
            f"{{{SVRL_NAMESPACE}}}failed-assert",
            f"{{{SVRL_NAMESPACE}}}successful-report",
        ):
            continue
        message = element.find(f"{{{SVRL_NAMESPACE}}}text")
        text = " ".join((message.text or "").split()) if message is not None else ""
        found.append(
            f"Schematron: {text or element.get('test', 'rule failed')}"[:MESSAGE_LIMIT]
        )
    return found
