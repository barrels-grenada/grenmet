"""A guard for the next column: every place that can hold a value about a person is known.

``tests/personal_data/map.py`` declares each table once. A new table, or a new column in a
table declared ``person``, that nobody declared fails here. The fix is never to loosen
this test: declare the table, and when it is about the account holder add it to
``tests/personal_data/people.py`` (the case in ``test_deletion_leaves_nothing.py``), to the
deletion (``auth/service.py::delete_user`` or a manifest ``account_deletion`` step) and
to the export.
"""

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.model_registry import import_all_models
from src.orm import Base
from tests.personal_data.columns import person_columns, unplaced, value_columns
from tests.personal_data.known_columns import KNOWN_COLUMNS
from tests.personal_data.map import (
    FIXED_CHOICE,
    KINDS,
    NOT_PERSONAL,
    ORGANISATION,
    PERSON,
    ROW_ABOUT_PERSON,
)
from tests.personal_data.people import seed_person


def _declared() -> dict[str, str]:
    declared: dict[str, str] = {}
    for kind, tables in KINDS.items():
        for table in tables:
            assert table not in declared, f"{table} is declared twice"
            declared[table] = kind
    return declared


def test_every_table_with_a_possible_personal_column_is_declared() -> None:
    found = person_columns()
    declared = _declared()
    missing = sorted(set(found) - set(declared))
    assert not missing, (
        f"Tables with a column that can hold a value about a person, and no "
        f"declaration: {missing}. Declare each in tests/personal_data/map.py. "
        "When it is about the account holder: add it to tests/personal_data/people.py, to "
        "the deletion and to the export."
    )
    stale = sorted(set(declared) - set(found))
    assert not stale, (
        f"Declared tables with no matching column any more: {stale}. Remove them "
        "from tests/personal_data/map.py (or from the pattern, if the column was renamed)."
    )
    known = {table.fullname for table in Base.metadata.sorted_tables}
    assert set(declared) <= known


def test_person_tables_list_every_matching_column() -> None:
    """A column whose name looks personal is never put aside as ``NOT_PERSONAL``."""
    found = person_columns()
    for table, columns in PERSON.items():
        new = sorted(set(found.get(table, [])) - set(columns))
        assert not new, (
            f"{table} has new column(s) {new} that can hold a value about a person. "
            "Add them to PERSON in tests/personal_data/map.py, put a mark into them in "
            "tests/personal_data/people.py, then to the deletion and to the export."
        )


async def test_the_case_puts_a_mark_into_every_person_table(
    db_async: AsyncSession,
) -> None:
    person = await seed_person(db_async)
    missing = []
    for table in PERSON:
        schema, _, name = table.rpartition(".")
        quoted = f'"{schema}"."{name}"' if schema else f'"{name}"'
        hit = await db_async.scalar(
            text(
                f"SELECT 1 FROM {quoted} AS t "  # noqa: S608
                "WHERE t::text ILIKE :mark OR t::text ILIKE :hex LIMIT 1"
            ),
            {"mark": f"%{person.mark}%", "hex": f"%{person.mark.encode().hex()}%"},
        )
        if hit is None:
            missing.append(table)
    assert not missing, (
        f"tests/personal_data/people.py put no mark into {missing}; a person table the "
        "case cannot see proves nothing about the deletion."
    )


def test_every_other_table_lists_its_known_columns() -> None:
    """A new matching column in a table that is not ``PERSON`` fails here too."""
    found = person_columns()
    now = {
        f"{table}.{column}"
        for table, columns in found.items()
        if table not in PERSON
        for column in columns
    }
    known = set(KNOWN_COLUMNS)
    assert list(KNOWN_COLUMNS) == sorted(KNOWN_COLUMNS), "keep the list sorted"
    new = sorted(now - known)
    assert not new, (
        f"New column(s) that can hold a value about a person, in tables that are not "
        f"declared PERSON: {new}. Decide what each is (tests/personal_data/map.py) and add "
        "it to tests/personal_data/known_columns.py; when it is about the account holder, "
        "move its table to PERSON."
    )
    gone = sorted(known - now)
    assert not gone, f"Listed columns that are gone: {gone}. Remove them from the list."


async def test_the_case_puts_a_mark_into_every_person_column(
    db_async: AsyncSession,
) -> None:
    """Every declared person column holds the mark or a value of the person's own, so a
    column the deletion forgot cannot hide behind the table's other columns. A column that
    takes only a fixed choice is named in ``FIXED_CHOICE`` with the case that asserts it
    is cleared."""
    person = await seed_person(db_async)
    needles = [f"%{n}%" for n in person.needles] + [f"%{person.mark.encode().hex()}%"]
    missing = []
    for table, columns in PERSON.items():
        schema, _, name = table.rpartition(".")
        quoted = f'"{schema}"."{name}"' if schema else f'"{name}"'
        for column in columns:
            if f"{table}.{column}" in FIXED_CHOICE:
                continue
            hit = await db_async.scalar(
                text(
                    f'SELECT 1 FROM {quoted} AS t WHERE t."{column}"::text ILIKE ANY(:n) '  # noqa: S608
                    "LIMIT 1"
                ),
                {"n": needles},
            )
            if hit is None:
                missing.append(f"{table}.{column}")
    assert not missing, (
        f"No mark or own value in {missing}. Put one into tests/personal_data/people.py, "
        "or, if the column takes only a fixed choice, name it in FIXED_CHOICE with the "
        "case that asserts it is cleared."
    )


def test_every_column_of_a_table_about_a_person_is_placed() -> None:
    """A column must be in ``PERSON`` or ``NOT_PERSONAL`` whatever its name looks like: in
    the account, profile, address, employment record and Events profile every column, in
    all other ``PERSON`` tables every one that can carry words, a date or a file."""
    import_all_models()
    assert set(ROW_ABOUT_PERSON) <= set(PERSON)
    assert set(NOT_PERSONAL) <= set(PERSON)
    for table in PERSON:
        names = (
            [c.name for c in Base.metadata.tables[table].columns]
            if table in ROW_ABOUT_PERSON
            else value_columns(table)
        )
        aside = NOT_PERSONAL.get(table, ())
        assert not set(PERSON[table]) & set(aside), f"{table}: placed twice"
        new = unplaced(names, PERSON[table], aside)
        assert not new, (
            f"{table} has column(s) {new} that nobody placed. Put each in PERSON (and "
            "mark it in people.py, delete it, export it) or in NOT_PERSONAL in "
            "tests/personal_data/map.py."
        )
        stale = sorted((set(PERSON[table]) | set(aside)) - set(names))
        assert not stale, f"{table} no longer has {stale}: update the lists."


def test_a_made_up_column_is_not_placed() -> None:
    """The check does not depend on the name: ``mobile`` and ``memo`` are caught."""
    names = [*NOT_PERSONAL["user"], *PERSON["user"], "mobile", "memo"]
    assert unplaced(names, PERSON["user"], NOT_PERSONAL["user"]) == ["memo", "mobile"]


def test_a_column_with_an_innocent_name_is_seen() -> None:
    """``received_by`` holds a name and does not look like it."""
    assert "received_by" not in person_columns()["hr.parking_permit"]
    assert "received_by" in value_columns("hr.parking_permit")


def test_guarding_locations_and_point_labels_are_organisation_records() -> None:
    found = person_columns()
    for table, column in (("guarding.report", "place"), ("guarding.patrol", "points")):
        assert table in ORGANISATION
        assert column in found[table]
        assert f"{table}.{column}" in KNOWN_COLUMNS
