"""Append-only raw readings from paired stations (#1314).

The binding is assigned at pairing and is unique within its organisation only.
Organisation and device ids belong to the application database. None of the three needs
a row in the manual register.
"""

import sqlalchemy as sa

from alembic import op

revision = "eregister_0017"
down_revision = "eregister_0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE station_readings (
          organisation_id text NOT NULL,
          binding_id text NOT NULL,
          observed_at timestamptz NOT NULL,
          tag text NOT NULL,
          value text NOT NULL,
          status text[] NOT NULL,
          raw text NOT NULL,
          device_id text NOT NULL,
          received_at timestamptz NOT NULL,
          CONSTRAINT station_readings_pk
            PRIMARY KEY (organisation_id, binding_id, observed_at, tag)
        )
        """
    )


def downgrade() -> None:
    op.execute("LOCK TABLE station_readings IN ACCESS EXCLUSIVE MODE")
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM station_readings)")):
        # A station forgets what it has a receipt for.
        raise RuntimeError("Stored station readings would be lost: copy them first")
    op.execute("DROP TABLE station_readings")
