from typing import Annotated

from fastapi import Depends

from src.organisations.dependencies import (
    OrgContext,
    require_org_any_permission,
    require_org_permission,
)

ListLevels = Annotated[
    OrgContext,
    # The team's roles hold only grant-only keys, so they read the levels with their own.
    Depends(
        require_org_any_permission(("passes.levels.read", "passes.applications.read"))
    ),
]
#: Everybody with a pass role, or an owner or administrator, who can apply.
Holder = ListLevels
SaveLevel = Annotated[OrgContext, Depends(require_org_permission("passes.levels.save"))]
Submit = Annotated[
    OrgContext, Depends(require_org_permission("passes.applications.submit"))
]
ExportOwn = Annotated[
    OrgContext, Depends(require_org_permission("passes.applications.export"))
]
Reader = Annotated[
    OrgContext, Depends(require_org_permission("passes.applications.read"))
]
Resubmit = Annotated[
    OrgContext, Depends(require_org_permission("passes.applications.resubmit"))
]
Approve = Annotated[
    OrgContext, Depends(require_org_permission("passes.applications.approve"))
]
Refuse = Annotated[
    OrgContext, Depends(require_org_permission("passes.applications.refuse"))
]
ReturnApplication = Annotated[
    OrgContext, Depends(require_org_permission("passes.applications.return"))
]
ReportLoss = Annotated[OrgContext, Depends(require_org_permission("passes.cards.lost"))]
Revoke = Annotated[OrgContext, Depends(require_org_permission("passes.cards.revoke"))]
ReturnCard = Annotated[
    OrgContext, Depends(require_org_permission("passes.cards.return"))
]
Issue = Annotated[OrgContext, Depends(require_org_permission("passes.cards.issue"))]
Check = Annotated[OrgContext, Depends(require_org_permission("passes.cards.check"))]
IssueVisitor = Annotated[
    OrgContext, Depends(require_org_permission("passes.visitors.issue"))
]
ReturnVisitor = Annotated[
    OrgContext, Depends(require_org_permission("passes.visitors.return"))
]
ListVisitors = Annotated[
    OrgContext, Depends(require_org_permission("passes.visitors.read"))
]
