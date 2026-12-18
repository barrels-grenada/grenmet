"""Events Scan jobs and single-use grants (#4002, ADR-0076 amendment 2).

Additive: two new tables in the ``events`` schema, no backfill. A grant keeps only
the SHA-256 of its token; the token is shown once at creation.

Revision ID: eventsscanjobs20261221
Revises: featureflagkeysplits20261220
"""

import sqlalchemy as sa

from alembic import op

revision = "eventsscanjobs20261221"
down_revision = "featureflagkeysplits20261220"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "scan_jobs",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "listing_id",
            sa.Uuid(),
            sa.ForeignKey("events.listings.id"),
            nullable=False,
        ),
        sa.Column("organisation_id", sa.Text(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("state", sa.Text(), server_default="open", nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint("state IN ('open', 'ended')", name="scan_jobs_state_check"),
        schema="events",
    )
    op.create_index(
        "ix_events_scan_jobs_listing_id", "scan_jobs", ["listing_id"], schema="events"
    )
    op.create_index(
        "ix_events_scan_jobs_organisation_id",
        "scan_jobs",
        ["organisation_id"],
        schema="events",
    )
    op.create_table(
        "scan_grants",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "job_id", sa.Uuid(), sa.ForeignKey("events.scan_jobs.id"), nullable=False
        ),
        sa.Column("token_hash", sa.Text(), nullable=False, unique=True),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
        sa.Column("redeemed_at", sa.DateTime(), nullable=True),
        sa.Column("redeemed_by", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        schema="events",
    )
    op.create_index(
        "ix_events_scan_grants_job_id", "scan_grants", ["job_id"], schema="events"
    )


def downgrade() -> None:
    op.drop_table("scan_grants", schema="events")
    op.drop_table("scan_jobs", schema="events")
