"""How much each paired device has stored on one UTC day (#1314).

One row per device, for its latest day only. The device id belongs to the application
database.
"""

from alembic import op

revision = "eregister_0016"
down_revision = "eregister_0015"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE station_upload_allowance (
          device_id text PRIMARY KEY,
          day date NOT NULL,
          stored_bytes bigint NOT NULL
        )
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE station_upload_allowance")
