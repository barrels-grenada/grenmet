"""CAP dissemination log and post-event review notes, with their keys (#4104).

Additive: two tables and two permission keys. Each key is copied to every role that
holds ``cap.alert.publish``, so the people who issue warnings can log and review
them on deploy and nobody else gains access. Re-running is harmless.

Revision ID: capdissemination20261224
Revises: eventsscanfollowups20261223
"""

import uuid

import sqlalchemy as sa

from alembic import op

revision = "capdissemination20261224"
down_revision = "eventsscanfollowups20261223"
branch_labels = None
depends_on = None

# (key, action, description)
NEW_KEYS = (
    (
        "cap.dissemination.record",
        "record",
        "Record a channel a CAP warning was disseminated on",
    ),
    (
        "cap.postevent.record",
        "record",
        "Add a post-event review note to a closed CAP warning",
    ),
)
SOURCE = "cap.alert.publish"


def upgrade() -> None:
    op.create_table(
        "dissemination_entry",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("alert_id", sa.Uuid(), nullable=False),
        sa.Column("channel", sa.String(length=40), nullable=False),
        sa.Column("disseminated_at", sa.DateTime(), nullable=False),
        sa.Column("recipient", sa.String(length=200), nullable=True),
        sa.Column("note", sa.String(length=2000), nullable=True),
        sa.Column("recorded_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["alert_id"], ["cap.alert.id"]),
        sa.ForeignKeyConstraint(["recorded_by_user_id"], ["user.id"]),
        sa.PrimaryKeyConstraint("id"),
        schema="cap",
    )
    op.create_index(
        "cap_dissemination_entry_alert_id_idx",
        "dissemination_entry",
        ["alert_id"],
        schema="cap",
    )
    op.create_table(
        "post_event_review",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("alert_id", sa.Uuid(), nullable=False),
        sa.Column("body", sa.String(length=4000), nullable=False),
        sa.Column("recorded_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["alert_id"], ["cap.alert.id"]),
        sa.ForeignKeyConstraint(["recorded_by_user_id"], ["user.id"]),
        sa.PrimaryKeyConstraint("id"),
        schema="cap",
    )
    op.create_index(
        "cap_post_event_review_alert_id_idx",
        "post_event_review",
        ["alert_id"],
        schema="cap",
    )
    for key, action, description in NEW_KEYS:
        op.execute(
            sa.text(
                """
                INSERT INTO permission (
                    id, key, action, entity, access, description, created_at, updated_at
                )
                VALUES (
                    CAST(:id AS uuid), :key, :action, :entity, 'any',
                    :description, NOW(), NOW()
                )
                ON CONFLICT (key) DO NOTHING
                """
            ).bindparams(
                id=str(uuid.uuid4()),
                key=key,
                action=action,
                entity=key.rsplit(".", 1)[0],
                description=description,
            )
        )
        op.execute(
            sa.text(
                """
                INSERT INTO role_permission (role_id, permission_id)
                SELECT DISTINCT role_permission.role_id, new_permission.id
                FROM role_permission
                JOIN permission AS held ON held.id = role_permission.permission_id
                CROSS JOIN permission AS new_permission
                WHERE held.key = :source AND new_permission.key = :key
                ON CONFLICT DO NOTHING
                """
            ).bindparams(source=SOURCE, key=key)
        )


def downgrade() -> None:
    for key, _action, _description in NEW_KEYS:
        op.execute(
            sa.text(
                """
                DELETE FROM role_permission
                WHERE permission_id IN (SELECT id FROM permission WHERE key = :key)
                """
            ).bindparams(key=key)
        )
        op.execute(
            sa.text("DELETE FROM permission WHERE key = :key").bindparams(key=key)
        )
    op.drop_index(
        "cap_post_event_review_alert_id_idx",
        table_name="post_event_review",
        schema="cap",
    )
    op.drop_table("post_event_review", schema="cap")
    op.drop_index(
        "cap_dissemination_entry_alert_id_idx",
        table_name="dissemination_entry",
        schema="cap",
    )
    op.drop_table("dissemination_entry", schema="cap")
