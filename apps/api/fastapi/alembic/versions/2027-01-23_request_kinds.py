"""request kinds

Revision ID: requestkinds20270123
Revises: signalcmsaccess20270122
Create Date: 2027-01-02 00:05:23.682281

"""

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision = "requestkinds20270123"
down_revision = "signalcmsaccess20270122"
branch_labels = None
depends_on = None


# Replacing the check only widens it. Every old value remains valid.
CONTRACT = {"expand_revision": "requests20270114", "contract_after": "2027-01-21"}
OLD = "'lost_property', 'assistance', 'feedback', 'filming', 'late_opening', 'cold_storage'"


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column(
        "request_event",
        sa.Column("assignee_user_id", sa.Uuid(), nullable=True),
        schema="requests",
    )
    op.drop_constraint(
        op.f("request_kind_check"), "request", schema="requests", type_="check"
    )
    op.create_check_constraint(
        op.f("request_kind_check"),
        "request",
        f"kind IN ({OLD}, 'noise', 'footage')",
        schema="requests",
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    # Keep the checks true until the narrower constraint is in place.
    bind = op.get_bind()
    bind.execute(sa.text("LOCK TABLE requests.settings IN SHARE ROW EXCLUSIVE MODE"))
    bind.execute(sa.text("LOCK TABLE requests.request IN ACCESS EXCLUSIVE MODE"))
    if bind.scalar(
        sa.text(
            "SELECT EXISTS (SELECT FROM requests.settings WHERE open_kinds ?| ARRAY['noise','footage'])"
        )
    ):
        raise RuntimeError("Close the new forms before downgrading")
    if bind.scalar(
        sa.text(
            "SELECT EXISTS (SELECT FROM requests.request WHERE kind IN ('noise', 'footage'))"
        )
    ):
        raise RuntimeError(
            "Cannot downgrade while noise or camera footage requests are stored"
        )
    op.drop_constraint(
        op.f("request_kind_check"), "request", schema="requests", type_="check"
    )
    op.create_check_constraint(
        op.f("request_kind_check"),
        "request",
        f"kind IN ({OLD})",
        schema="requests",
    )
    op.drop_column("request_event", "assignee_user_id", schema="requests")
