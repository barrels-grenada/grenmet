from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Query, Response
from fastapi import status as http_status
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import Request

from src.auth import step_up
from src.auth.models import User
from src.dependencies import (
    OwnAccountAnyUser,
    RateLimitedOwnAccountAnyUser,
    SessionDep,
    TokenDep,
    require_global_permission,
    require_global_permission_step_up,
)
from src.models import ApiError
from src.openapi_responses import (
    AUTHENTICATED,
    BAD_REQUEST,
    CONFLICT,
    NOT_FOUND,
    RateLimitedBody,
)
from src.organisations.dependencies import (
    EventsOrgAdmin,
    EventsOrgMember,
    EventsOrgTeamManager,
    OrgAdmin,
    OrgMember,
)
from src.pagination import PaginationDep
from src.rate_limit import account_address, limiter

from . import (
    admin_members,
    api_key_scopes,
    api_keys,
    entitlements,
    members,
    people_report,
    service,
    sites,
    team,
    verification,
)
from .api_key_auth import ApiKeyCaller
from .exceptions import MemberRemovalConflictError, OrganisationNotFoundError
from .models import (
    Membership,
    MembershipRole,
    MembershipStatus,
    OrganisationKind,
    OrganisationStatus,
    PlatformOrganisation,
)
from .schemas import (
    ApiKeyCreate,
    ApiKeyCreated,
    ApiKeyInfoPublic,
    ApiKeyListPublic,
    ApiKeyPublic,
    ApiKeyRotate,
    ApiKeyScopeCatalogue,
    AppEntitlementUpdate,
    AppOptionPublic,
    CurrentOrganisationPublic,
    GrantRevokePublic,
    InvitationAccept,
    InvitationCreate,
    InvitationPublic,
    MemberEventsAccessRevokedPublic,
    MemberListPublic,
    MemberPublic,
    MemberRoleUpdate,
    MembershipGrantCreate,
    MembershipGrantPublic,
    MyMembershipPublic,
    OrganisationAdminDetail,
    OrganisationAdminListPublic,
    OrganisationAdminPublic,
    OrganisationAppPublic,
    OrganisationPeoplePublic,
    OrganisationSummary,
    PeopleReportPublic,
    PlatformMemberAdd,
    PlatformMemberRemove,
    PlatformMemberRoleUpdate,
    PlatformOrganisationCreate,
    PlatformOrganisationUpdate,
    PublicSiteAdmin,
    PublicSiteCreate,
    PublicSiteListPublic,
    PublicSitePublic,
    PublicSiteUpdate,
    RoleBundlePublic,
    TeamCapabilitiesPublic,
    TeamMemberListPublic,
    VerificationDecision,
)

router = APIRouter(prefix="/organisations", tags=["organisations"])

MANAGE_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND, **CONFLICT}

# Control plane: one global key per action, held by a superuser implicitly (#3424 B4).
# A holder who is not a superuser needs a second factor; the writes that were
# StepUpAdminUser still need a fresh step-up.
PlatformReader = Annotated[
    User, Depends(require_global_permission("organisations.platform.read"))
]
PlatformManager = Annotated[
    User, Depends(require_global_permission("organisations.platform.manage"))
]
PlatformManagerStepUp = Annotated[
    User, Depends(require_global_permission_step_up("organisations.platform.manage"))
]
PeopleReporter = Annotated[
    User, Depends(require_global_permission("organisations.people_report.read"))
]
SitesManager = Annotated[
    User, Depends(require_global_permission("organisations.sites.manage"))
]
ApiKeyReader = Annotated[
    User, Depends(require_global_permission("organisations.api_keys.read"))
]
ApiKeyRevoker = Annotated[
    User, Depends(require_global_permission_step_up("organisations.api_keys.revoke"))
]


@router.get(
    "/mine",
    response_model=list[MyMembershipPublic],
    status_code=200,
    summary="List my organisations",
    description=(
        "The signed-in person's active organisation memberships, each with an "
        "organisation summary, ordered by organisation name."
    ),
    responses={**AUTHENTICATED},
)
async def list_mine(*, session: SessionDep, current_user: OwnAccountAnyUser) -> Any:
    rows = await service.list_my_memberships(session, current_user.id)
    return [
        MyMembershipPublic(
            membership_id=membership.id,
            role=MembershipRole(membership.role),
            status=MembershipStatus(membership.status),
            joined_at=membership.created_at,
            organisation=OrganisationSummary.model_validate(
                organisation, from_attributes=True
            ),
        )
        for membership, organisation in rows
    ]


@router.get(
    "/current",
    response_model=CurrentOrganisationPublic,
    status_code=200,
    summary="Read the active organisation",
    description=(
        "The organisation named by the X-Barrels-Organisation header and the "
        "caller's role in it. 400 when the header is missing; 404 when the "
        "organisation is unknown or the caller is not an active member; 403 "
        "when the organisation is suspended."
    ),
    responses={**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND},
)
async def get_current(*, context: OrgMember) -> Any:
    return CurrentOrganisationPublic(
        organisation=OrganisationSummary.model_validate(
            context.organisation, from_attributes=True
        ),
        role=context.role,
    )


# ── Public sites (ADR-0025 N1/N2) ────────────────────────────────────────────


@router.get(
    "/public/sites/{site_key}",
    response_model=PublicSitePublic,
    summary="Read a public site",
    description=(
        "What a public website needs to render its forms: its name, which forms "
        "it accepts and its Turnstile site key. 404 when the key is unknown or "
        "its organisation is suspended. Never returns a secret."
    ),
    responses={**NOT_FOUND},
)
async def get_public_site(
    *, session: SessionDep, site_key: Annotated[str, Path(max_length=40)]
) -> Any:
    site = await sites.require_public_site(session, site_key)
    return PublicSitePublic(
        key=site.key,
        name=site.name,
        accepts_contact=site.accepts_contact,
        accepts_subscriptions=site.accepts_subscriptions,
        turnstile_site_key=site.turnstile_site_key,
    )


@router.get(
    "/org/sites",
    response_model=PublicSiteListPublic,
    summary="List my organisation's public sites",
    description=(
        "The public sites of the organisation in X-Barrels-Organisation. Admins "
        "and owners only. Secrets are never returned."
    ),
    responses={**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND},
)
async def list_org_sites(*, session: SessionDep, context: OrgAdmin) -> Any:
    rows = await sites.list_sites(session, organisation_id=context.organisation_id)
    return PublicSiteListPublic(data=[sites.to_admin(r) for r in rows], count=len(rows))


@router.get(
    "/admin/sites",
    response_model=PublicSiteListPublic,
    summary="List public sites",
    description=(
        "Control plane, needs a platform key: every public site, or one "
        "organisation's with `organisation_id`."
    ),
    responses={**AUTHENTICATED},
)
async def list_admin_sites(
    *,
    session: SessionDep,
    _admin: PlatformReader,
    organisation_id: Annotated[str | None, Query(max_length=100)] = None,
) -> Any:
    rows = await sites.list_sites(session, organisation_id=organisation_id)
    return PublicSiteListPublic(data=[sites.to_admin(r) for r in rows], count=len(rows))


@router.get(
    "/admin/people-report",
    response_model=PeopleReportPublic,
    summary="People report",
    description=(
        "Control plane, needs `organisations.people_report.read` (superusers only by "
        "default). Per organisation: counts and account ids of memberships, employment "
        "without membership, leavers with an active membership, contact links and "
        "legacy role assignments (ADR-0088). Never names, emails or contact ids."
    ),
    responses={**AUTHENTICATED},
)
async def get_people_report(*, session: SessionDep, _admin: PeopleReporter) -> Any:
    rows = await people_report.build_people_report(session)
    data = [OrganisationPeoplePublic(**vars(r)) for r in rows]
    return PeopleReportPublic(data=data, count=len(data))


@router.post(
    "/admin/sites",
    response_model=PublicSiteAdmin,
    status_code=http_status.HTTP_201_CREATED,
    summary="Create a public site",
    description=(
        "Control plane, needs a platform key. The key is permanent. A Turnstile "
        "secret is stored encrypted and never returned; 503 when secret "
        "storage is not configured. 409 when the key is taken."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND, **CONFLICT},
)
async def create_admin_site(
    *,
    session: SessionDep,
    admin: SitesManager,
    token: TokenDep,
    payload: PublicSiteCreate,
) -> Any:
    if payload.turnstile_secret:
        # ADR-0070: writing an organisation secret needs a fresh step-up.
        await step_up.require_step_up(session, admin, token)
    site = await sites.create_site(session, admin, payload)
    await session.commit()
    await session.refresh(site)
    return sites.to_admin(site)


@router.patch(
    "/admin/sites/{site_id}",
    response_model=PublicSiteAdmin,
    summary="Update a public site",
    description=(
        "Control plane, needs a platform key. Only the fields sent change; `null` "
        "clears a nullable setting, including the Turnstile secret."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def update_admin_site(
    *,
    session: SessionDep,
    admin: SitesManager,
    token: TokenDep,
    site_id: str,
    payload: PublicSiteUpdate,
) -> Any:
    if "turnstile_secret" in payload.model_fields_set:
        # ADR-0070: writing or clearing an organisation secret needs a fresh step-up.
        await step_up.require_step_up(session, admin, token)
    site = await sites.update_site(session, admin, site_id, payload)
    await session.commit()
    await session.refresh(site)
    return sites.to_admin(site)


# ── API keys (PF5, ADR-0029) ─────────────────────────────────────────────────

KEY_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}


GRANT_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND, **CONFLICT}


@router.get(
    "/org/role-bundles",
    response_model=list[RoleBundlePublic],
    summary="List role bundles my organisation can grant",
    description=(
        "Bundles of the products the organisation is entitled to. `grantable` is "
        "true when the caller holds every permission in the bundle and the "
        "product's team-manage permission. Needs a team-manage permission "
        "(owners and admins hold it)."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def list_role_bundles(
    *, session: SessionDep, context: EventsOrgTeamManager
) -> Any:
    return await team.list_bundles(session, context)


@router.get(
    "/org/team/me",
    response_model=TeamCapabilitiesPublic,
    summary="My team capabilities",
    description=(
        "The caller's organisation role, the products whose team-manage "
        "permission they hold, and whether they are an admin or owner. Any "
        "member may read it; plain members get an empty product list."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def my_team_capabilities(*, session: SessionDep, context: EventsOrgMember) -> Any:
    return await team.my_capabilities(session, context)


@router.get(
    "/org/team/members",
    response_model=TeamMemberListPublic,
    summary="List the team roster",
    description=(
        "Active members with their live role grants, limited to the products the "
        "caller manages. Display names only. Needs a team-manage permission "
        "(owners and admins hold it)."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def list_team_members(
    *, session: SessionDep, context: EventsOrgTeamManager, pagination: PaginationDep
) -> Any:
    return await team.list_roster(session, context, pagination)


@router.get(
    "/org/members/{membership_id}/grants",
    response_model=list[MembershipGrantPublic],
    summary="List a member's role grants",
    description="Live grants only (not revoked, not expired). Display names only.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def list_member_grants(
    *, session: SessionDep, context: EventsOrgTeamManager, membership_id: str
) -> Any:
    return await team.list_member_grants(session, context, membership_id=membership_id)


@router.get(
    "/org/members/{membership_id}/issued-grants",
    response_model=list[MembershipGrantPublic],
    summary="List live grants a member issued",
    description=(
        "For reviewing a demoted member's handouts. Direct grants only: grants made "
        "by the people they granted to are not followed. Removing a member revokes "
        "them automatically; a demotion does not. Admins and owners only."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def list_issued_grants(
    *, session: SessionDep, context: EventsOrgAdmin, membership_id: str
) -> Any:
    return await team.list_issued(session, context, membership_id=membership_id)


@router.post(
    "/org/members/{membership_id}/grants",
    response_model=MembershipGrantPublic,
    status_code=http_status.HTTP_201_CREATED,
    summary="Grant a role bundle to a member",
    description=(
        "Grant-only roles require an owner with two-step sign-in instead of the bundle. "
        "Otherwise you must hold every permission in the bundle and its product's "
        "team-manage permission, you cannot change your own roles (403), and the "
        "grant cannot outlast your own access (422). `expires_at` is UTC and must "
        "be in the future. 409 when the member already holds the role or another "
        "request changed it at the same time."
    ),
    responses={**GRANT_ERRORS},
)
async def grant_member_role(
    *,
    session: SessionDep,
    context: EventsOrgTeamManager,
    membership_id: str,
    payload: MembershipGrantCreate,
    token: TokenDep,
) -> Any:
    return await team.run_and_commit(
        session,
        team.grant(
            session,
            context,
            membership_id=membership_id,
            role_key=payload.role_key,
            expires_at=payload.expires_at,
            token=token,
        ),
    )


@router.post(
    "/org/grants/{grant_id}/revoke",
    response_model=GrantRevokePublic,
    summary="Revoke a role grant",
    description=(
        "Grant-only roles require an owner with two-step sign-in. Otherwise "
        "needs the bundle's permissions and its product's team-manage permission. "
        "Nobody can revoke their own grant (403). Revoking an already revoked grant "
        "returns it unchanged. Grants that depended on it, through the members it was "
        "granted to, are revoked too; ``cascaded_revocations`` counts them. Revoking a "
        "team grant can end the grants its holder issued. 409 when the cascade would end "
        "more than 200 roles."
    ),
    responses={
        **GRANT_ERRORS,
        403: {
            "model": ApiError,
            "description": (
                "Lacks the bundle's permissions or the product's team-manage "
                "permission, or the grant is the caller's own"
            ),
        },
    },
)
async def revoke_member_grant(
    *,
    session: SessionDep,
    context: EventsOrgTeamManager,
    grant_id: str,
    token: TokenDep,
) -> Any:
    return await team.run_and_commit(
        session, team.revoke(session, context, grant_id=grant_id, token=token)
    )


@router.get(
    "/org/api-key-scopes",
    response_model=ApiKeyScopeCatalogue,
    summary="List API key scopes",
    description="Every scope an API key can hold. Admins and owners only.",
    responses={**KEY_ERRORS},
)
async def list_api_key_scopes(*, _context: OrgAdmin) -> Any:
    return ApiKeyScopeCatalogue(scopes=api_key_scopes.all_scopes())


@router.post(
    "/org/api-keys",
    response_model=ApiKeyCreated,
    status_code=http_status.HTTP_201_CREATED,
    summary="Create an API key",
    description=(
        "Admins and owners only. The response holds the only copy of the "
        "secret. 422 for an unknown scope; 403 when the organisation is not "
        "entitled to a scope's product. Lifetime defaults to 90 days, at most "
        "one year."
    ),
    responses={**KEY_ERRORS},
)
async def create_api_key(
    *, session: SessionDep, context: OrgAdmin, payload: ApiKeyCreate
) -> Any:
    key, secret = await api_keys.create_key(
        session, context.user, organisation_id=context.organisation_id, payload=payload
    )
    await session.commit()
    return ApiKeyCreated(
        **ApiKeyPublic.model_validate(key, from_attributes=True).model_dump(),
        secret=secret,
    )


@router.get(
    "/org/api-keys",
    response_model=ApiKeyListPublic,
    summary="List my organisation's API keys",
    description=(
        "Admins and owners only, newest first. Shows the public prefix, never "
        "the secret."
    ),
    responses={**KEY_ERRORS},
)
async def list_org_api_keys(
    *, session: SessionDep, context: OrgAdmin, pagination: PaginationDep
) -> Any:
    rows, total = await api_keys.list_keys(
        session,
        organisation_id=context.organisation_id,
        skip=pagination.skip,
        limit=pagination.limit,
    )
    return ApiKeyListPublic(
        data=[ApiKeyPublic.model_validate(r, from_attributes=True) for r in rows],
        count=total,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/org/api-keys/{key_id}/rotate",
    response_model=ApiKeyCreated,
    status_code=http_status.HTTP_201_CREATED,
    summary="Rotate an API key",
    description=(
        "Issues a successor with the same name and scopes and returns its "
        "secret once. The old key stops working after `overlap_hours` (default "
        "24; 0 revokes it now). 409 when the key is already revoked or expired."
    ),
    responses={**KEY_ERRORS, **CONFLICT},
)
async def rotate_api_key(
    *,
    session: SessionDep,
    context: OrgAdmin,
    key_id: Annotated[str, Path(max_length=100)],
    payload: ApiKeyRotate,
) -> Any:
    key, secret = await api_keys.rotate_key(
        session,
        context.user,
        organisation_id=context.organisation_id,
        key_id=key_id,
        payload=payload,
    )
    await session.commit()
    return ApiKeyCreated(
        **ApiKeyPublic.model_validate(key, from_attributes=True).model_dump(),
        secret=secret,
    )


@router.post(
    "/org/api-keys/{key_id}/revoke",
    response_model=ApiKeyPublic,
    summary="Revoke an API key",
    description="Admins and owners only. Takes effect immediately; idempotent.",
    responses={**KEY_ERRORS},
)
async def revoke_org_api_key(
    *,
    session: SessionDep,
    context: OrgAdmin,
    key_id: Annotated[str, Path(max_length=100)],
) -> Any:
    key = await api_keys.revoke_key(
        session,
        context.user,
        key_id=key_id,
        organisation_id=context.organisation_id,
    )
    await session.commit()
    return key


@router.get(
    "/admin/api-keys",
    response_model=ApiKeyListPublic,
    summary="List API keys across organisations",
    description=(
        "Control plane, needs a platform key. Filter with `organisation_id`. Never "
        "returns secrets."
    ),
    responses={**AUTHENTICATED},
)
async def list_admin_api_keys(
    *,
    session: SessionDep,
    _admin: ApiKeyReader,
    pagination: PaginationDep,
    organisation_id: Annotated[str | None, Query(max_length=100)] = None,
) -> Any:
    rows, total = await api_keys.list_keys(
        session,
        organisation_id=organisation_id,
        skip=pagination.skip,
        limit=pagination.limit,
    )
    return ApiKeyListPublic(
        data=[ApiKeyPublic.model_validate(r, from_attributes=True) for r in rows],
        count=total,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/admin/api-keys/{key_id}/revoke",
    response_model=ApiKeyPublic,
    summary="Revoke any organisation's API key",
    description="Control plane, needs a platform key. Takes effect immediately; idempotent.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def revoke_admin_api_key(
    *,
    session: SessionDep,
    admin: ApiKeyRevoker,
    key_id: Annotated[str, Path(max_length=100)],
) -> Any:
    key = await api_keys.revoke_key(session, admin, key_id=key_id, organisation_id=None)
    await session.commit()
    return key


@router.get(
    "/org/key-info",
    response_model=ApiKeyInfoPublic,
    summary="Describe the calling API key",
    description=(
        "Authenticated with `Authorization: Bearer bk_...` (an organisation API "
        "key, not a user session). Any valid key may call it. 401 for an "
        "unknown, expired or revoked key; 403 for a suspended organisation."
    ),
    responses={**AUTHENTICATED},
)
async def key_info(*, caller: ApiKeyCaller) -> Any:
    return ApiKeyInfoPublic(
        organisation_id=caller.organisation_id,
        key_id=caller.key.id,
        name=caller.key.name,
        key_prefix=caller.key.key_prefix,
        scopes=sorted(caller.scopes),
        expires_at=caller.key.expires_at,
    )


# ── Control plane (C1, needs a platform key) ───────────────────────────────────────


def _admin_row(
    organisation: PlatformOrganisation, member_count: int
) -> OrganisationAdminPublic:
    return OrganisationAdminPublic(
        **OrganisationSummary.model_validate(
            organisation, from_attributes=True
        ).model_dump(),
        active_member_count=member_count,
        created_at=organisation.created_at,
        updated_at=organisation.updated_at,
    )


@router.get(
    "",
    response_model=OrganisationAdminListPublic,
    summary="List every organisation",
    description=(
        "Control-plane list for superusers: all organisations ordered by name, "
        "with active member counts. Filter by `q` (name or slug), `status` and "
        "`kind`."
    ),
    responses={**AUTHENTICATED},
)
async def list_all(
    *,
    session: SessionDep,
    _admin: PlatformReader,
    pagination: PaginationDep,
    q: Annotated[str | None, Query(max_length=100)] = None,
    status: OrganisationStatus | None = None,
    kind: OrganisationKind | None = None,
) -> Any:
    rows, total = await service.admin_list_organisations(
        session,
        skip=pagination.skip,
        limit=pagination.limit,
        query=q,
        status=status,
        kind=kind,
    )
    return OrganisationAdminListPublic(
        data=[_admin_row(org, count) for org, count in rows],
        count=total,
        page=pagination.page,
        size=pagination.size,
    )


@router.get(
    "/{organisation_id}",
    response_model=OrganisationAdminDetail,
    summary="Read any organisation",
    description=(
        "Control-plane detail for superusers: the organisation, its active "
        "member count and app entitlements."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def get_one(
    *, session: SessionDep, _admin: PlatformReader, organisation_id: str
) -> Any:
    return await _admin_detail(session, organisation_id)


async def _admin_detail(
    session: AsyncSession, organisation_id: str
) -> OrganisationAdminDetail:
    organisation, count, apps = await service.admin_get_organisation(
        session, organisation_id
    )
    return OrganisationAdminDetail(
        **_admin_row(organisation, count).model_dump(),
        apps=[
            OrganisationAppPublic(app_key=a.app_key, enabled=a.enabled) for a in apps
        ],
        available_apps=[
            AppOptionPublic(key=option.key, label=option.label)
            for option in entitlements.options()
        ],
    )


# ── Control plane writes (C2, platform key; audited as platform_organisation) ──

WRITE_ERRORS = {**AUTHENTICATED, **NOT_FOUND, **CONFLICT}


@router.post(
    "",
    response_model=OrganisationAdminDetail,
    status_code=201,
    summary="Create an organisation",
    description=(
        "Needs `organisations.platform.manage`. Creates an organisation of kind barrels, client or "
        "business with an immutable org_<hex> id. The slug is derived from the "
        "name unless given; 409 when a given slug is taken."
    ),
    responses={**AUTHENTICATED, **CONFLICT},
)
async def create_one(
    *, session: SessionDep, admin: PlatformManager, payload: PlatformOrganisationCreate
) -> Any:
    organisation = await service.admin_create_organisation(
        session, admin, name=payload.name, kind=payload.kind, slug=payload.slug
    )
    organisation_id = organisation.id
    await session.commit()
    return await _admin_detail(session, organisation_id)


@router.patch(
    "/{organisation_id}",
    response_model=OrganisationAdminDetail,
    summary="Edit an organisation",
    description=(
        "Needs `organisations.platform.manage`. Changes name, slug, kind or status (active or "
        "suspended). A suspended organisation is refused by every "
        "organisation-scoped route. Sending `status` needs a fresh step-up "
        "(403 `step_up_required`); a name, slug or kind change does not. "
        "409 when the slug is taken."
    ),
    responses=WRITE_ERRORS,
)
async def update_one(
    *,
    session: SessionDep,
    admin: PlatformManager,
    token: TokenDep,
    organisation_id: str,
    payload: PlatformOrganisationUpdate,
) -> Any:
    if "status" in payload.model_fields_set:
        # ADR-0070: suspending or reactivating decides who can sign in to the
        # organisation, so it needs a fresh step-up. Name, slug and kind do not.
        await step_up.require_step_up(session, admin, token)
    await service.admin_update_organisation(
        session,
        admin,
        organisation_id,
        name=payload.name,
        slug=payload.slug,
        status=payload.status,
        kind=payload.kind,
    )
    await session.commit()
    return await _admin_detail(session, organisation_id)


@router.post(
    "/{organisation_id}/verify",
    response_model=OrganisationAdminDetail,
    summary="Verify an organisation",
    description=(
        "Needs `organisations.platform.manage`. Sets verified_at and records the reason in the "
        "organisation's history. Events shows its organiser as verified and "
        "notifies its owners. Needs an MFA session and a fresh step-up (403 `step_up_required`). "
        "409 when already verified or suspended."
    ),
    responses=WRITE_ERRORS,
)
async def verify_one(
    *,
    session: SessionDep,
    admin: PlatformManagerStepUp,
    organisation_id: str,
    payload: VerificationDecision,
) -> Any:
    # One approval path: the same write and side effects as the Events queue.
    await service.decide_verification(
        session,
        admin,
        organisation_id,
        verified=True,
        reason=payload.reason,
    )
    await session.commit()
    verification.clear_cache(organisation_id)
    return await _admin_detail(session, organisation_id)


@router.post(
    "/{organisation_id}/unverify",
    response_model=OrganisationAdminDetail,
    summary="Remove an organisation's verification",
    description=(
        "Needs `organisations.platform.manage`. Clears verified_at and records the reason. Needs a "
        "fresh step-up (403 `step_up_required`). 409 when the organisation is "
        "not verified."
    ),
    responses=WRITE_ERRORS,
)
async def unverify_one(
    *,
    session: SessionDep,
    admin: PlatformManagerStepUp,
    organisation_id: str,
    payload: VerificationDecision,
) -> Any:
    # One approval path: the same write and side effects as the Events queue.
    await service.decide_verification(
        session,
        admin,
        organisation_id,
        verified=False,
        reason=payload.reason,
    )
    await session.commit()
    verification.clear_cache(organisation_id)
    return await _admin_detail(session, organisation_id)


@router.put(
    "/{organisation_id}/apps/{app_key}",
    response_model=OrganisationAdminDetail,
    summary="Enable or disable an app for an organisation",
    description=(
        "Needs `organisations.platform.manage`. Sets the organisation's entitlement to a registered "
        "app. Needs a fresh step-up (403 `step_up_required`). 422 when the app "
        "key is not in the app registry."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def set_app(
    *,
    session: SessionDep,
    admin: PlatformManagerStepUp,
    organisation_id: str,
    app_key: str,
    payload: AppEntitlementUpdate,
) -> Any:
    await service.admin_set_app(
        session, admin, organisation_id, app_key, enabled=payload.enabled
    )
    await session.commit()
    return await _admin_detail(session, organisation_id)


@router.get(
    "/{organisation_id}/admin/members",
    response_model=MemberListPublic,
    summary="List any organisation's members",
    description=(
        "Needs `organisations.platform.read`. Active members of any organisation, without needing a "
        "membership. The organisation-scoped roster stays admin and owner only."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def list_members_admin(
    *,
    session: SessionDep,
    _admin: PlatformReader,
    organisation_id: str,
    pagination: PaginationDep,
) -> Any:
    await service.admin_get_organisation(session, organisation_id)
    rows, total = await members.list_members_of(session, organisation_id, pagination)
    return MemberListPublic(
        data=[_member(m, u) for m, u in rows],
        count=total,
        page=pagination.page,
        size=pagination.size,
    )


MFA_ERRORS = {
    **AUTHENTICATED,
    **NOT_FOUND,
    **CONFLICT,
    403: {
        "model": ApiError,
        "description": "Superuser with an enrolled authenticator required "
        "(superuser_mfa_required), or the target lacks a verified or "
        "administrator-activated email for an owner/admin role",
    },
}


@router.post(
    "/{organisation_id}/admin/members",
    response_model=MemberPublic,
    status_code=201,
    summary="Add a member to any organisation (audited)",
    description=(
        "Superuser with an enrolled authenticator adds an account (by user id or "
        "email) as member, admin or owner. This is how a superuser enters a "
        "business's data: there is no organisation bypass, so adding yourself "
        "works the same way. A reason is required and recorded with the actor "
        "and target. Owner and admin roles need a verified or "
        "administrator-activated target. Needs a fresh step-up (403 "
        "`step_up_required`). 409 when already a member."
    ),
    responses=MFA_ERRORS,
)
@limiter.limit("30/minute")
async def add_member_admin(
    *,
    request: Request,
    response: Response,
    session: SessionDep,
    admin: PlatformManagerStepUp,
    organisation_id: str,
    payload: PlatformMemberAdd,
) -> Any:
    _ = request, response
    membership, user = await admin_members.add(
        session,
        admin,
        organisation_id,
        user_id=payload.user_id,
        email=payload.email,
        role=payload.role,
        reason=payload.reason,
    )
    result = _member(membership, user)
    await session.commit()
    return result


@router.patch(
    "/{organisation_id}/admin/members/{membership_id}",
    response_model=MemberPublic,
    summary="Change any member's role (audited)",
    description=(
        "Superuser with an enrolled authenticator changes a member's role. "
        "A reason is required. Needs a fresh step-up (403 `step_up_required`). "
        "409 when it would leave the organisation without an owner."
    ),
    responses=MFA_ERRORS,
)
@limiter.limit("30/minute")
async def update_member_admin(
    *,
    request: Request,
    response: Response,
    session: SessionDep,
    admin: PlatformManagerStepUp,
    organisation_id: str,
    membership_id: str,
    payload: PlatformMemberRoleUpdate,
) -> Any:
    _ = request, response
    membership, user = await admin_members.change(
        session,
        admin,
        organisation_id,
        membership_id,
        payload.role,
        reason=payload.reason,
    )
    result = _member(membership, user)
    await session.commit()
    return result


@router.delete(
    "/{organisation_id}/admin/members/{membership_id}",
    status_code=204,
    summary="Remove any member (audited)",
    description=(
        "Superuser with an enrolled authenticator ends a membership. A reason "
        "is required in the body. Needs a fresh step-up (403 `step_up_required`). "
        "409 when it would leave the organisation without an owner."
    ),
    responses=MFA_ERRORS,
)
@limiter.limit("30/minute")
async def delete_member_admin(
    *,
    request: Request,
    response: Response,
    session: SessionDep,
    admin: PlatformManagerStepUp,
    organisation_id: str,
    membership_id: str,
    payload: PlatformMemberRemove,
) -> None:
    _ = request, response
    await team.run_and_commit(
        session,
        admin_members.remove(
            session, admin, organisation_id, membership_id, reason=payload.reason
        ),
        conflict=MemberRemovalConflictError,
    )


# ── Membership management (F4) ───────────────────────────────────────────────


def _require_path_match(context: OrgAdmin, organisation_id: str) -> None:
    """The path must name the organisation the header resolved (no existence leak)."""
    if organisation_id != context.organisation_id:
        raise OrganisationNotFoundError()


def _member(membership: Membership, user: User) -> MemberPublic:
    return MemberPublic(
        membership_id=membership.id,
        user_id=user.id,
        email=user.email,
        full_name=user.full_name,
        role=MembershipRole(membership.role),
        joined_at=membership.created_at,
    )


@router.get(
    "/{organisation_id}/members",
    response_model=MemberListPublic,
    summary="List organisation members",
    description="Active members of the organisation. Admins and owners only.",
    responses=MANAGE_ERRORS,
)
async def list_members(
    *,
    session: SessionDep,
    context: OrgAdmin,
    organisation_id: str,
    pagination: PaginationDep,
) -> Any:
    _require_path_match(context, organisation_id)
    rows, total = await members.list_members(session, context, pagination)
    return MemberListPublic(
        data=[_member(m, u) for m, u in rows],
        count=total,
        page=pagination.page,
        size=pagination.size,
    )


@router.patch(
    "/{organisation_id}/members/{membership_id}",
    response_model=MemberPublic,
    summary="Change a member's role",
    description=(
        "Admins manage members and admins; only owners grant or change the owner "
        "role. 409 when it would leave the organisation without an owner."
    ),
    responses=MANAGE_ERRORS,
)
async def update_member(
    *,
    session: SessionDep,
    context: OrgAdmin,
    organisation_id: str,
    membership_id: str,
    payload: MemberRoleUpdate,
) -> Any:
    _require_path_match(context, organisation_id)
    membership, user = await members.change_role(
        session, context, membership_id, payload.role
    )
    result = _member(membership, user)
    await session.commit()
    return result


@router.delete(
    "/{organisation_id}/members/{membership_id}",
    status_code=204,
    summary="Remove a member, or end their Events access",
    description=(
        "An account session ends the person's membership in the whole organisation "
        "(204). An Events app session ends only their Events access in this "
        "organisation: live events-* roles here and grants they issued for Events "
        "here. The membership, other products, other organisations and their Events "
        "sign-in stay, and the answer is 200 with `scope` `events`. Only owners "
        "remove owners; 409 when it would leave the organisation without an owner."
    ),
    responses={
        **MANAGE_ERRORS,
        http_status.HTTP_200_OK: {
            "model": MemberEventsAccessRevokedPublic,
            "description": "Events access ended from an Events app session.",
        },
    },
)
async def delete_member(
    *,
    session: SessionDep,
    context: EventsOrgAdmin,
    organisation_id: str,
    membership_id: str,
) -> Response:
    _require_path_match(context, organisation_id)
    revoked = await team.run_and_commit(
        session,
        members.remove_member(session, context, membership_id),
        conflict=MemberRemovalConflictError,
    )
    if revoked is None:
        return Response(status_code=http_status.HTTP_204_NO_CONTENT)
    body = MemberEventsAccessRevokedPublic(
        membership_id=revoked.membership_id,
        grants_revoked=revoked.grants_revoked,
        issued_grants_revoked=revoked.issued_grants_revoked,
    )
    return JSONResponse(
        status_code=http_status.HTTP_200_OK, content=body.model_dump(mode="json")
    )


@router.get(
    "/{organisation_id}/invitations",
    response_model=list[InvitationPublic],
    summary="List pending invitations",
    description="Invitations that are not yet accepted, revoked or expired.",
    responses=MANAGE_ERRORS,
)
async def list_invitations(
    *, session: SessionDep, context: OrgAdmin, organisation_id: str
) -> Any:
    _require_path_match(context, organisation_id)
    return [
        InvitationPublic.model_validate(row, from_attributes=True)
        for row in await members.list_pending_invitations(session, context)
    ]


@router.post(
    "/{organisation_id}/invitations",
    response_model=InvitationPublic,
    status_code=201,
    summary="Invite someone to the organisation",
    description=(
        "Emails a single-use link, valid for 7 days. Admins invite members and "
        "admins; only owners invite owners. Inviting the same address again "
        "replaces the pending invitation. 409 when the person is already a member. "
        "402 `LOGINS_REQUIRED` (with a `reason`) when a Bookings business has no "
        "paid login for another person (past due, or no subscription)."
    ),
    responses=MANAGE_ERRORS,
)
async def create_invitation(
    *,
    session: SessionDep,
    context: OrgAdmin,
    organisation_id: str,
    payload: InvitationCreate,
) -> Any:
    _require_path_match(context, organisation_id)
    invitation = await members.invite(
        session, context, email=payload.email, role=payload.role
    )
    result = InvitationPublic.model_validate(invitation, from_attributes=True)
    await session.commit()
    return result


@router.delete(
    "/{organisation_id}/invitations/{invitation_id}",
    status_code=204,
    summary="Revoke an invitation",
    description="The link stops working. 409 when it was already accepted.",
    responses=MANAGE_ERRORS,
)
async def revoke_invitation(
    *,
    session: SessionDep,
    context: OrgAdmin,
    organisation_id: str,
    invitation_id: str,
) -> None:
    _require_path_match(context, organisation_id)
    await members.revoke_invitation(session, context, invitation_id)
    await session.commit()


@router.post(
    "/invitations/accept",
    response_model=MyMembershipPublic,
    summary="Accept an organisation invitation",
    description=(
        "Redeems the emailed token (sent in the body, never the path) for the "
        "signed-in person. 400 when the token is unknown, expired, used or "
        "revoked; 403 when it was sent to a different email address. At most 5 "
        "requests in 10 seconds per account."
    ),
    responses={
        **AUTHENTICATED,
        **BAD_REQUEST,
        429: {"model": RateLimitedBody, "description": "Rate limit exceeded"},
    },
)
@limiter.limit("5/10 seconds", key_func=account_address)
async def accept_invitation(
    *,
    request: Request,
    session: SessionDep,
    current_user: RateLimitedOwnAccountAnyUser,
    payload: InvitationAccept,
) -> Any:
    _ = request  # the rate limiter reads it
    membership, organisation = await members.accept_invitation(
        session, current_user, payload.token
    )
    result = MyMembershipPublic(
        membership_id=membership.id,
        role=MembershipRole(membership.role),
        status=MembershipStatus(membership.status),
        joined_at=membership.created_at,
        organisation=OrganisationSummary.model_validate(
            organisation, from_attributes=True
        ),
    )
    await session.commit()
    return result
