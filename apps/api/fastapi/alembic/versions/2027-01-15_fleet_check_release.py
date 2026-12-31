"""Vehicle checks name the release they were made after (#2873)

Revision ID: fleetcheckrelease20270115
Revises: accountclosure20270119
Create Date: 2027-01-15

Additive. A vehicle that was released before gets the event of its last release; its
earlier checks name none, so the vehicle asks for a new check. A fault keeps who has its
work order; faults with an order from before learn it from the next news.

The event updates the release ID even when an older API writes it.
"""

import sqlalchemy as sa

from alembic import op

revision = "fleetcheckrelease20270115"
down_revision = "accountclosure20270119"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("vehicle", "vehicle_check"):
        op.add_column(
            table, sa.Column("release_id", sa.Uuid(), nullable=True), schema="fleet"
        )
    op.add_column(
        "defect",
        sa.Column("work_order_assigned_to", sa.Uuid(), nullable=True),
        schema="fleet",
    )
    op.execute(
        """
        UPDATE fleet.vehicle AS v SET release_id = last.id
        FROM (
            SELECT DISTINCT ON (vehicle_id) vehicle_id, id
            FROM fleet.vehicle_event WHERE action = 'released'
            ORDER BY vehicle_id, recorded_at DESC, id DESC
        ) AS last
        WHERE last.vehicle_id = v.id
        """
    )
    op.execute(
        """
        CREATE FUNCTION fleet.update_vehicle_release() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
        BEGIN
            UPDATE fleet.vehicle SET release_id = NEW.id
            WHERE organisation_id = NEW.organisation_id AND id = NEW.vehicle_id
              AND release_id IS DISTINCT FROM NEW.id;
            RETURN NEW;
        END;
        $$
        """
    )
    op.execute(
        """
        CREATE TRIGGER update_vehicle_release AFTER INSERT ON fleet.vehicle_event
        FOR EACH ROW WHEN (NEW.action = 'released')
        EXECUTE FUNCTION fleet.update_vehicle_release()
        """
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER update_vehicle_release ON fleet.vehicle_event")
    op.execute("DROP FUNCTION fleet.update_vehicle_release()")
    op.drop_column("defect", "work_order_assigned_to", schema="fleet")
    for table in ("vehicle_check", "vehicle"):
        op.drop_column(table, "release_id", schema="fleet")
