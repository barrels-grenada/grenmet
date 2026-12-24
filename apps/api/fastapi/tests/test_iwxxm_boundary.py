"""``src/iwxxm`` is a platform module with no product dependency (ADR-0077, #4101).

Reads every ``src/iwxxm/*.py`` with ``ast`` and fails on an import of anything else in
``src``, of SQLAlchemy or of FastAPI. Even a shared helper of ``src`` can bring a framework
with it (``src.models`` imports FastAPI), so the module uses none.
"""

import ast
from pathlib import Path

from src import module_layers
from src.iwxxm import IWXXM_XSD_ROOT, schematron_check
from src.iwxxm import document as iwxxm_document

MODULE = Path(__file__).resolve().parents[1] / "src" / "iwxxm"
BANNED_TOP = {"sqlalchemy", "fastapi"}


def _imported_modules(path: Path) -> set[str]:
    """Every module a file imports; ``from src import x`` counts as ``src.x``."""
    found: set[str] = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            found.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            if node.level >= 2:
                # ``from .. import x`` leaves src.iwxxm for src or a sibling module.
                found.add("src.." + (node.module or ""))
            elif node.level == 0 and node.module == "src":
                found.update(f"src.{alias.name}" for alias in node.names)
            elif node.level == 0:
                found.add(node.module or "")
    return found


def test_iwxxm_is_a_platform_module() -> None:
    assert "iwxxm" in module_layers.PLATFORM_MODULES
    assert "iwxxm" not in module_layers.PRODUCT_MODULES


def test_iwxxm_imports_nothing_else_of_src_nor_a_framework() -> None:
    offences: list[str] = []
    for path in sorted(MODULE.glob("*.py")):
        for name in _imported_modules(path):
            top, _, rest = name.partition(".")
            outside = top == "src" and rest.split(".")[0] != "iwxxm"
            if outside or top in BANNED_TOP:
                offences.append(f"{path.name}: {name}")
    assert not offences, offences


def test_the_xsd_bundle_is_one_path_constant() -> None:
    assert MODULE / "iwxxm_xsd" == IWXXM_XSD_ROOT
    assert iwxxm_document.SCHEMA_DIR == IWXXM_XSD_ROOT / iwxxm_document.IWXXM_VERSION
    assert schematron_check.RULE_DIR.is_relative_to(IWXXM_XSD_ROOT)
    assert schematron_check.SKELETON_DIR.is_dir()
