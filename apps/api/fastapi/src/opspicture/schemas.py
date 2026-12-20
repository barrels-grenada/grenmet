"""Response bodies of the ops picture (ADR-0025 schema names)."""

from src.models import BaseModel, UtcDateTime


class PictureItemPublic(BaseModel):
    """One thing in a section: a title and times only, never personal details."""

    id: str
    title: str
    severity: str
    occurred_at: UtcDateTime
    valid_until: UtcDateTime | None = None
    #: Incident items only: the place, and checklist lines done of the total.
    location: str | None = None
    checks_done: int | None = None
    checks_total: int | None = None


class PictureSection(BaseModel):
    """One section of the picture. ``enabled`` is false when the organisation
    does not hold the entitlement that feeds it; ``items`` is then empty."""

    key: str
    enabled: bool
    items: list[PictureItemPublic]


class OpsPicture(BaseModel):
    organisation_id: str
    generated_at: UtcDateTime
    sections: list[PictureSection]
