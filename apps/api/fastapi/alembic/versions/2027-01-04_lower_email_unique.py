"""Emails are unique ignoring letter case (#4008).

DATA-CHANGING, then an index. The application now stores every address lower-case and
looks it up ignoring case. This revision lower-cases the stored addresses and builds
a unique index on ``lower(email)``. If two accounts already share an address that
differs only in case, the upgrade stops with an error that names how many such
addresses there are (never the addresses), so nothing is merged silently: resolve
them first (rename or remove one account), then deploy again.

Downgrade drops the index. The original letter case is not restored.

Revision ID: loweremailunique20270104
Revises: cleanusernamecf20270104
"""

import sqlalchemy as sa

from alembic import op

revision = "loweremailunique20270104"
down_revision = "cleanusernamecf20270104"
branch_labels = None
depends_on = None

CLASH_SQL = """
SELECT count(*) FROM (
    SELECT lower(email) FROM "user" GROUP BY lower(email) HAVING count(*) > 1
) AS clashes
"""
LOWER_SQL = 'UPDATE "user" SET email = lower(email) WHERE email <> lower(email)'


def upgrade() -> None:
    bind = op.get_bind()
    clashes = bind.execute(
        # migration-safety: no destructive ops
        sa.text(CLASH_SQL)
    ).scalar_one()
    if clashes:
        raise RuntimeError(
            f"{clashes} email address(es) are used by more than one account and differ "
            "only in letter case. Rename or remove the extra accounts, then run the "
            "migration again (#4008)."
        )
    op.execute(LOWER_SQL)  # migration-safety: no destructive ops
    op.create_index(
        # migration-safety: one index on the account table, built in the migration transaction.
        "uq_user_email_lower",
        "user",
        [sa.text("lower(email)")],
        unique=True,
    )


def downgrade() -> None:
    # migration-safety: drops only the index this revision added.
    op.drop_index("uq_user_email_lower", table_name="user")
