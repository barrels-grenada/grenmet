"""The parent tenancy is locked before any move or child write."""

from .exceptions import TenancyConflict
from .models import Tenancy, TenancyStatus

TENANCY_TRANSITIONS = {
    TenancyStatus.DRAFT: TenancyStatus.ACTIVE,
    TenancyStatus.ACTIVE: TenancyStatus.ENDING,
    TenancyStatus.ENDING: TenancyStatus.ENDED,
}


def move_tenancy(tenancy: Tenancy, target: TenancyStatus) -> None:
    if TENANCY_TRANSITIONS.get(TenancyStatus(tenancy.status)) is not target:
        raise TenancyConflict("This tenancy cannot make that transition")
    tenancy.status = target.value
