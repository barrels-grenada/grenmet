"""``src/iwxxm`` is a platform module with no product dependency (ADR-0077, #4101).

Reads every ``src/iwxxm/*.py`` with ``ast`` and fails on an import of ``eregister``,
``aviationmet`` (or any other product), SQLAlchemy or FastAPI. The layer ratchet in
``test_module_boundaries.py`` also covers products; this names the two the module was
split from, and keeps the module free of I/O frameworks.
"""

import ast
from pathlib import Path

from src import module_layers
from src.iwxxm import IWXXM_XSD_ROOT, schematron_check
from src.iwxxm import document as iwxxm_document

MODULE = Path(__file__).resolve().parents[1] / "src" / "iwxxm"
BANNED_TOP = {"sqlalchemy", "fastapi"}


def _imported_modules(path: Path) -> set[str]:
    """First segment under ``src`` (or the top package) of every import in a file."""
    found: set[str] = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            found.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            if node.level >= 2:
                # ``from .. import x`` leaves src.iwxxm for src or a sibling module.
                found.add("src.." + (node.module or ""))
            elif node.level == 0:
                found.add(node.module or "")
    return found


def test_iwxxm_is_a_platform_module() -> None:
    assert "iwxxm" in module_layers.PLATFORM_MODULES
    assert "iwxxm" not in module_layers.PRODUCT_MODULES


def test_iwxxm_imports_no_product_sqlalchemy_or_fastapi() -> None:
    products = module_layers.PRODUCT_MODULES
    offences: list[str] = []
    for path in sorted(MODULE.glob("*.py")):
        for name in _imported_modules(path):
            parts = name.split(".")
            top = parts[1] if parts[0] == "src" and len(parts) > 1 else ""
            if (
                name.startswith("src..")
                or name == "src.models"  # it imports FastAPI
                or top in products
                or top == "eregister"
                or parts[0] in BANNED_TOP
            ):
                offences.append(f"{path.name}: {name}")
    assert not offences, offences


def test_the_xsd_bundle_is_one_path_constant() -> None:
    assert MODULE / "iwxxm_xsd" == IWXXM_XSD_ROOT
    assert iwxxm_document.SCHEMA_DIR == IWXXM_XSD_ROOT / iwxxm_document.IWXXM_VERSION
    assert schematron_check.RULE_DIR.is_relative_to(IWXXM_XSD_ROOT)
    assert schematron_check.SKELETON_DIR.is_dir()
