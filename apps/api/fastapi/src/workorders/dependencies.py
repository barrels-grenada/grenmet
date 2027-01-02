"""Account sessions with one organisation key per action."""

from typing import Annotated

from fastapi import Depends

from src.organisations.dependencies import (
    OrgContext,
    require_org_any_permission,
    require_org_permission,
)

from .register import DOMAIN

OrderReader = Annotated[
    OrgContext, Depends(require_org_permission("workorders.orders.read"))
]
Reporter = Annotated[
    OrgContext, Depends(require_org_permission("workorders.orders.report"))
]
Assigner = Annotated[
    OrgContext, Depends(require_org_permission("workorders.orders.assign"))
]
Editor = Annotated[
    OrgContext, Depends(require_org_permission("workorders.orders.edit"))
]
LineHider = Annotated[
    OrgContext, Depends(require_org_permission("workorders.lines.hide"))
]
Starter = Annotated[
    OrgContext, Depends(require_org_permission("workorders.orders.start"))
]
Pauser = Annotated[
    OrgContext, Depends(require_org_permission("workorders.orders.pause"))
]
Finisher = Annotated[
    OrgContext, Depends(require_org_permission("workorders.orders.complete"))
]
Closer = Annotated[
    OrgContext, Depends(require_org_permission("workorders.orders.close"))
]
Reopener = Annotated[
    OrgContext, Depends(require_org_permission("workorders.orders.reopen"))
]
Canceller = Annotated[
    OrgContext, Depends(require_org_permission("workorders.orders.cancel"))
]
Checker = Annotated[
    OrgContext, Depends(require_org_permission("workorders.checks.tick"))
]
Commenter = Annotated[
    OrgContext, Depends(require_org_permission("workorders.comments.create"))
]
LineWriter = Annotated[
    OrgContext, Depends(require_org_permission("workorders.lines.create"))
]
PhotoWriter = Annotated[
    OrgContext, Depends(require_org_permission("workorders.photos.attach"))
]
AssetReader = Annotated[
    OrgContext, Depends(require_org_permission("workorders.assets.read"))
]
AssetCreator = Annotated[
    OrgContext, Depends(require_org_permission("workorders.assets.create"))
]
AssetEditor = Annotated[
    OrgContext, Depends(require_org_permission("workorders.assets.update"))
]
TemplateReader = Annotated[
    OrgContext, Depends(require_org_permission("workorders.templates.read"))
]
TemplateCreator = Annotated[
    OrgContext, Depends(require_org_permission("workorders.templates.create"))
]
ScheduleReader = Annotated[
    OrgContext, Depends(require_org_permission("workorders.schedules.read"))
]
ScheduleCreator = Annotated[
    OrgContext, Depends(require_org_permission("workorders.schedules.create"))
]
ScheduleEditor = Annotated[
    OrgContext,
    Depends(
        require_org_any_permission(
            ("workorders.schedules.update", "workorders.schedules.end")
        )
    ),
]
#: Anyone who holds at least one key of this product.
Holder = Annotated[
    OrgContext,
    Depends(require_org_any_permission(tuple(p.key for p in DOMAIN.permissions))),
]
