"""Staff bus runs: driver, stop arrivals, driver marks and boarding check-ins.

Additive only. A run is one timetable trip on one service date; its row is
made when a driver is assigned or a rider checks in. ``check_ins`` holds
personal data (retention: docs/data-architecture.md).
"""

from alembic import op

revision = "transport_0004"
down_revision = "transport_0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE TYPE run_status AS ENUM ('scheduled', 'under_way', 'ended')")
    op.execute("CREATE TYPE run_step_kind AS ENUM ('start', 'stop', 'end')")
    op.execute(  # migration-safety: the tables are created here and hold no rows
        """
        CREATE TABLE runs (
          id SERIAL PRIMARY KEY,
          trip_id INTEGER NOT NULL REFERENCES timetable_trips(id),
          service_date DATE NOT NULL,
          status run_status NOT NULL DEFAULT 'scheduled',
          driver_user_id UUID,
          bus_label TEXT,
          assigned_by UUID,
          assigned_at TIMESTAMPTZ,
          started_at TIMESTAMPTZ,
          ended_at TIMESTAMPTZ,
          CONSTRAINT runs_trip_date_key UNIQUE (trip_id, service_date)
        );
        CREATE INDEX runs_service_date_idx ON runs (service_date);

        CREATE TABLE run_steps (
          id SERIAL PRIMARY KEY,
          run_id INTEGER NOT NULL REFERENCES runs(id),
          actor_user_id UUID NOT NULL,
          idempotency_key TEXT NOT NULL,
          step run_step_kind NOT NULL,
          stop_sequence INTEGER,
          device_time TIMESTAMPTZ NOT NULL,
          received_at TIMESTAMPTZ NOT NULL,
          applied BOOLEAN NOT NULL,
          CONSTRAINT run_steps_actor_key_key
            UNIQUE (actor_user_id, idempotency_key)
        );
        CREATE INDEX run_steps_run_idx ON run_steps (run_id);

        CREATE TABLE run_stop_arrivals (
          run_id INTEGER NOT NULL REFERENCES runs(id),
          stop_sequence INTEGER NOT NULL,
          stop_id INTEGER NOT NULL REFERENCES stops(id),
          reached_at TIMESTAMPTZ NOT NULL,
          PRIMARY KEY (run_id, stop_sequence)
        );

        CREATE TABLE check_ins (
          run_id INTEGER NOT NULL REFERENCES runs(id),
          rider_user_id UUID NOT NULL,
          stop_id INTEGER NOT NULL REFERENCES stops(id),
          checked_in_at TIMESTAMPTZ NOT NULL,
          PRIMARY KEY (run_id, rider_user_id)
        );
        CREATE INDEX check_ins_stop_idx ON check_ins (stop_id);
        CREATE INDEX run_stop_arrivals_stop_idx ON run_stop_arrivals (stop_id);
    """
    )


def downgrade() -> None:
    raise RuntimeError("Transport runs are retained data and cannot be downgraded")
