"""Case engine change history, under the organisation's history subject.

Readable by the organisation's admins and owners and by platform superusers
(``src/organisations/audit.py``). Investigation text is sensitive (masked for readers without
``audit.view_sensitive``). Confidential reporter data (ADR-0069 decision 9) is not
built yet; when it is, its text is marked sensitive here too.
"""

from src.audit import registry

from .hazard_models import (
    Hazard,
    HazardAssessment,
    HazardCaseLink,
    HazardClass,
    HazardClassSeed,
    HazardControl,
    HazardControlCheck,
    PublicReport,
    ReportPlace,
    ReportSettings,
)
from .models import (
    Case,
    CaseAction,
    CaseInvestigation,
    CaseInvestigationFactor,
    CaseRiskAssessment,
    CaseRiskGrid,
    ContributingFactor,
    FactorSeed,
)

SUBJECT = "platform_organisation"
INVESTIGATION_SENSITIVE = (
    "what_happened",
    "unsafe_acts",
    "unsafe_conditions",
    "why_steps",
    "root_cause",
    "no_investigation_reason",
    "return_reason",
)


def register() -> None:
    for model, record_type, label in (
        (Hazard, "hazard", "Hazard"),
        (HazardAssessment, "hazard_assessment", "Hazard risk assessment"),
        (HazardControlCheck, "hazard_control_check", "Hazard control check"),
        (HazardCaseLink, "hazard_case_link", "Hazard and case link"),
        (HazardClass, "hazard_class", "Hazard class"),
        (HazardClassSeed, "hazard_class_seed", "Hazard class list seed"),
        (CaseRiskAssessment, "case_risk_assessment", "Case risk assessment"),
    ):
        registry.track(
            model,
            record_type=record_type,
            entity_type=SUBJECT,
            entity_id_attr="organisation_id",
            label=label,
        )
    # Why somebody was no owner of an action is said of a person.
    registry.track(
        CaseAction,
        record_type="case_action",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        sensitive=("owner_corrections",),
        label="Corrective action",
    )
    # A case made from a report without sign-in carries a stranger's words (description)
    # and place detail (location) from it. The trail says that they changed, never what
    # they were, so removing the report's content later leaves no copy here. Only the
    # staff-written title is recorded with its value.
    registry.track(
        Case,
        record_type="case",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        sensitive=("description", "location"),
        without_values=("description", "location"),
        label="Case",
    )
    # The name of the person who took an action is personal data: masked for readers
    # without ``audit.view_sensitive``, like the other names of people.
    registry.track(
        HazardControl,
        record_type="hazard_control",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        sensitive=("taken_by",),
        label="Hazard control",
    )
    registry.track(
        ReportSettings,
        record_type="report_settings",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        label="Settings for reports without sign-in",
    )
    # The code is the secret of the address and the printed label: the history says that
    # it was replaced, never what it was.
    registry.track(
        ReportPlace,
        record_type="report_place",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        sensitive=("code",),
        without_values=("code",),
        label="Report place",
    )
    # A report's content (words, place, time, name, contact, photo) is a stranger's text
    # and personal data: it is not copied into the trail. Only the staff's later changes
    # (sorted, made a case, linked, closed) are recorded, never the creation.
    registry.track(
        PublicReport,
        record_type="public_report",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        exclude=(
            "words",
            "where_detail",
            "occurred_at",
            "reporter_name",
            "reporter_contact",
            "photo_file_id",
            "photo_digest",
            "submission_id",
        ),
        record_create=False,
        label="Report without sign-in",
    )
    registry.track(
        CaseRiskGrid,
        record_type="case_risk_grid",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        label="Risk grid",
    )
    registry.track(
        CaseInvestigation,
        record_type="case_investigation",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        sensitive=INVESTIGATION_SENSITIVE,
        label="Case investigation",
    )
    registry.track(
        CaseInvestigationFactor,
        record_type="case_investigation_factor",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        label="Case investigation factor",
    )
    registry.track(
        ContributingFactor,
        record_type="case_contributing_factor",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        label="Contributing factor",
    )
    registry.track(
        FactorSeed,
        record_type="case_factor_seed",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        label="Contributing factor list seed",
    )
