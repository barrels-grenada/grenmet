"""Old hours that wait for a second person.

Additive on the eRegister chain only. ``old_hours`` holds an hour of the paper archive
that somebody typed or loaded from a sheet, until another person approves it. Only then
does it become a ``historical`` row of ``register_observations``, so an unchecked value
is never public, never in the daily queue and never sent. One hour waits once, and the
person who entered it can never be the one who approved it. ``issues`` keeps the warnings
of the uploaded sheet, which cannot be worked out again from the values alone.

The downgrade drops the table; approved hours stay in the register.
"""

from alembic import op

revision = "eregister_0015"
down_revision = "eregister_0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE old_hours (
          id uuid PRIMARY KEY,
          station_id text NOT NULL,
          observed_at timestamptz NOT NULL,
          body jsonb NOT NULL,
          issues jsonb NOT NULL DEFAULT '[]',
          origin text NOT NULL,
          batch_id uuid NOT NULL,
          file_name text,
          sheet_row integer,
          state text NOT NULL DEFAULT 'waiting',
          entered_by text NOT NULL,
          entered_at timestamptz NOT NULL DEFAULT now(),
          decided_by text,
          decided_at timestamptz,
          reason text,
          observation_id uuid,
          CONSTRAINT old_hours_origin CHECK (origin IN ('typed', 'sheet')),
          CONSTRAINT old_hours_state CHECK (state IN ('waiting', 'approved', 'refused')),
          CONSTRAINT old_hours_decided CHECK (
            (state = 'waiting') = (decided_by IS NULL)
          ),
          CONSTRAINT old_hours_second_person CHECK (
            state <> 'approved' OR decided_by <> entered_by
          )
        )
        """
    )
    op.execute(  # migration-safety: the table is created in this revision, no rows yet
        "CREATE UNIQUE INDEX old_hours_waiting_key"
        " ON old_hours (station_id, observed_at) WHERE state = 'waiting'"
    )


def downgrade() -> None:
    op.execute("DROP TABLE old_hours")
