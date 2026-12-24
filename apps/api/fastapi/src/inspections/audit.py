"""Inspection change history, under the organisation's history subject.

A person's reference and name are masked for readers without
``audit.view_sensitive``. Answers are not tracked: they are append-only.
"""

from src.audit import registry

from .models import Correction, Finding, Inspection, Plan, Template, TemplateVersion

SUBJECT = "platform_organisation"


def register() -> None:
    for model, record_type, label in (
        (Template, "inspection_template", "Inspection template"),
        (TemplateVersion, "inspection_template_version", "Checklist version"),
        (Plan, "inspection_plan", "Inspection plan"),
        (Correction, "inspection_correction", "Inspection correction"),
        (Finding, "inspection_finding", "Inspection finding"),
    ):
        registry.track(
            model,
            record_type=record_type,
            entity_type=SUBJECT,
            entity_id_attr="organisation_id",
            label=label,
        )
    registry.track(
        Inspection,
        record_type="inspection",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        sensitive=("subject_reference", "subject_name"),
        label="Inspection",
    )
