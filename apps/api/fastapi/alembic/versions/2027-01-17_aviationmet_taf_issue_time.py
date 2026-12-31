"""Aviation met: when the organisation's routine TAFs go out.

Additive: one column with a default on ``settings``. Until one is chosen, both two
hours and one hour before the validity are accepted.

Revision ID: aviationmettafissue20270117
Revises: aviationmetsent20270116
"""

import sqlalchemy as sa

from alembic import op

revision = "aviationmettafissue20270117"
down_revision = "aviationmetsent20270116"
branch_labels = None
depends_on = None

SCHEMA = "aviationmet"


def upgrade() -> None:
    op.add_column(
        "settings",
        sa.Column(
            "taf_issue_time",
            sa.String(20),
            nullable=False,
            server_default="undecided",
        ),
        schema=SCHEMA,
    )
    op.create_check_constraint(
        op.f("settings_taf_issue_time_check"),
        "settings",
        "taf_issue_time IN ('undecided', 'two_hours', 'one_hour')",
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_column("settings", "taf_issue_time", schema=SCHEMA)
