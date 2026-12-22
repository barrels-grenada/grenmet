"""Index the unindexed foreign keys of the ``cap`` and ``aviationmet`` schemas (#2196).

Additive: ten plain b-tree indexes, nothing dropped or rewritten. Without them a
delete or key change on the referenced row (``public."user"``, ``cap.alert``,
``cap.snapshot``, ``cap.predefined_area``, ``aviationmet.taf``, ``aviationmet.warning``)
scans the whole child table, and so does any join or filter on the column.
The child tables are the warning, audit, dissemination and job-event tables, which grow
on every edit, approval and delivery, so none is left unindexed.

The two ``supersedes_id`` indexes are separate from ``taf_one_open_amendment`` and
``warning_one_open_amendment``: those are partial (open amendments only) and cannot
serve the foreign key's lookup. Each build is CONCURRENTLY and re-runnable: an invalid
index left by an interrupted build is rebuilt. Downgrade drops the indexes only; it
drops all ten in one transaction and holds an exclusive lock on each table until the
end, so do not run it during a live warning event.

Revision ID: fkindexescapaviationmet20270112
Revises: opsloghandover20270111
"""

from alembic import op
from src.migration_indexes import repair_invalid_index

revision = "fkindexescapaviationmet20270112"
down_revision = "opsloghandover20270111"
branch_labels = None
depends_on = None

# (schema, table, index name, column)
_INDEXES = [
    ("cap", "alert", "cap_alert_updated_by_user_id_idx", "updated_by_user_id"),
    ("cap", "alert", "cap_alert_reviewed_by_user_id_idx", "reviewed_by_user_id"),
    ("cap", "area", "cap_area_predefined_area_id_idx", "predefined_area_id"),
    ("cap", "audit_event", "cap_audit_event_actor_user_id_idx", "actor_user_id"),
    (
        "cap",
        "dissemination_entry",
        "cap_dissemination_entry_recorded_by_user_id_idx",
        "recorded_by_user_id",
    ),
    ("cap", "job_event", "cap_job_event_alert_id_idx", "alert_id"),
    ("cap", "job_event", "cap_job_event_snapshot_id_idx", "snapshot_id"),
    (
        "cap",
        "post_event_review",
        "cap_post_event_review_recorded_by_user_id_idx",
        "recorded_by_user_id",
    ),
    ("aviationmet", "taf", "taf_supersedes_id_idx", "supersedes_id"),
    ("aviationmet", "warning", "warning_supersedes_id_idx", "supersedes_id"),
]


def upgrade() -> None:
    with op.get_context().autocommit_block():
        for schema, table, name, column in _INDEXES:
            repair_invalid_index(op.get_bind(), table, name, schema=schema)
            op.create_index(
                name,
                table,
                [column],
                schema=schema,
                postgresql_concurrently=True,
                if_not_exists=True,
            )


def downgrade() -> None:
    # Transactional on purpose: migration tests run every later downgrade inside one
    # transaction they roll back, and CONCURRENTLY cannot run in one.
    for schema, table, name, _column in _INDEXES:
        op.drop_index(name, table_name=table, schema=schema, if_exists=True)
