"""Who may use Barrels Parking in an organisation, set by a Barrels administrator.

Superusers with two-step sign-in only; the two writes also need a fresh step-up
(ADR-0070 section 3)."""

from typing import Any

from fastapi import APIRouter, Request, Response, status

from src.auth.models import User
from src.dependencies import MfaAdminUser, SessionDep, StepUpAdminUser
from src.openapi_responses import AUTHENTICATED, CONFLICT, NOT_FOUND
from src.organisations import members, team
from src.organisations.models import Membership, MembershipRole
from src.pagination import PaginationDep
from src.rate_limit import limiter

from . import access, schemas

router = APIRouter(
    prefix="/carpark/admin/organisations/{organisation_id}/members",
    tags=["carpark-admin"],
)
_ERRORS = {**AUTHENTICATED, **NOT_FOUND, **CONFLICT}


def _shown(
    membership: Membership,
    user: User,
    level: access.CarparkAccess,
    *,
    can_sign_in: bool,
    gives_roles: bool = False,
) -> schemas.CarparkMemberAccess:
    return schemas.CarparkMemberAccess(
        membership_id=membership.id,
        email=user.email,
        full_name=user.full_name,
        role=MembershipRole(membership.role),
        access=level,
        full_access=membership.role in access.POWER_ROLES,
        can_give_access=gives_roles or membership.role in access.POWER_ROLES,
        can_sign_in=can_sign_in,
    )


@router.get(
    "",
    response_model=schemas.CarparkMemberAccessPage,
    summary="List an organisation's members with their Parking access",
    description=(
        "Active members of any organisation: what each may do in Barrels Parking and "
        "whether their account can sign in to it now. Superusers with two-step sign-in."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND},
)
@limiter.limit("30/minute")
async def list_parking_access(
    *,
    request: Request,
    response: Response,
    session: SessionDep,
    _admin: MfaAdminUser,
    organisation_id: str,
    pagination: PaginationDep,
) -> Any:
    _ = request, response
    await access.has_parking(session, organisation_id)
    rows, total = await members.list_members_of(session, organisation_id, pagination)
    levels = await access.access_of_members(
        session, organisation_id, [m.id for m, _ in rows]
    )
    ready = await access.can_sign_in(session, [u for _, u in rows])
    return schemas.CarparkMemberAccessPage(
        data=[
            _shown(
                m,
                u,
                levels[m.id].access,
                can_sign_in=u.id in ready,
                gives_roles=levels[m.id].gives_roles,
            )
            for m, u in rows
        ],
        count=total,
        page=pagination.page,
        size=pagination.size,
    )


@router.put(
    "/{membership_id}/access",
    response_model=schemas.CarparkMemberAccess,
    summary="Set a member's Parking access (audited)",
    description=(
        "Sets it to none, attendant or manager, in place of every parking role they had, "
        "and gives or takes the sign-in role with it. Less access, or no longer giving "
        "access, also ends the parking roles this person gave to others. Owners and admins can do everything in Parking already: "
        "for them attendant or manager only gives the sign-in role, and none is a 409. "
        "Giving access is a 409 too while the organisation is suspended or has no "
        "Parking. The reason is recorded. Needs a fresh step-up (403 "
        "`step_up_required`)."
    ),
    responses=_ERRORS,
)
@limiter.limit("30/minute")
async def set_parking_access(
    *,
    request: Request,
    response: Response,
    session: SessionDep,
    admin: StepUpAdminUser,
    organisation_id: str,
    membership_id: str,
    body: schemas.CarparkMemberAccessUpdate,
) -> Any:
    _ = request, response

    async def work() -> schemas.CarparkMemberAccess:
        membership, user, level = await access.set_access(
            session,
            admin,
            organisation_id,
            membership_id,
            body.access,
            reason=body.reason,
        )
        ready = await access.can_sign_in(session, [user])
        return _shown(membership, user, level, can_sign_in=user.id in ready)

    return await team.run_and_commit(session, work())


@router.post(
    "",
    response_model=schemas.CarparkMemberAccess,
    status_code=status.HTTP_201_CREATED,
    summary="Add a person to an organisation with Parking access (audited)",
    description=(
        "Adds an existing account (by user id or email) as a plain member and gives it "
        "attendant or manager and the sign-in role, or does nothing at all. 404 for an "
        "email without an account; 409 when already a member (use the access route), or "
        "when the organisation is suspended or has no Parking. The reason is recorded. "
        "Needs a fresh step-up (403 `step_up_required`)."
    ),
    responses=_ERRORS,
)
@limiter.limit("30/minute")
async def add_parking_member(
    *,
    request: Request,
    response: Response,
    session: SessionDep,
    admin: StepUpAdminUser,
    organisation_id: str,
    body: schemas.CarparkMemberAdd,
) -> Any:
    _ = request, response

    async def work() -> schemas.CarparkMemberAccess:
        membership, user, level = await access.add_member(
            session,
            admin,
            organisation_id,
            user_id=body.user_id,
            email=body.email,
            access=body.access,
            reason=body.reason,
        )
        ready = await access.can_sign_in(session, [user])
        return _shown(membership, user, level, can_sign_in=user.id in ready)

    return await team.run_and_commit(session, work())
