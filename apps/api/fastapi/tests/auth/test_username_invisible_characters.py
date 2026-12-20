"""Invisible format characters in usernames (#2708): normalise and the cleaning migration."""

import uuid
from types import ModuleType

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory

from src.auth import usernames
from src.utils.email_hash import hash_username

REVISION = "cleanusernamecf20270104"


def _migration() -> ModuleType:
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    revision = scripts.get_revision(REVISION)
    assert revision is not None
    return revision.module


@pytest.mark.parametrize(
    "char",
    ["​", "‌", "‍", "⁠", "﻿", "­", "‎", "‮"],
)
def test_normalise_removes_each_format_character(char: str) -> None:
    assert usernames.normalise(f"ad{char}min") == "admin"
    assert usernames.normalise(f"{char}admin{char}") == "admin"


def test_normalise_folds_compatibility_forms_and_keeps_the_old_rules() -> None:
    assert usernames.normalise("Ａｄｍｉｎ") == "admin"
    assert usernames.normalise("  Bob.Smith ") == "bob.smith"
    assert usernames.normalise("​") == ""


def test_a_name_with_an_invisible_character_is_not_a_look_alike_choice() -> None:
    with pytest.raises(usernames.AppException):
        usernames.check_rules(usernames.normalise("​"))


def _ids(count: int) -> list[uuid.UUID]:
    return [uuid.uuid4() for _ in range(count)]


def _blocked(held=None, deleted=()):
    """The migration's own test with the application's real rules."""
    return _migration().make_blocked(
        held or {},
        {hash_username(name) for name in deleted},
        is_well_formed=usernames.is_well_formed,
        is_reserved=usernames.is_reserved,
        hash_name=hash_username,
    )


def _plan(rows, held=None, deleted=()):
    return _migration().plan_usernames(rows, _blocked(held, deleted))


def _acceptable(name: str) -> bool:
    low = name.lower()
    return usernames.is_well_formed(low) and not usernames.is_reserved(low)


def test_migration_cleans_a_name_and_keeps_its_case() -> None:
    a, b = _ids(2)
    assert _plan([(a, "Bo\u200bbby"), (b, "fine")]) == [(a, "Bobby")]


def test_migration_gives_a_suffix_when_the_clean_name_is_taken() -> None:
    clean, legacy, legacy2 = _ids(3)
    plan = _plan([(clean, "Robin"), (legacy, "ro\u200bbin"), (legacy2, "r\u200bobin")])
    assert plan == [(legacy, "robin2"), (legacy2, "robin3")]


def test_migration_suffix_keeps_the_format_and_length() -> None:
    clean, legacy = _ids(2)
    long_name = "a" * 30
    (change,) = _plan([(clean, long_name), (legacy, long_name + "\u200b")])
    assert change == (legacy, "a" * 29 + "2")
    assert usernames.is_well_formed(change[1])


def test_migration_collision_between_two_legacy_names_keeps_the_older() -> None:
    older, newer = _ids(2)
    plan = _plan([(older, "ab\u200bc"), (newer, "a\u200bbc")])
    assert plan == [(older, "abc"), (newer, "abc2")]


def test_migration_is_idempotent_on_clean_names() -> None:
    (a,) = _ids(1)
    assert _plan([(a, "clean.name")]) == []


def test_migration_avoids_a_name_another_account_holds_after_a_rename() -> None:
    legacy, holder = _ids(2)
    held = {"kimberly": {holder}}
    assert _plan([(legacy, "kim\u200bberly")], held) == [(legacy, "kimberly2")]
    # The account's own hold does not block it.
    assert _plan([(legacy, "kim\u200bberly")], {"kimberly": {legacy}}) == [
        (legacy, "kimberly")
    ]


def test_migration_avoids_a_name_a_deleted_account_left_behind() -> None:
    (legacy,) = _ids(1)
    plan = _plan([(legacy, "gone\u200bperson")], deleted=["goneperson"])
    assert plan == [(legacy, "goneperson2")]


def test_migration_avoids_reserved_names() -> None:
    (legacy,) = _ids(1)
    (change,) = _plan([(legacy, "ad\u200bmin")])
    assert change[1].lower() != "admin"
    assert _acceptable(change[1])


def test_migration_gives_a_name_that_fails_the_format_a_safe_fallback() -> None:
    a, b = _ids(2)
    plan = _plan([(a, "\u00e9\u200b"), (b, "x\u200b")])
    assert len(plan) == 2
    for _, name in plan:
        assert _acceptable(name)
    assert plan[0][1] != plan[1][1]


def test_migration_gives_an_empty_result_a_safe_fallback() -> None:
    a, b = _ids(2)
    plan = _plan([(a, "\u200b"), (b, "\ufeff\u2060")])
    names = [name for _, name in plan]
    assert len(set(names)) == 2
    for name in names:
        assert _acceptable(name)


def test_migration_held_names_rename_or_drop_on_a_collision() -> None:
    migration = _migration()
    keep, legacy, other, gone = _ids(4)
    renames, deletes = migration.plan_held(
        [
            (keep, "taken"),
            (legacy, "ta\u200bken"),
            (other, "fr\u200bee"),
            (gone, "\u200b"),
        ]
    )
    assert renames == [(other, "free")]
    assert sorted(deletes) == sorted([legacy, gone])
