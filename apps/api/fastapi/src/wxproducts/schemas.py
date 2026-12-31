from datetime import UTC, datetime
from typing import Annotated, Any, Literal, Self, TypeVar
from uuid import UUID

from pydantic import (
    AwareDatetime,
    ConfigDict,
    Field,
    RootModel,
    StrictBool,
    StringConstraints,
    TypeAdapter,
    field_validator,
    model_validator,
)

from src import advisory_snapshot
from src.guidance_schemas import ProductGuidance
from src.models import BaseModel, UtcDateTime
from src.models import ProductFeedError as ProductFeedError
from src.product_values import ProductKind as ProductKind

from .models import AuthoredProduct

LegacyProductKind = Literal[
    "morning",
    "midday",
    "evening",
    "marine-forecast",
    "climate-bulletin",
    "cyclone",
    "marine",
    "flood",
    "thunderstorm",
    "wind",
    "heat",
    "dust",
    "coastal",
    "tsunami",
]
LocalDateTime = Annotated[
    str, StringConstraints(pattern=r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$")
]
ValuesT = TypeVar("ValuesT")
WriteValues = dict[
    Annotated[str, StringConstraints(max_length=80)],
    Annotated[str, StringConstraints(max_length=advisory_snapshot.SIZE_LIMIT)],
]


class IssueDetails(BaseModel):
    model_config = ConfigDict(extra="forbid")

    issuedAt: LocalDateTime | None = None
    validFrom: LocalDateTime | None = None
    validTo: LocalDateTime | None = None
    validity: str | None = None
    area: str | None = None
    forecaster: str | None = None


class PublishedProductBase[ValuesT](BaseModel):
    id: UUID
    revision: int = Field(gt=0)
    publishedAt: str
    values: ValuesT

    @field_validator("publishedAt")
    @classmethod
    def valid_publication_time(cls, value: str) -> str:
        TypeAdapter(AwareDatetime).validate_python(value)
        return value


def stored_record(value: AuthoredProduct) -> dict[str, Any]:
    """An authored product row as the dict a stored-product model validates."""
    return {
        **value.draft,
        "id": value.id,
        "revision": value.revision,
        "publishedRevision": value.published["revision"] if value.published else None,
        "publishedIssuedAt": (value.published or {}).get("values", {}).get("issuedAt"),
        "updatedAt": value.updated_at,
    }


class StoredProductBase[ValuesT](BaseModel):
    guidance: ProductGuidance | None = None
    id: UUID
    values: ValuesT
    revision: int
    publishedRevision: int | None
    publishedIssuedAt: str | None = None
    updatedAt: UtcDateTime

    @model_validator(mode="before")
    @classmethod
    def from_record(cls, value: Any) -> Any:
        if isinstance(value, AuthoredProduct):
            return stored_record(value)
        return value


class ProductWriteBase[ValuesT](BaseModel):
    guidance: ProductGuidance | None = None
    model_config = ConfigDict(extra="forbid")

    id: UUID
    expectedRevision: Annotated[int, Field(strict=True, ge=0)]
    values: ValuesT
    action: Literal["draft", "publish", "withdraw"]
    changeSummary: Annotated[
        str, StringConstraints(strip_whitespace=True, max_length=1000)
    ]
    reviewed: StrictBool


class ProductPreviewInputBase[ValuesT](BaseModel):
    guidance: ProductGuidance | None = None
    model_config = ConfigDict(extra="forbid")

    id: UUID | None = None
    values: ValuesT
    expectedRevision: Annotated[int, Field(strict=True, ge=0)]
    changeSummary: Annotated[
        str, StringConstraints(strip_whitespace=True, max_length=1000)
    ]


class ProductPreviewBase[ValuesT](BaseModel):
    guidance: ProductGuidance | None = None
    values: ValuesT
    errors: list[str]
    warnings: list[str] = Field(default_factory=list)
    checked_at: UtcDateTime


class ProductPdfSourceBase[ValuesT](BaseModel):
    guidance: ProductGuidance | None = None
    product_id: UUID
    revision: int
    values: ValuesT
    action: Literal["draft", "publish", "withdraw"]
    recorded_at: UtcDateTime
    current_publication: bool


class OutlookValuesDraft(IssueDetails):
    model_config = ConfigDict(extra="forbid")

    source: str | None = None
    specialInterest: str | None = None
    systems: str | None = None
    formation: str | None = None
    # NHC-style formation probabilities in percent (optional; older outlooks lack them).
    formationChance48h: str | None = None
    formationChance7d: str | None = None
    nextUpdate: LocalDateTime | None = None


class OutlookValuesPublished(OutlookValuesDraft):
    issuedAt: LocalDateTime
    validFrom: LocalDateTime
    validTo: LocalDateTime
    area: str
    forecaster: str
    source: str
    specialInterest: str
    systems: str
    formation: str
    nextUpdate: LocalDateTime


class OutlookPublishedProduct(PublishedProductBase[OutlookValuesPublished]):
    kind: Literal["outlook"]


class OutlookStoredProduct(StoredProductBase[OutlookValuesDraft]):
    kind: Literal["outlook"]


class OutlookProductWrite(ProductWriteBase[OutlookValuesDraft]):
    kind: Literal["outlook"]


class OutlookProductPreviewInput(ProductPreviewInputBase[OutlookValuesDraft]):
    kind: Literal["outlook"]


class OutlookProductPreview(ProductPreviewBase[OutlookValuesDraft]):
    kind: Literal["outlook"]


class OutlookProductPdfSource(ProductPdfSourceBase[OutlookValuesDraft]):
    kind: Literal["outlook"]


class LegacyPublishedProduct(PublishedProductBase[dict[str, str]]):
    kind: LegacyProductKind


class LegacyStoredProduct(StoredProductBase[dict[str, str]]):
    kind: LegacyProductKind


class LegacyProductWrite(ProductWriteBase[WriteValues]):
    kind: LegacyProductKind


class LegacyProductPreviewInput(ProductPreviewInputBase[WriteValues]):
    kind: LegacyProductKind


class LegacyProductPreview(ProductPreviewBase[dict[str, str]]):
    kind: LegacyProductKind


class LegacyProductPdfSource(ProductPdfSourceBase[dict[str, str]]):
    kind: LegacyProductKind


PublishedProduct = Annotated[
    OutlookPublishedProduct | LegacyPublishedProduct, Field(discriminator="kind")
]
StoredProduct = Annotated[
    OutlookStoredProduct | LegacyStoredProduct, Field(discriminator="kind")
]
ProductWrite = Annotated[
    OutlookProductWrite | LegacyProductWrite, Field(discriminator="kind")
]
ProductPreviewInput = Annotated[
    OutlookProductPreviewInput | LegacyProductPreviewInput, Field(discriminator="kind")
]
ProductPreview = Annotated[
    OutlookProductPreview | LegacyProductPreview, Field(discriminator="kind")
]
ProductPdfSource = Annotated[
    OutlookProductPdfSource | LegacyProductPdfSource, Field(discriminator="kind")
]

PublishedProductAdapter: TypeAdapter[PublishedProduct] = TypeAdapter(PublishedProduct)
StoredProductAdapter: TypeAdapter[StoredProduct] = TypeAdapter(StoredProduct)
ProductWriteAdapter: TypeAdapter[ProductWrite] = TypeAdapter(ProductWrite)
ProductPreviewInputAdapter: TypeAdapter[ProductPreviewInput] = TypeAdapter(
    ProductPreviewInput
)
ProductPreviewAdapter: TypeAdapter[ProductPreview] = TypeAdapter(ProductPreview)
ProductPdfSourceAdapter: TypeAdapter[ProductPdfSource] = TypeAdapter(ProductPdfSource)


def values_as_dict(values: BaseModel | dict[str, str]) -> dict[str, str]:
    if isinstance(values, BaseModel):
        return values.model_dump(mode="json", exclude_none=True)
    return dict(values)


class PublicPublishedProduct(BaseModel):
    """Compatibility response shape for anonymous public consumers."""

    id: UUID
    revision: int = Field(gt=0)
    publishedAt: Annotated[UtcDateTime, AwareDatetime()]
    kind: ProductKind
    values: dict[str, str]

    @field_validator("values")
    @classmethod
    def without_sheet_keys(cls, values: dict[str, str]) -> dict[str, str]:
        if "advisories" not in values:
            return values
        return values | {"advisories": advisory_snapshot.public(values["advisories"])}


class PublishedProducts(BaseModel):
    products: list[PublicPublishedProduct]


class PublicProductDetail(PublicPublishedProduct):
    """One published snapshot by id, for editorial links to a product.

    Unlike the feed it stays readable after its validity window; `current` says
    whether it is still in force. Withdrawn products are not returned.
    """

    current: bool


class IssuedProducts(BaseModel):
    """Recently published products, newest first, current or expired (#1197).

    The public archive and RSS feed read this; each item has a permanent page and
    PDF. Withdrawn products are not listed.
    """

    products: list[PublicProductDetail]


class AuthoredProducts(BaseModel):
    products: list[StoredProduct]


class ProductHistoryEntry(BaseModel):
    model_config = ConfigDict(from_attributes=True, populate_by_name=True)

    revision: int
    action: Literal["draft", "publish", "withdraw"]
    actorName: str = Field(validation_alias="actor_name")
    changeSummary: str = Field(validation_alias="change_summary")
    createdAt: UtcDateTime = Field(validation_alias="created_at")


class ProductHistory(BaseModel):
    history: list[ProductHistoryEntry]


AviationKind = Literal["METAR", "SPECI", "TAF"]


class AviationContent(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: AviationKind
    station: Annotated[str, StringConstraints(pattern=r"^[A-Z]{4}$")]
    message: Annotated[str, StringConstraints(min_length=1, max_length=6000)]
    observed_at: UtcDateTime | None = None
    issued_at: UtcDateTime | None = None
    valid_from: UtcDateTime | None = None
    valid_to: UtcDateTime | None = None

    @field_validator("observed_at", "issued_at", "valid_from", "valid_to")
    @classmethod
    def explicit_utc(cls, value: datetime | None) -> datetime | None:
        if value is not None:
            if value.tzinfo is None or value.utcoffset() is None:
                raise ValueError("Time must include a UTC offset; use Z for UTC")
            return value.astimezone(UTC)
        return value

    @field_validator("message")
    @classmethod
    def nonblank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Enter a coded message")
        return value

    @model_validator(mode="after")
    def validity_order(self) -> Self:
        if (self.valid_from is None) != (self.valid_to is None):
            raise ValueError("Supply both validity times or leave both unknown")
        if self.valid_from and self.valid_to and self.valid_to <= self.valid_from:
            raise ValueError("Validity end must be after validity start")
        return self


class AviationDraftWrite(AviationContent):
    id: UUID
    expected_revision: Annotated[int, Field(strict=True, ge=0)]


class AviationDraftRead(AviationContent):
    id: UUID
    revision: int
    actor_id: str
    actor_name: str
    updated_at: UtcDateTime
    state: Literal["draft"] = "draft"
    time_basis: Literal["staff_supplied"] = "staff_supplied"


class AviationDraftList(BaseModel):
    drafts: list[AviationDraftRead]


class AviationRevisionRead(AviationContent):
    revision: int
    actor_id: str
    actor_name: str
    recorded_at: UtcDateTime


class AviationHistory(BaseModel):
    revisions: list[AviationRevisionRead]


class ProductWriteBody(RootModel[ProductWrite]):
    """A product save: a forecast, bulletin or outlook, discriminated by kind."""


class ProductPreviewBody(RootModel[ProductPreviewInput]):
    """A draft product to validate or render as a PDF preview, discriminated by kind."""
