from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, status

from src.auth.browser import BrowserUser
from src.auth.models import User
from src.dependencies import SessionDep
from src.janitorial import events
from src.janitorial.dependencies import CleanerUser, JanitorialSession
from src.janitorial.responses import (
    CONFLICT,
    FORBIDDEN,
    INVALID,
    NOT_FOUND,
    UNAVAILABLE,
)
from src.openapi_responses import BAD_REQUEST, RateLimitedBody
from src.rate_limit import account_address, limiter, remember_account, visitor_address
from src.turnstile import require_turnstile

from . import photos, problems, schemas

router = APIRouter(tags=["janitorial"])

PUBLIC_REPORT_LIMIT = "5/minute"
PUBLIC_REPORT_HOURLY_LIMIT = "30/hour"
PHOTO_LINK_LIMIT = "120/minute"


async def remember_browser_account(request: Request, user: BrowserUser) -> User:
    """``BrowserUser`` that also keys the route's rate limit on the account.

    ``account_address`` reads the account after dependencies have run; without
    this the limit falls back to the visitor address, shared by every user of a host.
    """
    remember_account(request, user.id)
    return user


RateLimitedBrowserUser = Annotated[User, Depends(remember_browser_account)]


@router.post(
    "/me/problems",
    response_model=schemas.CleanerProblem,
    status_code=status.HTTP_201_CREATED,
    summary="Report a problem at an area",
    description="Reports a problem as the signed-in cleaner; the text may be left out. A report that waited for signal sends scannedAt (with its offset): it must fall on the cleaner's own shift for that area and be at most 12 hours old (older is 422). The area must be in a zone on a shift that is on now (as for a visit), else 403; an unknown area answers the same 403. The supervisors of the area's building see it in the problem list.",
    responses={**FORBIDDEN, **INVALID, **UNAVAILABLE},
)
async def report_problem(
    *,
    user: CleanerUser,
    session: JanitorialSession,
    main: SessionDep,
    payload: schemas.ProblemCreate,
) -> Any:
    problem = await problems.report_as_cleaner(session, main, user, payload)
    await events.publish_problem(session, main, problem.id)
    return problem


@router.get(
    "/me/problems",
    response_model=list[schemas.CleanerProblem],
    summary="List my problem reports",
    description="Returns the signed-in cleaner's own latest 50 problem reports, newest first. Each photo shows its id and when it was added; the cleaner cannot open the image (the contractor's organisation and building supervisors can).",
    responses={**FORBIDDEN, **UNAVAILABLE},
)
async def list_my_problems(
    *, user: CleanerUser, session: JanitorialSession, main: SessionDep
) -> Any:
    return await problems.my_problems(session, main, user)


@router.get(
    "/me/photo-upload",
    response_model=schemas.PhotoUploadSetup,
    summary="Check that I can upload photo proof",
    description="Returns whether the cleaner's contractor has an organisation to own uploads and its id, to send as X-Organisation when uploading with purpose janitorial-photo. When not ready, attaching a photo is refused (409).",
    responses={**FORBIDDEN, **UNAVAILABLE},
)
async def photo_upload_setup(*, user: CleanerUser, session: JanitorialSession) -> Any:
    return await photos.upload_setup(session, user)


@router.post(
    "/me/visits/{visit_id}/photos",
    response_model=schemas.ProofPhoto,
    status_code=status.HTTP_201_CREATED,
    summary="Attach photo proof to my visit",
    description="Attaches a finished storage upload (purpose janitorial-photo, owned by the contractor's organisation) to the cleaner's own visit. At most 5 per visit. Another cleaner's visit is a 404; a contractor with no organisation recorded is a 409.",
    responses={**FORBIDDEN, **NOT_FOUND, **CONFLICT, **INVALID, **UNAVAILABLE},
)
async def attach_visit_photo(
    *,
    user: CleanerUser,
    session: JanitorialSession,
    visit_id: UUID,
    payload: schemas.PhotoAttach,
) -> Any:
    return await photos.attach_to_visit(session, user, visit_id, payload)


@router.post(
    "/me/problems/{problem_id}/photos",
    response_model=schemas.ProofPhoto,
    status_code=status.HTTP_201_CREATED,
    summary="Attach a photo to my problem report",
    description="Attaches a finished storage upload (purpose janitorial-photo, owned by the contractor's organisation) to a problem the cleaner reported. At most 5 per report. Another cleaner's report is a 404; a contractor with no organisation recorded is a 409.",
    responses={**FORBIDDEN, **NOT_FOUND, **CONFLICT, **INVALID, **UNAVAILABLE},
)
async def attach_problem_photo(
    *,
    user: CleanerUser,
    session: JanitorialSession,
    problem_id: UUID,
    payload: schemas.PhotoAttach,
) -> Any:
    return await photos.attach_to_problem(session, user, problem_id, payload)


@router.post(
    "/public/problems",
    response_model=schemas.PublicProblemAccepted,
    status_code=status.HTTP_202_ACCEPTED,
    summary="Report a problem through an area's QR label",
    description="Public, anonymous: anyone who scans an area's printed QR label may report a problem. The signed label value identifies the area; no name or contact is asked for. Turnstile is checked, each address may send 5 a minute and 30 an hour, one address may send 2 an hour to one area, and one area takes at most 10 public reports an hour (429). A label that is not genuine, or for an area no longer in use, always answers the same 422.",
    responses={
        **BAD_REQUEST,
        **INVALID,
        **UNAVAILABLE,
        429: {"model": RateLimitedBody, "description": "Too many reports"},
    },
)
@limiter.limit(PUBLIC_REPORT_LIMIT, scope="janitorial-public-problem")
@limiter.limit(PUBLIC_REPORT_HOURLY_LIMIT, scope="janitorial-public-problem-hourly")
async def report_public_problem(
    *,
    request: Request,
    session: JanitorialSession,
    main: SessionDep,
    payload: schemas.PublicProblemCreate,
) -> Any:
    # Neither session has run a statement yet, so nothing is open; the check ends one if so.
    await require_turnstile(request, payload.turnstileToken, session=session)
    problem_id = await problems.report_public(
        session, payload, visitor_address(request)
    )
    await events.publish_problem(session, main, problem_id)
    return schemas.PublicProblemAccepted(received=True)


@router.get(
    "/problems",
    response_model=list[schemas.SupervisorProblem],
    summary="List problem reports for my buildings",
    description="Returns problem reports for the buildings the caller holds grants for (every building for janitorial.scope.manage), newest first, from cleaners and from the public QR labels. Needs janitorial.shifts.manage.",
    responses={**FORBIDDEN, **UNAVAILABLE},
)
async def list_problems(
    *,
    user: BrowserUser,
    session: JanitorialSession,
    main: SessionDep,
    status_filter: Annotated[
        schemas.ProblemStatus | None, Query(alias="status")
    ] = None,
    building_id: Annotated[
        int | None, Query(alias="buildingId", ge=1, le=2**31 - 1)
    ] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0, le=100000)] = 0,
) -> Any:
    return await problems.list_problems(
        session, main, user, status_filter, building_id, limit, offset
    )


@router.post(
    "/problems/{problem_id}/acknowledge",
    response_model=schemas.SupervisorProblem,
    summary="Take on a problem report",
    description="Records that the caller is handling an open problem, so its reporter and other supervisors see who has it and since when. Repeating it changes nothing; another supervisor may take it over. Needs janitorial.shifts.manage and the area's building in scope (out of scope is a 404). A resolved problem is a 409.",
    responses={**FORBIDDEN, **NOT_FOUND, **CONFLICT, **UNAVAILABLE},
)
async def acknowledge_problem(
    *,
    user: BrowserUser,
    session: JanitorialSession,
    main: SessionDep,
    problem_id: UUID,
) -> Any:
    return await problems.set_handler(session, main, user, problem_id)


@router.post(
    "/problems/{problem_id}/resolve",
    response_model=schemas.SupervisorProblem,
    summary="Resolve a problem report",
    description="Marks an open problem resolved at the server time, with an optional note of up to 500 characters. Needs janitorial.shifts.manage and the area's building in scope (out of scope is a 404). A problem already resolved is a 409.",
    responses={**FORBIDDEN, **NOT_FOUND, **CONFLICT, **UNAVAILABLE},
)
async def resolve_problem(
    *,
    user: BrowserUser,
    session: JanitorialSession,
    main: SessionDep,
    problem_id: UUID,
    payload: schemas.ProblemResolve,
) -> Any:
    return await problems.resolve(session, main, user, problem_id, payload)


@router.get(
    "/problems/{problem_id}/photos/{photo_id}/link",
    response_model=schemas.PhotoLink,
    summary="Get a short-lived link to a problem photo",
    description="Returns a signed link (5 minutes) to one photo of a problem report. Same audience as the problem list: needs janitorial.shifts.manage and the area's building in scope; it does not need membership of the contractor's organisation. Anything else, including an unknown photo, is a 404. At most 120 a minute per account.",
    responses={**FORBIDDEN, **NOT_FOUND, **UNAVAILABLE},
)
@limiter.limit(
    PHOTO_LINK_LIMIT, key_func=account_address, scope="janitorial-photo-link"
)
async def problem_photo_link(
    *,
    request: Request,
    user: RateLimitedBrowserUser,
    session: JanitorialSession,
    main: SessionDep,
    problem_id: UUID,
    photo_id: UUID,
) -> Any:
    _ = request
    return await problems.photo_link(session, main, user, problem_id, photo_id)


@router.get(
    "/visits/{visit_id}/photos/{photo_id}/link",
    response_model=schemas.PhotoLink,
    summary="Get a short-lived link to a visit photo",
    description="Returns a signed link (5 minutes) to one photo of an area visit. Needs janitorial.visit_photos.open (not janitorial.shifts.manage) and the area's building in scope; it does not need membership of the contractor's organisation. Without the key 403; an unknown photo or a building out of scope is a 404. At most 120 a minute per account.",
    responses={**FORBIDDEN, **NOT_FOUND, **UNAVAILABLE},
)
@limiter.limit(
    PHOTO_LINK_LIMIT, key_func=account_address, scope="janitorial-photo-link"
)
async def visit_photo_link(
    *,
    request: Request,
    user: RateLimitedBrowserUser,
    session: JanitorialSession,
    main: SessionDep,
    visit_id: UUID,
    photo_id: UUID,
) -> Any:
    _ = request
    return await problems.visit_photo_link(session, main, user, visit_id, photo_id)
