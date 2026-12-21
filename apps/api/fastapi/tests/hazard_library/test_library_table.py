"""The hazard library moved out of ``cap`` with the table and its DDL unchanged (#3002).

The shims in ``cap`` are gone: every importer reads ``src.hazard_library``.
"""

import ast
import importlib
from pathlib import Path

from sqlalchemy.dialects import postgresql
from sqlalchemy.schema import CreateIndex, CreateTable

from src.hazard_library.models import CapHazardProfile
from src.module_layers import PRODUCT_MODULES
from src.orm import Base

SRC = Path(__file__).resolve().parents[2] / "src"

# What origin/dev built for this table before the move (PostgreSQL dialect),
# with runs of whitespace collapsed.
DEV_TABLE_DDL = (
    "CREATE TABLE cap.hazard_profile ( "
    "id UUID NOT NULL, "
    "key VARCHAR NOT NULL, "
    "version INTEGER NOT NULL, "
    "definition JSON NOT NULL, "
    "state VARCHAR NOT NULL, "
    "created_by UUID NOT NULL, "
    "created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, "
    "approved_by UUID, "
    "approved_at TIMESTAMP WITHOUT TIME ZONE, "
    "CONSTRAINT hazard_profile_pkey PRIMARY KEY (id), "
    "CONSTRAINT uq_cap_profile_version UNIQUE (key, version) )"
)
DEV_INDEX_DDL = ["CREATE INDEX cap_hazard_profile_key_idx ON cap.hazard_profile (key)"]


def test_cap_no_longer_offers_the_library_names() -> None:
    cap_models = importlib.import_module("src.cap.models")
    assert not hasattr(cap_models, "CapHazardProfile")
    assert not hasattr(cap_models, "CapProfileState")
    cap_levels = importlib.import_module("src.cap.levels")
    for name in ("AWARENESS_SPACE", "awareness_code", "awareness_pattern"):
        assert not hasattr(cap_levels, name)


def test_the_profile_table_is_still_cap_hazard_profile() -> None:
    table = CapHazardProfile.__table__
    assert (table.schema, table.name) == ("cap", "hazard_profile")
    assert Base.metadata.tables["cap.hazard_profile"] is table


def test_the_profile_table_ddl_is_what_dev_had() -> None:
    table = CapHazardProfile.__table__
    dialect = postgresql.dialect()
    created = str(CreateTable(table).compile(dialect=dialect))
    assert " ".join(created.split()) == DEV_TABLE_DDL
    assert [
        str(CreateIndex(index).compile(dialect=dialect))
        for index in sorted(table.indexes, key=lambda index: str(index.name))
    ] == DEV_INDEX_DDL


def test_the_profile_defaults_are_what_dev_had() -> None:
    columns = CapHazardProfile.__table__.columns
    assert sorted(c.name for c in columns if c.default is not None) == [
        "created_at",
        "id",
        "state",
    ]
    assert columns["state"].default.arg == "DRAFT"


def _imported_modules(path: Path) -> set[str]:
    found: set[str] = set()
    for node in ast.walk(ast.parse(path.read_text())):
        if isinstance(node, ast.Import):
            found.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            found.add(node.module)
            found.update(f"{node.module}.{alias.name}" for alias in node.names)
    return found


def test_escalation_reads_the_library_not_ibf_suggest() -> None:
    imported = _imported_modules(SRC / "cap" / "escalation.py")
    assert "src.cap.ibf_suggest" not in imported
    assert "src.hazard_library.matrix" in imported


def test_the_library_imports_no_product_module() -> None:
    for path in sorted((SRC / "hazard_library").glob("*.py")):
        imported = {
            name.split(".")[1]
            for name in _imported_modules(path)
            if name.startswith("src.")
        }
        assert not imported & PRODUCT_MODULES, path.name
