"""Tickets: what airport staff report, and the history of each (#5245).

Additive: a schema of its own with two tables.

Revision ID: stafftickets20270119
Revises: orgjoinrequest20270116
"""

import sqlalchemy as sa

from alembic import op

revision = "stafftickets20270119"
down_revision = "orgjoinrequest20270116"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE SCHEMA IF NOT EXISTS staff_tickets")
    op.create_table(
        "ticket",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("number", sa.Integer(), sa.Identity(always=False), nullable=False),
        sa.Column("organisation_id", sa.String(length=100), nullable=False),
        sa.Column(
            "kind",
            sa.Enum(
                "computers", "other", name="ticketkind", native_enum=False, length=20
            ),
            nullable=False,
        ),
        sa.Column(
            "state",
            sa.Enum(
                "received",
                "in_progress",
                "done",
                "withdrawn",
                name="ticketstate",
                native_enum=False,
                length=20,
            ),
            nullable=False,
        ),
        sa.Column("what", sa.Text(), nullable=False),
        sa.Column("place", sa.String(length=200), nullable=False),
        sa.Column("reporter_user_id", sa.Uuid(), nullable=False),
        sa.Column("assignee_user_id", sa.Uuid(), nullable=True),
        sa.Column("once_key", sa.Uuid(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("reported_at", sa.DateTime(), nullable=False),
        sa.Column("state_changed_at", sa.DateTime(), nullable=False),
        sa.Column("closed_at", sa.DateTime(), nullable=True),
        sa.CheckConstraint(
            "(state IN ('done', 'withdrawn')) = (closed_at IS NOT NULL)",
            name=op.f("ticket_closed_check"),
        ),
        sa.CheckConstraint(
            "state IN ('received', 'in_progress', 'done', 'withdrawn')",
            name=op.f("ticket_state_check"),
        ),
        sa.ForeignKeyConstraint(
            ["assignee_user_id"],
            ["user.id"],
            name=op.f("ticket_assignee_user_id_fkey"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            ["hr.organisation.id"],
            name=op.f("ticket_organisation_id_fkey"),
        ),
        sa.ForeignKeyConstraint(
            ["reporter_user_id"], ["user.id"], name=op.f("ticket_reporter_user_id_fkey")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("ticket_pkey")),
        sa.UniqueConstraint("number", name=op.f("ticket_number_key")),
        sa.UniqueConstraint(
            "reporter_user_id", "once_key", name="uq_staff_tickets_ticket_once"
        ),
        schema="staff_tickets",
    )
    op.create_index(
        "ix_staff_tickets_ticket_closed_at",
        "ticket",
        ["closed_at"],
        unique=False,
        schema="staff_tickets",
    )
    op.create_index(
        "ix_staff_tickets_ticket_reporter",
        "ticket",
        ["reporter_user_id", "reported_at"],
        unique=False,
        schema="staff_tickets",
    )
    op.create_index(
        "ix_staff_tickets_ticket_team",
        "ticket",
        ["organisation_id", "kind", "state", "reported_at"],
        unique=False,
        schema="staff_tickets",
    )
    op.create_index(
        op.f("staff_tickets_ticket_assignee_user_id_idx"),
        "ticket",
        ["assignee_user_id"],
        unique=False,
        schema="staff_tickets",
    )
    op.create_table(
        "ticket_event",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "position", sa.BigInteger(), sa.Identity(always=False), nullable=False
        ),
        sa.Column("ticket_id", sa.Uuid(), nullable=False),
        sa.Column(
            "action",
            sa.Enum(
                "reported",
                "assigned",
                "passed_on",
                "message",
                "finished",
                "reopened",
                "withdrawn",
                name="ticketaction",
                native_enum=False,
                length=20,
            ),
            nullable=False,
        ),
        sa.Column("author_user_id", sa.Uuid(), nullable=False),
        sa.Column("person_user_id", sa.Uuid(), nullable=True),
        sa.Column(
            "kind",
            sa.Enum(
                "computers", "other", name="ticketkind", native_enum=False, length=20
            ),
            nullable=True,
        ),
        sa.Column("text", sa.Text(), nullable=True),
        sa.Column("once_key", sa.Uuid(), nullable=True),
        sa.Column("at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["author_user_id"],
            ["user.id"],
            name=op.f("ticket_event_author_user_id_fkey"),
        ),
        sa.ForeignKeyConstraint(
            ["person_user_id"],
            ["user.id"],
            name=op.f("ticket_event_person_user_id_fkey"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["ticket_id"],
            ["staff_tickets.ticket.id"],
            name=op.f("ticket_event_ticket_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("ticket_event_pkey")),
        sa.UniqueConstraint(
            "ticket_id",
            "author_user_id",
            "once_key",
            name="uq_staff_tickets_event_once",
        ),
        schema="staff_tickets",
    )
    op.create_index(
        "ix_staff_tickets_event_ticket",
        "ticket_event",
        ["ticket_id", "position"],
        unique=False,
        schema="staff_tickets",
    )
    op.create_index(
        op.f("staff_tickets_ticket_event_author_user_id_idx"),
        "ticket_event",
        ["author_user_id"],
        unique=False,
        schema="staff_tickets",
    )
    op.create_index(
        op.f("staff_tickets_ticket_event_person_user_id_idx"),
        "ticket_event",
        ["person_user_id"],
        unique=False,
        schema="staff_tickets",
    )


def downgrade() -> None:
    op.drop_index(
        op.f("staff_tickets_ticket_event_person_user_id_idx"),
        table_name="ticket_event",
        schema="staff_tickets",
    )
    op.drop_index(
        op.f("staff_tickets_ticket_event_author_user_id_idx"),
        table_name="ticket_event",
        schema="staff_tickets",
    )
    op.drop_index(
        "ix_staff_tickets_event_ticket",
        table_name="ticket_event",
        schema="staff_tickets",
    )
    op.drop_table("ticket_event", schema="staff_tickets")
    op.drop_index(
        op.f("staff_tickets_ticket_assignee_user_id_idx"),
        table_name="ticket",
        schema="staff_tickets",
    )
    op.drop_index(
        "ix_staff_tickets_ticket_team", table_name="ticket", schema="staff_tickets"
    )
    op.drop_index(
        "ix_staff_tickets_ticket_reporter", table_name="ticket", schema="staff_tickets"
    )
    op.drop_index(
        "ix_staff_tickets_ticket_closed_at", table_name="ticket", schema="staff_tickets"
    )
    op.drop_table("ticket", schema="staff_tickets")
    op.execute("DROP SCHEMA IF EXISTS staff_tickets")
