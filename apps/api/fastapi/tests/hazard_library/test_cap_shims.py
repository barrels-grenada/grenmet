"""Slice 0 of #3002: the hazard library moved out of ``cap`` with nothing changed.

``cap`` keeps the old import paths, and each old name must be the library's own
object: a copy of an enum would rename an OpenAPI component, and a copy of the
model would map ``cap.hazard_profile`` twice.
"""

import ast
import importlib
from pathlib import Path

import pytest
from sqlalchemy.dialects import postgresql
from sqlalchemy.schema import CreateIndex, CreateTable

from src.hazard_library.models import CapHazardProfile
from src.module_layers import PRODUCT_MODULES
from src.orm import Base

SRC = Path(__file__).resolve().parents[2] / "src"

# (old module, new module, names the old module still offers)
SHIMS = [
    ("src.cap.models", "src.hazard_library.cap_codes", ("CapCategory", "CapSeverity")),
    (
        "src.cap.models",
        "src.hazard_library.models",
        ("CapHazardProfile", "CapProfileState"),
    ),
    (
        "src.cap.levels",
        "src.hazard_library.levels",
        (
            "AWARENESS_SPACE",
            "GmsColour",
            "GmsProduct",
            "awareness_code",
            "awareness_pattern",
            "awareness_value",
            "parse_awareness",
            "severity_for",
        ),
    ),
    (
        "src.cap.ibf_suggest",
        "src.hazard_library.matrix",
        ("colour_for_kind", "grid_of", "latest_approved", "library_key"),
    ),
]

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


@pytest.mark.parametrize(
    ("old", "new", "name"),
    [(old, new, name) for old, new, names in SHIMS for name in names],
)
def test_the_old_import_path_gives_the_library_object(
    old: str, new: str, name: str
) -> None:
    assert getattr(importlib.import_module(old), name) is getattr(
        importlib.import_module(new), name
    )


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
