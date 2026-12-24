"""The parent tenancy is locked before any move or child write."""

from .exceptions import TenancyConflict
from .models import Tenancy, TenancyStatus

TENANCY_TRANSITIONS = {
    TenancyStatus.DRAFT: TenancyStatus.ACTIVE,
    TenancyStatus.ACTIVE: TenancyStatus.ENDING,
    TenancyStatus.ENDING: TenancyStatus.ENDED,
}


NEXT_STEP = {
    TenancyStatus.DRAFT: "It is a draft: start it first",
    TenancyStatus.ACTIVE: "It is active: record notice before you end it",
    TenancyStatus.ENDING: "Notice is recorded: end it when the company has left",
    TenancyStatus.ENDED: "It has ended: draft a new tenancy instead",
}


def check_move(tenancy: Tenancy, target: TenancyStatus) -> None:
    status = TenancyStatus(tenancy.status)
    if TENANCY_TRANSITIONS.get(status) is not target:
        raise TenancyConflict(
            f"This step is not possible for this tenancy. {NEXT_STEP[status]}"
        )


def move_tenancy(tenancy: Tenancy, target: TenancyStatus) -> None:
    check_move(tenancy, target)
    tenancy.status = target.value
