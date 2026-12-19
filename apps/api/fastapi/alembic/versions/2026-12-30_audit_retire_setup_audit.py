"""Audit: move baseline_audit into audit_entry and drop the table (#3916).

Setup changes have been written to ``audit_entry`` (entity ``setup``) since #3243
(released 14 Dec 2026) and the ``SetupAudit`` model has no writer or reader left.
This copies every remaining ``baseline_audit`` row into ``audit_entry`` in the shape
``audit.service.stage_setup_entry`` writes (entity ``setup``, entity id the subject
or ``global``, record type the action, one sensitive ``details`` change), keeping the
row id and time, then drops the table. The organisation is the subject's latest
employment (by start date); a row with no subject or no employment gets none, like
a cross-organisation change. The copy is idempotent (``ON CONFLICT DO NOTHING``).
The downgrade recreates the empty table: the history stays in ``audit_entry``.

The expand for this contract is code only: #3243 stopped every writer (released
14 Dec 2026) and #3916 removes the model. Neither shipped a migration, so the
filename-dated ``hr_setup_key_splits`` revision (2026-12-11) stands in for the 7-day
gate. The earliest day this may merge is 2026-12-23.

Revision ID: auditretiresetupaudit20261230
Revises: hrdropapprovalauthority20261230
"""

import sqlalchemy as sa

from alembic import op

revision = "auditretiresetupaudit20261230"
down_revision = "hrdropapprovalauthority20261230"
branch_labels = None
depends_on = None
CONTRACT = {"expand_revision": "hrsetupsplits20261211", "contract_after": "2026-12-23"}


def upgrade() -> None:
    op.execute(
        sa.text(
            """
            INSERT INTO audit_entry (
                id, entity_type, entity_id, record_type, record_id,
                organisation_id, action, actor_user_id, changes, created_at
            )
            SELECT
                legacy.id,
                'setup',
                COALESCE(CAST(legacy.subject_id AS text), 'global'),
                legacy.action,
                COALESCE(CAST(legacy.subject_id AS text), 'global'),
                (
                    SELECT employment.organisation_id
                    FROM hr.employment_record AS employment
                    WHERE employment.user_id = legacy.subject_id
                    ORDER BY employment.start_date DESC NULLS LAST,
                        employment.created_at DESC
                    LIMIT 1
                ),
                'update',
                legacy.actor_id,
                CAST(
                    json_build_array(
                        json_build_object(
                            'field', 'details',
                            'old', NULL,
                            'new', legacy.details,
                            'sensitive', true
                        )
                    ) AS json
                ),
                legacy.created_at
            FROM baseline_audit AS legacy
            ON CONFLICT (id) DO NOTHING
            """
        )
    )
    op.drop_table("baseline_audit")


def downgrade() -> None:
    op.create_table(
        "baseline_audit",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("actor_id", sa.Uuid(), nullable=False),
        sa.Column("subject_id", sa.Uuid(), nullable=True),
        sa.Column("action", sa.String(100), nullable=False),
        sa.Column("details", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["actor_id"], ["user.id"]),
        sa.ForeignKeyConstraint(["subject_id"], ["user.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
