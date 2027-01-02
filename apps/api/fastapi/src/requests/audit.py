"""Request change history, under the organisation's history subject.

Audit rows are append-only and outlive the removal of a sender's details. The
shared organisation history records a generic receipt for any kind. Each request's
permission-checked history holds the later steps and the removal event.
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
        exclude=(
            "kind",
            "reference",
            "site_key",
            "airport",
            "name",
            "email",
            "sender_hash",
            "request_key",
            "phone",
            "details",
            # The timing and sequence of updates can give away a protected kind.
            # created_at and updated_at are excluded by the shared registry.
            "state",
            "state_changed_at",
            "closed_at",
            "assignee_user_id",
            "team",
            "mails_at",
            "promised_days",
            "contact_removed_at",
        ),
        label="Request",
    )
    registry.track(
        FoundItem,
        record_type="request_found_item",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        exclude=(
            "description",
            "place_found",
            "storage_place",
            "handed_over_to",
            "disposal_note",
        ),
        label="Found item",
    )
    registry.track(
        RequestSettings,
        record_type="request_settings",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        label="Request settings",
    )
