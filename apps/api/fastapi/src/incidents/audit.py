"""Incident change history, grouped under the organisation's history subject.

Readable by that organisation's admins and owners, who hold every incidents key,
and by platform superusers (``src/organisations/audit.py``, the platform's support
access; private note text is visible there although the incidents routes refuse
them). Status, lock and reopening changes are what a review needs on record, so
nothing is excluded. A person's ``injury_notes``, ``treatment`` and ``treated_by`` are
kept in the history without their values (the redaction word stands in): it records that
they changed, who changed them and when, never what they said. Entries written before
``injury_notes`` joined the list keep what they hold; they are not rewritten.
"""

from src.audit import registry

from .models import (
    Incident,
    IncidentCategory,
    IncidentCheck,
    IncidentChecklistItem,
    IncidentDamage,
    IncidentNote,
    IncidentParty,
    IncidentResource,
    IncidentTimelineEntry,
)

SUBJECT = "platform_organisation"


def register() -> None:
    registry.track(
        IncidentParty,
        record_type="incident_party",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        sensitive=(
            "contact_phone",
            "contact_email",
            "injury_notes",
            "treatment",
            "treated_by",
            "statement",
        ),
        # Injury notes and treatment are health data and the trail outlives the
        # record: the history says that it changed, who and when, never what it said.
        without_values=("injury_notes", "treatment", "treated_by"),
        label="Incident person",
    )
    for model, record_type, label in (
        (IncidentCategory, "incident_category", "Incident category"),
        (IncidentChecklistItem, "incident_checklist_item", "Incident checklist item"),
        (Incident, "incident", "Incident"),
        (IncidentCheck, "incident_check", "Incident checklist line"),
        (IncidentTimelineEntry, "incident_timeline_entry", "Incident timeline entry"),
        (IncidentNote, "incident_note", "Incident note"),
        (IncidentDamage, "incident_damage", "Incident damage"),
        (IncidentResource, "incident_resource", "Incident resource"),
    ):
        registry.track(
            model,
            record_type=record_type,
            entity_type=SUBJECT,
            entity_id_attr="organisation_id",
            label=label,
        )
