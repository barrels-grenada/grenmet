from typing import Annotated

from fastapi import Depends

from src.organisations.dependencies import (
    OrgContext,
    require_org_any_permission,
    require_org_app,
    require_org_permission,
)
from src.organisations.models import MembershipRole

Mine = Annotated[
    OrgContext, Depends(require_org_app("guarding", MembershipRole.MEMBER))
]
BoardReader = Annotated[
    OrgContext, Depends(require_org_permission("guarding.board.read"))
]
PeopleReader = Annotated[
    OrgContext, Depends(require_org_permission("guarding.people.read"))
]
DutyWriter = Annotated[
    OrgContext, Depends(require_org_permission("guarding.duties.write"))
]
DutyAssigner = Annotated[
    OrgContext, Depends(require_org_permission("guarding.duties.assign"))
]
RoundWriter = Annotated[
    OrgContext, Depends(require_org_permission("guarding.rounds.write"))
]
ReportWriter = Annotated[
    OrgContext, Depends(require_org_permission("guarding.reports.write"))
]
#: Everybody who writes reports reads their own; the service narrows it.
ReportReader = Annotated[
    OrgContext,
    Depends(
        require_org_any_permission(("guarding.reports.read", "guarding.reports.write"))
    ),
]
ReportLinker = Annotated[
    OrgContext, Depends(require_org_permission("guarding.reports.link"))
]
ReportCloser = Annotated[
    OrgContext, Depends(require_org_permission("guarding.reports.close"))
]
ShiftStarter = Annotated[
    OrgContext, Depends(require_org_permission("guarding.shifts.start"))
]
ShiftHander = Annotated[
    OrgContext, Depends(require_org_permission("guarding.shifts.handover"))
]
ShiftAccepter = Annotated[
    OrgContext, Depends(require_org_permission("guarding.shifts.accept"))
]
SetupReader = Annotated[
    OrgContext, Depends(require_org_permission("guarding.setup.read"))
]
SetupManager = Annotated[
    OrgContext, Depends(require_org_permission("guarding.setup.manage"))
]
