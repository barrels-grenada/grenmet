"""Keep "Confirm it's you" apart from the admin step-up stamp (#3083).

Additive: one nullable column, ``session.identity_confirmed_at``, written only by
``POST /auth/users/me/confirm`` (a password or emailed code, plus the authenticator
code when two-step is on). Changing the email or password, turning two-step off and
new recovery codes accept this stamp and no longer accept ``step_up_verified_at``,
which an authenticator step-up for admin actions also writes. Every existing row is
NULL, so the first such change after the deploy asks the person to confirm again.

The downgrade drops the column.

Revision ID: sessionconfirmed20261211
Revises: useraddress20261212
"""

from alembic import op

revision = "sessionconfirmed20261211"
down_revision = "useraddress20261212"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE session ADD COLUMN IF NOT EXISTS identity_confirmed_at "
        "TIMESTAMP WITH TIME ZONE"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE session DROP COLUMN IF EXISTS identity_confirmed_at")
