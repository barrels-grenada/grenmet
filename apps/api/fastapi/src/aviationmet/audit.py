"""Warning change history, grouped under the organisation's history subject.

Readable by that organisation's admins and owners and by platform superusers
(``src/organisations/audit.py``). An issued product is a regulated record, so
nothing is excluded.
"""

from src.audit import registry

from .models import AviationSettings, AviationWarning, Taf, Transmission

SUBJECT = "platform_organisation"


def register() -> None:
    for model, record_type, label in (
        (AviationWarning, "aviationmet_warning", "Aviation warning"),
        (Taf, "aviationmet_taf", "TAF message"),
        (Transmission, "aviationmet_transmission", "Warning transmission"),
        (AviationSettings, "aviationmet_settings", "Aviation met settings"),
    ):
        registry.track(
            model,
            record_type=record_type,
            entity_type=SUBJECT,
            entity_id_attr="organisation_id",
            label=label,
        )
