"""Record self-approved CAP warnings and who reviewed them afterwards.

ADR-0023 amendment (2026-12-20): the author may approve their own warning when the
CAP approval policy allows it, publishing is not delayed, and a colleague marks the
warning reviewed later. Adds ``cap.alert.self_approved`` (default false) and the
nullable ``reviewed_by_user_id`` and ``reviewed_at``. Additive: the previous release
ignores the columns.

The ``cap`` approval policy is also set to allow self-approval for GMS (owner decision
2026-12-20). That is what the desk already did (the flag was stored and never read), so
nobody gains or loses the ability; a missing row is created. Because this skips the
``hr.approval_policy.weaken`` control, an ``audit_entry`` row (action
``MIGRATION_POLICY``) records the previous value and the decision, and ``downgrade``
restores it. The policy page changes it afterwards.

Revision ID: capselfapproval20270109
Revises: datareqname20270106
"""

import json

import sqlalchemy as sa

from alembic import op

revision = "capselfapproval20270109"
down_revision = "datareqname20270106"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "alert",
        sa.Column(
            "self_approved",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
        schema="cap",
    )
    op.add_column(
        "alert",
        sa.Column("reviewed_by_user_id", sa.Uuid(), nullable=True),
        schema="cap",
    )
    op.add_column(
        "alert",
        sa.Column("reviewed_at", sa.DateTime(), nullable=True),
        schema="cap",
    )
    op.create_foreign_key(
        # migration-safety: brand-new column, NULL on every row, so validating scans nothing; cap.alert is small.
        "fk_cap_alert_reviewed_by_user_id",
        "alert",
        "user",
        ["reviewed_by_user_id"],
        ["id"],
        source_schema="cap",
    )
    # The owner decided on 2026-12-20 that GMS runs with self-approval on, with a
    # later review (ADR-0023 amendment). Setting it here skips the usual
    # ``hr.approval_policy.weaken`` control, so the change is written to the audit
    # log with the previous value, which ``downgrade`` restores.
    bind = op.get_bind()
    previous = bind.execute(
        sa.text("SELECT allow_self_approval FROM approval_policy WHERE key = 'cap'")
    ).scalar_one_or_none()
    if previous is True:
        return
    op.execute(
        sa.text(
            """
            INSERT INTO approval_policy (key, allow_self_approval, require_distinct_approvers)
            VALUES ('cap', true, true)
            ON CONFLICT (key) DO UPDATE SET allow_self_approval = true
            """
        )
    )
    op.execute(
        sa.text(
            """
            INSERT INTO audit_entry (
                id, entity_type, entity_id, record_type, record_id,
                organisation_id, action, changes, created_at
            )
            VALUES (
                gen_random_uuid(), 'setup', 'global', 'approval.policy', 'cap',
                NULL, 'MIGRATION_POLICY',
                CAST(:changes AS json),
                NOW()
            )
            """
        ).bindparams(
            changes=json.dumps(
                [
                    {
                        "field": "details",
                        "old": None,
                        "new": {
                            "key": "cap",
                            "previous": "missing" if previous is None else "false",
                            "before": {"allow_self_approval": previous},
                            "after": {"allow_self_approval": True},
                            "reason": (
                                "Owner decision 2026-12-20, ADR-0023 amendment: "
                                "self-approval with a later review is on for GMS"
                            ),
                        },
                        "sensitive": True,
                    }
                ]
            )
        )
    )


def downgrade() -> None:
    # Put the policy back as this migration found it. The value is in its audit row
    # (``previous``: "false", or "missing" when the row did not exist); no audit row
    # means the policy was already on and nothing is touched.
    bind = op.get_bind()
    previous = bind.execute(
        sa.text(
            """
            SELECT changes -> 0 -> 'new' ->> 'previous'
            FROM audit_entry
            WHERE record_type = 'approval.policy' AND record_id = 'cap'
              AND action = 'MIGRATION_POLICY'
            ORDER BY created_at DESC
            LIMIT 1
            """
        )
    ).scalar_one_or_none()
    if previous == "false":
        op.execute(
            sa.text(
                "UPDATE approval_policy SET allow_self_approval = false "
                "WHERE key = 'cap'"
            )
        )
    elif previous == "missing":
        op.execute(sa.text("DELETE FROM approval_policy WHERE key = 'cap'"))
    op.drop_constraint(
        "fk_cap_alert_reviewed_by_user_id", "alert", schema="cap", type_="foreignkey"
    )
    op.drop_column("alert", "reviewed_at", schema="cap")
    op.drop_column("alert", "reviewed_by_user_id", schema="cap")
    op.drop_column("alert", "self_approved", schema="cap")
