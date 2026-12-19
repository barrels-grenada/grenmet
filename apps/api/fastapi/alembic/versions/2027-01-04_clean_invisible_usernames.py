"""Strip invisible format characters from stored usernames and held names (#2708).

DATA-CHANGING (no schema change). A name containing a zero-width space or joiner, a
soft hyphen, a word joiner, a byte order mark or another Unicode format character
(category Cf) looks like the name without it. ``usernames.normalise`` now removes
them (after NFKC); this revision cleans what is already stored, keeping the case of
the name:

- ``user.username``: the cleaned name replaces it. If another account already has
  that name (ignoring case), the cleaned name gets a short number (``name2``,
  ``name3``) so the unique index on ``lower(username)`` still holds. The column is
  NOT NULL, so a suffix is used and not NULL; the person can choose another name on
  the account page. Accounts are handled oldest first, so the oldest keeps the name.
- ``held_username.username_lower``: the cleaned name replaces it; if another held
  row already holds that name, the legacy row is deleted (a hold ends after 90 days
  on its own).

Idempotent: a clean name is left alone. Downgrade does nothing: the invisible
characters were never wanted.

Revision ID: cleanusernamecf20270104
Revises: aviationmetsettings20261225
"""

import sqlalchemy as sa

from alembic import op

revision = "cleanusernamecf20270104"
down_revision = "aviationmetsettings20261225"
branch_labels = None
depends_on = None

MAX_USERNAME = 30


def _strip(text: str) -> str:
    # Same rule as ``usernames.strip_format_characters``, repeated here so the
    # migration does not change when application code does.
    import unicodedata

    return "".join(
        char
        for char in unicodedata.normalize("NFKC", text)
        if unicodedata.category(char) != "Cf"
    ).strip()


HELD_SQL = (
    "SELECT username_lower, user_id FROM held_username "
    "WHERE held_until > now() AT TIME ZONE 'UTC'"
)
DELETED_SQL = (
    "SELECT name_hash FROM deleted_username_hold "
    "WHERE held_until > now() AT TIME ZONE 'UTC'"
)
FALLBACK_BASES = ("user", "member", "person")
MAX_NUMBER = 9999


def make_blocked(held, deleted_hashes, *, is_well_formed, is_reserved, hash_name):
    """The test for a candidate name (lower-case) an account may not be given: not in the
    username format, reserved, held by another account's rename (90 days), or left
    behind by a deleted account. ``held`` maps a held name to the ids of its holders."""

    def blocked(name: str, user_id: object) -> bool:
        return (
            not is_well_formed(name)
            or is_reserved(name)
            or hash_name(name) in deleted_hashes
            or any(holder != user_id for holder in held.get(name, ()))
        )

    return blocked


def _choose(new, user_id, taken, blocked):
    def free(candidate: str) -> bool:
        lower = candidate.lower()
        return lower not in taken and not blocked(lower, user_id)

    if new and free(new):
        return new
    bases = ([(new, 2)] if new else []) + [(base, 1) for base in FALLBACK_BASES]
    for base, start in bases:
        for number in range(start, MAX_NUMBER):
            suffix = str(number)
            candidate = base[: MAX_USERNAME - len(suffix)] + suffix
            if free(candidate):
                return candidate
    raise RuntimeError("no free username found for an account")


def plan_usernames(rows, blocked):
    """``rows`` are (id, username) oldest account first. Returns (id, new name) for the
    accounts whose name changes. The new name keeps its case, is free (no other account,
    ``blocked`` false) and passes the format; a name that cleans to nothing, or that
    cannot be made free by a number, becomes ``user`` plus a number."""
    cleaned = {id_: _strip(name) for id_, name in rows}
    taken = {name.lower() for id_, name in rows if cleaned[id_] == name}
    changes: list[tuple[object, str]] = []
    for id_, name in rows:
        if cleaned[id_] == name:
            continue
        chosen = _choose(cleaned[id_], id_, taken, blocked)
        taken.add(chosen.lower())
        changes.append((id_, chosen))
    return changes


def plan_held(
    rows: list[tuple[object, str]],
) -> tuple[list[tuple[object, str]], list[object]]:
    """``rows`` are (id, username_lower). Returns the renames and the ids to delete."""
    cleaned = {id_: _strip(name).lower() for id_, name in rows}
    taken = {name for id_, name in rows if cleaned[id_] == name}
    renames: list[tuple[object, str]] = []
    deletes: list[object] = []
    for id_, name in rows:
        new = cleaned[id_]
        if new == name:
            continue
        if new in taken or not new:
            deletes.append(id_)
        else:
            taken.add(new)
            renames.append((id_, new))
    return renames, deletes


def upgrade() -> None:
    bind = op.get_bind()
    # Application rules, imported here so the module loads without the app settings.
    from src.auth import usernames
    from src.utils.email_hash import hash_username

    held_rows = bind.execute(
        # migration-safety: no destructive ops
        sa.text(HELD_SQL)
    ).all()
    held: dict[str, set[object]] = {}
    for name, holder in held_rows:
        held.setdefault(name, set()).add(holder)
    deleted_hashes = {
        row[0]
        for row in bind.execute(
            # migration-safety: no destructive ops
            sa.text(DELETED_SQL)
        )
    }
    blocked = make_blocked(  # migration-safety: no destructive ops
        held,
        deleted_hashes,
        is_well_formed=usernames.is_well_formed,
        is_reserved=usernames.is_reserved,
        hash_name=hash_username,
    )
    users = bind.execute(
        # migration-safety: no destructive ops
        sa.text('SELECT id, username FROM "user" ORDER BY created_at, id')
    ).all()
    changes = plan_usernames(
        [(r[0], r[1]) for r in users], blocked
    )  # migration-safety: no destructive ops
    for id_, name in changes:
        bind.execute(
            # migration-safety: no destructive ops (renames a username)
            sa.text('UPDATE "user" SET username = :n WHERE id = :i'),
            {"n": name, "i": id_},
        )
    held = bind.execute(
        # migration-safety: no destructive ops
        sa.text("SELECT id, username_lower FROM held_username ORDER BY created_at, id")
    ).all()
    renames, deletes = plan_held(
        [(r[0], r[1]) for r in held]
    )  # migration-safety: no destructive ops
    for id_ in deletes:
        bind.execute(
            # migration-safety: no destructive ops on accounts; deletes only a duplicate legacy 90-day hold row
            sa.text("DELETE FROM held_username WHERE id = :i"),
            {"i": id_},
        )
    for id_, name in renames:
        bind.execute(
            # migration-safety: no destructive ops (renames a held name)
            sa.text("UPDATE held_username SET username_lower = :n WHERE id = :i"),
            {"n": name, "i": id_},
        )


def downgrade() -> None:
    # The invisible characters are not restored on purpose.
    pass
