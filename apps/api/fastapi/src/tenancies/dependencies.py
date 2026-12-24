from typing import Annotated

from fastapi import Depends

from src.auth import privileged_mfa
from src.dependencies import SessionDep, TokenDep
from src.organisations.dependencies import (
    OrgContext,
    require_org_any_permission,
    require_org_permission,
)

#: Everybody with a tenancy role: each role holds at least one of these.
Holder = Annotated[
    OrgContext,
    Depends(
        require_org_any_permission(
            (
                "tenancies.leases.read",
                "tenancies.people.export",
                "tenancies.templates.read",
                "tenancies.tenants.read",
                "tenancies.units.read",
            )
        )
    ),
]
UnitReader = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.units.read"))
]
UnitCreator = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.units.create"))
]
UnitEditor = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.units.update"))
]
UnitRemover = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.units.delete"))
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
ContactReader = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.contacts.read"))
]
ContactEditor = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.contacts.update"))
]
LeaseReader = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.leases.read"))
]
LeaseCreator = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.leases.create"))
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
DocumentReader = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.documents.read"))
]
DocumentWriter = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.documents.attach"))
]
DocumentWithdrawer = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.documents.withdraw"))
]
TemplateReader = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.templates.read"))
]
TemplateCreator = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.templates.create"))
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
CheckConfirmer = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.handovers.confirm"))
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
ItemLossReporter = Annotated[
    OrgContext, Depends(require_org_permission("tenancies.items.lost"))
]


async def _require_person_exporter(
    session: SessionDep,
    token: TokenDep,
    org: Annotated[
        OrgContext, Depends(require_org_permission("tenancies.people.export"))
    ],
) -> OrgContext:
    """Needs a session that passed two-step sign-in.

    ``risk="elevated"`` cannot say it: that check reads global roles only, so an
    organisation key never carries it (``tests/auth/test_two_step_keys.py``)."""
    await privileged_mfa.require_mfa_session(session, org.user, token=token)
    return org


PersonExporter = Annotated[OrgContext, Depends(_require_person_exporter)]
