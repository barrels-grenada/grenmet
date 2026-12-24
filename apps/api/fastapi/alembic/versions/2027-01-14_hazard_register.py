"""Case engine: hazard register and public reports (ADR-0069 decisions 7 and 9, #1878).

Additive: new tables in the existing ``cases`` schema (hazard, its classes, assessments,
controls, checks and links to cases; report places, report settings and public
reports). Nothing existing changes.
Hand-written so every constraint and index name is explicit.

Revision ID: hazardregister20270114
Revises: schemahistoryrelease20270113
"""

import sqlalchemy as sa

from alembic import op

revision = "hazardregister20270114"
down_revision = "schemahistoryrelease20270113"
branch_labels = None
depends_on = None

SCHEMA = "cases"
_ORG = "org.organisation.id"
_PROGRAMME = (
    "programme IN ('safety', 'aviation_security', 'occupational_health', "
    "'environmental_management')"
)


def upgrade() -> None:
    # --- classes, counter, hazard --------------------------------------------------
    op.create_table(
        "hazard_class",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("programme", sa.String(30), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            [_ORG],
            name=op.f("hazard_class_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint(
            "id",
            "organisation_id",
            "programme",
            name="hazard_class_id_organisation_programme",
        ),
        sa.CheckConstraint(_PROGRAMME, name=op.f("hazard_class_programme_check")),
        sa.CheckConstraint(
            "char_length(name) BETWEEN 1 AND 120", name=op.f("hazard_class_name_check")
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "hazard_class_name",
        "hazard_class",
        ["organisation_id", "programme", sa.text("lower(name)")],
        unique=True,
        schema=SCHEMA,
    )
    op.create_table(
        "hazard_class_seed",
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("programme", sa.String(30), nullable=False),
        sa.Column("seeded_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint(
            "organisation_id", "programme", name=op.f("hazard_class_seed_pkey")
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            [_ORG],
            name=op.f("hazard_class_seed_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(_PROGRAMME, name=op.f("hazard_class_seed_programme_check")),
        schema=SCHEMA,
    )
    op.create_table(
        "hazard_counter",
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("programme", sa.String(30), nullable=False),
        sa.Column("year", sa.Integer(), nullable=False, autoincrement=False),
        sa.Column("last_number", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint(
            "organisation_id", "programme", "year", name=op.f("hazard_counter_pkey")
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            [_ORG],
            name=op.f("hazard_counter_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(_PROGRAMME, name=op.f("hazard_counter_programme_check")),
        schema=SCHEMA,
    )
    op.create_table(
        "hazard",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("programme", sa.String(30), nullable=False),
        sa.Column("reference", sa.String(20), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("class_id", sa.String(100), nullable=True),
        sa.Column("place", sa.String(200), nullable=True),
        sa.Column("activity", sa.String(200), nullable=True),
        sa.Column("equipment", sa.String(200), nullable=True),
        sa.Column("suggested_remedy", sa.Text(), nullable=True),
        sa.Column("owner_user_id", sa.Uuid(), nullable=False),
        sa.Column("review_date", sa.Date(), nullable=False),
        sa.Column("status", sa.String(10), nullable=False),
        sa.Column("status_reason", sa.String(1000), nullable=True),
        sa.Column("status_changed_by", sa.Uuid(), nullable=True),
        sa.Column("status_changed_at", sa.DateTime(), nullable=True),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            [_ORG],
            name=op.f("hazard_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["class_id", "organisation_id", "programme"],
            [
                "cases.hazard_class.id",
                "cases.hazard_class.organisation_id",
                "cases.hazard_class.programme",
            ],
            name="hazard_class_fkey",
        ),
        sa.UniqueConstraint(
            "organisation_id", "programme", "reference", name="hazard_reference"
        ),
        sa.UniqueConstraint(
            "id",
            "organisation_id",
            "programme",
            name="hazard_id_organisation_programme",
        ),
        sa.CheckConstraint(_PROGRAMME, name=op.f("hazard_programme_check")),
        sa.CheckConstraint(
            "status IN ('open', 'retired')", name=op.f("hazard_status_check")
        ),
        sa.CheckConstraint(
            "char_length(title) BETWEEN 1 AND 200", name=op.f("hazard_title_check")
        ),
        sa.CheckConstraint(
            "status <> 'retired' OR status_reason IS NOT NULL",
            name=op.f("hazard_retired_reason_check"),
        ),
        sa.CheckConstraint(
            "(status_changed_at IS NULL) = (status_changed_by IS NULL)",
            name=op.f("hazard_status_changed_pair_check"),
        ),
        schema=SCHEMA,
    )
    op.create_index(
        op.f("cases_hazard_organisation_id_idx"),
        "hazard",
        ["organisation_id"],
        schema=SCHEMA,
    )
    op.create_index(
        "hazard_organisation_programme_status_idx",
        "hazard",
        ["organisation_id", "programme", "status", "review_date"],
        schema=SCHEMA,
    )
    op.create_index(
        "hazard_class_idx",
        "hazard",
        ["class_id", "organisation_id", "programme"],
        schema=SCHEMA,
    )
    op.create_index("hazard_owner_idx", "hazard", ["owner_user_id"], schema=SCHEMA)

    # --- assessments, controls, checks, links --------------------------------------
    op.create_table(
        "hazard_assessment",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("hazard_id", sa.String(100), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("programme", sa.String(30), nullable=False),
        sa.Column("kind", sa.String(10), nullable=False),
        sa.Column("likelihood", sa.SmallInteger(), nullable=False),
        sa.Column("likelihood_label", sa.String(60), nullable=False),
        sa.Column("severity", sa.String(2), nullable=False),
        sa.Column("severity_label", sa.String(60), nullable=False),
        sa.Column("band", sa.String(12), nullable=False),
        sa.Column("remark", sa.Text(), nullable=True),
        sa.Column("copied_forward", sa.Boolean(), nullable=False),
        sa.Column("assessed_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            [_ORG],
            name=op.f("hazard_assessment_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["hazard_id", "organisation_id", "programme"],
            [
                "cases.hazard.id",
                "cases.hazard.organisation_id",
                "cases.hazard.programme",
            ],
            name="hazard_assessment_hazard_fkey",
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(_PROGRAMME, name=op.f("hazard_assessment_programme_check")),
        sa.CheckConstraint(
            "kind IN ('initial', 'review')", name=op.f("hazard_assessment_kind_check")
        ),
        sa.CheckConstraint(
            "band IN ('acceptable', 'tolerable', 'intolerable')",
            name=op.f("hazard_assessment_band_check"),
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "hazard_assessment_hazard_created_idx",
        "hazard_assessment",
        ["hazard_id", "organisation_id", "programme", "created_at"],
        schema=SCHEMA,
    )
    op.create_index(
        "hazard_assessment_organisation_idx",
        "hazard_assessment",
        ["organisation_id"],
        schema=SCHEMA,
    )
    op.create_table(
        "hazard_control",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("hazard_id", sa.String(100), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("programme", sa.String(30), nullable=False),
        sa.Column("description", sa.String(2000), nullable=False),
        sa.Column("owner_user_id", sa.Uuid(), nullable=False),
        sa.Column("next_check_date", sa.Date(), nullable=False),
        sa.Column("status", sa.String(10), nullable=False),
        sa.Column("taken_on", sa.Date(), nullable=True),
        sa.Column("taken_by", sa.String(120), nullable=True),
        sa.Column("end_reason", sa.String(1000), nullable=True),
        sa.Column("ended_by", sa.Uuid(), nullable=True),
        sa.Column("ended_at", sa.DateTime(), nullable=True),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            [_ORG],
            name=op.f("hazard_control_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["hazard_id", "organisation_id", "programme"],
            [
                "cases.hazard.id",
                "cases.hazard.organisation_id",
                "cases.hazard.programme",
            ],
            name="hazard_control_hazard_fkey",
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint(
            "id",
            "organisation_id",
            "programme",
            name="hazard_control_id_organisation_programme",
        ),
        sa.CheckConstraint(_PROGRAMME, name=op.f("hazard_control_programme_check")),
        sa.CheckConstraint(
            "status IN ('in_use', 'ended')", name=op.f("hazard_control_status_check")
        ),
        sa.CheckConstraint(
            "char_length(description) BETWEEN 1 AND 2000",
            name=op.f("hazard_control_description_check"),
        ),
        sa.CheckConstraint(
            "(status = 'ended') = (ended_at IS NOT NULL)",
            name=op.f("hazard_control_ended_state_check"),
        ),
        sa.CheckConstraint(
            "(ended_at IS NULL) = (ended_by IS NULL)",
            name=op.f("hazard_control_ended_pair_check"),
        ),
        sa.CheckConstraint(
            "(taken_on IS NULL) = (taken_by IS NULL)",
            name=op.f("hazard_control_taken_pair_check"),
        ),
        sa.CheckConstraint(
            "status <> 'ended' OR end_reason IS NOT NULL",
            name=op.f("hazard_control_ended_reason_check"),
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "hazard_control_hazard_idx",
        "hazard_control",
        ["hazard_id", "organisation_id", "programme"],
        schema=SCHEMA,
    )
    op.create_index(
        "hazard_control_organisation_idx",
        "hazard_control",
        ["organisation_id"],
        schema=SCHEMA,
    )
    op.create_index(
        "hazard_control_owner_idx", "hazard_control", ["owner_user_id"], schema=SCHEMA
    )
    op.create_table(
        "hazard_control_check",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("control_id", sa.String(100), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("programme", sa.String(30), nullable=False),
        sa.Column("checked_by", sa.Uuid(), nullable=False),
        sa.Column("checked_at", sa.DateTime(), nullable=False),
        sa.Column("effective", sa.Boolean(), nullable=False),
        sa.Column("remark", sa.String(2000), nullable=True),
        sa.Column("next_check_date", sa.Date(), nullable=True),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            [_ORG],
            name=op.f("hazard_control_check_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["control_id", "organisation_id", "programme"],
            [
                "cases.hazard_control.id",
                "cases.hazard_control.organisation_id",
                "cases.hazard_control.programme",
            ],
            name="hazard_control_check_control_fkey",
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            _PROGRAMME, name=op.f("hazard_control_check_programme_check")
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "hazard_control_check_control_idx",
        "hazard_control_check",
        ["control_id", "organisation_id", "programme", "checked_at"],
        schema=SCHEMA,
    )
    op.create_index(
        "hazard_control_check_organisation_idx",
        "hazard_control_check",
        ["organisation_id"],
        schema=SCHEMA,
    )
    op.create_table(
        "hazard_case_link",
        sa.Column("hazard_id", sa.String(100), nullable=False),
        sa.Column("case_id", sa.String(100), nullable=False),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("programme", sa.String(30), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint(
            "hazard_id", "case_id", name=op.f("hazard_case_link_pkey")
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            [_ORG],
            name=op.f("hazard_case_link_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["hazard_id", "organisation_id", "programme"],
            [
                "cases.hazard.id",
                "cases.hazard.organisation_id",
                "cases.hazard.programme",
            ],
            name="hazard_case_link_hazard_fkey",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["case_id", "organisation_id", "programme"],
            ["cases.case.id", "cases.case.organisation_id", "cases.case.programme"],
            name="hazard_case_link_case_fkey",
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(_PROGRAMME, name=op.f("hazard_case_link_programme_check")),
        schema=SCHEMA,
    )
    op.create_index(
        "hazard_case_link_case_idx",
        "hazard_case_link",
        ["case_id", "organisation_id", "programme"],
        schema=SCHEMA,
    )
    op.create_index(
        "hazard_case_link_hazard_idx",
        "hazard_case_link",
        ["hazard_id", "organisation_id", "programme"],
        schema=SCHEMA,
    )
    op.create_index(
        "hazard_case_link_organisation_idx",
        "hazard_case_link",
        ["organisation_id"],
        schema=SCHEMA,
    )

    # --- reports without sign-in ---------------------------------------------------
    op.create_table(
        "report_settings",
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("programme", sa.String(30), nullable=False),
        sa.Column("allow_public", sa.Boolean(), nullable=False),
        sa.Column("allow_anonymous", sa.Boolean(), nullable=False),
        sa.Column(
            "contact_kept_months",
            sa.Integer(),
            nullable=False,
            server_default="12",
        ),
        sa.Column("updated_by", sa.Uuid(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint(
            "organisation_id", "programme", name=op.f("report_settings_pkey")
        ),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            [_ORG],
            name=op.f("report_settings_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(_PROGRAMME, name=op.f("report_settings_programme_check")),
        sa.CheckConstraint(
            "contact_kept_months BETWEEN 1 AND 60",
            name=op.f("report_settings_contact_kept_months_check"),
        ),
        schema=SCHEMA,
    )
    op.create_table(
        "report_place",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("programme", sa.String(30), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("code", sa.String(64), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            [_ORG],
            name=op.f("report_place_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint("code", name="report_place_code"),
        sa.UniqueConstraint(
            "id",
            "organisation_id",
            "programme",
            name="report_place_id_organisation_programme",
        ),
        sa.CheckConstraint(_PROGRAMME, name=op.f("report_place_programme_check")),
        sa.CheckConstraint(
            "char_length(name) BETWEEN 1 AND 120", name=op.f("report_place_name_check")
        ),
        sa.CheckConstraint(
            "char_length(code) >= 22", name=op.f("report_place_code_length_check")
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "report_place_organisation_programme_idx",
        "report_place",
        ["organisation_id", "programme"],
        schema=SCHEMA,
    )
    op.create_table(
        "public_report",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("organisation_id", sa.String(100), nullable=False),
        sa.Column("programme", sa.String(30), nullable=False),
        sa.Column("place_id", sa.String(100), nullable=False),
        sa.Column("words", sa.Text(), nullable=True),
        sa.Column("where_detail", sa.String(200), nullable=True),
        sa.Column("occurred_at", sa.DateTime(), nullable=True),
        sa.Column("reporter_name", sa.String(120), nullable=True),
        sa.Column("reporter_contact", sa.String(200), nullable=True),
        sa.Column("photo_file_id", sa.Uuid(), nullable=True),
        sa.Column("photo_digest", sa.String(64), nullable=True),
        sa.Column("status", sa.String(15), nullable=False),
        sa.Column("case_id", sa.String(100), nullable=True),
        sa.Column("incident_id", sa.String(100), nullable=True),
        sa.Column("close_reason", sa.String(1000), nullable=True),
        sa.Column("sorted_by", sa.Uuid(), nullable=True),
        sa.Column("sorted_at", sa.DateTime(), nullable=True),
        sa.Column("contact_removed_at", sa.DateTime(), nullable=True),
        sa.Column("words_removed_at", sa.DateTime(), nullable=True),
        sa.Column("erased_by", sa.Uuid(), nullable=True),
        sa.Column("erase_reason", sa.String(1000), nullable=True),
        sa.Column(
            "contact_kept_months",
            sa.Integer(),
            nullable=False,
            server_default="12",
        ),
        sa.Column("submission_id", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["organisation_id"],
            [_ORG],
            name=op.f("public_report_organisation_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["place_id", "organisation_id", "programme"],
            [
                "cases.report_place.id",
                "cases.report_place.organisation_id",
                "cases.report_place.programme",
            ],
            name="public_report_place_fkey",
        ),
        sa.ForeignKeyConstraint(
            ["case_id", "organisation_id", "programme"],
            ["cases.case.id", "cases.case.organisation_id", "cases.case.programme"],
            name="public_report_case_fkey",
        ),
        sa.ForeignKeyConstraint(
            ["photo_file_id"],
            ["org.upload.id"],
            name=op.f("public_report_photo_file_id_fkey"),
            ondelete="SET NULL",
        ),
        sa.CheckConstraint(_PROGRAMME, name=op.f("public_report_programme_check")),
        sa.CheckConstraint(
            "status IN ('to_sort', 'made_case', 'linked_incident', 'closed')",
            name=op.f("public_report_status_check"),
        ),
        sa.CheckConstraint(
            "char_length(words) BETWEEN 1 AND 5000",
            name=op.f("public_report_words_check"),
        ),
        sa.CheckConstraint(
            "(reporter_name IS NULL) = (reporter_contact IS NULL)",
            name=op.f("public_report_reporter_pair_check"),
        ),
        sa.CheckConstraint(
            "(status = 'to_sort') = (sorted_at IS NULL)",
            name=op.f("public_report_sorted_state_check"),
        ),
        sa.CheckConstraint(
            "(sorted_at IS NULL) = (sorted_by IS NULL)",
            name=op.f("public_report_sorted_pair_check"),
        ),
        sa.CheckConstraint(
            "(status = 'made_case') = (case_id IS NOT NULL)",
            name=op.f("public_report_case_state_check"),
        ),
        sa.CheckConstraint(
            "(status = 'linked_incident') = (incident_id IS NOT NULL)",
            name=op.f("public_report_incident_state_check"),
        ),
        sa.CheckConstraint(
            "(status = 'closed') = (close_reason IS NOT NULL)",
            name=op.f("public_report_close_state_check"),
        ),
        sa.CheckConstraint(
            "(words IS NULL) = (words_removed_at IS NOT NULL)",
            name=op.f("public_report_words_removed_check"),
        ),
        sa.CheckConstraint(
            "(erased_by IS NULL) = (words_removed_at IS NULL)",
            name=op.f("public_report_erased_pair_check"),
        ),
        sa.CheckConstraint(
            "(contact_removed_at IS NULL OR (reporter_name IS NULL "
            "AND reporter_contact IS NULL)) AND (words_removed_at IS NULL "
            "OR (photo_file_id IS NULL AND photo_digest IS NULL))",
            name=op.f("public_report_removed_state_check"),
        ),
        sa.CheckConstraint(
            "contact_kept_months BETWEEN 1 AND 60",
            name=op.f("public_report_contact_kept_months_check"),
        ),
        schema=SCHEMA,
    )
    op.create_index(
        op.f("cases_public_report_organisation_id_idx"),
        "public_report",
        ["organisation_id"],
        schema=SCHEMA,
    )
    op.create_index(
        "public_report_organisation_programme_status_idx",
        "public_report",
        ["organisation_id", "programme", "status", "created_at"],
        schema=SCHEMA,
    )
    op.create_index(
        "public_report_place_idx",
        "public_report",
        ["place_id", "organisation_id", "programme"],
        schema=SCHEMA,
    )
    op.create_index(
        "public_report_case_idx",
        "public_report",
        ["case_id", "organisation_id", "programme"],
        schema=SCHEMA,
    )
    op.create_index(
        "public_report_submission_uq",
        "public_report",
        ["place_id", "submission_id"],
        unique=True,
        schema=SCHEMA,
        postgresql_where=sa.text("submission_id IS NOT NULL"),
    )
    op.create_index(
        "public_report_photo_idx", "public_report", ["photo_file_id"], schema=SCHEMA
    )
    op.create_index(
        "public_report_case_uq",
        "public_report",
        ["case_id"],
        unique=True,
        schema=SCHEMA,
        postgresql_where=sa.text("case_id IS NOT NULL"),
    )
    op.create_index(
        # migration-safety: partial index on a source kind no case has before this release
        "case_report_source_uq",
        "case",
        ["source_id"],
        unique=True,
        schema=SCHEMA,
        postgresql_where=sa.text("source_kind = 'cases.public_report'"),
    )
    op.create_index(
        "public_report_retention_idx",
        "public_report",
        ["created_at"],
        schema=SCHEMA,
        postgresql_where=sa.text("contact_removed_at IS NULL"),
    )


def downgrade() -> None:
    # The one index this revision puts on a table that was there before.
    op.drop_index("case_report_source_uq", table_name="case", schema=SCHEMA)
    for table in (
        "public_report",
        "report_place",
        "report_settings",
        "hazard_case_link",
        "hazard_control_check",
        "hazard_control",
        "hazard_assessment",
        "hazard",
        "hazard_counter",
        "hazard_class_seed",
        "hazard_class",
    ):
        op.drop_table(table, schema=SCHEMA)
