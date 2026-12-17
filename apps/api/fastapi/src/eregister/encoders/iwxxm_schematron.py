"""WMO IWXXM 2025-2 Schematron rules, run with SaxonC-HE (XSLT 2.0).

The rules are ``IWXXM/rule/iwxxm.sch`` from the pinned WMO bundle that
``scripts/fetch_iwxxm_schemas.py`` installs (not committed: see its docstring). The
ISO Schematron reference skeleton (MIT, vendored in ``schematron/``) turns the rules
into an XSLT 2.0 stylesheet once per process; each document is then transformed to an
SVRL report and every ``failed-assert`` or ``successful-report`` becomes one error
line. The stylesheet is compiled with the rule directory as its base, so the code-list
``document('codes.wmo.int-...rdf')`` lookups in the rules resolve to the bundle.

SaxonC is not thread-safe per processor, so all Saxon work (compile and every run)
happens on one dedicated single-thread executor and the processor is only ever touched
by that thread. A failed compile is remembered for ``COMPILE_FAILURE_TTL_SECONDS`` so
a broken bundle is not recompiled on every request. Nothing here does network I/O.
"""

import time
from concurrent.futures import Future, ThreadPoolExecutor
from pathlib import Path
from typing import Any

from defusedxml import ElementTree as safe_et
from saxonche import PySaxonProcessor

from . import IWXXM_XSD_ROOT

HERE = Path(__file__).resolve().parent
SKELETON_DIR = HERE / "schematron"
RULE_DIR = IWXXM_XSD_ROOT / "2025-2" / "IWXXM" / "rule"
RULES = RULE_DIR / "iwxxm.sch"
PIPELINE = ("iso_dsdl_include", "iso_abstract_expand", "iso_svrl_for_xslt2")
SVRL_NAMESPACE = "http://purl.oclc.org/dsdl/svrl"
MESSAGE_LIMIT = 300

COMPILE_FAILURE_TTL_SECONDS = 60.0

_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="iwxxm-schematron")
# The three below are only read or written on the executor thread.
_processor: Any = None
_validator: Any = None
_compile_failure: tuple[float, str] | None = None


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
    """Compile once (executor thread only); a failure is repeated for a minute."""
    global _processor, _validator, _compile_failure
    if _validator is None:
        if _compile_failure is not None:
            failed_at, message = _compile_failure
            if time.monotonic() - failed_at < COMPILE_FAILURE_TTL_SECONDS:
                raise RuntimeError(message)
            _compile_failure = None
        try:
            processor = PySaxonProcessor(license=False)
            validator = _compile(processor)
        except Exception as exc:
            _compile_failure = (time.monotonic(), f"Schematron compile failed: {exc}")
            raise
        _processor, _validator = processor, validator
    return _processor, _validator


def _run(xml_text: str) -> str | None:
    processor, validator = _ensure()
    node = processor.parse_xml(xml_text=xml_text)
    result: str | None = validator.transform_to_string(xdm_node=node)
    return result


def warm_in_background() -> Future[tuple[Any, Any]]:
    """Start the compile on the executor thread; never blocks the caller."""
    return _executor.submit(_ensure)


def schematron_errors(xml_text: str) -> list[str]:
    """Schematron failures for an IWXXM document (empty when every rule holds)."""
    svrl = _executor.submit(_run, xml_text).result()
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
