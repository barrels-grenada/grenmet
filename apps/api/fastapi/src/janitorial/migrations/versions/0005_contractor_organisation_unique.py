"""One contractor per organisation (#2926 slice 1).

Additive. ``contractors.organisation_id`` (added in 0004) is empty for every
contractor until a route sets it, and a unique index ignores empty values, so
existing rows cannot violate it. The index makes the one-contractor-per-organisation
rule hold under concurrent links.
"""

from sqlalchemy import text

from alembic import op

revision = "janitorial_0005"
down_revision = "janitorial_0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # The column has never been set by any route before this release, but a
    # manual edit could have. Fail with a clear message instead of a bare
    # unique-violation, and before anything changes.
    duplicates = (
        op.get_bind()
        .execute(
            text(
                "SELECT organisation_id, count(*) FROM contractors "
                "WHERE organisation_id IS NOT NULL "
                "GROUP BY organisation_id HAVING count(*) > 1"
            )
        )
        .all()
    )
    if duplicates:
        listed = ", ".join(f"{org} ({count} contractors)" for org, count in duplicates)
        raise RuntimeError(
            "Cannot add the one-contractor-per-organisation index: these "
            f"organisation_id values are used by more than one contractor: {listed}. "
            "Clear organisation_id on all but one contractor for each, then rerun."
        )
    op.execute(
        "CREATE UNIQUE INDEX contractors_organisation_id_key "
        "ON contractors (organisation_id) WHERE organisation_id IS NOT NULL"
    )  # migration-safety: tiny table, the column has never been set


def downgrade() -> None:
    # Only the index goes; the links stay (they are data, the index is a rule).
    op.execute("DROP INDEX IF EXISTS contractors_organisation_id_key")
