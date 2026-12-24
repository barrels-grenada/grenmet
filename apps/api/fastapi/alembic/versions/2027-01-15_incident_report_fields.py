"""Incidents: the report's classification, treatment of a person and two comments (#1878).

Additive: nullable columns on ``incident`` (kind, severity, immediate causes,
recurrence) and on ``party`` (treatment, treated by), and ``note.kind`` with a
server default of ``note``, so the previous release keeps running on the schema:
it writes no kind and does not read the new columns. Nothing existing changes.
Hand-written so every constraint name is explicit.

Revision ID: incidentreport20270115
Revises: hazardregister20270114
"""

import sqlalchemy as sa

from alembic import op

revision = "incidentreport20270115"
down_revision = "hazardregister20270114"
branch_labels = None
depends_on = None

SCHEMA = "incidents"


def upgrade() -> None:
    op.add_column(
        "incident", sa.Column("kind", sa.String(10), nullable=True), schema=SCHEMA
    )
    op.add_column(
        "incident", sa.Column("severity", sa.String(10), nullable=True), schema=SCHEMA
    )
    op.add_column(
        "incident",
        sa.Column("immediate_causes", sa.Text(), nullable=True),
        schema=SCHEMA,
    )
    op.add_column(
        "incident", sa.Column("recurrence", sa.String(10), nullable=True), schema=SCHEMA
    )
    op.create_check_constraint(
        op.f("incident_kind_check"),
        "incident",
        "kind IS NULL OR kind IN ('near_miss', 'incident', 'accident')",
        schema=SCHEMA,
    )
    op.create_check_constraint(
        op.f("incident_severity_check"),
        "incident",
        "severity IS NULL OR severity IN "
        "('no_harm', 'minor', 'moderate', 'severe', 'fatal')",
        schema=SCHEMA,
    )
    op.create_check_constraint(
        op.f("incident_recurrence_check"),
        "incident",
        "recurrence IS NULL OR recurrence IN ('unlikely', 'possible', 'likely')",
        schema=SCHEMA,
    )
    op.create_check_constraint(
        op.f("incident_immediate_causes_check"),
        "incident",
        "immediate_causes IS NULL OR char_length(immediate_causes) <= 5000",
        schema=SCHEMA,
    )

    op.add_column(
        "party", sa.Column("treatment", sa.String(1000), nullable=True), schema=SCHEMA
    )
    op.add_column(
        "party", sa.Column("treated_by", sa.String(120), nullable=True), schema=SCHEMA
    )
    op.create_check_constraint(
        op.f("party_treatment_check"),
        "party",
        "treatment IS NULL OR char_length(treatment) <= 1000",
        schema=SCHEMA,
    )
    op.create_check_constraint(
        op.f("party_treated_by_check"),
        "party",
        "treated_by IS NULL OR char_length(treated_by) <= 120",
        schema=SCHEMA,
    )

    op.add_column(
        "note",
        sa.Column("kind", sa.String(10), nullable=False, server_default="note"),
        schema=SCHEMA,
    )
    op.create_check_constraint(
        op.f("note_kind_check"),
        "note",
        "kind IN ('note', 'department', 'safety')",
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_constraint(op.f("note_kind_check"), "note", schema=SCHEMA)
    op.drop_column("note", "kind", schema=SCHEMA)
    op.drop_constraint(op.f("party_treated_by_check"), "party", schema=SCHEMA)
    op.drop_constraint(op.f("party_treatment_check"), "party", schema=SCHEMA)
    op.drop_column("party", "treated_by", schema=SCHEMA)
    op.drop_column("party", "treatment", schema=SCHEMA)
    for name in ("immediate_causes", "recurrence", "severity", "kind"):
        op.drop_constraint(op.f(f"incident_{name}_check"), "incident", schema=SCHEMA)
        op.drop_column("incident", name, schema=SCHEMA)
