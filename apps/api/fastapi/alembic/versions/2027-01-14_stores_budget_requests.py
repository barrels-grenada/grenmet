"""Stores: budget item requests, their decisions and the organisation's deputy.

A department asks to spend from its budget; three people say yes in order, then the
accounts office takes over. Two new tables in the ``stores`` schema, nothing else
changes. Every foreign key has an index, every state has a check.

Revision ID: storesbudgetrequests20270114
Revises: passes20270114
"""

import sqlalchemy as sa

from alembic import op

revision = "storesbudgetrequests20270114"
down_revision = "passes20270114"
branch_labels = None
depends_on = None

SCHEMA = "stores"
MAX_AMOUNT_MINOR = 100_000_000_000


def upgrade() -> None:
    op.create_table(
        "budget_request",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("number", sa.Integer(), sa.Identity(), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("department_id", sa.String(100), nullable=False),
        sa.Column(
            "requester_user_id",
            sa.Uuid(),
            sa.ForeignKey("user.id", name="budget_request_requester_user_id_fkey"),
            nullable=False,
        ),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("round", sa.Integer(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("budget_year", sa.Integer(), nullable=False),
        sa.Column("item", sa.String(200), nullable=False),
        sa.Column("details", sa.String(1000), nullable=True),
        sa.Column("budget_line", sa.String(100), nullable=True),
        sa.Column("basis", sa.String(20), nullable=False),
        sa.Column("replaces_item", sa.String(200), nullable=True),
        sa.Column("substitute_reason", sa.String(500), nullable=True),
        sa.Column("currency", sa.String(3), nullable=False),
        sa.Column("budgeted_amount_minor", sa.BigInteger(), nullable=False),
        sa.Column("requested_amount_minor", sa.BigInteger(), nullable=False),
        sa.Column("general_by_deputy", sa.Boolean(), nullable=False),
        sa.Column(
            "deputy_user_id",
            sa.Uuid(),
            sa.ForeignKey("user.id", name="budget_request_deputy_user_id_fkey"),
            nullable=True,
        ),
        sa.Column("submitted_at", sa.DateTime(), nullable=True),
        sa.Column("received_at", sa.DateTime(), nullable=True),
        sa.Column(
            "received_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("user.id", name="budget_request_received_by_user_id_fkey"),
            nullable=True,
        ),
        sa.Column("receipt_note", sa.String(100), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["department_id", "organisation_id"],
            ["hr.department.id", "hr.department.organisation_id"],
            name="fk_stores_budget_request_department_org",
        ),
        sa.UniqueConstraint("number", name="budget_request_number_key"),
        sa.CheckConstraint(
            "status IN ('draft', 'waiting_manager', 'waiting_director', "
            "'waiting_general', 'approved', 'received', 'rejected', 'cancelled')",
            name=op.f("budget_request_status_check"),
        ),
        sa.CheckConstraint(
            "basis IN ('budgeted', 'substitute')",
            name=op.f("budget_request_basis_check"),
        ),
        sa.CheckConstraint(
            "budgeted_amount_minor >= 0 AND "
            f"budgeted_amount_minor <= {MAX_AMOUNT_MINOR} AND "
            "requested_amount_minor > 0 AND "
            f"requested_amount_minor <= {MAX_AMOUNT_MINOR}",
            name=op.f("budget_request_amounts_check"),
        ),
        sa.CheckConstraint(
            "currency IN ('XCD', 'USD', 'EUR', 'GBP')",
            name=op.f("budget_request_currency_check"),
        ),
        sa.CheckConstraint(
            "budget_year BETWEEN 2000 AND 2200",
            name=op.f("budget_request_budget_year_check"),
        ),
        sa.CheckConstraint("round >= 1", name=op.f("budget_request_round_check")),
        sa.CheckConstraint(
            "basis = 'budgeted' OR "
            "(replaces_item IS NOT NULL AND substitute_reason IS NOT NULL)",
            name=op.f("budget_request_substitute_check"),
        ),
        sa.CheckConstraint(
            "(received_at IS NULL) = (received_by_user_id IS NULL)",
            name=op.f("budget_request_receipt_check"),
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_stores_budget_request_org_status",
        "budget_request",
        ["organisation_id", "status"],
        schema=SCHEMA,
    )
    op.create_index(
        "ix_stores_budget_request_department_org_status",
        "budget_request",
        ["department_id", "organisation_id", "status"],
        schema=SCHEMA,
    )
    op.create_index(
        "ix_stores_budget_request_requester",
        "budget_request",
        ["requester_user_id"],
        schema=SCHEMA,
    )
    op.create_index(
        "ix_stores_budget_request_received_by",
        "budget_request",
        ["received_by_user_id"],
        schema=SCHEMA,
    )
    op.create_index(
        "ix_stores_budget_request_deputy",
        "budget_request",
        ["deputy_user_id"],
        schema=SCHEMA,
    )

    op.create_table(
        "budget_request_decision",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "request_id",
            sa.Uuid(),
            sa.ForeignKey(
                "stores.budget_request.id",
                name="budget_request_decision_request_id_fkey",
            ),
            nullable=False,
        ),
        sa.Column("round", sa.Integer(), nullable=False),
        sa.Column("step", sa.String(20), nullable=False),
        sa.Column("decision", sa.String(20), nullable=False),
        sa.Column(
            "decided_by_user_id",
            sa.Uuid(),
            sa.ForeignKey(
                "user.id", name="budget_request_decision_decided_by_user_id_fkey"
            ),
            nullable=True,
        ),
        sa.Column("note", sa.String(500), nullable=True),
        sa.Column("requested_amount_minor", sa.BigInteger(), nullable=False),
        sa.Column("currency", sa.String(3), nullable=False),
        sa.Column("by_deputy", sa.Boolean(), nullable=False),
        sa.Column("decided_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint(
            "request_id",
            "round",
            "step",
            name="uq_stores_budget_request_decision_step",
        ),
        sa.UniqueConstraint(
            "request_id",
            "round",
            "decided_by_user_id",
            name="uq_stores_budget_request_decision_person",
        ),
        sa.CheckConstraint(
            "step IN ('manager', 'director', 'general')",
            name=op.f("budget_request_decision_step_check"),
        ),
        sa.CheckConstraint(
            "decision IN ('approved', 'rejected', 'returned', 'not_needed')",
            name=op.f("budget_request_decision_decision_check"),
        ),
        sa.CheckConstraint(
            "round >= 1", name=op.f("budget_request_decision_round_check")
        ),
        sa.CheckConstraint(
            "requested_amount_minor > 0 AND "
            f"requested_amount_minor <= {MAX_AMOUNT_MINOR}",
            name=op.f("budget_request_decision_amount_check"),
        ),
        sa.CheckConstraint(
            "currency IN ('XCD', 'USD', 'EUR', 'GBP')",
            name=op.f("budget_request_decision_currency_check"),
        ),
        sa.CheckConstraint(
            "decision IN ('approved', 'not_needed') OR note IS NOT NULL",
            name=op.f("budget_request_decision_note_check"),
        ),
        sa.CheckConstraint(
            "(decision = 'not_needed') = (decided_by_user_id IS NULL)",
            name=op.f("budget_request_decision_person_check"),
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_stores_budget_request_decision_decided_by",
        "budget_request_decision",
        ["decided_by_user_id"],
        schema=SCHEMA,
    )

    op.create_table(
        "budget_deputy",
        sa.Column(
            "organisation_id",
            sa.String(100),
            sa.ForeignKey(
                "hr.organisation.id", name="budget_deputy_organisation_id_fkey"
            ),
            primary_key=True,
        ),
        sa.Column(
            "user_id",
            sa.Uuid(),
            sa.ForeignKey("user.id", name="budget_deputy_user_id_fkey"),
            nullable=False,
        ),
        sa.Column(
            "named_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("user.id", name="budget_deputy_named_by_user_id_fkey"),
            nullable=False,
        ),
        sa.Column("named_at", sa.DateTime(), nullable=False),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_stores_budget_deputy_user", "budget_deputy", ["user_id"], schema=SCHEMA
    )
    op.create_index(
        "ix_stores_budget_deputy_named_by",
        "budget_deputy",
        ["named_by_user_id"],
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_table("budget_deputy", schema=SCHEMA)
    op.drop_table("budget_request_decision", schema=SCHEMA)
    op.drop_table("budget_request", schema=SCHEMA)
