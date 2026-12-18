"""The eRegister encoders are a one-way layer (#3003).

Reads every ``src/eregister/encoders/*.py`` with ``ast`` and fails on an import of the
register rules, the public view, the models, SQLAlchemy or FastAPI. Encoders get the
workbook and the decoded values from ``eregister/encodings.py``.
"""

import ast
from pathlib import Path

ENCODERS = Path(__file__).resolve().parents[1] / "src" / "eregister" / "encoders"
BANNED_CORE = {"rules", "public", "models"}
BANNED_TOP = {"sqlalchemy", "fastapi"}
MODULES = {"encode", "bufr", "iwxxm", "iwxxm_taf", "iwxxm_schematron"}


def _imports(path: Path) -> set[str]:
    """Absolute dotted names a file imports, with relative ones resolved to ``src.eregister``."""
    found: set[str] = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            found.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            if node.level:
                # level 1 is src.eregister.encoders, level 2 is src.eregister.
                base = ["src", "eregister", "encoders"][: 4 - node.level]
                prefix = ".".join([*base, *([node.module] if node.module else [])])
            else:
                prefix = node.module or ""
            found.add(prefix)
            found.update(f"{prefix}.{alias.name}" for alias in node.names)
    return found


def test_the_encoder_modules_are_where_the_plan_puts_them() -> None:
    names = {path.stem for path in ENCODERS.glob("*.py")}
    assert names >= MODULES


def test_encoders_import_no_rules_public_models_sqlalchemy_or_fastapi() -> None:
    offences: list[str] = []
    for path in sorted(ENCODERS.glob("*.py")):
        for name in _imports(path):
            parts = name.split(".")
            core = (
                parts[2] if parts[:2] == ["src", "eregister"] and len(parts) > 2 else ""
            )
            if core in BANNED_CORE or parts[0] in BANNED_TOP:
                offences.append(f"{path.name}: {name}")
    assert not offences, offences


def test_the_xsd_bundle_is_one_path_constant() -> None:
    from src.eregister.encoders import IWXXM_XSD_ROOT, iwxxm, iwxxm_schematron

    assert ENCODERS.parent / "iwxxm_xsd" == IWXXM_XSD_ROOT
    assert iwxxm.SCHEMA_DIR == IWXXM_XSD_ROOT / iwxxm.IWXXM_VERSION
    assert iwxxm_schematron.RULE_DIR.is_relative_to(IWXXM_XSD_ROOT)
    assert iwxxm_schematron.SKELETON_DIR.is_dir()
