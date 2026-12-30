"""Corrections of archive records that wait for a second person.

Additive on the eRegister chain only. A row of ``old_hours`` with ``corrects_id`` is a
correction of that ``historical`` record: until another person approves it, the record
stays as it is and stays public. ``correction_reason`` says why, for the approver.
``corrected_body`` is what the record held when the correction was entered: an import may
change the record in place meanwhile, and the correction is then refused.

The code before this revision treats such a row as a new hour and refuses its approval,
because the register holds the hour. The downgrade takes the waiting corrections off.
"""

from alembic import op

revision = "eregister_0016"
down_revision = "eregister_0015"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE old_hours ADD COLUMN corrects_id uuid,"
        " ADD COLUMN correction_reason text,"
        " ADD COLUMN corrected_body jsonb"
    )


def downgrade() -> None:
    op.execute(
        "DELETE FROM old_hours WHERE corrects_id IS NOT NULL AND state = 'waiting'"
    )
    op.execute(
        "ALTER TABLE old_hours DROP COLUMN corrected_body,"
        " DROP COLUMN correction_reason, DROP COLUMN corrects_id"
    )
