"""API shapes of Barrels Parking (never the ORM models; ADR-0025)."""

from src.models import BaseModel
from src.organisations.models import MembershipRole


class CarparkMyOrganisation(BaseModel):
    """An organisation the caller belongs to that has Barrels Parking (the picker)."""

    id: str
    name: str
    role: MembershipRole


class CarparkOverview(BaseModel):
    """The first screen."""

    organisation_id: str
    organisation_name: str
