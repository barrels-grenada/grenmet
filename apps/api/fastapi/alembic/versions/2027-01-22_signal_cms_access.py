"""Give Grenada Signal its own CMS grant on the account.

Revision ID: signalcmsaccess20270122
Revises: payrollcoverage20270121
"""

import sqlalchemy as sa

from alembic import op

revision = "signalcmsaccess20270122"
down_revision = "payrollcoverage20270121"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "user",
        sa.Column(
            "cms_signal_access", sa.String(16), server_default="none", nullable=False
        ),
    )
    op.create_check_constraint(
        op.f("user_ck_user_cms_signal_access_check"),
        "user",
        "cms_signal_access IN ('none', 'writer', 'publisher')",
    )


def downgrade() -> None:
    op.drop_constraint(
        op.f("user_ck_user_cms_signal_access_check"), "user", type_="check"
    )
    op.drop_column("user", "cms_signal_access")
