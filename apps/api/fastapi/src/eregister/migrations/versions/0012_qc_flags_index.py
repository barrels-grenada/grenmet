"""Partial index for the flagged-values listing (#1310 follow-up from #4187).

``GET /eregister/org/qc-flags`` lists the newest values with at least one flag. Almost
every row has none, so the index covers only flagged rows, in the order the query
sorts by, and the listing no longer scans the table as ingest grows. Additive.
"""

from alembic import op

revision = "eregister_0012"
down_revision = "eregister_0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(  # migration-safety: only accepted SYNOP values since #4268 are stored, so the table is small
        "CREATE INDEX observations_flagged_idx ON observations.observations"
        " (valid_time_utc DESC) WHERE cardinality(qc_flags) > 0"
    )


def downgrade() -> None:
    op.execute("DROP INDEX observations.observations_flagged_idx")
