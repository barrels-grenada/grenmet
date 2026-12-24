"""Inspection change history, under the organisation's history subject.

A person's reference and name and free text about a fault are masked for readers
without ``audit.view_sensitive``: on an inspection of a person's work that text is
about the person. The typed signature is left out: ``finished_by`` says who signed, and
the name goes with a deleted account. Answers are not tracked: they are append-only.
"""

from src.audit import registry

from .models import Correction, Finding, Inspection, Plan, Template, TemplateVersion

SUBJECT = "platform_organisation"
_FAULT_TEXT = (
    "title",
    "description",
    "immediate_action",
    "severity_lower_reason",
    "work_order_reason",
    "closing_note",
)


def register() -> None:
    for model, record_type, label, sensitive in (
        (Template, "inspection_template", "Inspection template", ()),
        (TemplateVersion, "inspection_template_version", "Checklist version", ()),
        (Plan, "inspection_plan", "Inspection plan", ()),
        (Correction, "inspection_correction", "Inspection correction", ("text",)),
        (Finding, "inspection_finding", "Inspection finding", _FAULT_TEXT),
    ):
        registry.track(
            model,
            record_type=record_type,
            entity_type=SUBJECT,
            entity_id_attr="organisation_id",
            label=label,
            sensitive=sensitive,
        )
    registry.track(
        Inspection,
        record_type="inspection",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        exclude=("signature_name",),
        sensitive=("subject_reference", "subject_name"),
        label="Inspection",
    )
