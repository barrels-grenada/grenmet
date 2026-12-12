"""Problem reports and photo proof, phase 3 of the janitorial model (#2892).

Additive. ``contractors.organisation_id`` is nullable: it names the main-database
organisation that owns a contractor's uploads and is empty until the contractor's
organisation is known. A cleaner whose contractor has none cannot attach a photo.
A problem is raised by a cleaner (``reported_by_staff_id``) or through an area's
public QR label (no reporter; ``reporter_key`` is a keyed hash of the sender's
address, used only to cap reports per address, never the address itself, and cleared
once the report is older than the one-hour cap window). A photo row holds only the storage upload id and
the organisation that owns it; the bytes live in object storage.
"""

from alembic import op

revision = "janitorial_0004"
down_revision = "janitorial_0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE contractors ADD COLUMN organisation_id TEXT"
    )  # migration-safety: nullable column, no default, no rewrite
    op.execute(  # migration-safety: tables are created in this revision, no rows yet
        """
        CREATE TABLE problems (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          area_id INTEGER NOT NULL REFERENCES areas(id),
          category TEXT NOT NULL CHECK (category IN (
            'spill', 'broken_fixture', 'supplies_empty', 'odour', 'pests',
            'safety_hazard', 'other')),
          description TEXT NOT NULL
            CHECK (char_length(description) BETWEEN 1 AND 1000),
          status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
          source TEXT NOT NULL CHECK (source IN ('cleaner', 'public')),
          reporter_key TEXT,
          reported_by_staff_id UUID REFERENCES staff(id),
          shift_assignment_id UUID REFERENCES shift_assignments(id),
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          resolved_at TIMESTAMPTZ,
          resolved_by UUID,
          resolution_note TEXT CHECK (char_length(resolution_note) <= 500),
          CONSTRAINT problems_source_reporter CHECK (
            (source = 'cleaner') = (reported_by_staff_id IS NOT NULL)),
          CONSTRAINT problems_resolved_consistent CHECK (
            (status = 'resolved') = (resolved_at IS NOT NULL))
        );
        CREATE INDEX problems_status_created_idx ON problems (status, created_at DESC);
        CREATE INDEX problems_area_created_idx ON problems (area_id, created_at DESC);
        CREATE INDEX problems_reporter_key_idx
          ON problems (created_at) WHERE reporter_key IS NOT NULL;
        CREATE INDEX problems_reporter_idx ON problems (reported_by_staff_id, created_at DESC);

        CREATE TABLE proof_photos (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          visit_id UUID REFERENCES visits(id),
          problem_id UUID REFERENCES problems(id),
          file_id UUID NOT NULL UNIQUE,
          organisation_id TEXT NOT NULL,
          added_by_staff_id UUID NOT NULL REFERENCES staff(id),
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          CONSTRAINT proof_photos_one_parent CHECK (
            (visit_id IS NOT NULL) <> (problem_id IS NOT NULL))
        );
        CREATE INDEX proof_photos_visit_idx ON proof_photos (visit_id);
        CREATE INDEX proof_photos_problem_idx ON proof_photos (problem_id);
    """
    )


def downgrade() -> None:
    raise NotImplementedError("Problem reports and photo proof are retained data")
