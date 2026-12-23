from typing import Annotated

from fastapi import Depends

from src.organisations.dependencies import OrgContext, require_org_permission

UnitReader = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.units.read"))
]
UnitCreator = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.units.create"))
]
UnitEditor = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.units.update"))
]
TenantReader = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.tenants.read"))
]
TenantCreator = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.tenants.create"))
]
TenantEditor = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.tenants.update"))
]
LeaseReader = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.leases.read"))
]
LeaseCreator = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.leases.create"))
]
DocumentReader = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.documents.read"))
]
DocumentWriter = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.documents.attach"))
]
TemplateReader = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.templates.read"))
]
CheckReader = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.handovers.read"))
]
CheckCreator = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.handovers.create"))
]
CheckEditor = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.handovers.update"))
]
CheckSigner = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.handovers.sign"))
]
ItemReader = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.items.read"))
]
ItemIssuer = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.items.issue"))
]
ItemReceiver = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.items.return"))
]
UnitRemover = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.units.delete"))
]
LeaseActivator = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.leases.activate"))
]
LeaseNotifier = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.leases.notice"))
]
LeaseCloser = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.leases.end"))
]
PersonExporter = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.people.export"))
]
TemplateCreator = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.templates.create"))
]
