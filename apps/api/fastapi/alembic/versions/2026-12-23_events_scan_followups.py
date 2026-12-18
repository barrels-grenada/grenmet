"""Events Scan follow-ups: job end time and the scan time on an admission (#4004).

Additive: three nullable columns, no backfill. ``scan_jobs.ended_at`` lets a late
sync accept scans the device made before the job ended; ``admissions.scan_job_id``
and ``scanned_at`` let an organiser audit which job and device clock admitted a ticket.

Revision ID: eventsscanfollowups20261223
Revises: eventsscanvolunteer20261222
"""

import sqlalchemy as sa

from alembic import op

revision = "eventsscanfollowups20261223"
down_revision = "eventsscanvolunteer20261222"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "scan_jobs",
        sa.Column("ended_at", sa.DateTime(), nullable=True),
        schema="events",
    )
    op.add_column(
        "admissions",
        sa.Column("scan_job_id", sa.Uuid(), nullable=True),
        schema="events",
    )
    op.add_column(
        "admissions",
        sa.Column("scanned_at", sa.DateTime(), nullable=True),
        schema="events",
    )


def downgrade() -> None:
    op.drop_column("admissions", "scanned_at", schema="events")
    op.drop_column("admissions", "scan_job_id", schema="events")
    op.drop_column("scan_jobs", "ended_at", schema="events")
