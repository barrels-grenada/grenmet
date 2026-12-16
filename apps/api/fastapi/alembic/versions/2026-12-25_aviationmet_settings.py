"""Aviation met: organisation settings, second-person rule off by default (#4115).

Adds ``aviationmet.settings`` (one row per organisation, made on first change) and
drops the ``two_person`` check on ``warning`` and ``taf``: the rule is now a setting
the service enforces, so the database cannot refuse a self-issued record. Each row
still names its drafter, checker and issuer. Nothing is deleted.

Revision ID: aviationmetsettings20261225
Revises: aviationmettaf20261224
"""

import sqlalchemy as sa

from alembic import op

revision = "aviationmetsettings20261225"
down_revision = "aviationmettaf20261224"
branch_labels = None
depends_on = None

SCHEMA = "aviationmet"
_TWO_PERSON = "issued_by IS NULL OR issued_by <> checked_by"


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
    op.drop_constraint("warning_two_person_check", "warning", schema=SCHEMA)
    op.drop_constraint("taf_two_person_check", "taf", schema=SCHEMA)


def downgrade() -> None:
    op.create_check_constraint(
        "warning_two_person_check", "warning", _TWO_PERSON, schema=SCHEMA
    )
    op.create_check_constraint(
        "taf_two_person_check", "taf", _TWO_PERSON, schema=SCHEMA
    )
    op.drop_table("settings", schema=SCHEMA)
