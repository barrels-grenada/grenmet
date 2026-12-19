"""Typed source facts and reviewed guidance shared by archive and authoring.

The guidance models moved to the kernel (``src/guidance_schemas.py``, #3001)."""

from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, JsonValue

from src.guidance_schemas import (
    FactKey,
    GuidanceFact,
    GuidanceFeatureType,
    GuidanceGraphic,
    GuidanceGridSample,
    GuidanceSource,
    GuidanceSystem,
    ProductGuidance,
)
from src.models import BaseModel, UtcDateTime

# The guidance models moved to the kernel (``src/guidance_schemas.py``, #3001);
# these names stay importable from here.
__all__ = [
    "FactKey",
    "GuidanceFact",
    "GuidanceFeatureType",
    "GuidanceGraphic",
    "GuidanceGridSample",
    "GuidanceSource",
    "GuidanceSystem",
    "ProductGuidance",
]

NhcFamily = Literal[
    "tropical_development", "active_cyclones", "marine", "aviation_recon"
]
NhcKind = Literal[
    "outlook",
    "bulletin",
    "text",
    "image",
    "vector",
    "grid",
    "storms",
    "hdob",
    "vortex",
    "dropsonde",
]


class NhcPullRequest(BaseModel):
    families: list[NhcFamily] = Field(min_length=1, max_length=4)


class NhcPointRequest(BaseModel):
    edition_id: UUID
    latitude: float = Field(ge=-90, le=90, allow_inf_nan=False)
    longitude: float = Field(ge=-180, le=180, allow_inf_nan=False)


class NhcJob(BaseModel):
    id: UUID
    kind: Literal["pull", "point"]
    status: Literal["queued", "running", "success", "partial", "failed"]
    created_at: UtcDateTime
    started_at: UtcDateTime | None = None
    finished_at: UtcDateTime | None = None
    result: dict[str, JsonValue] | None = None
    error: str | None = None


class NhcEdition(BaseModel):
    id: UUID
    product_key: str
    title: str
    family: NhcFamily
    kind: NhcKind
    storm_id: str | None = None
    issued_at: UtcDateTime | None = None
    header_issued_at: UtcDateTime | None = None
    observed_at: UtcDateTime | None = None
    reference_time: UtcDateTime | None = None
    valid_start: UtcDateTime | None = None
    valid_end: UtcDateTime | None = None
    first_received_at: UtcDateTime
    last_checked_at: UtcDateTime | None = None
    last_attempted_at: UtcDateTime | None = None
    status: str
    active: bool
    stale: bool | None = None
    sha256: str
    source_url: str | None = None
    assets: list[NhcAsset] = Field(default_factory=list)


class NhcAsset(BaseModel):
    asset_id: UUID
    role: str
    media_type: str
    byte_size: int


class NhcPage(BaseModel):
    items: list[NhcEdition]
    has_more: bool
    offset: int


class NhcContent(BaseModel):
    edition: NhcEdition
    text: str | None = None
    decoded: dict[str, JsonValue]


class NhcPrefillRequest(BaseModel):
    kind: Literal["outlook", "cyclone", "marine"]
    edition_ids: list[UUID] = Field(min_length=1, max_length=30)
    point_job_ids: list[UUID] = Field(default_factory=list, max_length=20)
    zone_id: str | None = Field(default=None, max_length=20)
    period_label: str | None = Field(default=None, max_length=100)


class NhcPrefill(BaseModel):
    guidance: ProductGuidance
    values: dict[str, str]
    notices: list[str]


class NhcSourceCheck(BaseModel):
    edition_id: UUID
    newer_edition_id: UUID | None = None
    status: str


class NhcMarinePeriod(BaseModel):
    """One forecast period of an Offshore Waters zone; speeds in knots, seas in feet as NHC states them."""

    label: Annotated[str, Field(max_length=40)]
    text: Annotated[str, Field(max_length=2000)]
    wind_direction_from: Annotated[str, Field(max_length=10)] | None = None
    wind_direction_to: Annotated[str, Field(max_length=10)] | None = None
    wind_min_kt: float | None = None
    wind_max_kt: float | None = None
    gust_kt: float | None = None
    sea_min_ft: float | None = None
    sea_max_ft: float | None = None
    weather: list[Annotated[str, Field(max_length=60)]] = Field(
        default_factory=list, max_length=10
    )


class NhcMarineGuidance(BaseModel):
    """Latest imported Offshore Waters Forecast zone block, read-only for marine authors."""

    status: Literal["available", "zone_missing", "not_imported"]
    zone_id: Annotated[str, Field(max_length=10)]
    zone_name: Annotated[str, Field(max_length=300)] | None = None
    product: GuidanceSource | None = None
    # Issued more than 12 hours ago (or at an unknown time): shown, never filled.
    stale: bool = False
    periods: list[NhcMarinePeriod] = Field(default_factory=list, max_length=40)
    outlook: GuidanceSource | None = None
