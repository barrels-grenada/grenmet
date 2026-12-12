from datetime import date
from typing import Annotated
from uuid import UUID

from pydantic import Field, model_validator

from src.janitorial.ids import INT_MAX
from src.models import BaseModel

Revision = Annotated[int, Field(ge=1, le=INT_MAX)]
OrganisationSlug = Annotated[str, Field(min_length=1, max_length=100)]


class JanitorialSiteContractor(BaseModel):
    contractorId: UUID
    contractorName: str
    startsOn: date
    endsOn: date | None
    revision: int


class JanitorialSiteLinks(BaseModel):
    siteId: int
    siteCode: str
    revision: int
    # The platform organisation that is the client of the site; null until set.
    clientOrganisationId: str | None
    clientOrganisationSlug: str | None
    contractors: list[JanitorialSiteContractor]


class SiteClientSet(BaseModel):
    # null removes the client from the site.
    organisationSlug: OrganisationSlug | None
    expectedRevision: Revision


class SiteContractorSet(BaseModel):
    startsOn: date
    endsOn: date | None = None
    # Required when the contractor is already linked to the site (409 if stale);
    # ignored when the link is created.
    expectedRevision: Revision | None = None

    @model_validator(mode="after")
    def _ordered(self) -> SiteContractorSet:
        if self.endsOn is not None and self.endsOn < self.startsOn:
            raise ValueError("endsOn cannot be before startsOn")
        return self
