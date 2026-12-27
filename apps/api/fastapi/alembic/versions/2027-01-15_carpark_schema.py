"""Barrels Parking: car parks and how full each one was.

Additive: a new schema with two new tables.

Revision ID: carparkschema20270115
Revises: opslogfollow20270113
"""

import sqlalchemy as sa

from alembic import op

revision = "carparkschema20270115"
down_revision = "opslogfollow20270113"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE SCHEMA IF NOT EXISTS carpark")
    op.create_table(
        "car_park",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("place", sa.String(200), nullable=False),
        sa.Column("space_count", sa.Integer(), nullable=True),
        sa.Column("in_use", sa.Boolean(), nullable=False),
        sa.Column("is_public", sa.Boolean(), nullable=False),
        sa.Column("outdated_up_to_id", sa.BigInteger(), nullable=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("organisation_id", "id", name="car_park_org_id"),
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["org.organisation.id"], ondelete="CASCADE"
        ),
        sa.CheckConstraint("space_count > 0", name="space_count"),
        schema="carpark",
    )
    op.create_index(
        "car_park_org_name",
        "car_park",
        ["organisation_id", sa.text("lower(name)")],
        unique=True,
        schema="carpark",
    )
    op.create_table(
        "fullness_record",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("car_park_id", sa.Uuid(), nullable=False),
        sa.Column("level", sa.String(12), nullable=False),
        sa.Column("recorded_at", sa.DateTime(), nullable=False),
        sa.Column("recorded_by_user_id", sa.Uuid(), nullable=True),
        sa.ForeignKeyConstraint(
            ["organisation_id", "car_park_id"],
            ["carpark.car_park.organisation_id", "carpark.car_park.id"],
            name="fullness_record_car_park_fk",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["recorded_by_user_id"], ["user.id"], ondelete="SET NULL"
        ),
        sa.CheckConstraint(
            "level IN ('spaces','nearly_full','full','closed')", name="level"
        ),
        schema="carpark",
    )
    op.create_index(
        "fullness_record_latest",
        "fullness_record",
        ["organisation_id", "car_park_id", "id"],
        schema="carpark",
    )
    op.create_index(
        op.f("carpark_fullness_record_recorded_by_user_id_idx"),
        "fullness_record",
        ["recorded_by_user_id"],
        schema="carpark",
    )


def downgrade() -> None:
    op.drop_table("fullness_record", schema="carpark")
    op.drop_table("car_park", schema="carpark")
    op.execute("DROP SCHEMA carpark")
