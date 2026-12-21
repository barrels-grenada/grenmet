"""CAP audit events: index one alert's events by action.

Additive: an index on ``cap.audit_event (alert_id, action)``. ``_content_authors``
reads every ``update`` event of an alert on each approval and on the staff GET of an
alert, and ``_has_approval`` reads the ``approve`` events the same way. Without it
both scan the whole audit table. The index is built CONCURRENTLY because the audit
table grows on every edit, approval and delivery. Re-runnable: an invalid index left by
an interrupted build is rebuilt. Downgrade drops the index only.

Revision ID: capauditalertindex20270110
Revises: capselfapproval20270109
"""

from alembic import op
from src.migration_indexes import repair_invalid_index

revision = "capauditalertindex20270110"
down_revision = "capselfapproval20270109"
branch_labels = None
depends_on = None

_SCHEMA = "cap"
_TABLE = "audit_event"
_INDEX = "cap_audit_event_alert_id_action_idx"


def upgrade() -> None:
    with op.get_context().autocommit_block():
        repair_invalid_index(op.get_bind(), _TABLE, _INDEX, schema=_SCHEMA)
        op.create_index(
            _INDEX,
            _TABLE,
            ["alert_id", "action"],
            schema=_SCHEMA,
            postgresql_concurrently=True,
            if_not_exists=True,
        )


def downgrade() -> None:
    # Concurrently, so a rollback does not lock cap.audit_event.
    with op.get_context().autocommit_block():
        op.drop_index(
            _INDEX,
            table_name=_TABLE,
            schema=_SCHEMA,
            postgresql_concurrently=True,
            if_exists=True,
        )
