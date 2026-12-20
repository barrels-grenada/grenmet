"""Response schemas of the public forecast and the sector outlook (#3001).

Names, fields and OpenAPI shape are unchanged from when they lived in wxproducts.
"""

from typing import Literal
from uuid import UUID

from pydantic import Field

from src.models import BaseModel, UtcDateTime
from src.product_values import ProductKind


class ForecastSource(BaseModel):
    product_id: UUID
    revision: int
    kind: ProductKind
    issued_at: UtcDateTime
    published_at: UtcDateTime


class ForecastCondition(BaseModel):
    """One display tile: a lucide icon name, a formatted value and its label.

    `value` is the text in GMS's default units. When the tile is a measurement,
    `quantity`, `low` and `high` carry the numbers in WMO storage units (degC,
    knots, metres) so the site can show them in the visitor's unit system.
    """

    icon: str
    value: str
    label: str
    quantity: Literal["temperature", "speed", "height"] | None = None
    low: float | None = None
    high: float | None = None


class ForecastPeriod(BaseModel):
    date: str
    valid_from: UtcDateTime
    valid_to: UtcDateTime
    source: ForecastSource | None = None
    period_key: str = ""
    high: float | None = None
    low: float | None = None
    details: dict[str, str] = Field(default_factory=dict)
    conditions: list[ForecastCondition] = Field(default_factory=list)


class ForecastObservation(BaseModel):
    temperature: float
    source: ForecastSource
    time_basis: Literal["product_issue"] = "product_issue"


class PublicForecast(BaseModel):
    as_of: UtcDateTime
    timezone: Literal["America/Grenada"] = "America/Grenada"
    base_date: str
    periods: list[ForecastPeriod] = Field(min_length=5, max_length=5)
    observation: ForecastObservation | None = None
    # Every current issue for the base date, oldest first; the last one is
    # periods[0]. Lets the public site offer earlier issues beside the newest.
    today_issues: list[ForecastPeriod] = Field(default_factory=list)


# The bulletin form's notice types (`notice` in packages/gms/src/products.ts).
BulletinNoticeType = Literal["Information", "Advisory", "All clear"]


class SectorOutlookItem(BaseModel):
    """One alert or warning that applies to the coming days, with its sectors."""

    source: Literal["CAP", "Bulletin"]
    title: str
    product: str
    colour: Literal["green", "yellow", "orange", "red"] | None = None
    likelihood: str | None = None
    impact: str | None = None
    impacts: str
    response: str
    valid_from: UtcDateTime | None = None
    valid_to: UtcDateTime | None = None
    reference: str
    # Where the full text lives: a CAP warning's identifier or a bulletin's id.
    identifier: str | None = None
    product_id: UUID | None = None
    # Known sectors, in menu order. Empty means untagged: affects everyone.
    sectors: list[str]
    affects_everyone: bool
    # A bulletin's notice type as its form stored it; null for CAP warnings and
    # for values the form no longer offers. "All clear" is information, not an
    # alert in effect (owner decision, 30 Oct 2026).
    notice_type: BulletinNoticeType | None = None


class SectorOutlook(BaseModel):
    as_of: UtcDateTime
    window_start: UtcDateTime
    window_end: UtcDateTime
    # False when a source (CAP or bulletins) could not be read: the site must
    # say so, never show an all-clear.
    complete: bool
    items: list[SectorOutlookItem]
