from typing import Annotated

from fastapi import Depends

from src.organisations.dependencies import (
    OrgContext,
    require_org_any_permission,
    require_org_app,
    require_org_permission,
)

ReadKeys = Annotated[OrgContext, Depends(require_org_permission("fleet.keys.read"))]
WriteKeys = Annotated[OrgContext, Depends(require_org_permission("fleet.keys.write"))]
SignOut = Annotated[OrgContext, Depends(require_org_permission("fleet.keys.sign_out"))]
Mine = Annotated[OrgContext, Depends(require_org_app("fleet"))]
Withdraw = Annotated[
    OrgContext, Depends(require_org_permission("fleet.keys.hand_over"))
]
TakeBack = Annotated[
    OrgContext, Depends(require_org_permission("fleet.keys.take_back"))
]
Lost = Annotated[OrgContext, Depends(require_org_permission("fleet.keys.report_lost"))]
RetireKey = Annotated[OrgContext, Depends(require_org_permission("fleet.keys.retire"))]

ReadVehicles = Annotated[
    OrgContext, Depends(require_org_permission("fleet.vehicles.read"))
]
WriteVehicles = Annotated[
    OrgContext, Depends(require_org_permission("fleet.vehicles.write"))
]
Check = Annotated[OrgContext, Depends(require_org_permission("fleet.vehicles.check"))]
Block = Annotated[OrgContext, Depends(require_org_permission("fleet.vehicles.block"))]
Release = Annotated[
    OrgContext, Depends(require_org_permission("fleet.vehicles.release"))
]
RetireVehicle = Annotated[
    OrgContext, Depends(require_org_permission("fleet.vehicles.retire"))
]
ReadDefects = Annotated[
    OrgContext, Depends(require_org_permission("fleet.defects.read"))
]
Report = Annotated[OrgContext, Depends(require_org_permission("fleet.defects.report"))]
Repair = Annotated[OrgContext, Depends(require_org_permission("fleet.defects.repair"))]
Order = Annotated[OrgContext, Depends(require_org_permission("fleet.defects.order"))]

HandOver = Annotated[
    OrgContext,
    Depends(
        require_org_any_permission(("fleet.keys.hand_over", "fleet.keys.sign_out"))
    ),
]
