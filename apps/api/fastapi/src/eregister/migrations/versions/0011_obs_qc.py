"""Automatic checks on station values (#1310): limits table and stored flags.

Additive on the eRegister chain only. ``observations.qc_limits`` holds the per
element thresholds (a row for one station overrides the row with a NULL station,
the default for every station); a NULL parameter switches that one check off, and
no row means no check at all. Nothing is seeded: the checks stay off until the Met
office sets thresholds. ``observations.observations.qc_flags`` stores the codes of
the checks a value failed; flags only warn and never block storage or sending.
"""

from alembic import op

revision = "eregister_0011"
down_revision = "eregister_0010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE observations.qc_limits (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          station_id text REFERENCES observations.stations (station_id),
          element text NOT NULL CHECK (element <> ''),
          range_min double precision,
          range_max double precision,
          max_step double precision CHECK (max_step IS NULL OR max_step >= 0),
          step_window_minutes integer CHECK (step_window_minutes IS NULL OR step_window_minutes > 0),
          stuck_count integer CHECK (stuck_count IS NULL OR stuck_count >= 2),
          spike_window integer CHECK (spike_window IS NULL OR spike_window >= 3),
          spike_sigma double precision CHECK (spike_sigma IS NULL OR spike_sigma > 0),
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now(),
          CONSTRAINT qc_limits_range_order CHECK (
            range_min IS NULL OR range_max IS NULL OR range_min <= range_max),
          CONSTRAINT qc_limits_step_pair CHECK (
            (max_step IS NULL) = (step_window_minutes IS NULL)),
          CONSTRAINT qc_limits_spike_pair CHECK (
            (spike_window IS NULL) = (spike_sigma IS NULL))
        )
    """)
    op.execute(  # migration-safety: qc_limits is created empty in this migration
        "CREATE UNIQUE INDEX qc_limits_station_element_idx ON observations.qc_limits"
        " (coalesce(station_id, ''), element)"
    )
    op.execute(
        "ALTER TABLE observations.observations"
        " ADD COLUMN qc_flags text[] NOT NULL DEFAULT '{}'"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE observations.observations DROP COLUMN qc_flags")
    op.execute("DROP TABLE observations.qc_limits")
