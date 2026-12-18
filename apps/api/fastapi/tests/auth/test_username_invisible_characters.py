"""Invisible format characters in usernames (#2708): normalise and the cleaning migration."""

import uuid
from types import ModuleType

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory

from src.auth import usernames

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


def test_migration_cleans_a_name_and_keeps_its_case() -> None:
    migration = _migration()
    a, b = _ids(2)
    assert migration.plan_usernames([(a, "Ad​min"), (b, "fine")]) == [(a, "Admin")]


def test_migration_gives_a_suffix_when_the_clean_name_is_taken() -> None:
    migration = _migration()
    clean, legacy, legacy2 = _ids(3)
    plan = migration.plan_usernames(
        [(clean, "Admin"), (legacy, "ad​min"), (legacy2, "a​dmin")]
    )
    assert plan == [(legacy, "admin2"), (legacy2, "admin3")]


def test_migration_suffix_keeps_the_format_and_length() -> None:
    migration = _migration()
    clean, legacy = _ids(2)
    long_name = "a" * 30
    (change,) = migration.plan_usernames([(clean, long_name), (legacy, long_name + "​")])
    assert change == (legacy, "a" * 29 + "2")
    assert usernames._FORMAT.match(change[1])


def test_migration_collision_between_two_legacy_names_keeps_the_older() -> None:
    migration = _migration()
    older, newer = _ids(2)
    plan = migration.plan_usernames([(older, "ab​c"), (newer, "a​bc")])
    assert plan == [(older, "abc"), (newer, "abc2")]


def test_migration_is_idempotent_on_clean_names() -> None:
    migration = _migration()
    (a,) = _ids(1)
    assert migration.plan_usernames([(a, "clean.name")]) == []


def test_migration_held_names_rename_or_drop_on_a_collision() -> None:
    migration = _migration()
    keep, legacy, other, gone = _ids(4)
    renames, deletes = migration.plan_held(
        [(keep, "taken"), (legacy, "ta​ken"), (other, "fr​ee"), (gone, "​")]
    )
    assert renames == [(other, "free")]
    assert sorted(deletes) == sorted([legacy, gone])
