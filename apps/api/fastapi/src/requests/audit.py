"""Request change history, under the organisation's history subject.

The append-only organisation history records changes to ordinary requests.
Camera footage uses its permission-checked request history exclusively.
"""

from src.audit import registry

from .models import FoundItem, RequestKind, RequestSettings, SenderRequest

SUBJECT = "platform_organisation"


def register() -> None:
    registry.track(
        SenderRequest,
        record_type="request",
        skip=lambda request: request.kind == RequestKind.FOOTAGE.value,
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        exclude=(
            "kind",
            "name",
            "email",
            "sender_hash",
            "request_key",
            "phone",
            "details",
            "mails_at",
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
