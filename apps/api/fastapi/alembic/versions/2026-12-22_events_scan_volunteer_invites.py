"""Events Scan volunteer invites (#4003, ADR-0076 amendment 2).

Additive: one new table in the ``events`` schema, no backfill. It keeps only hashes
of the link token and of the device id.

Revision ID: eventsscanvolunteer20261222
Revises: analyticsdailycount20261222
"""

import sqlalchemy as sa

from alembic import op

revision = "eventsscanvolunteer20261222"
down_revision = "analyticsdailycount20261222"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "scan_volunteer_invites",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "job_id", sa.Uuid(), sa.ForeignKey("events.scan_jobs.id"), nullable=False
        ),
        sa.Column("organisation_id", sa.Text(), nullable=False),
        sa.Column("token_hash", sa.Text(), nullable=False, unique=True),
        sa.Column("invite_expires_at", sa.DateTime(), nullable=False),
        sa.Column("access_expires_at", sa.DateTime(), nullable=False),
        sa.Column("device_hash", sa.Text(), nullable=True),
        sa.Column("bound_at", sa.DateTime(), nullable=True),
        sa.Column("revoked_at", sa.DateTime(), nullable=True),
        sa.Column("revoked_by", sa.Uuid(), nullable=True),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        schema="events",
    )
    op.create_index(
        "ix_events_scan_volunteer_invites_job_id",
        "scan_volunteer_invites",
        ["job_id"],
        schema="events",
    )
    op.create_index(
        "ix_events_scan_volunteer_invites_organisation_id",
        "scan_volunteer_invites",
        ["organisation_id"],
        schema="events",
    )


def downgrade() -> None:
    op.drop_table("scan_volunteer_invites", schema="events")
