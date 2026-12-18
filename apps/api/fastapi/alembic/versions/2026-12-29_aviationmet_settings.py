"""Aviation met: organisation settings, second-person rule off by default (#4115).

Adds ``aviationmet.settings`` (one row per organisation, made on first change). The
rule is now a setting the service enforces. The ``two_person`` checks on ``warning``
and ``taf`` stay until a later contract migration drops them (expand then contract,
at least 7 days after this release). Until then, with the setting off, an author may
still check their own work, but whoever checked it may not also issue it: the service
refuses that with a 409 and a plain message, never a 500 from the constraint.
Nothing is deleted.

Revision ID: aviationmetsettings20261225
Revises: attendancekeysplits20270103
"""

import sqlalchemy as sa

from alembic import op

revision = "aviationmetsettings20261225"
down_revision = "attendancekeysplits20270103"
branch_labels = None
depends_on = None

SCHEMA = "aviationmet"


def upgrade() -> None:
    op.create_table(
        "settings",
        sa.Column("organisation_id", sa.String(100), primary_key=True),
        sa.Column(
            "require_second_person",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
        sa.Column("updated_by", sa.Uuid(), nullable=True),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["org.organisation.id"],
            name=op.f("settings_organisation_id_fkey"),
            ondelete="RESTRICT",
        ),
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_table("settings", schema=SCHEMA)
