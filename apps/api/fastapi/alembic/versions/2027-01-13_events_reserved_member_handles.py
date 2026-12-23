"""Keep released Events member addresses out of circulation (#4739).

Revision ID: eventsreservedhandles20270113
Revises: hrprofilephotoremove20270112
"""

import sqlalchemy as sa

from alembic import op

revision = "eventsreservedhandles20270113"
down_revision = "hrprofilephotoremove20270112"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "member_profiles",
        sa.Column(
            "handle_changes",
            sa.ARRAY(sa.DateTime()),
            nullable=False,
            server_default="{}",
        ),
        schema="events",
    )
    op.create_table(
        "reserved_member_handles",
        sa.Column("digest", sa.LargeBinary(), primary_key=True),
        schema="events",
    )


def downgrade() -> None:
    op.drop_table("reserved_member_handles", schema="events")
    op.drop_column("member_profiles", "handle_changes", schema="events")
