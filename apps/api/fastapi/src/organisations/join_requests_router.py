"""Ask to join an organisation, and answer (``join_requests.py``)."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Response
from starlette.requests import Request

from src.auth.models import User
from src.dependencies import (
    OwnAccountAnyUser,
    RateLimitedOwnAccountAnyUser,
    SessionDep,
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
from src.rate_limit import account_address, limiter

from . import join_requests
from .dependencies import OrgContext, require_org_role_session
from .exceptions import OrganisationNotFoundError
from .models import JoinRequest, JoinRequestStatus, MembershipRole
from .schemas import (
    JoinRequestAdminPublic,
    JoinRequestCreate,
    JoinRequestDecide,
    JoinRequestPublic,
    MyJoinRequestPublic,
    OrganisationSummary,
)

router = APIRouter(prefix="/organisations", tags=["organisations"])

#: The account app is where owners and admins answer, so its session is accepted.
AccountOrgAdmin = Annotated[
    OrgContext,
    Depends(require_org_role_session(MembershipRole.ADMIN, session_app="account")),
]
PlatformReader = Annotated[
    User, Depends(require_global_permission("organisations.platform.read"))
]
JoinRequestDeciderStepUp = Annotated[
    User,
    Depends(require_global_permission_step_up("organisations.join_requests.decide")),
]


def _require_path_match(context: OrgContext, organisation_id: str) -> None:
    """The path must name the organisation the header resolved (no existence leak)."""
    if organisation_id != context.organisation_id:
        raise OrganisationNotFoundError()


def _mine(request: JoinRequest) -> MyJoinRequestPublic:
    return MyJoinRequestPublic(
        id=request.id,
        typed_name=request.typed_name,
        app_label=join_requests.app_label(request.app_key),
        status=JoinRequestStatus(request.status),
        created_at=request.created_at,
    )


def _asked(row: join_requests.Asked) -> dict[str, Any]:
    return {
        "id": row.request.id,
        "user_id": row.user.id,
        "full_name": row.user.full_name,
        "email": row.user.email,
        "app_label": join_requests.app_label(row.request.app_key),
        "staff_setup_url": join_requests.staff_setup_url(row.request.app_key),
        "staff_setup_note": join_requests.staff_setup_note(row.request.app_key),
        "already_member": row.already_member,
        "created_at": row.request.created_at,
    }


@router.post(
    "/me/join-requests",
    response_model=MyJoinRequestPublic,
    summary="Ask to join an organisation",
    description=(
        "Names the organisation by its name or code. The answer never says whether it "
        "was found. Its owners and admins get an email and decide; asking gives no "
        "access. Needs a verified email (403). 409 when you are already a member and "
        "name no app, or have 5 open requests. The same request twice is one request. "
        "At most 10 requests an hour per account."
    ),
    responses={
        **AUTHENTICATED,
        **CONFLICT,
        429: {"model": RateLimitedBody, "description": "Rate limit exceeded"},
    },
)
@limiter.limit("10/hour", key_func=account_address)
async def ask_to_join(
    *,
    request: Request,
    response: Response,
    session: SessionDep,
    current_user: RateLimitedOwnAccountAnyUser,
    payload: JoinRequestCreate,
) -> Any:
    _ = request, response  # the rate limiter reads them
    asked = await join_requests.ask(
        session, current_user, organisation=payload.organisation, app=payload.app
    )
    result = _mine(asked)
    await session.commit()
    return result


@router.get(
    "/me/join-requests",
    response_model=list[MyJoinRequestPublic],
    summary="List your own requests to join",
    description="Open and declined requests of the last 90 days, newest first.",
    responses=AUTHENTICATED,
)
async def list_my_join_requests(
    *, session: SessionDep, current_user: OwnAccountAnyUser
) -> Any:
    return [
        _mine(row) for row in await join_requests.list_mine(session, current_user.id)
    ]


@router.delete(
    "/me/join-requests/{request_id}",
    status_code=204,
    summary="Cancel your own request to join",
    description="409 when it was already answered.",
    responses={**AUTHENTICATED, **NOT_FOUND, **CONFLICT},
)
async def withdraw_join_request(
    *, session: SessionDep, current_user: OwnAccountAnyUser, request_id: str
) -> None:
    await join_requests.withdraw(session, current_user.id, request_id)
    await session.commit()


@router.get(
    "/admin/join-requests",
    response_model=list[JoinRequestAdminPublic],
    summary="List every open request to join",
    description=(
        "Needs `organisations.platform.read`. Also shows requests whose name matched no "
        "organisation, and requests to an organisation without an administrator."
    ),
    responses=AUTHENTICATED,
)
async def list_join_requests_admin(
    *, session: SessionDep, _admin: PlatformReader
) -> Any:
    return [
        JoinRequestAdminPublic(
            **_asked(row),
            typed_name=row.request.typed_name,
            organisation=(
                OrganisationSummary.model_validate(
                    row.organisation, from_attributes=True
                )
                if row.organisation
                else None
            ),
        )
        for row in await join_requests.list_all(session)
    ]


@router.post(
    "/admin/join-requests/{request_id}/decision",
    status_code=204,
    summary="Answer any request to join (audited)",
    description=(
        "Needs `organisations.join_requests.decide` and a fresh step-up; accepting adds a "
        "member, so it also needs a superuser with an enrolled authenticator. A "
        "request that matched no organisation can only be declined (409)."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND, **CONFLICT},
)
async def decide_join_request_admin(
    *,
    session: SessionDep,
    admin: JoinRequestDeciderStepUp,
    request_id: str,
    payload: JoinRequestDecide,
) -> None:
    await join_requests.admin_decide(session, admin, request_id, accept=payload.accept)
    await session.commit()


# Last on purpose: "/me/…" and "/admin/…" above also fit this path.
@router.get(
    "/{organisation_id}/join-requests",
    response_model=list[JoinRequestPublic],
    summary="List open requests to join this organisation",
    description="Owners and admins only, from an account or account-app session.",
    responses={**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND},
)
async def list_org_join_requests(
    *, session: SessionDep, context: AccountOrgAdmin, organisation_id: str
) -> Any:
    _require_path_match(context, organisation_id)
    rows = await join_requests.list_for_organisation(session, context.organisation_id)
    return [JoinRequestPublic(**_asked(row)) for row in rows]


@router.post(
    "/{organisation_id}/join-requests/{request_id}/decision",
    status_code=204,
    summary="Accept or decline a request to join",
    description=(
        "Owners and admins only. Accepting makes the person a plain member, who sees "
        "what the organisation's apps share with every member; other access and roles "
        "are given separately. The person gets an email. 409 when the "
        "request was already answered; 402 `LOGINS_REQUIRED` when a Bookings business "
        "has no paid login for another person."
    ),
    responses={
        **AUTHENTICATED,
        **BAD_REQUEST,
        **NOT_FOUND,
        **CONFLICT,
        402: {"model": ApiError, "description": "No paid login is left"},
    },
)
async def decide_org_join_request(
    *,
    session: SessionDep,
    context: AccountOrgAdmin,
    organisation_id: str,
    request_id: str,
    payload: JoinRequestDecide,
) -> None:
    _require_path_match(context, organisation_id)
    await join_requests.decide(session, context, request_id, accept=payload.accept)
    await session.commit()
