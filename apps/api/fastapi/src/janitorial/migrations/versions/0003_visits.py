"""Cleaner area visits (QR check-in), phase 3 of the janitorial model.

Additive. A visit is one cleaner at one area: ``started_at`` is set by the
database when the QR code is scanned and ``completed_at`` when it is marked
done, so the server clock is the record. Staff and assignment ids are stored
with real foreign keys inside this database; nothing is deleted.
"""

from alembic import op

revision = "janitorial_0003"
down_revision = "janitorial_0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(  # migration-safety: the table is created in this revision, no rows yet
        """
        CREATE TABLE visits (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          area_id INTEGER NOT NULL REFERENCES areas(id),
          staff_id UUID NOT NULL REFERENCES staff(id),
          shift_assignment_id UUID NOT NULL REFERENCES shift_assignments(id),
          started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          completed_at TIMESTAMPTZ,
          CONSTRAINT visits_completed_after_start
            CHECK (completed_at IS NULL OR completed_at >= started_at)
        );
        CREATE INDEX visits_staff_started_idx ON visits (staff_id, started_at DESC);
        CREATE UNIQUE INDEX visits_one_open_per_area_idx
          ON visits (staff_id, area_id) WHERE completed_at IS NULL;
    """
    )


def downgrade() -> None:
    raise NotImplementedError("Visit records are retained data")
