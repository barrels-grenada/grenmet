"""Ops picture: incident location and checklist progress (#4448, #4459).

Additive: four nullable columns on ``opspicture.item``.

Revision ID: opspictureincdetails20270107
Revises: memberreadgrants20270106
"""

import sqlalchemy as sa

from alembic import op

revision = "opspictureincdetails20270107"
down_revision = "memberreadgrants20270106"
branch_labels = None
depends_on = None

COLUMNS = (
    ("location", sa.String(200)),
    ("checks_done", sa.Integer()),
    ("checks_total", sa.Integer()),
    ("details_at", sa.DateTime()),
)


def upgrade() -> None:
    for name, kind in COLUMNS:
        op.add_column("item", sa.Column(name, kind, nullable=True), schema="opspicture")


def downgrade() -> None:
    for name, _ in reversed(COLUMNS):
        op.drop_column("item", name, schema="opspicture")
