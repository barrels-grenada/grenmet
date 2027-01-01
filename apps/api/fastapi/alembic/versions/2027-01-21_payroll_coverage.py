"""Record salary days and distinguish deduction categories.

Revision ID: payrollcoverage20270121
Revises: metcorrection20270116
"""

import sqlalchemy as sa

from alembic import op

revision = "payrollcoverage20270121"
down_revision = "metcorrection20270116"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "pay_line",
        sa.Column("salary_days", sa.ARRAY(sa.Date()), nullable=True),
        schema="hr",
    )
    op.add_column(
        "pay_deduction_line",
        sa.Column("display_code", sa.String(length=40), nullable=True),
        schema="hr",
    )


def downgrade() -> None:
    op.execute(
        """DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM hr.pay_deduction_line WHERE display_code IS NOT NULL)
            OR EXISTS (SELECT 1 FROM hr.pay_line WHERE salary_days IS NOT NULL) THEN
                RAISE EXCEPTION 'Payroll coverage data must be preserved before downgrading';
            END IF;
        END;
        $$"""
    )
    op.drop_column("pay_deduction_line", "display_code", schema="hr")
    op.drop_column("pay_line", "salary_days", schema="hr")
