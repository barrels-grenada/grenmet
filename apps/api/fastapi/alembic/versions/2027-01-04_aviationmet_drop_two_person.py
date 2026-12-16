"""Aviation met: drop the two_person checks, the contract step of #4115.

The settings migration (expand) made the second-person rule an organisation
setting the service enforces. This drops the ``two_person`` check on ``warning``
and ``taf`` so a record may be issued by the person who checked it when the
setting is off. Each row still names its drafter, checker and issuer. Nothing is
deleted. Do not merge before 2027-01-04.

Revision ID: aviationmetdroptwoperson20270101
Revises: aviationmetsettings20261225
"""

from alembic import op

revision = "aviationmetdroptwoperson20270101"
down_revision = "aviationmetsettings20261225"
branch_labels = None
depends_on = None
CONTRACT = {
    "expand_revision": "aviationmetsettings20261225",
    "contract_after": "2027-01-04",
}

SCHEMA = "aviationmet"
_TWO_PERSON = "issued_by IS NULL OR issued_by <> checked_by"


def upgrade() -> None:
    op.drop_constraint("warning_two_person_check", "warning", schema=SCHEMA)
    op.drop_constraint("taf_two_person_check", "taf", schema=SCHEMA)


def downgrade() -> None:
    # NOT VALID: rows self-checked and self-issued while the setting was off
    # would otherwise block the rollback; new rows are still checked.
    for table in ("warning", "taf"):
        op.execute(
            f"ALTER TABLE {SCHEMA}.{table} ADD CONSTRAINT {table}_two_person_check "
            f"CHECK ({_TWO_PERSON}) NOT VALID"
        )
