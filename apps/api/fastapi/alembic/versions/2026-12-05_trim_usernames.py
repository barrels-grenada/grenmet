"""No username or held name starts or ends with whitespace (#2693).

A name from before the username rules (#2680) could carry outer whitespace
(``"alice "``). A candidate is trimmed before it is compared, the stored name was
not, so someone else could choose the look-alike ``alice``. This revision trims the
stored names and makes the database refuse an untrimmed one.

"Whitespace" is what Python's ``str.strip()`` removes (``usernames.normalise``), not
only the space character: ``WHITESPACE`` lists every such character.

What happens to each kind of row, in one transaction, with both tables locked:

* ``user.username`` with outer whitespace: trimmed. Nothing else on the row changes.
* A clash: if two or more accounts have the same name once trimmed and lower-cased,
  the earliest account (``created_at``, then ``id``) keeps the trimmed name. Each
  other one gets the #2680 suffix from its own id (``alice_1a2b3c4d``) and
  ``username_chosen_at`` goes back to null, so the person has a free choice on the
  account page. This can rename an account whose name had no whitespace, when an
  older account's trimmed name equals it, and that account may have chosen its
  name: ``COUNT`` shows how many (``suffixed_accounts_that_had_chosen_a_name``).
* A name another account holds (a ``held_username`` row of a different account, not
  yet past ``held_until``): the older of the two accounts wins, by the same order
  as a clash (``created_at``, then ``id``). If the account being trimmed is older, it
  keeps the trimmed name and the other account's hold row is left as it is: the
  application already refuses the holder, because the name is taken. So registering
  a look-alike and renaming away cannot take the name from its older owner. If the
  holder is older, the account being trimmed gets the suffix and is "not yet
  chosen". The account's own hold and an expired hold change nothing.
* A name that is only whitespace becomes ``member_1a2b3c4d`` (the sign-up fallback
  form), also "not yet chosen".
* Every changed account gets a ``username_rename`` row (original name, new name), as
  #2680 wrote for its case clashes. An account that #2680 already renamed keeps its
  first original name and gets the new ``renamed_to``.
* An anonymised placeholder (``deleted-...``, by the application's own test: trimmed,
  lower-cased, starts with the prefix) is never read into the clash rule and never
  written. Account deletion writes placeholders without whitespace.
* A ``username_rename`` row of an anonymised account is deleted: account deletion
  removes that row from now on, and this clears the rows of earlier deletions.
* ``held_username.username_lower`` with outer whitespace: trimmed. If two held rows
  become the same name, the one held longest (``held_until``, then the earliest
  ``created_at``, then ``id``) stays and the other is deleted: the name stays
  unavailable for the longer of the two periods.
* ``deleted_username_hold`` is not touched: its hashes are of trimmed names already.

Then a CHECK on each table (``username = btrim(username, <whitespace>)``).

Two states stop the revision before it writes anything, with a ``RuntimeError`` that
gives a count and no names. ``COUNT`` shows both before a release; both must be 0:

* a placeholder-form name with outer whitespace (it may not be rewritten, and the
  CHECK would refuse it);
* a name that would still equal another account's, ignoring case, after the trim
  and the suffix (the unique index on ``lower(username)`` would refuse it).

Internal whitespace is not rewritten: such a name is not well formed and counts as
not yet chosen.

Downgrade removes the two constraints only. It does not put the whitespace back: the
names stay trimmed, the suffixed accounts keep their suffix and the ``username_rename``
rows stay (the #2680 downgrade restores original names from that table). Known
limit of a downgrade that goes on through #2680: its one-statement restore can hit
the exact-name unique index when a suffixed account's original name is the name the
older account was trimmed to. That path is disaster recovery only and then needs the
two rows restored by hand; this revision does not change the #2680 file.

Revision ID: trimusernames20261205
Revises: deletednamehold20261205
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert

from alembic import op

revision = "trimusernames20261205"
down_revision = "deletednamehold20261205"
branch_labels = None
depends_on = None

#: Every character ``str.strip()`` removes, as one PostgreSQL string. ``btrim(x)``
#: alone removes U+0020 only. ``tests/auth/test_trim_usernames_migration.py`` compares
#: this with Python and with ``src.auth.models.USERNAME_WHITESPACE``.
WHITESPACE = (
    r"E'\t\n\x0B\f\r\x1C\x1D\x1E\x1F \u0085\u00A0\u1680"
    r"\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A"
    r"\u2028\u2029\u202F\u205F\u3000'"
)
USER_CHECK = "user_ck_user_username_trimmed_check"
HELD_CHECK = "held_username_ck_held_username_trimmed_check"

SPACES = sa.literal_column(WHITESPACE, type_=sa.Text)
ACCOUNT = sa.table(
    "user",
    sa.column("id", sa.Uuid),
    sa.column("username", sa.Text),
    sa.column("username_chosen_at", sa.DateTime),
    sa.column("created_at", sa.DateTime),
)
HELD = sa.table(
    "held_username",
    sa.column("id", sa.Uuid),
    sa.column("username_lower", sa.Text),
    sa.column("user_id", sa.Uuid),
    sa.column("held_until", sa.DateTime),
    sa.column("created_at", sa.DateTime),
)
RENAME = sa.table(
    "username_rename",
    sa.column("user_id", sa.Uuid),
    sa.column("original_username", sa.Text),
    sa.column("renamed_to", sa.Text),
    sa.column("created_at", sa.DateTime),
)

TRIMMED = sa.func.btrim(ACCOUNT.c.username, SPACES, type_=sa.Text)
HELD_TRIMMED = sa.func.btrim(HELD.c.username_lower, SPACES, type_=sa.Text)
#: ``placeholders.is_placeholder_username``: trimmed, lower-cased, starts ``deleted-``.
PLACEHOLDER = sa.func.starts_with(sa.func.lower(TRIMMED), "deleted-", type_=sa.Boolean)

HOLDER = ACCOUNT.alias("holder")
#: The account's name changes and its trimmed form is a live hold of another account.
#: ``older`` picks the holds of accounts created before this one (``created_at``, then
#: ``id``, the order of the clash rule), or of those created after it.
LIVE_HOLD_OF_ANOTHER = (
    sa.select(sa.literal(1))
    .select_from(HELD.join(HOLDER, HOLDER.c.id == HELD.c.user_id))
    .where(
        sa.func.lower(TRIMMED) == HELD_TRIMMED,
        HELD.c.user_id != ACCOUNT.c.id,
        HELD.c.held_until > sa.func.timezone("UTC", sa.func.now()),
    )
)
HOLDER_IS_OLDER = sa.tuple_(HOLDER.c.created_at, HOLDER.c.id) < sa.tuple_(
    ACCOUNT.c.created_at, ACCOUNT.c.id
)
#: An older account holds the name: this account gets the suffix.
HELD_BY_OLDER = sa.and_(
    ACCOUNT.c.username != TRIMMED,
    LIVE_HOLD_OF_ANOTHER.where(HOLDER_IS_OLDER).correlate(ACCOUNT).exists(),
)
#: Only newer accounts hold the name: this account keeps it. Counted, never acted on.
HELD_BY_NEWER = sa.and_(
    ACCOUNT.c.username != TRIMMED,
    LIVE_HOLD_OF_ANOTHER.where(sa.not_(HOLDER_IS_OLDER)).correlate(ACCOUNT).exists(),
)

RANKED = (
    sa.select(
        ACCOUNT.c.id,
        ACCOUNT.c.username,
        ACCOUNT.c.username_chosen_at,
        TRIMMED.label("trimmed"),
        HELD_BY_OLDER.label("held_by_older"),
        HELD_BY_NEWER.label("held_by_newer"),
        sa.func.substr(
            sa.func.replace(sa.cast(ACCOUNT.c.id, sa.Text), "-", ""),
            1,
            8,
            type_=sa.Text,
        ).label("suffix"),
        sa.func.row_number()
        .over(
            partition_by=sa.func.lower(TRIMMED),
            order_by=[ACCOUNT.c.created_at, ACCOUNT.c.id],
        )
        .label("place"),
    )
    .where(sa.not_(PLACEHOLDER))
    .subquery("ranked")
)
#: The new name of every account that is not a placeholder. ``renamed`` marks the
#: accounts that get a suffix: the later ones of a clash, a name an older account
#: holds, and whitespace-only names.
PLAN = sa.select(
    RANKED.c.id,
    RANKED.c.username,
    sa.case(
        (RANKED.c.trimmed == "", sa.literal("member_", sa.Text) + RANKED.c.suffix),
        (
            sa.or_(RANKED.c.place > 1, RANKED.c.held_by_older),
            sa.func.left(RANKED.c.trimmed, 240, type_=sa.Text) + "_" + RANKED.c.suffix,
        ),
        else_=RANKED.c.trimmed,
    ).label("new_name"),
    sa.or_(RANKED.c.trimmed == "", RANKED.c.place > 1, RANKED.c.held_by_older).label(
        "renamed"
    ),
    RANKED.c.held_by_older,
    RANKED.c.held_by_newer,
    RANKED.c.username_chosen_at.is_not(None).label("had_chosen"),
).subquery("plan")
#: Held rows in the order they are kept when two become the same name.
HELD_RANKED = sa.select(
    HELD.c.id,
    sa.func.row_number()
    .over(
        partition_by=HELD_TRIMMED,
        order_by=[HELD.c.held_until.desc(), HELD.c.created_at, HELD.c.id],
    )
    .label("place"),
).subquery("held_ranked")

#: Placeholder-form names with outer whitespace. Must be 0: ``upgrade`` stops on them.
UNTRIMMED_PLACEHOLDERS = (
    sa.select(sa.func.count())
    .select_from(ACCOUNT)
    .where(ACCOUNT.c.username != TRIMMED, PLACEHOLDER)
)
#: Every account's name as it will be stored, lower-cased: the plan's new names and the
#: placeholders, which keep theirs.
FINAL_NAMES = sa.union_all(
    sa.select(sa.func.lower(PLAN.c.new_name).label("name")),
    sa.select(sa.func.lower(ACCOUNT.c.username).label("name")).where(PLACEHOLDER),
).subquery("final_names")
#: Names two or more accounts would share, ignoring case, after the trim and the
#: suffix (a suffix that equals an existing name). Must be 0: ``upgrade`` stops on them.
REMAINING_CLASHES = sa.select(sa.func.count()).select_from(
    sa.select(FINAL_NAMES.c.name)
    .group_by(FINAL_NAMES.c.name)
    .having(sa.func.count() > 1)
    .subquery("shared")
)

#: Read-only. Run it on staging and production before the release: it returns nine
#: numbers and no names. ``placeholders_with_outer_whitespace`` and
#: ``names_that_would_still_clash`` must be 0. ``suffixed_accounts_that_had_chosen_a_name``
#: is how many people who chose a name would lose it to an older account. The pull
#: request carries it as plain SQL (compiled with literal values by the test).
COUNT = sa.select(
    sa.select(sa.func.count())
    .select_from(PLAN)
    .where(PLAN.c.new_name != PLAN.c.username, sa.not_(PLAN.c.renamed))
    .scalar_subquery()
    .label("accounts_trimmed"),
    sa.select(sa.func.count())
    .select_from(PLAN)
    .where(PLAN.c.renamed)
    .scalar_subquery()
    .label("accounts_given_a_suffix"),
    sa.select(sa.func.count())
    .select_from(PLAN)
    .where(PLAN.c.renamed, PLAN.c.had_chosen)
    .scalar_subquery()
    .label("suffixed_accounts_that_had_chosen_a_name"),
    sa.select(sa.func.count())
    .select_from(PLAN)
    .where(PLAN.c.held_by_newer, sa.not_(PLAN.c.renamed))
    .scalar_subquery()
    .label("accounts_that_keep_a_name_a_newer_account_holds"),
    sa.select(sa.func.count())
    .select_from(PLAN)
    .where(PLAN.c.held_by_older)
    .scalar_subquery()
    .label("accounts_suffixed_because_an_older_account_holds_the_name"),
    UNTRIMMED_PLACEHOLDERS.scalar_subquery().label(
        "placeholders_with_outer_whitespace"
    ),
    REMAINING_CLASHES.scalar_subquery().label("names_that_would_still_clash"),
    sa.select(sa.func.count())
    .select_from(HELD)
    .where(HELD.c.username_lower != HELD_TRIMMED)
    .scalar_subquery()
    .label("held_names_with_outer_whitespace"),
    sa.select(sa.func.count())
    .select_from(HELD_RANKED)
    .where(HELD_RANKED.c.place > 1)
    .scalar_subquery()
    .label("held_names_removed_as_duplicates"),
)


def upgrade() -> None:
    # The plan is read and then written, and a constraint follows: nobody may write a
    # name in between. Both tables are small. The application locks the account row
    # before it writes a held name, the same order as here.
    op.execute(
        # migration-safety: two small tables, held for a few statements; adding the constraints needs this lock anyway.
        'LOCK TABLE "user", held_username IN ACCESS EXCLUSIVE MODE'
    )
    # Stop before anything is written, with a count and no names, rather than let the
    # CHECK or the unique index fail later with a raw error.
    bind = op.get_bind()
    placeholders = bind.scalar(UNTRIMMED_PLACEHOLDERS)
    if placeholders:
        raise RuntimeError(
            f"#2693: {placeholders} placeholder username(s) (deleted-...) start or "
            "end with whitespace. This migration never rewrites a placeholder and "
            "the new CHECK constraint would refuse them. Nothing was changed. "
            "Decide what each of those accounts should be called, then run it again."
        )
    clashes = bind.scalar(REMAINING_CLASHES)
    if clashes:
        raise RuntimeError(
            f"#2693: {clashes} username(s) would still equal another account's "
            "name, ignoring case, after the trim and the suffix: the unique index "
            "on lower(username) would refuse them. Nothing was changed. Rename one "
            "account of each pair, then run it again."
        )
    # An anonymised account stays named by its row in the rename log; account
    # deletion removes that row from now on, and this clears earlier deletions.
    op.execute(
        sa.delete(RENAME).where(
            RENAME.c.user_id.in_(sa.select(ACCOUNT.c.id).where(PLACEHOLDER))
        )
    )
    changed = sa.select(
        PLAN.c.id,
        PLAN.c.username,
        PLAN.c.new_name,
        sa.func.timezone("UTC", sa.func.now()),
    ).where(PLAN.c.new_name != PLAN.c.username)
    rows = insert(RENAME).from_select(
        ["user_id", "original_username", "renamed_to", "created_at"], changed
    )
    # An account #2680 renamed keeps its first original name.
    record = rows.on_conflict_do_update(
        index_elements=["user_id"], set_={"renamed_to": rows.excluded.renamed_to}
    )
    op.execute(record)
    # The suffixed accounts first: a clash's keeper cannot take the trimmed name
    # while a later account still has it (the unique index on lower(username)).
    op.execute(
        sa.update(ACCOUNT)
        .values(username=PLAN.c.new_name, username_chosen_at=None)
        .where(ACCOUNT.c.id == PLAN.c.id, PLAN.c.renamed)
    )
    op.execute(
        sa.update(ACCOUNT)
        .values(username=TRIMMED)
        .where(ACCOUNT.c.username != TRIMMED, sa.not_(PLACEHOLDER))
    )
    op.execute(
        sa.delete(HELD).where(
            HELD.c.id.in_(sa.select(HELD_RANKED.c.id).where(HELD_RANKED.c.place > 1))
        )
    )
    op.execute(
        sa.update(HELD)
        .values(username_lower=HELD_TRIMMED)
        .where(HELD.c.username_lower != HELD_TRIMMED)
    )
    # Added NOT VALID, then validated: the scan reads two small tables this
    # transaction already holds. The checks above mean it finds nothing to refuse.
    op.create_check_constraint(
        op.f(USER_CHECK),
        "user",
        "username = btrim(username, " + WHITESPACE + ")",
        postgresql_not_valid=True,
    )
    op.execute('ALTER TABLE "user" VALIDATE CONSTRAINT ' + USER_CHECK)
    op.create_check_constraint(
        op.f(HELD_CHECK),
        "held_username",
        "username_lower = btrim(username_lower, " + WHITESPACE + ")",
        postgresql_not_valid=True,
    )
    op.execute("ALTER TABLE held_username VALIDATE CONSTRAINT " + HELD_CHECK)


def downgrade() -> None:
    # The constraints only. The trimmed names, the suffixes and the username_rename
    # rows stay: whitespace is not put back.
    op.drop_constraint(op.f(HELD_CHECK), "held_username", type_="check")
    op.drop_constraint(op.f(USER_CHECK), "user", type_="check")
