"""Keys name the step that last moved them (#2873)

Revision ID: fleetkeycustody20270115
Revises: fleetcheckrelease20270115
Create Date: 2027-01-15

Additive. Existing keys get the last event that moved them.

The event updates custody even when an older API writes it.
"""

import sqlalchemy as sa

from alembic import op

revision = "fleetkeycustody20270115"
down_revision = "fleetcheckrelease20270115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "key", sa.Column("custody_id", sa.Uuid(), nullable=True), schema="fleet"
    )
    op.execute(
        """
        UPDATE fleet.key AS k SET custody_id = last.id
        FROM (
            SELECT DISTINCT ON (key_id) key_id, id
            FROM fleet.key_event
            WHERE action IN
                ('signed_out', 'handed_over', 'taken_back', 'reported_lost', 'found')
            ORDER BY key_id, recorded_at DESC, id DESC
        ) AS last
        WHERE last.key_id = k.id
        """
    )
    op.execute(
        """
        CREATE FUNCTION fleet.update_key_custody() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
        BEGIN
            UPDATE fleet.key SET custody_id = NEW.id
            WHERE organisation_id = NEW.organisation_id AND id = NEW.key_id
              AND custody_id IS DISTINCT FROM NEW.id;
            RETURN NEW;
        END;
        $$
        """
    )
    op.execute(
        """
        CREATE TRIGGER update_key_custody AFTER INSERT ON fleet.key_event
        FOR EACH ROW
        WHEN (NEW.action IN ('signed_out', 'handed_over', 'taken_back', 'reported_lost', 'found'))
        EXECUTE FUNCTION fleet.update_key_custody()
        """
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER update_key_custody ON fleet.key_event")
    op.execute("DROP FUNCTION fleet.update_key_custody()")
    op.drop_column("key", "custody_id", schema="fleet")
