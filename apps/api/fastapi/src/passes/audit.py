"""Record state changes without storing personal or free-text values."""

from src.audit import registry

from .models import AccessPass, PassLevel, VisitorPass


def register() -> None:
    for model, record_type, exclude in (
        (
            AccessPass,
            "access_pass",
            (
                "applicant_id",
                "applicant_name",
                "phone",
                "company",
                "note",
                "reason",
                "conditions_version",
                "issued_by",
                "number",
                "level",
                "level_code",
            ),
        ),
        (VisitorPass, "visitor_pass", ("visitor", "host", "escort", "company")),
        (PassLevel, "pass_level", ("label", "code")),
    ):
        registry.track(
            model,
            record_type=record_type,
            entity_type="platform_organisation",
            entity_id_attr="organisation_id",
            exclude=exclude,
        )
