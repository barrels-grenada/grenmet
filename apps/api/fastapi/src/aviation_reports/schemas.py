from datetime import UTC, datetime
from typing import Annotated, Literal, Self

from pydantic import (
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from src.models import BaseModel, UtcDateTime

AviationKind = Literal["METAR", "SPECI", "TAF"]


# The fields and checks mirror ``wxproducts.schemas.AviationContent`` (the draft
# body) until the drafts move here; the contract shows them inline.
class AviationValidationRequest(BaseModel):
    """A coded message to check; same fields as a draft, nothing is saved."""

    model_config = ConfigDict(extra="forbid")
    kind: AviationKind
    station: Annotated[str, StringConstraints(pattern=r"^[A-Z]{4}$")]
    message: Annotated[str, StringConstraints(min_length=1, max_length=6000)]
    observed_at: UtcDateTime | None = None
    issued_at: UtcDateTime | None = None
    valid_from: UtcDateTime | None = None
    valid_to: UtcDateTime | None = None
    previous_message: Annotated[str, StringConstraints(max_length=6000)] | None = Field(
        default=None,
        description=(
            "The preceding METAR or SPECI. For a SPECI it is compared with the "
            "Annex 3 App. 3 2.3 criteria (advisory warnings)."
        ),
    )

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


class AviationIssue(BaseModel):
    """One coded-message finding. `error` is a code violation; `warning` is practice."""

    severity: Literal["error", "warning"]
    code: str
    group: str | None = None
    message: str
    rule: str


class AviationValidationResponse(BaseModel):
    valid: bool
    issues: list[AviationIssue] = Field(default_factory=list)
