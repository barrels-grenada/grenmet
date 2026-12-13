"""Rehearse the trimusernames20261205 migration in a rolled-back transaction (#2693).

The fixture commits ordinary accounts, then opens one connection whose transaction is
rolled back at the end. Inside it the revision's own downgrade removes the two CHECK
constraints (DDL is transactional in PostgreSQL), so the tests can write the names an
account from before #2680 could have, run the upgrade and look at the result.
"""

import os
import re
import sys
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from types import ModuleType
from typing import NamedTuple

import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import CheckConstraint, Connection, Table, insert, select, text, update
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import models, placeholders, usernames
from src.auth.models import HeldUsername, User, UsernameRename
from src.config import settings
from src.database import engine
from src.utils.datetime import utc_now
from tests.database_target import require_owned_database
from tests.factories import make_user

REVISION = "trimusernames20261205"
ACCOUNTS = 17
NO_BREAK_SPACE = chr(0xA0)
IDEOGRAPHIC_SPACE = chr(0x3000)
COUNT_COLUMNS = (
    "accounts_trimmed",
    "accounts_given_a_suffix",
    "suffixed_accounts_that_had_chosen_a_name",
    "accounts_that_keep_a_name_a_newer_account_holds",
    "accounts_suffixed_because_an_older_account_holds_the_name",
    "placeholders_with_outer_whitespace",
    "names_that_would_still_clash",
    "held_names_with_outer_whitespace",
    "held_names_removed_as_duplicates",
)


def _migration() -> ModuleType:
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    revision = scripts.get_revision(REVISION)
    assert revision is not None
    return revision.module


class Rehearsal(NamedTuple):
    connection: Connection
    migration: ModuleType
    ids: list[uuid.UUID]


@pytest.fixture
async def rehearsal(db_async: AsyncSession) -> AsyncIterator[Rehearsal]:
    ids = [(await make_user(db_async)).id for _ in range(ACCOUNTS)]
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    migration = _migration()
    with engine.connect() as connection:
        transaction = connection.begin()
        try:
            connection.execute(text("SET LOCAL lock_timeout = '5s'"))
            connection.execute(text("SET LOCAL statement_timeout = '30s'"))
            context = MigrationContext.configure(connection)
            with Operations.context(context):
                # Back to the schema before this revision: no CHECK constraints.
                migration.downgrade()
                yield Rehearsal(connection, migration, ids)
        finally:
            transaction.rollback()


def _name(
    connection: Connection,
    user_id: uuid.UUID,
    name: str,
    *,
    days_old: int = 1,
    chosen: bool = False,
) -> None:
    """Give a committed account the name and age of a legacy row."""
    now = utc_now()
    connection.execute(
        update(User)
        .where(User.id == user_id)
        .values(
            username=name,
            created_at=now - timedelta(days=days_old),
            username_chosen_at=now if chosen else None,
        )
    )


def _hold(connection: Connection, name: str, user_id: uuid.UUID, days: int) -> None:
    now = utc_now()
    connection.execute(
        insert(HeldUsername).values(
            id=uuid.uuid4(),
            username_lower=name,
            user_id=user_id,
            held_until=now + timedelta(days=days),
            created_at=now,
        )
    )


def _names(connection: Connection, ids: list[uuid.UUID]) -> dict[uuid.UUID, str]:
    rows = connection.execute(select(User.id, User.username).where(User.id.in_(ids)))
    return {row.id: row.username for row in rows}


def _renames(connection: Connection) -> dict[uuid.UUID, tuple[str, str]]:
    rows = connection.execute(
        select(
            UsernameRename.user_id,
            UsernameRename.original_username,
            UsernameRename.renamed_to,
        )
    )
    return {row.user_id: (row.original_username, row.renamed_to) for row in rows}


def _held(connection: Connection) -> set[tuple[str, uuid.UUID]]:
    rows = connection.execute(select(HeldUsername.username_lower, HeldUsername.user_id))
    return {(row.username_lower, row.user_id) for row in rows}


def _count(run: Rehearsal) -> dict[str, int]:
    row = run.connection.execute(run.migration.COUNT).one()
    return dict(zip(COUNT_COLUMNS, row, strict=True))


def _using(connection: Connection, names: list[str]) -> int:
    """How many accounts the availability check finds for these candidates: it
    compares ``lower(username)`` with the trimmed, lower-cased candidate."""
    found = connection.scalar(
        text('SELECT count(*) FROM "user" WHERE lower(username) = ANY(:names)'),
        {"names": names},
    )
    assert found is not None
    return int(found)


def _suffix(user_id: uuid.UUID) -> str:
    return user_id.hex[:8]


# The whitespace list ---------------------------------------------------------------


@pytest.mark.usefixtures("test_database")
def test_the_whitespace_list_is_what_python_strips() -> None:
    migration = _migration()
    with engine.connect() as connection:
        listed = connection.scalar(select(migration.SPACES))
    stripped = {chr(code) for code in range(sys.maxunicode + 1) if chr(code).isspace()}

    assert listed is not None
    assert len(listed) == len(set(listed))
    assert set(listed) == stripped
    assert all(f"{char}a{char}".strip() == "a" for char in stripped)
    # More than the one character a bare btrim() removes.
    assert {"\t", "\n", " ", NO_BREAK_SPACE, IDEOGRAPHIC_SPACE} <= stripped
    assert models.USERNAME_WHITESPACE == migration.WHITESPACE


def test_the_models_declare_the_same_checks() -> None:
    migration = _migration()

    def checks(table: Table) -> set[str]:
        return {
            str(constraint.sqltext)
            for constraint in table.constraints
            if isinstance(constraint, CheckConstraint)
        }

    user_table, held_table = User.__table__, HeldUsername.__table__
    assert isinstance(user_table, Table)
    assert isinstance(held_table, Table)
    assert f"username = btrim(username, {migration.WHITESPACE})" in checks(user_table)
    assert f"username_lower = btrim(username_lower, {migration.WHITESPACE})" in (
        checks(held_table)
    )


def test_the_check_names_are_what_the_naming_convention_gives() -> None:
    # The migration names its constraints by hand; a model that produced another
    # name would make the two drift apart.
    migration = _migration()

    def names(model: type[User] | type[HeldUsername]) -> set[str]:
        table = model.__table__
        assert isinstance(table, Table)
        return {
            str(constraint.name)
            for constraint in table.constraints
            if isinstance(constraint, CheckConstraint)
        }

    assert migration.USER_CHECK in names(User)
    assert migration.HELD_CHECK in names(HeldUsername)


@pytest.mark.usefixtures("test_database")
def test_the_migrated_database_has_both_checks_validated() -> None:
    migration = _migration()
    with engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT conname, convalidated FROM pg_constraint "
                "WHERE conname = ANY(:names)"
            ),
            {"names": [migration.USER_CHECK, migration.HELD_CHECK]},
        ).all()

    assert sorted(rows) == [(migration.HELD_CHECK, True), (migration.USER_CHECK, True)]


# Accounts --------------------------------------------------------------------------


def test_names_are_trimmed_and_a_clash_keeps_the_older_account(
    rehearsal: Rehearsal,
) -> None:
    connection, migration, ids = rehearsal
    (
        lead,
        trail,
        wide,
        capital_older,
        spaced_newer,
        spaced_older,
        chosen_newer,
        blank,
        deleted,
        clean,
        inner,
        renamed_before,
        first_of_three,
        second_of_three,
        third_of_three,
        tie_a,
        tie_b,
    ) = ids
    placeholder = placeholders.placeholder_username(
        placeholders.new_placeholder_token()
    )
    _name(connection, lead, " bob")
    _name(connection, trail, "carol \t")
    _name(connection, wide, f"{IDEOGRAPHIC_SPACE}dora{NO_BREAK_SPACE}")
    # A clash where the older account needs no change.
    _name(connection, capital_older, "Alice", days_old=5)
    _name(connection, spaced_newer, "alice ", days_old=4)
    # A clash where the older account is the untrimmed one, and the newer account
    # chose the look-alike on purpose.
    _name(connection, spaced_older, " Erin ", days_old=5)
    _name(connection, chosen_newer, "erin", days_old=1, chosen=True)
    _name(connection, blank, "   ")
    _name(connection, deleted, placeholder)
    _name(connection, clean, "frank", chosen=True)
    _name(connection, inner, "gary  smith")
    # An account #2680 renamed for a case clash, whose name starts with a space.
    _name(connection, renamed_before, " Hal_1a2b3c4d")
    connection.execute(
        insert(UsernameRename).values(
            user_id=renamed_before,
            original_username=" Hal",
            renamed_to=" Hal_1a2b3c4d",
            created_at=datetime(2026, 12, 4, tzinfo=UTC),
        )
    )
    _name(connection, first_of_three, " zed", days_old=9)
    _name(connection, second_of_three, "zed ", days_old=8)
    _name(connection, third_of_three, "ZED", days_old=7)
    # The same age: the lower id keeps the name.
    tie_keeper, tie_loser = sorted([tie_a, tie_b])
    same_moment = datetime(2026, 1, 1, tzinfo=UTC)
    for user_id, name in ((tie_keeper, "tie "), (tie_loser, " tie")):
        connection.execute(
            update(User)
            .where(User.id == user_id)
            .values(username=name, created_at=same_moment)
        )
    before = _names(connection, ids)
    # The fault: the availability check does not see these accounts.
    assert _using(connection, ["bob", "carol", "dora", "erin", "zed", "tie"]) == 2
    assert _count(rehearsal) == {
        "accounts_trimmed": 7,
        "accounts_given_a_suffix": 6,
        # ``chosen_newer``: the owner sees this number before the release.
        "suffixed_accounts_that_had_chosen_a_name": 1,
        "accounts_that_keep_a_name_a_newer_account_holds": 0,
        "accounts_suffixed_because_an_older_account_holds_the_name": 0,
        "placeholders_with_outer_whitespace": 0,
        "names_that_would_still_clash": 0,
        "held_names_with_outer_whitespace": 0,
        "held_names_removed_as_duplicates": 0,
    }

    migration.upgrade()

    expected = {
        lead: "bob",
        trail: "carol",
        wide: "dora",
        capital_older: "Alice",
        spaced_newer: f"alice_{_suffix(spaced_newer)}",
        spaced_older: "Erin",
        chosen_newer: f"erin_{_suffix(chosen_newer)}",
        blank: f"member_{_suffix(blank)}",
        deleted: placeholder,
        clean: "frank",
        inner: "gary  smith",
        renamed_before: "Hal_1a2b3c4d",
        first_of_three: "zed",
        second_of_three: f"zed_{_suffix(second_of_three)}",
        third_of_three: f"ZED_{_suffix(third_of_three)}",
        tie_keeper: "tie",
        tie_loser: f"tie_{_suffix(tie_loser)}",
    }
    assert _names(connection, ids) == expected
    everyone = connection.scalars(select(User.username)).all()
    assert all(name == name.strip() for name in everyone)
    assert _using(connection, ["bob", "carol", "dora", "erin", "zed", "tie"]) == 6
    # One log row per changed account, and none for an account left alone.
    changed = {user_id for user_id in ids if before[user_id] != expected[user_id]}
    assert changed == set(ids) - {capital_older, deleted, clean, inner}
    assert _renames(connection) == {
        user_id: (
            " Hal" if user_id == renamed_before else before[user_id],
            expected[user_id],
        )
        for user_id in changed
    }
    # A suffixed account is "not yet chosen"; nobody else's choice is touched.
    chosen = {
        row.id: row.username_chosen_at
        for row in connection.execute(
            select(User.id, User.username_chosen_at).where(User.id.in_(ids))
        )
    }
    assert chosen[chosen_newer] is None
    assert chosen[clean] is not None
    assert _count(rehearsal) == dict.fromkeys(COUNT_COLUMNS, 0)


def test_the_count_runs_as_plain_sql_and_names_nobody(rehearsal: Rehearsal) -> None:
    connection, migration, ids = rehearsal
    _name(connection, ids[0], " bob")
    _name(connection, ids[1], " Alice", days_old=5)
    _name(connection, ids[2], "alice", days_old=4, chosen=True)
    _hold(connection, "ivy ", ids[3], days=10)
    statement = str(
        migration.COUNT.compile(
            dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}
        )
    )

    # What the owner pastes into psql: no parameters, one row of numbers.
    result = connection.exec_driver_sql(statement)

    assert tuple(result.keys()) == COUNT_COLUMNS
    # Two trimmed, one suffixed, and that one had chosen its name.
    assert result.all() == [(2, 1, 1, 0, 0, 0, 0, 1, 0)]
    assert "%" not in statement
    assert all(ord(char) < 128 for char in statement)
    for word in ("INSERT", "UPDATE", "DELETE", "ALTER", "LOCK"):
        assert word not in statement.upper().split()


def test_a_placeholder_with_outer_whitespace_stops_the_upgrade_and_says_why(
    rehearsal: Rehearsal,
) -> None:
    connection, migration, ids = rehearsal
    odd = " Deleted-0123456789abcdef "
    assert placeholders.is_placeholder_username(odd)
    _name(connection, ids[0], odd)
    _name(connection, ids[1], " bob")
    _hold(connection, "ivy ", ids[1], days=10)
    assert _count(rehearsal)["placeholders_with_outer_whitespace"] == 1

    with pytest.raises(RuntimeError) as stopped, connection.begin_nested():
        migration.upgrade()

    message = str(stopped.value)
    assert message.startswith("#2693: 1 placeholder username(s)")
    assert "Nothing was changed" in message
    # A count, never a name.
    assert "0123456789abcdef" not in message
    assert "bob" not in message
    # Everything is as it was, and the constraints were not added.
    assert _names(connection, ids[:2]) == {ids[0]: odd, ids[1]: " bob"}
    assert _renames(connection) == {}
    assert _held(connection) == {("ivy ", ids[1])}
    with connection.begin_nested() as savepoint:
        _name(connection, ids[2], "carol ")
        savepoint.rollback()


def test_a_suffix_that_equals_an_existing_name_stops_the_upgrade_and_says_why(
    rehearsal: Rehearsal,
) -> None:
    connection, migration, ids = rehearsal
    older, newer, taken = ids[0], ids[1], ids[2]
    _name(connection, older, "Alice", days_old=5)
    _name(connection, newer, "alice ", days_old=4)
    # The name the newer account would get, in other letter case.
    _name(connection, taken, f"ALICE_{_suffix(newer)}")
    before = _names(connection, ids)
    assert _count(rehearsal)["names_that_would_still_clash"] == 1

    with pytest.raises(RuntimeError) as stopped, connection.begin_nested():
        migration.upgrade()

    message = str(stopped.value)
    assert message.startswith("#2693: 1 username(s) would still equal")
    assert "lower(username)" in message
    assert "Nothing was changed" in message
    assert "alice" not in message.lower()
    assert _names(connection, ids) == before
    assert _renames(connection) == {}
    with connection.begin_nested() as savepoint:
        _name(connection, ids[3], "carol ")
        savepoint.rollback()


def test_two_suffixes_that_are_the_same_stop_the_upgrade(rehearsal: Rehearsal) -> None:
    connection, migration, ids = rehearsal
    # Two more accounts whose ids start with the same eight hex digits: copies of an
    # ordinary account's row under new ids.
    twins = [uuid.UUID(hex="aaaaaaaa" + uuid.uuid4().hex[8:]) for _ in range(2)]
    template = dict(
        connection.execute(select(User.__table__).where(User.id == ids[0]))
        .mappings()
        .one()
    )
    for twin in twins:
        connection.execute(
            insert(User.__table__).values(
                **{
                    **template,
                    "id": twin,
                    "email": f"{twin.hex}@example.com",
                    "username": f"u_{twin.hex[:20]}",
                }
            )
        )
    _name(connection, ids[1], "zed", days_old=9)
    _name(connection, twins[0], " zed", days_old=8)
    _name(connection, twins[1], "ZED ", days_old=7)
    before = _names(connection, [ids[1], *twins])
    assert _count(rehearsal)["names_that_would_still_clash"] == 1

    with pytest.raises(RuntimeError) as stopped, connection.begin_nested():
        migration.upgrade()

    assert str(stopped.value).startswith("#2693: 1 username(s) would still equal")
    assert _names(connection, [ids[1], *twins]) == before
    assert _renames(connection) == {}


def test_a_held_name_goes_to_the_older_account(rehearsal: Rehearsal) -> None:
    connection, migration, ids = rehearsal
    owner, squatter, late, early_holder, own_hold, lapsed, lapsed_holder = ids[:7]
    # The squatter: a newer account took ``alice`` beside the older ``alice `` and
    # renamed away. Its 90-day hold does not take the name from the older account.
    _name(connection, owner, "alice ", days_old=10)
    _name(connection, squatter, "moved.on", days_old=2)
    _hold(connection, "alice", squatter, days=80)
    # The reverse: the holder is the older account, so the newer legacy row yields.
    # The held name itself is untrimmed and the account's has capitals.
    _name(connection, late, " Bob", days_old=2)
    _name(connection, early_holder, "early.holder", days_old=10)
    _hold(connection, "bob ", early_holder, days=5)
    # A person's own hold is theirs to take back.
    _name(connection, own_hold, "erin ", days_old=2)
    _hold(connection, "erin", own_hold, days=30)
    # A hold that ran out blocks nobody, even an older account's.
    _name(connection, lapsed, "carol ", days_old=2)
    _name(connection, lapsed_holder, "lapsed.holder", days_old=10)
    _hold(connection, "carol", lapsed_holder, days=-1)
    # The same age: the lower id is the older account, as in the clash rule.
    same_moment = datetime(2026, 1, 1, tzinfo=UTC)
    low_a, high_a = sorted(ids[7:9])
    low_b, high_b = sorted(ids[9:11])
    for user_id, name in (
        (low_a, "tie.kept "),
        (high_a, "holder.a"),
        (low_b, "holder.b"),
        (high_b, "tie.lost "),
    ):
        connection.execute(
            update(User)
            .where(User.id == user_id)
            .values(username=name, created_at=same_moment)
        )
    _hold(connection, "tie.kept", high_a, days=5)
    _hold(connection, "tie.lost", low_b, days=5)
    counted = _count(rehearsal)
    assert counted["accounts_that_keep_a_name_a_newer_account_holds"] == 2
    assert counted["accounts_suffixed_because_an_older_account_holds_the_name"] == 2
    assert counted["accounts_given_a_suffix"] == 2
    assert counted["accounts_trimmed"] == 4
    assert counted["names_that_would_still_clash"] == 0

    migration.upgrade()

    changed = [owner, late, own_hold, lapsed, low_a, high_b]
    assert _names(connection, changed) == {
        owner: "alice",
        late: f"Bob_{_suffix(late)}",
        own_hold: "erin",
        lapsed: "carol",
        low_a: "tie.kept",
        high_b: f"tie.lost_{_suffix(high_b)}",
    }
    # Every hold row is still its owner's, the squatter's included: the application
    # refuses the squatter anyway, because the name is taken.
    assert _held(connection) == {
        ("alice", squatter),
        ("bob", early_holder),
        ("erin", own_hold),
        ("carol", lapsed_holder),
        ("tie.kept", high_a),
        ("tie.lost", low_b),
    }
    assert set(_renames(connection)) == set(changed)
    chosen = {
        row.id: row.username_chosen_at
        for row in connection.execute(
            select(User.id, User.username_chosen_at).where(User.id.in_(changed))
        )
    }
    assert all(moment is None for moment in chosen.values())


def test_the_log_rows_of_deleted_accounts_are_removed(rehearsal: Rehearsal) -> None:
    connection, migration, ids = rehearsal
    deleted, living = ids[0], ids[1]
    _name(
        connection,
        deleted,
        placeholders.placeholder_username(placeholders.new_placeholder_token()),
    )
    _name(connection, living, "frank_1a2b3c4d")
    # Both were renamed by #2680; one account was deleted before deletion removed
    # its row.
    for user_id, original, renamed_to in (
        (deleted, "Gone.Person", "Gone.Person_0a1b2c3d"),
        (living, "Frank", "frank_1a2b3c4d"),
    ):
        connection.execute(
            insert(UsernameRename).values(
                user_id=user_id,
                original_username=original,
                renamed_to=renamed_to,
                created_at=datetime(2026, 12, 4, tzinfo=UTC),
            )
        )

    migration.upgrade()

    assert _renames(connection) == {living: ("Frank", "frank_1a2b3c4d")}


def test_long_and_oddly_started_names_get_a_suffix_that_fits(
    rehearsal: Rehearsal,
) -> None:
    connection, migration, ids = rehearsal
    long_older, long_newer, digit_older, digit_newer, long_lone, blank = ids[:6]
    stem = "L" + "o" * 253
    _name(connection, long_older, stem, days_old=5)
    _name(connection, long_newer, f"{stem.lower()} ", days_old=4)
    _name(connection, digit_older, "9lives", days_old=5)
    _name(connection, digit_newer, " 9Lives", days_old=4, chosen=True)
    # Longer than the 30 characters a chosen name may have, and no clash.
    _name(connection, long_lone, f" {'x' * 40}\t")
    _name(connection, blank, " \t ")

    migration.upgrade()

    names = _names(connection, ids)
    assert names[long_older] == stem
    assert names[long_newer] == f"{stem.lower()[:240]}_{_suffix(long_newer)}"
    assert names[digit_older] == "9lives"
    assert names[digit_newer] == f"9Lives_{_suffix(digit_newer)}"
    assert names[long_lone] == "x" * 40
    assert names[blank] == f"member_{_suffix(blank)}"
    suffixed = [names[long_newer], names[digit_newer], names[blank]]
    for name in suffixed:
        assert re.fullmatch(r".+_[0-9a-f]{8}", name)
        # The column is varchar(255).
        assert len(name) <= 255
        assert name == name.strip()
    # The fallback is a name the rules accept; the others are legacy names and stay
    # "not yet chosen", so each person picks a real one.
    assert usernames.is_well_formed(names[blank])
    chosen = {
        row.id: row.username_chosen_at
        for row in connection.execute(
            select(User.id, User.username_chosen_at).where(User.id.in_(ids[:6]))
        )
    }
    assert all(chosen[user_id] is None for user_id in (long_newer, digit_newer, blank))


# Held names ------------------------------------------------------------------------


def test_held_names_are_trimmed_and_duplicates_keep_the_longest_hold(
    rehearsal: Rehearsal,
) -> None:
    connection, migration, ids = rehearsal
    first, second = ids[0], ids[1]
    _hold(connection, "ivy ", first, days=10)
    _hold(connection, "ivy", second, days=50)
    _hold(connection, "  jo", first, days=5)
    _hold(connection, "kim", second, days=5)
    # A live hold beats one that ran out, whichever is trimmed.
    _hold(connection, f"lee{NO_BREAK_SPACE}", first, days=5)
    _hold(connection, "lee", second, days=-1)
    counted = _count(rehearsal)
    assert counted["held_names_with_outer_whitespace"] == 3
    assert counted["held_names_removed_as_duplicates"] == 2

    migration.upgrade()

    assert _held(connection) == {
        ("ivy", second),
        ("jo", first),
        ("kim", second),
        ("lee", first),
    }


# The constraints -------------------------------------------------------------------


def test_the_database_refuses_outer_whitespace_after_the_upgrade(
    rehearsal: Rehearsal,
) -> None:
    connection, migration, ids = rehearsal
    user_id = ids[0]
    untrimmed = [
        "alice ",
        " alice",
        "alice\t",
        "\nalice",
        f"alice{NO_BREAK_SPACE}",
        f"{IDEOGRAPHIC_SPACE}alice",
    ]
    # Before this revision the database took every one of them.
    for name in untrimmed:
        with connection.begin_nested() as savepoint:
            _name(connection, user_id, name)
            _hold(connection, name, user_id, days=1)
            savepoint.rollback()

    migration.upgrade()

    for name in untrimmed:
        with (
            pytest.raises(IntegrityError, match=migration.USER_CHECK),
            connection.begin_nested(),
        ):
            _name(connection, user_id, name)
        with (
            pytest.raises(IntegrityError, match=migration.HELD_CHECK),
            connection.begin_nested(),
        ):
            _hold(connection, name, user_id, days=1)
    # Whitespace inside a name is not this constraint's business.
    _name(connection, user_id, "al ice")
    _hold(connection, "al ice", user_id, days=1)


# Downgrade -------------------------------------------------------------------------


def test_downgrade_keeps_the_trimmed_names_and_a_second_upgrade_changes_nothing(
    rehearsal: Rehearsal,
) -> None:
    connection, migration, ids = rehearsal
    older, newer, lone = ids[0], ids[1], ids[2]
    _name(connection, older, "Alice", days_old=5)
    _name(connection, newer, "alice ", days_old=4)
    _name(connection, lone, " bob")
    _hold(connection, "ivy ", lone, days=10)
    migration.upgrade()
    after = _names(connection, ids)
    logged = _renames(connection)
    held = _held(connection)
    assert after[newer] == f"alice_{_suffix(newer)}"
    assert after[lone] == "bob"

    migration.downgrade()

    # The trim is not reversed: names, suffixes, log rows and held names all stay.
    assert _names(connection, ids) == after
    assert _renames(connection) == logged
    assert _held(connection) == held
    # Only the constraints went.
    with connection.begin_nested() as savepoint:
        _name(connection, ids[3], "carol ")
        savepoint.rollback()

    migration.upgrade()

    assert _names(connection, ids) == after
    assert _renames(connection) == logged
    assert _held(connection) == held
    with pytest.raises(IntegrityError), connection.begin_nested():
        _name(connection, ids[3], "carol ")
