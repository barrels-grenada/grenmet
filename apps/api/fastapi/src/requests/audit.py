"""Request change history, under the organisation's history subject.

Audit rows are append-only and outlive the removal of a sender's details, so no
column that can hold personal data is tracked at all.
"""

from src.audit import registry

from .models import FoundItem, RequestSettings, SenderRequest

SUBJECT = "platform_organisation"


def register() -> None:
    registry.track(
        SenderRequest,
        record_type="request",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        exclude=("name", "email", "phone", "details"),
        label="Request",
    )
    registry.track(
        FoundItem,
        record_type="request_found_item",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        exclude=("description", "place_found", "handed_over_to", "disposal_note"),
        label="Found item",
    )
    registry.track(
        RequestSettings,
        record_type="request_settings",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        label="Request settings",
    )
