"""A cleaner's visit start and problem report carry the phone outbox's idempotency key (#2893).

Additive: a nullable column and a partial unique index on each of ``visits`` and
``problems``, so a retry after a lost reply answers with the original record
instead of filing a second one.
"""

from alembic import op

revision = "janitorial_0008"
down_revision = "janitorial_0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(  # migration-safety: nullable column, no default, index on a small table
        """
        ALTER TABLE visits ADD COLUMN idempotency_key TEXT;
        CREATE UNIQUE INDEX visits_staff_key_idx
          ON visits (staff_id, idempotency_key)
          WHERE idempotency_key IS NOT NULL;
        ALTER TABLE problems ADD COLUMN idempotency_key TEXT;
        CREATE UNIQUE INDEX problems_staff_key_idx
          ON problems (reported_by_staff_id, idempotency_key)
          WHERE idempotency_key IS NOT NULL;
    """
    )


def downgrade() -> None:
    op.execute(
        """
        DROP INDEX IF EXISTS visits_staff_key_idx;
        ALTER TABLE visits DROP COLUMN IF EXISTS idempotency_key;
        DROP INDEX IF EXISTS problems_staff_key_idx;
        ALTER TABLE problems DROP COLUMN IF EXISTS idempotency_key;
    """
    )
