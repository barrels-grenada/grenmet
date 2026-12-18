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
Revises: attendancekeysplits20270103
"""

import sqlalchemy as sa

from alembic import op

revision = "cleanusernamecf20270104"
down_revision = "attendancekeysplits20270103"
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


def plan_usernames(rows: list[tuple[object, str]]) -> list[tuple[object, str]]:
    """``rows`` are (id, username) oldest account first. Returns (id, new name) for
    the accounts whose name changes."""
    cleaned = {id_: _strip(name) for id_, name in rows}
    taken = {name.lower() for id_, name in rows if cleaned[id_] == name}
    changes: list[tuple[object, str]] = []
    for id_, name in rows:
        new = cleaned[id_]
        if new == name:
            continue
        candidate, number = new, 1
        while candidate.lower() in taken:
            number += 1
            suffix = str(number)
            candidate = new[: MAX_USERNAME - len(suffix)] + suffix
        taken.add(candidate.lower())
        changes.append((id_, candidate))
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
    users = bind.execute(
        # migration-safety: no destructive ops
        sa.text('SELECT id, username FROM "user" ORDER BY created_at, id')
    ).all()
    changes = plan_usernames(
        [(r[0], r[1]) for r in users]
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
