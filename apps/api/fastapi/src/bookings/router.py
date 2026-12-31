"""Bookings routes (ADR-0024).

Organisation routes (`/bookings/org/*`) act for the organisation in ``X-Barrels-Organisation``: members
read, admins and owners change. Public routes are keyed by a profile's
``public_slug`` and need no sign-in. Routers commit; service functions flush.
"""

import uuid
from datetime import date, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Query, Request, Response, status
from fastapi.security import HTTPAuthorizationCredentials

from src import idempotency
from src.audit import service as audit_service
from src.auth.email_verification import require_verified_email
from src.auth.models import User
from src.auth.policy import require_permission
from src.dependencies import (
    CurrentUser,
    OwnAccountAnyUser,
    RateLimitedOwnAccountUser,
    SessionDep,
    TokenDep,
    optional_account,
)
from src.models import ApiError
from src.openapi_responses import (
    AUTHENTICATED,
    BAD_REQUEST,
    CONFLICT,
    NOT_FOUND,
    RateLimitedBody,
)
from src.organisations import grants
from src.organisations.api_key_auth import OrgAccess, org_or_key
from src.organisations.dependencies import (
    OrgContext,
    require_org_app,
    require_org_permission,
    resolve_org_caller,
)
from src.organisations.exceptions import OrganisationPermissionError
from src.organisations.models import MembershipRole
from src.pagination import PaginationDep
from src.rate_limit import account_address, limiter
from src.turnstile import (
    TurnstileOutcome,
    VerificationFailedError,
    VerificationRetryError,
    check_turnstile,
)
from src.utils.datetime import utc_now

from . import (
    availability,
    calendar_feed,
    claims,
    confirmation,
    customers,
    deposit_payments,
    external_calendar,
    gallery,
    go_live,
    listing_review,
    offers,
    public,
    retention_state,
    service,
    signup,
    studio,
    waitlist,
)
from .models import BookingBusinessType, BookingStatus
from .schemas import (
    BookingAgenda,
    BookingAgendaItem,
    BookingAvailability,
    BookingBusinessSignupStatus,
    BookingCalendarFeedLink,
    BookingCalendarFeedStatus,
    BookingClaimableList,
    BookingClaimCreate,
    BookingClaimResult,
    BookingClosureCreate,
    BookingClosureCreated,
    BookingClosurePublic,
    BookingCustomerList,
    BookingCustomerNoteHistory,
    BookingCustomerNotes,
    BookingCustomerNotesUpdate,
    BookingDepositReceivedCreate,
    BookingEmailCodeConfirm,
    BookingEmailCodeRequest,
    BookingEmailCodeSent,
    BookingEmailProof,
    BookingExceptionCreate,
    BookingExceptionPublic,
    BookingGalleryPhotoCreate,
    BookingGalleryPhotoPublic,
    BookingListingQueue,
    BookingListingReview,
    BookingListingReviewList,
    BookingManualDepositCreate,
    BookingMyBooking,
    BookingMyBookingList,
    BookingMyChoice,
    BookingMyChoices,
    BookingMyOrganisation,
    BookingOrder,
    BookingProfilePublic,
    BookingProfileUpdate,
    BookingProviderCreate,
    BookingProviderOffer,
    BookingProviderOfferUpdate,
    BookingProviderPublic,
    BookingProviderUpdate,
    BookingPublicBusinessPage,
    BookingPublicCancelBody,
    BookingPublicCreate,
    BookingPublicDetail,
    BookingPublicReceipt,
    BookingPublicReschedule,
    BookingServiceCreate,
    BookingServicePublic,
    BookingServiceUpdate,
    BookingSetupChecklist,
    BookingSignupCreate,
    BookingSignupReceipt,
    BookingSlot,
    BookingSlotOffer,
    BookingStarterTemplate,
    BookingStorefront,
    BookingStudioCancel,
    BookingStudioCreate,
    BookingStudioDecline,
    BookingStudioDetail,
    BookingStudioReschedule,
    BookingWaitlistCodeConfirm,
    BookingWaitlistCodeRequest,
    BookingWaitlistCodeSent,
    BookingWaitlistEntry,
    BookingWaitlistJoin,
    BookingWaitlistList,
    BookingWaitlistProof,
    BookingWaitlistReceipt,
    BookingWaitlistSettings,
    BookingWaitlistSettingsUpdate,
    BookingWorkingHoursUpdate,
    BookingWorkingPeriodPublic,
    ExternalCalendarFeedCreate,
    ExternalCalendarFeedPublic,
    ExternalCalendarFeedUpdate,
)
from .templates import STARTER_TEMPLATES
from .tenancy import with_tenant

router = APIRouter(prefix="/bookings", tags=["bookings"])


async def _studio_caller(session: SessionDep, token: TokenDep) -> User:
    """The signed-in user: an account token or the bookings app's own token."""
    credentials = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)
    user, _ = await resolve_org_caller(session, credentials, "bookings")
    return user


StudioCaller = Annotated[User, Depends(_studio_caller)]


@router.get(
    "/me/organisations",
    response_model=list[BookingMyOrganisation],
    summary="The caller's organisations that use Barrels Bookings",
    description=(
        "Active memberships in active organisations entitled to bookings, with the "
        "caller's role; feeds the studio's organisation picker. Accepts an account "
        "or the bookings app session."
    ),
    operation_id="bookingsListMyOrganisations",
    responses=AUTHENTICATED,
)
async def list_my_organisations(*, session: SessionDep, user: StudioCaller) -> Any:
    rows = await service.list_my_organisations(session, user.id)
    return [
        BookingMyOrganisation(
            id=o.id,
            name=o.name,
            slug=o.slug,
            role=MembershipRole(role),
            paused_at=paused_at,
        )
        for o, role, paused_at in rows
    ]


#: Answers 404 while business self sign-up is off (ADR-0066). It runs first, before the
#: caller is read, the body is checked or the rate limit counts.
SelfSignupOpen = Annotated[None, Depends(signup.require_self_signup_enabled)]


@router.post(
    "/me/organisations",
    response_model=BookingSignupReceipt,
    status_code=status.HTTP_201_CREATED,
    summary="Sign a business up to Barrels Bookings",
    description=(
        "A signed-in account with a verified email creates its own business: closed "
        "for online booking and unlisted until it is set up, on a 30-day trial, with "
        "the owner, a provider named after the owner with weekday hours and the "
        "chosen starter services. One self-created business per account. Requires an "
        "`Idempotency-Key` (the same key and body replays the first answer with "
        "`Idempotency-Replayed: true`). Turnstile is required outside local "
        "development whatever the global switch says. Answers 404 while self sign-up "
        "is switched off."
    ),
    operation_id="bookingsCreateMyOrganisation",
    responses={
        **BAD_REQUEST,
        **AUTHENTICATED,
        **NOT_FOUND,
        **CONFLICT,
        429: {
            "model": RateLimitedBody,
            "description": "Three sign-ups an hour per address",
        },
    },
)
@limiter.limit("3/hour")
async def create_my_organisation(
    *,
    _enabled: SelfSignupOpen,
    request: Request,
    response: Response,
    session: SessionDep,
    user: StudioCaller,
    payload: BookingSignupCreate,
    idempotency_key: idempotency.RequiredIdempotencyKey,
) -> Any:
    require_permission(current_user=user, permission_key=signup.BOOKINGS_ACCESS_KEY)
    require_verified_email(user, "create a business")
    request_body = payload.model_dump(mode="json", exclude={"turnstile_token"})
    # Cloudflare is asked before the claim, never inside it (#2842), and only for a key
    # the server has no answer for: tokens are single-use, so a retry after a lost
    # response replays its stored receipt instead. The handler only judges the answer.
    # A second request at the same moment, whose token Cloudflare refuses because the
    # first used it, waits at the claim and gets the first one's answer.
    turnstile_policy = signup.signup_turnstile_policy()
    organisation_id = signup.organisation_id_for(user.id, idempotency_key)
    stored = await idempotency.find_stored(
        session,
        scope=signup.SIGNUP_SCOPE,
        organisation_id=organisation_id,
        key=idempotency_key,
        request_body=request_body,
    )
    outcome = (
        None
        if stored is not None
        else await check_turnstile(
            request, payload.turnstile_token, turnstile_policy, session=session
        )
    )
    organisation = await signup.prepare_organisation(
        session, user=user, key=idempotency_key, name=payload.name
    )

    async def create_once() -> tuple[int, dict[str, Any]]:
        if outcome is not TurnstileOutcome.PASSED:
            raise VerificationFailedError
        body = await signup.create_business(
            session, user=user, organisation=organisation, payload=payload
        )
        return status.HTTP_201_CREATED, body

    result = await idempotency.run_idempotent(
        session,
        scope=signup.SIGNUP_SCOPE,
        organisation_id=organisation.id,
        key=idempotency_key,
        request_body=request_body,
        handler=create_once,
    )
    await session.commit()
    response.status_code = result.status_code
    if result.replayed:
        response.headers["Idempotency-Replayed"] = "true"
    return result.body


@router.get(
    "/me/business-templates",
    response_model=list[BookingStarterTemplate],
    summary="Starter templates for a new business",
    description=(
        "The fixed starter templates a sign-up can name: a short list of services with "
        "a suggested price in XCD minor units for each business type. Never a deposit "
        "or a policy. Needs a signed-in account."
    ),
    operation_id="bookingsListBusinessTemplates",
    responses=AUTHENTICATED,
)
async def list_business_templates(*, user: StudioCaller) -> Any:
    require_permission(current_user=user, permission_key=signup.BOOKINGS_ACCESS_KEY)
    return [signup.template_view(t) for t in STARTER_TEMPLATES.values()]


@router.get(
    "/me/businesses/{slug}/choices",
    response_model=BookingMyChoices,
    summary="What my earlier bookings suggest for my next one with a business",
    description=(
        "For a signed-in person about to book: up to three services they booked "
        "with this business before (the latest per service, with the provider "
        "used last) and a phone number to prefill. Built only from bookings "
        "whose business contact is linked to the caller's account (the same rule "
        "as My bookings, ADR-0058); nothing from other customers. Accepts an "
        "account token or the bookings app session. Unknown and disabled pages "
        "answer 404."
    ),
    operation_id="bookingsGetMyChoices",
    responses={
        **AUTHENTICATED,
        **NOT_FOUND,
        429: {"model": RateLimitedBody, "description": "Too many requests"},
    },
)
@limiter.limit("60/minute")
async def get_my_choices(
    *, request: Request, session: SessionDep, user: StudioCaller, slug: str
) -> Any:
    _ = request  # the rate limiter reads it
    phone, recent = await service.my_choices(session, user, slug)
    return BookingMyChoices(
        phone=phone,
        recent=[
            BookingMyChoice(
                service_id=service_id, provider_id=provider_id, last_booked_at=when
            )
            for service_id, provider_id, when in recent
        ],
    )


@router.get(
    "/me/bookings",
    response_model=BookingMyBookingList,
    summary="My bookings across businesses",
    description=(
        "The signed-in person's bookings with every business. `upcoming=true` lists "
        "soonest first; `upcoming=false` and no filter list newest first. A booking "
        "is listed when its business contact is linked to the account (a signed-in "
        "booking with a verified matching email, ADR-0058). Accepts a full account "
        "token or the account app's session; other apps' tokens get 401. Page with "
        "`page` and `size`."
    ),
    operation_id="bookingsListMyBookings",
    responses={
        **AUTHENTICATED,
        429: {"model": RateLimitedBody, "description": "Too many requests"},
    },
)
@limiter.limit("60/minute")
async def list_my_bookings(
    *,
    request: Request,
    session: SessionDep,
    current_user: OwnAccountAnyUser,
    pagination: PaginationDep,
    upcoming: Annotated[
        bool | None,
        Query(
            description=(
                "True: starting now or later, soonest first (starts_at, then id, "
                "ascending). False: earlier, newest first. Omit: all, newest first."
            )
        ),
    ] = None,
    cancelled: Annotated[
        bool | None,
        Query(
            description=(
                "True: only cancelled bookings. False: every booking except the "
                "cancelled ones. Omit: all statuses. Combine with `upcoming` for the "
                "Upcoming list (upcoming=true, cancelled=false)."
            )
        ),
    ] = None,
) -> Any:
    _ = request  # the rate limiter reads it
    moment = utc_now()
    rows, total = await service.list_my_bookings(
        session,
        current_user.id,
        upcoming=upcoming,
        cancelled=cancelled,
        pagination=pagination,
    )
    payments = await deposit_payments.payment_summaries(
        session, [booking for booking, *_ in rows]
    )
    return BookingMyBookingList(
        data=[
            BookingMyBooking(
                id=booking.id,
                reference=booking.reference,
                status=BookingStatus(booking.status),
                starts_at=booking.starts_at,
                ends_at=booking.ends_at,
                service_name=service_name,
                business_name=business_name,
                business_slug=business_slug,
                payment=payments[booking.id],
                manage_url=public.my_manage_url(business_slug, booking, moment),
            )
            for booking, service_name, business_name, business_slug in rows
        ],
        count=total,
        page=pagination.page,
        size=pagination.size,
    )


@router.get(
    "/me/claimable",
    response_model=BookingClaimableList,
    summary="Guest bookings I can claim",
    description=(
        "Bookings made under the signed-in person's VERIFIED account email address "
        "(past or upcoming: there is no time filter) whose business record of them is not linked to any account (ADR-0058 "
        "decision 1). Matching is the exact address only, never name or phone. A "
        "record that is erased, unlinked by an email change, left by a deleted "
        "account or held by another account is not listed. Newest first; page with "
        "`page` and `size`. Needs the account app's session or an account token "
        "with the usual MFA rules. 403 `email_verification_required` while the "
        "email is unverified. Returns no email addresses."
    ),
    operation_id="bookingsListClaimable",
    responses={
        **AUTHENTICATED,
        429: {"model": RateLimitedBody, "description": "Too many requests"},
    },
)
@limiter.limit("30/minute", key_func=account_address)
async def list_claimable(
    *,
    request: Request,
    session: SessionDep,
    current_user: RateLimitedOwnAccountUser,
    pagination: PaginationDep,
) -> Any:
    _ = request  # the rate limiter reads it
    rows, total = await claims.list_claimable(
        session, current_user, pagination=pagination
    )
    return BookingClaimableList(
        data=rows, count=total, page=pagination.page, size=pagination.size
    )


@router.post(
    "/me/claim",
    response_model=BookingClaimResult,
    summary="Claim guest bookings",
    description=(
        "Links the business contacts behind the chosen bookings to the signed-in "
        "account, so they appear in `GET /bookings/me/bookings`. Only a contact "
        "whose address is the account's verified email can be linked; a contact "
        "that is erased, unlinked by an email change, left by a deleted account or "
        "held by another account is refused, never merged or relinked. The answer "
        "has one outcome per distinct booking id, in first-occurrence order (a "
        "repeated id answers once: `[A, B, A]` returns two results), each "
        "`claimed`, `already_claimed` or "
        "`not_claimable`; a refusal gives no reason and an unknown id answers the "
        "same, so nothing about other people is revealed. Idempotent: claiming "
        "twice changes nothing the second time. Claiming one booking links the "
        "business's record, so its other bookings under the same address follow. "
        "Audited. 403 `email_verification_required` while the email is unverified."
    ),
    operation_id="bookingsClaimGuestBookings",
    responses={
        **AUTHENTICATED,
        429: {"model": RateLimitedBody, "description": "Too many requests"},
    },
)
@limiter.limit("10/minute", key_func=account_address)
async def claim_guest_bookings(
    *,
    request: Request,
    session: SessionDep,
    current_user: RateLimitedOwnAccountUser,
    payload: BookingClaimCreate,
) -> Any:
    _ = request  # the rate limiter reads it
    result = await claims.claim(session, current_user, payload.booking_ids)
    await session.commit()
    return result


# Organisation routes require the "bookings" entitlement (org.organisation_app).
# Each organisation alias also makes the organisation the transaction tenant for
# row-level security (``tenancy.with_tenant``, ADR-0071; off unless enabled).
BookingsOrgMember = Annotated[
    OrgContext,
    Depends(with_tenant(require_org_app("bookings", session_app="bookings"))),
]
CustomersRead = Annotated[
    OrgContext,
    Depends(
        with_tenant(
            require_org_permission("bookings.customers.read", session_app="bookings")
        )
    ),
]
BookingsOrgAdmin = Annotated[
    OrgContext,
    Depends(
        with_tenant(
            require_org_app("bookings", MembershipRole.ADMIN, session_app="bookings")
        )
    ),
]
# Organisation reads also accept an API key with `bookings.read` (PF5, ADR-0029),
# e.g. a kiosk or partner site; the user path behaves as BookingsOrgMember.
BookingsOrgRead = Annotated[
    OrgAccess,
    Depends(
        with_tenant(org_or_key("bookings", "bookings.read", session_app="bookings"))
    ),
]

# Studio actions also accept an API key with `bookings.write` (PF5); the member
# path needs the admin role. `actor_id` is None for a key.
BookingsOrgWrite = Annotated[
    OrgAccess,
    Depends(
        with_tenant(
            org_or_key(
                "bookings",
                "bookings.write",
                MembershipRole.ADMIN,
                session_app="bookings",
            )
        )
    ),
]


def _studio_action(action: str) -> Any:
    """``BookingsOrgWrite``'s dependency with the member path gated by its own
    organisation key (``bookings.bookings.<action>``, #3424 B7); the
    ``bookings.write`` API key is unchanged."""
    return Depends(
        with_tenant(
            org_or_key(
                "bookings",
                "bookings.write",
                session_app="bookings",
                member_permission=f"bookings.bookings.{action}",
            )
        )
    )


def _setup_key(key: str) -> Any:
    """The studio setup routes: a member needs the action's own organisation key
    (``bookings.<area>.<action>``, #3424 B7 setup); owners and admins hold them all.
    No API key path: these routes never had one (``bookings.write`` covers only the
    lifecycle actions)."""
    return Depends(with_tenant(require_org_permission(key, session_app="bookings")))


async def _require_payment_key_for_deposit(
    session: SessionDep, org: OrgContext, token: str, *, changes_deposit: bool
) -> None:
    """A service's own ``deposit_minor`` overrides the business deposit rule, and
    ``new_clients_only`` turns a booking into an unpaid request
    (``needs_acceptance``), so setting or changing either needs
    ``bookings.payment_settings.update`` too (#3424), and a fresh "Confirm it's you"
    on the session, as the profile route asks (#3618)."""
    if not changes_deposit:
        return
    if not await grants.has_org_permission(
        session,
        membership=org.membership,
        permission_key="bookings.payment_settings.update",
    ):
        raise OrganisationPermissionError()
    await confirmation.require_payment_settings_confirmation(session, org.user, token)


BookingsOrgCreate = Annotated[OrgAccess, _studio_action("create")]
BookingsOrgConfirm = Annotated[OrgAccess, _studio_action("confirm")]
BookingsOrgReschedule = Annotated[OrgAccess, _studio_action("reschedule")]
BookingsOrgDecline = Annotated[OrgAccess, _studio_action("decline")]
BookingsOrgCancel = Annotated[OrgAccess, _studio_action("cancel")]
BookingsOrgNoShow = Annotated[OrgAccess, _studio_action("no_show")]
BookingsOrgComplete = Annotated[OrgAccess, _studio_action("complete")]

NotesRead = Annotated[
    OrgContext,
    Depends(
        with_tenant(
            require_org_permission("bookings.notes.read", session_app="bookings")
        )
    ),
]
NotesWrite = Annotated[
    OrgContext,
    Depends(
        with_tenant(
            require_org_permission("bookings.notes.write", session_app="bookings")
        )
    ),
]

# Money routes also need the organisation's `payments` entitlement.
PaymentsEntitled = Annotated[
    OrgContext,
    Depends(
        with_tenant(
            require_org_app("payments", MembershipRole.ADMIN, session_app="bookings")
        )
    ),
]

READ_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}
WRITE_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND, **CONFLICT}


# Recording a business-held deposit is an organisation-bound key (owners and admins
# hold it; a plain member needs a grant). Session only, no API key.
OrgDepositManager = Annotated[
    OrgContext,
    Depends(
        with_tenant(
            require_org_permission("bookings.deposits.manage", session_app="bookings")
        )
    ),
]
DEPOSIT_RECEIVED_ERRORS = {
    **WRITE_ERRORS,
    422: {"model": ApiError, "description": "The arrival time is in the future"},
}


# --- organisation: profile -----------------------------------------------------------------


@router.get(
    "/org/profile",
    response_model=BookingProfilePublic,
    summary="Get my booking profile",
    description="The organisation's booking page settings and rules.",
    operation_id="bookingsGetProfile",
    responses=READ_ERRORS,
)
async def get_profile(*, session: SessionDep, org: BookingsOrgRead) -> Any:
    return await service.get_profile(session, org.organisation_id)


@router.get(
    "/org/setup-checklist",
    response_model=BookingSetupChecklist,
    summary="Get my setup checklist",
    description=(
        "What the business still needs before it can open online booking (ADR-0066): "
        "`services` (an active service), `hours` (an active provider with working "
        "hours who offers an active service) and `contact` (a phone, WhatsApp, "
        "Instagram or email) are required; `branding` (a logo or colour) is optional. "
        "A business that signed itself up cannot set `enabled` until `missing` is "
        "empty: `PUT /org/profile` answers 409 `SETUP_INCOMPLETE` with `missing`."
    ),
    operation_id="bookingsGetSetupChecklist",
    responses=READ_ERRORS,
)
async def get_setup_checklist(*, session: SessionDep, org: BookingsOrgRead) -> Any:
    return await go_live.checklist(session, org.organisation_id)


@router.put(
    "/org/profile",
    response_model=BookingProfilePublic,
    summary="Create or update my booking profile",
    description=(
        "Set the public booking address, timezone, currency and booking rules. "
        "Online booking stays off until `enabled` is true; a business that signed "
        "itself up gets 409 `SETUP_INCOMPLETE` until its setup checklist is done. "
        "`brand_color` and "
        "`logo_file_id` set the accent and logo used in the business's emails."
        ' A member needs `bookings.profile.update` (owners and admins hold it), and also `bookings.payment_settings.update` to change the deposit payment link, deposit instructions, deposit collection, deposit rule (mode, percentage, fixed amount, minimum price, non-refundable), deposit hold, payment at booking, late fee and grace, currency, cancellation cutoff, whether requests need confirmation, how long a request waits to be confirmed, booking policy, manage-booking address, notification email or the online booking switch, or to move an existing booking address (`deposit_*`, `payment_at_booking`, `late_*`, `currency`, `cancel_cutoff_hours`, `requires_confirmation`, `pending_expiry_hours`, `booking_policy`, `manage_url_template`, `notify_email`, `enabled`, `public_slug` once set). Such a change also needs a fresh "Confirm it\'s you" on the session (403 `recent_sign_in_required` otherwise).'
    ),
    operation_id="bookingsUpsertProfile",
    responses=WRITE_ERRORS,
)
async def upsert_profile(
    *,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.profile.update")],
    payload: BookingProfileUpdate,
    token: TokenDep,
) -> Any:
    if await service.changes_payment_settings(
        session, organisation_id=org.organisation_id, payload=payload
    ):
        if not await grants.has_org_permission(
            session,
            membership=org.membership,
            permission_key="bookings.payment_settings.update",
        ):
            raise OrganisationPermissionError()
        await confirmation.require_payment_settings_confirmation(
            session, org.user, token
        )
    profile = await service.upsert_profile(
        session, organisation_id=org.organisation_id, payload=payload
    )
    await session.commit()
    return profile


# --- organisation: gallery -----------------------------------------------------------------


@router.get(
    "/org/gallery",
    response_model=list[BookingGalleryPhotoPublic],
    summary="List my gallery photographs",
    description="The photographs of the business's work, in the order it arranged them.",
    operation_id="bookingsListGallery",
    responses=READ_ERRORS,
)
async def list_gallery(*, session: SessionDep, org: BookingsOrgRead) -> Any:
    return await gallery.list_photos(session, org.organisation_id)


@router.post(
    "/org/gallery",
    response_model=BookingGalleryPhotoPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Add a gallery photograph",
    description=(
        "Add a completed `booking-gallery` upload of this business to the end of its "
        f"gallery. At most {gallery.MAX_PHOTOS} photographs; a further one, or a file "
        "that is not a finished upload of this business, is refused with 409. Adding "
        "a file that is already there answers the photograph that is there."
        " A member needs `bookings.gallery.add` (owners and admins hold it)."
    ),
    operation_id="bookingsAddGalleryPhoto",
    responses=WRITE_ERRORS,
)
async def add_gallery_photo(
    *,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.gallery.add")],
    payload: BookingGalleryPhotoCreate,
) -> Any:
    photo = await gallery.add_photo(
        session, organisation_id=org.organisation_id, file_id=payload.file_id
    )
    await session.commit()
    return photo


@router.put(
    "/org/gallery/order",
    response_model=list[BookingGalleryPhotoPublic],
    summary="Reorder gallery photographs",
    description=(
        "Set the gallery order: each photograph's `sort_order` becomes its position. "
        "Every id must be one of this business's photographs, else 404."
        " A member needs `bookings.gallery.reorder` (owners and admins hold it)."
    ),
    operation_id="bookingsReorderGallery",
    responses=WRITE_ERRORS,
)
async def reorder_gallery(
    *,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.gallery.reorder")],
    payload: BookingOrder,
) -> Any:
    photos = await gallery.reorder(
        session, organisation_id=org.organisation_id, ids=payload.ids
    )
    await session.commit()
    return photos


@router.delete(
    "/org/gallery/{photo_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Remove a gallery photograph",
    description=(
        "Take one photograph out of the gallery. The photographs that are left keep "
        "their order with no gap in it. Its address stops opening within about an hour, "
        "and the file is permanently deleted within 25 hours."
        " A member needs `bookings.gallery.remove` (owners and admins hold it)."
    ),
    operation_id="bookingsRemoveGalleryPhoto",
    responses=WRITE_ERRORS,
)
async def remove_gallery_photo(
    *,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.gallery.remove")],
    photo_id: uuid.UUID,
) -> None:
    await gallery.remove_photo(
        session, organisation_id=org.organisation_id, photo_id=photo_id
    )
    await session.commit()


# --- organisation: services ----------------------------------------------------------------


@router.get(
    "/org/services",
    response_model=list[BookingServicePublic],
    summary="List my services",
    description="All services, active and inactive, in menu order.",
    operation_id="bookingsListServices",
    responses=READ_ERRORS,
)
async def list_services(*, session: SessionDep, org: BookingsOrgRead) -> Any:
    return await service.list_services(session, org.organisation_id)


@router.post(
    "/org/services",
    response_model=BookingServicePublic,
    status_code=status.HTTP_201_CREATED,
    summary="Add a service",
    description='A bookable service with its duration, buffers, price and deposit. A member needs `bookings.services.create` (owners and admins hold it), and also `bookings.payment_settings.update` to set a deposit (`deposit_minor` other than 0), which overrides the business deposit rule, or to turn on `new_clients_only`, which makes a booking an unpaid request. Such a change also needs a fresh "Confirm it\'s you" on the session (403 `recent_sign_in_required` otherwise).',
    operation_id="bookingsCreateService",
    responses=WRITE_ERRORS,
)
async def create_service(
    *,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.services.create")],
    payload: BookingServiceCreate,
    token: TokenDep,
) -> Any:
    await _require_payment_key_for_deposit(
        session,
        org,
        token,
        changes_deposit=payload.deposit_minor != 0 or payload.new_clients_only,
    )
    row = await service.create_service(
        session, organisation_id=org.organisation_id, payload=payload
    )
    await session.commit()
    return row


@router.patch(
    "/org/services/{service_id}",
    response_model=BookingServicePublic,
    summary="Update a service",
    description='Change a service, or set `active` to false to stop new bookings. A member needs `bookings.services.update` (owners and admins hold it), and also `bookings.payment_settings.update` to change `deposit_minor` or `new_clients_only`; the price (`price_minor`) stays with the services key. Such a change also needs a fresh "Confirm it\'s you" on the session (403 `recent_sign_in_required` otherwise).',
    operation_id="bookingsUpdateService",
    responses=WRITE_ERRORS,
)
async def update_service(
    *,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.services.update")],
    service_id: uuid.UUID,
    payload: BookingServiceUpdate,
    token: TokenDep,
) -> Any:
    row = await service.get_service(
        session, service_id, organisation_id=org.organisation_id
    )
    await _require_payment_key_for_deposit(
        session,
        org,
        token,
        changes_deposit=(
            "deposit_minor" in payload.model_fields_set
            and payload.deposit_minor != row.deposit_minor
        )
        or (
            "new_clients_only" in payload.model_fields_set
            and payload.new_clients_only != row.new_clients_only
        ),
    )
    await service.update_service(session, row, payload)
    await session.commit()
    return row


# --- organisation: providers, hours, time off ------------------------------------------------


@router.get(
    "/org/providers",
    response_model=list[BookingProviderPublic],
    summary="List my providers",
    description="People (or chairs, bays, rooms) who perform services.",
    operation_id="bookingsListProviders",
    responses=READ_ERRORS,
)
async def list_providers(*, session: SessionDep, org: BookingsOrgRead) -> Any:
    return await service.list_providers(session, org.organisation_id)


@router.post(
    "/org/providers",
    response_model=BookingProviderPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Add a provider",
    description="Add a provider and the services they perform. A member needs `bookings.providers.create` (owners and admins hold it).",
    operation_id="bookingsCreateProvider",
    responses=WRITE_ERRORS,
)
async def create_provider(
    *,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.providers.create")],
    payload: BookingProviderCreate,
) -> Any:
    row = await service.create_provider(
        session, organisation_id=org.organisation_id, payload=payload
    )
    await session.commit()
    return row


@router.patch(
    "/org/providers/{provider_id}",
    response_model=BookingProviderPublic,
    summary="Update a provider",
    description="Rename, deactivate, or replace the services a provider performs. A member needs `bookings.providers.update` (owners and admins hold it).",
    operation_id="bookingsUpdateProvider",
    responses=WRITE_ERRORS,
)
async def update_provider(
    *,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.providers.update")],
    provider_id: uuid.UUID,
    payload: BookingProviderUpdate,
) -> Any:
    provider = await service.get_provider(
        session, provider_id, organisation_id=org.organisation_id
    )
    row = await service.update_provider(session, provider, payload)
    await session.commit()
    return row


@router.get(
    "/org/providers/{provider_id}/offers",
    response_model=list[BookingProviderOffer],
    summary="List a provider's own prices and lengths",
    description=(
        "The services this provider charges or takes a different length for. A "
        "service with no override is not listed: the service's own values apply."
    ),
    operation_id="bookingsListProviderOffers",
    responses=READ_ERRORS,
)
async def list_provider_offers(
    *, session: SessionDep, org: BookingsOrgRead, provider_id: uuid.UUID
) -> Any:
    provider = await service.get_provider(
        session, provider_id, organisation_id=org.organisation_id
    )
    return await service.list_offer_views(session, provider)


@router.put(
    "/org/providers/{provider_id}/services/{service_id}/offer",
    response_model=BookingProviderOffer,
    summary="Set a provider's own price or length for a service",
    description=(
        "Give this provider their own price and/or length for a service they offer "
        "(a senior and a junior stylist, for example). A null field uses the "
        "service's own value; both null clears the offer. Bookings made from now on "
        "use the provider's values; bookings already made keep theirs."
        " A member needs `bookings.provider_offers.set` (owners and admins hold it)."
    ),
    operation_id="bookingsSetProviderOffer",
    responses=WRITE_ERRORS,
)
async def set_provider_offer(
    *,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.provider_offers.set")],
    provider_id: uuid.UUID,
    service_id: uuid.UUID,
    payload: BookingProviderOfferUpdate,
) -> Any:
    provider = await service.get_provider(
        session, provider_id, organisation_id=org.organisation_id
    )
    audit_service.set_actor(session, org.user.id)
    link = await service.set_offer(
        session,
        provider,
        service_id,
        price_minor=payload.price_minor,
        duration_min=payload.duration_min,
        sent_fields=frozenset(payload.model_fields_set),
    )
    svc = await service.get_service(
        session, service_id, organisation_id=org.organisation_id
    )
    row = service.offer_out(link, svc)
    await session.commit()
    return row


@router.delete(
    "/org/providers/{provider_id}/services/{service_id}/offer",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Clear a provider's own price and length for a service",
    description="The service's own price and length apply to this provider again. A member needs `bookings.provider_offers.clear` (owners and admins hold it).",
    operation_id="bookingsClearProviderOffer",
    responses=WRITE_ERRORS,
)
async def clear_provider_offer(
    *,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.provider_offers.clear")],
    provider_id: uuid.UUID,
    service_id: uuid.UUID,
) -> Response:
    provider = await service.get_provider(
        session, provider_id, organisation_id=org.organisation_id
    )
    audit_service.set_actor(session, org.user.id)
    await service.clear_offer(session, provider, service_id)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/org/providers/{provider_id}/hours",
    response_model=list[BookingWorkingPeriodPublic],
    summary="Get a provider's weekly hours",
    description="Working periods per weekday (Monday = 0), in the profile's timezone.",
    operation_id="bookingsGetWorkingHours",
    responses=READ_ERRORS,
)
async def get_working_hours(
    *, session: SessionDep, org: BookingsOrgRead, provider_id: uuid.UUID
) -> Any:
    provider = await service.get_provider(
        session, provider_id, organisation_id=org.organisation_id
    )
    return await service.get_working_hours(session, provider)


@router.put(
    "/org/providers/{provider_id}/hours",
    response_model=list[BookingWorkingPeriodPublic],
    summary="Replace a provider's weekly hours",
    description=(
        "Send the whole week. Several periods on one day make breaks between "
        "them; a day with no periods is a day off."
        " A member needs `bookings.hours.replace` (owners and admins hold it)."
    ),
    operation_id="bookingsReplaceWorkingHours",
    responses=WRITE_ERRORS,
)
async def replace_working_hours(
    *,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.hours.replace")],
    provider_id: uuid.UUID,
    payload: BookingWorkingHoursUpdate,
) -> Any:
    provider = await service.get_provider(
        session, provider_id, organisation_id=org.organisation_id
    )
    rows = await service.replace_working_hours(session, provider, payload)
    await session.commit()
    return rows


@router.get(
    "/org/providers/{provider_id}/exceptions",
    response_model=list[BookingExceptionPublic],
    summary="List time off and extra hours",
    description="Dated changes to a provider's weekly hours, optionally in a range.",
    operation_id="bookingsListExceptions",
    responses=READ_ERRORS,
)
async def list_exceptions(
    *,
    session: SessionDep,
    org: BookingsOrgRead,
    provider_id: uuid.UUID,
    starts_from: datetime | None = None,
    ends_before: datetime | None = None,
) -> Any:
    provider = await service.get_provider(
        session, provider_id, organisation_id=org.organisation_id
    )
    return await service.list_exceptions(
        session, provider, starts_from=starts_from, ends_before=ends_before
    )


@router.post(
    "/org/providers/{provider_id}/exceptions",
    response_model=BookingExceptionPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Add time off or extra hours",
    description="Block time (`time_off`) or open time outside the weekly plan (`extra_hours`). A member needs `bookings.exceptions.create` (owners and admins hold it).",
    operation_id="bookingsCreateException",
    responses=WRITE_ERRORS,
)
async def create_exception(
    *,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.exceptions.create")],
    provider_id: uuid.UUID,
    payload: BookingExceptionCreate,
) -> Any:
    provider = await service.get_provider(
        session, provider_id, organisation_id=org.organisation_id
    )
    row = await service.create_exception(session, provider, payload)
    await session.commit()
    return row


@router.delete(
    "/org/exceptions/{exception_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Remove time off or extra hours",
    description="Delete one dated exception. A member needs `bookings.exceptions.delete` (owners and admins hold it).",
    operation_id="bookingsDeleteException",
    responses=WRITE_ERRORS,
)
async def delete_exception(
    *,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.exceptions.delete")],
    exception_id: uuid.UUID,
) -> None:
    await service.delete_exception(
        session, exception_id, organisation_id=org.organisation_id
    )
    await session.commit()


@router.get(
    "/org/bookings",
    response_model=list[BookingAgendaItem],
    summary="List bookings in a period",
    description=(
        "The agenda: bookings overlapping the range, earliest first. The range "
        f"may span at most {studio.MAX_AGENDA_DAYS} days (422 beyond that)."
    ),
    operation_id="bookingsListStudioBookings",
    responses=READ_ERRORS,
)
async def list_bookings(
    *,
    session: SessionDep,
    org: BookingsOrgRead,
    starts_from: datetime,
    ends_before: datetime,
) -> Any:
    return await studio.list_overlapping(
        session,
        org.organisation_id,
        starts_from=starts_from,
        ends_before=ends_before,
    )


# --- organisation: studio actions (B5) -------------------------------------------------

BookingId = Annotated[uuid.UUID, Path(description="The booking's id.")]


# --- organisation: business closures (BK-20) -------------------------------------------


@router.get(
    "/org/closures",
    response_model=list[BookingClosurePublic],
    summary="List whole-business closures",
    description=(
        "Days the business is closed for every provider, earliest first. Pass "
        "`ends_on_from` to list only closures that have not yet ended."
    ),
    operation_id="bookingsListClosures",
    responses=READ_ERRORS,
)
async def list_closures(
    *,
    session: SessionDep,
    org: BookingsOrgRead,
    pagination: PaginationDep,
    ends_on_from: Annotated[
        date | None,
        Query(
            description=(
                "Only closures that end on or after this date (the business's today "
                "for upcoming closures). Omit: every closure."
            )
        ),
    ] = None,
) -> Any:
    return await service.list_closures(
        session,
        org.organisation_id,
        skip=pagination.skip,
        limit=pagination.limit,
        ends_on_from=ends_on_from,
    )


@router.post(
    "/org/closures",
    response_model=BookingClosureCreated,
    status_code=status.HTTP_201_CREATED,
    summary="Close the business for whole days",
    description=(
        "Closes local days for every provider (both ends inclusive, at most a year). "
        "The response lists the active bookings inside the closure, first name only, "
        "for the studio to follow up. Existing bookings are not cancelled."
        " A member needs `bookings.closures.create` (owners and admins hold it)."
    ),
    operation_id="bookingsCreateClosure",
    responses=WRITE_ERRORS,
)
async def create_closure(
    *,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.closures.create")],
    payload: BookingClosureCreate,
) -> Any:
    result = await service.create_closure(session, org.organisation_id, payload)
    await session.commit()
    return result


@router.delete(
    "/org/closures/{closure_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Reopen the business for a closure",
    description=(
        "Removes one closure. Deleting a closure already removed returns 204 again. "
        "Another business's closure answers 404."
        " A member needs `bookings.closures.delete` (owners and admins hold it)."
    ),
    operation_id="bookingsDeleteClosure",
    responses=WRITE_ERRORS,
)
async def delete_closure(
    *,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.closures.delete")],
    closure_id: uuid.UUID,
) -> None:
    await service.delete_closure(
        session, closure_id, organisation_id=org.organisation_id
    )
    await session.commit()


# --- organisation: calendar feed (subscribed calendar, owners and admins) ----------------------


@router.get(
    "/org/calendar-feed",
    response_model=BookingCalendarFeedStatus,
    summary="Show my calendar feed status",
    description=(
        "Whether the business has a calendar feed, and when it was made or last rotated. "
        "The address is never shown again after it is created; rotate for a new one."
        " A member needs `bookings.calendar.read` (owners and admins hold it)."
    ),
    operation_id="bookingsGetCalendarFeedStatus",
    responses=READ_ERRORS,
)
async def get_calendar_feed_status(
    *,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.calendar.read")],
) -> Any:
    row = await calendar_feed.get_feed(session, org.organisation_id)
    if row is None:
        return {"enabled": False}
    return {"enabled": True, "created_at": row.created_at, "rotated_at": row.rotated_at}


@router.post(
    "/org/calendar-feed",
    response_model=BookingCalendarFeedLink,
    status_code=status.HTTP_201_CREATED,
    summary="Create my calendar feed",
    description=(
        "Creates the business's private calendar feed and returns its https address once. "
        "Subscribing to it shows every booking (first names only) in Apple Calendar or "
        "Google Calendar. One feed per business: 409 if it exists, rotate it instead."
        " A member needs `bookings.calendar_feed.create` (owners and admins hold it)."
    ),
    operation_id="bookingsCreateCalendarFeed",
    responses=WRITE_ERRORS,
)
async def create_calendar_feed(
    *,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.calendar_feed.create")],
) -> Any:
    token, row = await calendar_feed.create_feed(session, org.organisation_id)
    payload = calendar_feed.link_payload(token, row)
    await session.commit()
    return payload


@router.post(
    "/org/calendar-feed/rotate",
    response_model=BookingCalendarFeedLink,
    summary="Rotate my calendar feed address",
    description=(
        "Replaces the feed's address and returns the new one once. The old address stops "
        "working at once; subscribers must add the new one."
        " A member needs `bookings.calendar_feed.rotate` (owners and admins hold it)."
    ),
    operation_id="bookingsRotateCalendarFeed",
    responses=WRITE_ERRORS,
)
async def rotate_calendar_feed(
    *,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.calendar_feed.rotate")],
) -> Any:
    token, row = await calendar_feed.rotate_feed(session, org.organisation_id)
    payload = calendar_feed.link_payload(token, row)
    await session.commit()
    return payload


@router.get(
    "/org/external-calendars",
    response_model=list[ExternalCalendarFeedPublic],
    summary="List external calendars",
    description=(
        "Each provider's external ICS calendar: when it last read, whether it is stale, "
        "and how many recurring series it could not expand. The address shows its host only."
    ),
    operation_id="bookingsListExternalCalendars",
    responses=READ_ERRORS,
)
async def list_external_calendars(*, session: SessionDep, org: BookingsOrgRead) -> Any:
    return await external_calendar.list_feeds(session, org.organisation_id)


@router.post(
    "/org/external-calendars",
    response_model=ExternalCalendarFeedPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Add an external calendar",
    description=(
        "Connect a provider's ICS calendar from another booking tool. Its busy time blocks "
        "slots once the worker has read it (within about 15 minutes, or use refresh). "
        "The address is stored and never shown in full. One calendar per provider: 409 if it exists."
        " A member needs `bookings.external_calendars.create` (owners and admins hold it)."
    ),
    operation_id="bookingsCreateExternalCalendar",
    responses=WRITE_ERRORS,
)
@limiter.limit("20/minute")
async def create_external_calendar(
    *,
    request: Request,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.external_calendars.create")],
    payload: ExternalCalendarFeedCreate,
) -> Any:
    _ = request  # the rate limiter reads it
    feed = await external_calendar.create_feed(
        session,
        organisation_id=org.organisation_id,
        created_by=org.user.id,
        provider_id=payload.provider_id,
        url=payload.url,
        enabled=payload.enabled,
        stale_after_minutes=payload.stale_after_minutes,
    )
    view = external_calendar.to_view(feed)
    await session.commit()
    return view


@router.patch(
    "/org/external-calendars/{feed_id}",
    response_model=ExternalCalendarFeedPublic,
    summary="Update an external calendar",
    description="Turn it on or off, or change its stale window. To change the address, remove it and add it again. A member needs `bookings.external_calendars.update` (owners and admins hold it).",
    operation_id="bookingsUpdateExternalCalendar",
    responses=WRITE_ERRORS,
)
@limiter.limit("20/minute")
async def update_external_calendar(
    *,
    request: Request,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.external_calendars.update")],
    feed_id: uuid.UUID,
    payload: ExternalCalendarFeedUpdate,
) -> Any:
    _ = request  # the rate limiter reads it
    feed = await external_calendar.update_feed(
        session,
        feed_id,
        organisation_id=org.organisation_id,
        enabled=payload.enabled,
        stale_after_minutes=payload.stale_after_minutes,
    )
    view = external_calendar.to_view(feed)
    await session.commit()
    return view


@router.delete(
    "/org/external-calendars/{feed_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Remove an external calendar",
    description="Delete the calendar and the busy time it imported. A member needs `bookings.external_calendars.delete` (owners and admins hold it).",
    operation_id="bookingsDeleteExternalCalendar",
    responses=WRITE_ERRORS,
)
async def delete_external_calendar(
    *,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.external_calendars.delete")],
    feed_id: uuid.UUID,
) -> None:
    await external_calendar.delete_feed(
        session, feed_id, organisation_id=org.organisation_id
    )
    await session.commit()


@router.post(
    "/org/external-calendars/{feed_id}/refresh",
    response_model=ExternalCalendarFeedPublic,
    summary="Refresh an external calendar now",
    description=(
        "Read the calendar now instead of waiting for the next 15-minute pass. "
        "409 if it was read in the last minute."
        " A member needs `bookings.external_calendars.refresh` (owners and admins hold it)."
    ),
    operation_id="bookingsRefreshExternalCalendar",
    responses=WRITE_ERRORS,
)
@limiter.limit("10/minute")
async def refresh_external_calendar(
    *,
    request: Request,
    session: SessionDep,
    org: Annotated[OrgContext, _setup_key("bookings.external_calendars.refresh")],
    feed_id: uuid.UUID,
) -> Any:
    _ = request  # the rate limiter reads it
    # The attempt is claimed and committed before the outbound fetch, so no database
    # transaction is held during the network call, and a concurrent request gets 409.
    claim = await external_calendar.claim_refresh(
        session, feed_id, organisation_id=org.organisation_id
    )
    await session.commit()
    outcome = await external_calendar.read_target(claim.url, claim.zone_name, utc_now())
    view = await external_calendar.store_refresh(session, claim, outcome)
    await session.commit()
    return view


@router.get(
    "/org/agenda",
    response_model=BookingAgenda,
    summary="Get the agenda grouped by day",
    description=(
        "Bookings starting on the local days `from_date` to `to_date` (inclusive, "
        "at most 62 days), grouped by day in the profile's timezone, optionally "
        "for one provider or some statuses. Page with `limit` and `offset`."
    ),
    operation_id="bookingsGetAgenda",
    responses=READ_ERRORS,
)
async def get_agenda(
    *,
    session: SessionDep,
    org: BookingsOrgRead,
    from_date: date,
    to_date: date,
    provider_id: Annotated[uuid.UUID | None, Query()] = None,
    status_filter: Annotated[list[BookingStatus] | None, Query(alias="status")] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
    offset: Annotated[int, Query(ge=0, le=100_000)] = 0,
) -> Any:
    return await studio.agenda(
        session,
        org.organisation_id,
        from_date=from_date,
        to_date=to_date,
        provider_id=provider_id,
        statuses=status_filter,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/org/customers",
    response_model=BookingCustomerList,
    summary="List the business's customers",
    description=(
        "One row per customer with a booking that was not cancelled: name, email, "
        "phone, how many bookings, the last visit and the next booking. `q` "
        "matches name, email or phone, any case. Whoever has a booking coming up "
        "is first (soonest first), then the most recent visit. Page with `limit` "
        "and `offset`. `retention=true` adds the retention-state counts "
        "(ADR-0075). For a signed-in member of the organisation only: an API "
        "key is refused. At most 30 requests a minute."
    ),
    operation_id="bookingsListCustomers",
    responses={
        **READ_ERRORS,
        429: {"model": RateLimitedBody, "description": "Too many requests"},
    },
)
@limiter.limit("30/minute")
async def list_customers(
    *,
    request: Request,
    session: SessionDep,
    # A signed-in member holding bookings.customers.read: an API key never reads
    # the customer list.
    org: CustomersRead,
    q: Annotated[
        str | None,
        Query(max_length=100, description="Part of a name, email or phone."),
    ] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0, le=100_000)] = 0,
    retention: Annotated[
        bool,
        Query(
            description=(
                "Also return `retention`: counts of customers per retention "
                "state (new, current, at risk, dormant, resurrected)."
            )
        ),
    ] = False,
) -> Any:
    _ = request  # the rate limiter reads it
    result = await customers.list_customers(
        session, org.organisation_id, q=q, limit=limit, offset=offset
    )
    if retention:
        result.retention = await retention_state.get_summary(
            session, org.organisation_id
        )
    return result


CustomerId = Annotated[uuid.UUID, Path(description="The customer's id.")]


@router.get(
    "/org/customers/{customer_id}/notes",
    response_model=BookingCustomerNotes,
    summary="Read the business's private notes about a customer",
    description=(
        "Colour formula, allergies, preferences: what staff keep about the person. "
        "For a signed-in member of the organisation only: an API key is refused, "
        "and the notes are never on a public page, a booking read or an email. "
        "Another business's customer is 404. At most 60 requests a minute."
        " Needs `bookings.notes.read` (owners, admins and members given the Customer notes role)."
    ),
    operation_id="bookingsGetCustomerNotes",
    responses={
        **READ_ERRORS,
        429: {"model": RateLimitedBody, "description": "Too many requests"},
    },
)
@limiter.limit("60/minute")
async def get_customer_notes(
    *,
    request: Request,
    session: SessionDep,
    # A signed-in member only: notes can hold health detail, so no API key.
    org: NotesRead,
    customer_id: CustomerId,
) -> Any:
    _ = request  # the rate limiter reads it
    return await customers.get_notes(session, org.organisation_id, customer_id)


@router.get(
    "/org/customers/{customer_id}/notes/history",
    response_model=BookingCustomerNoteHistory,
    summary="Every saved version of a customer's private notes",
    description=(
        "Newest first, at most 50: the text as saved (null when cleared), whether a "
        "team member saved it or two customers were merged, who and when. The same "
        "rules as the notes: a signed-in member only, never an API key; another "
        "business's customer is 404. Erasing the contact deletes every version. At "
        "most 60 requests a minute."
        " Needs `bookings.notes.read` (owners, admins and members given the Customer notes role)."
    ),
    operation_id="bookingsGetCustomerNoteHistory",
    responses={
        **READ_ERRORS,
        429: {"model": RateLimitedBody, "description": "Too many requests"},
    },
)
@limiter.limit("60/minute")
async def get_customer_note_history(
    *,
    request: Request,
    session: SessionDep,
    org: NotesRead,
    customer_id: CustomerId,
) -> Any:
    _ = request  # the rate limiter reads it
    return await customers.get_history(session, org.organisation_id, customer_id)


@router.put(
    "/org/customers/{customer_id}/notes",
    response_model=BookingCustomerNotes,
    summary="Replace the business's private notes about a customer",
    description=(
        "Any signed-in member may write them (a stylist records a formula). Plain "
        "text up to 2000 characters; blank clears them. Erasing the contact clears "
        "them too, and merging two contacts keeps both customers' notes. An erased "
        "customer takes no new notes (409). An API key is refused. At most 30 "
        "requests a minute."
        " Needs `bookings.notes.write` (owners, admins and members given the Customer notes role)."
    ),
    operation_id="bookingsSetCustomerNotes",
    responses={
        **WRITE_ERRORS,
        429: {"model": RateLimitedBody, "description": "Too many requests"},
    },
)
@limiter.limit("30/minute")
async def set_customer_notes(
    *,
    request: Request,
    session: SessionDep,
    org: NotesWrite,
    customer_id: CustomerId,
    payload: BookingCustomerNotesUpdate,
) -> Any:
    _ = request  # the rate limiter reads it
    result = await customers.set_notes(
        session,
        org.organisation_id,
        customer_id,
        payload.staff_notes,
        actor_id=org.user.id,
    )
    await session.commit()
    return result


@router.get(
    "/org/bookings/search",
    response_model=list[BookingAgendaItem],
    summary="Find a booking by its short reference",
    description=(
        "The booking whose reference is `reference` (such as `BBB-1001`; case and "
        "spaces are ignored), as a list of at most one item. Searches only this "
        "business's bookings and never opens a manage page."
    ),
    operation_id="bookingsSearchStudioBookings",
    responses=READ_ERRORS,
)
async def search_bookings(
    *,
    session: SessionDep,
    org: BookingsOrgRead,
    reference: Annotated[str, Query(min_length=1, max_length=20)],
) -> Any:
    return await studio.search_by_reference(
        session, org.organisation_id, reference=reference
    )


@router.get(
    "/org/bookings/{booking_id}",
    response_model=BookingStudioDetail,
    summary="Get a booking",
    description=(
        "The full studio view: customer name, phone and email, the deposit "
        "state and the booking's history."
    ),
    operation_id="bookingsGetStudioBooking",
    responses=READ_ERRORS,
)
async def get_studio_booking(
    *, session: SessionDep, org: BookingsOrgRead, booking_id: BookingId
) -> Any:
    return await studio.get_detail(session, org.organisation_id, booking_id)


@router.post(
    "/org/bookings",
    response_model=BookingStudioDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Enter a booking for a customer",
    description=(
        "The business books a slot itself: a phone call, a walk-in or an "
        "appointment re-entered from another system. Requires an "
        "`Idempotency-Key` header (same key and body replays the first answer "
        "with `Idempotency-Replayed: true`, same key with another body is 409). "
        "The booking is `confirmed` with no deposit and is never limited by "
        "lead time, horizon or weekly hours, but a provider's time cannot be "
        "double-booked (409). `customer_email` is optional; the customer is "
        "emailed only when `send_confirmation` is true."
        " A member needs `bookings.bookings.create` (owners and admins hold it); an API key needs `bookings.write`."
    ),
    operation_id="bookingsCreateStudioBooking",
    responses=WRITE_ERRORS,
)
async def create_studio_booking(
    *,
    response: Response,
    session: SessionDep,
    org: BookingsOrgCreate,
    payload: BookingStudioCreate,
    idempotency_key: idempotency.RequiredIdempotencyKey,
) -> Any:
    async def create_once() -> tuple[int, dict[str, Any]]:
        return await studio.create_booking(
            session, org.organisation_id, payload, actor_user_id=org.actor_id
        )

    result = await idempotency.run_idempotent(
        session,
        scope="bookings.studio-create",
        organisation_id=org.organisation_id,
        key=idempotency_key,
        request_body=payload.model_dump(mode="json"),
        handler=create_once,
    )
    await session.commit()
    response.status_code = result.status_code
    if result.replayed:
        response.headers["Idempotency-Replayed"] = "true"
    return result.body


@router.post(
    "/org/bookings/{booking_id}/confirm",
    response_model=BookingStudioDetail,
    summary="Confirm a booking request",
    description=(
        "Accepts a `pending` request and emails the customer. It becomes "
        "`confirmed`, or, when a card payment is due only after acceptance "
        "(`pay_after_acceptance` with a deposit not yet paid), `pending_payment`: "
        "the payment hold starts now and paying confirms it. 409 for any other "
        "status, including one still waiting for its payment."
        " A member needs `bookings.bookings.confirm` (owners and admins hold it); an API key needs `bookings.write`."
    ),
    operation_id="bookingsConfirmStudioBooking",
    responses=WRITE_ERRORS,
)
async def confirm_studio_booking(
    *, session: SessionDep, org: BookingsOrgConfirm, booking_id: BookingId
) -> Any:
    result = await studio.confirm(
        session, org.organisation_id, booking_id, actor_user_id=org.actor_id
    )
    await session.commit()
    return result


@router.post(
    "/org/bookings/{booking_id}/reschedule",
    response_model=BookingStudioDetail,
    summary="Move a booking to another time",
    description=(
        "Moves a `pending` or `confirmed` booking to a new start with the same "
        "provider and service, and emails the customer. Staff are not held to "
        "opening hours, lead time or the horizon, but the time must be in the "
        "future, on a whole minute and free (409 on a clash, 409 for any other "
        "status, 422 for a time in the past or with seconds). The same time "
        "again changes nothing."
        " A member needs `bookings.bookings.reschedule` (owners and admins hold it); an API key needs `bookings.write`."
    ),
    operation_id="bookingsRescheduleStudioBooking",
    responses=WRITE_ERRORS,
)
async def reschedule_studio_booking(
    *,
    session: SessionDep,
    org: BookingsOrgReschedule,
    booking_id: BookingId,
    payload: BookingStudioReschedule,
) -> Any:
    result = await studio.reschedule(
        session,
        org.organisation_id,
        booking_id,
        payload.starts_at,
        actor_user_id=org.actor_id,
    )
    await session.commit()
    return result


@router.post(
    "/org/bookings/{booking_id}/manual-deposit",
    response_model=BookingStudioDetail,
    summary="Record a deposit taken outside Stripe",
    description=(
        "Owner or admin records a deposit paid in cash, by bank transfer or by "
        "cheque. Requires an `Idempotency-Key` header (same key and body replays "
        "the first answer with `Idempotency-Replayed: true`, same key with "
        "another body is 409). The booking's deposit is captured through the "
        "payments manual rail, so `deposit_captured_minor` in the detail shows "
        "it and a `pending_payment` booking is confirmed. 409 when the booking "
        "has no deposit, is closed, its deposit is already paid, or an online payment is still open. Needs the `payments` entitlement too. API keys "
        "are not accepted."
    ),
    operation_id="bookingsRecordManualDeposit",
    responses=WRITE_ERRORS,
)
async def record_manual_deposit(
    *,
    response: Response,
    session: SessionDep,
    org: BookingsOrgAdmin,
    _payments: PaymentsEntitled,
    booking_id: BookingId,
    payload: BookingManualDepositCreate,
    idempotency_key: idempotency.RequiredIdempotencyKey,
) -> Any:
    async def record_once() -> tuple[int, dict[str, Any]]:
        return await studio.record_manual_deposit(
            session, org.organisation_id, booking_id, payload, actor=org.user
        )

    result = await idempotency.run_idempotent(
        session,
        scope="bookings.manual-deposit",
        organisation_id=org.organisation_id,
        key=idempotency_key,
        request_body={**payload.model_dump(mode="json"), "booking_id": str(booking_id)},
        handler=record_once,
    )
    await session.commit()
    response.status_code = result.status_code
    if result.replayed:
        response.headers["Idempotency-Replayed"] = "true"
    return result.body


@router.post(
    "/org/bookings/{booking_id}/deposit-received",
    response_model=BookingStudioDetail,
    summary="Mark a deposit paid to the business as received",
    description=(
        "For a booking whose deposit the customer pays the business by hand "
        "(`deposit_to_business_minor` above 0). Records the method (cash, bank "
        "transfer, PayPal or other), an optional reference and when it arrived "
        "(default now, never in the future). No money moves through Barrels. Audited, "
        "with a staff-only history note that sends no calendar update. Sends no mail; "
        "later mails say the deposit was received. 409 with a `code` when the booking "
        "has no such deposit, is cancelled, declined or no-show, or is already marked. "
        "Owners, admins and members granted `bookings.deposits.manage`; API keys are "
        "not accepted."
    ),
    operation_id="bookingsMarkDepositReceived",
    responses=DEPOSIT_RECEIVED_ERRORS,
)
async def mark_deposit_received(
    *,
    session: SessionDep,
    org: OrgDepositManager,
    booking_id: BookingId,
    payload: BookingDepositReceivedCreate,
) -> Any:
    result = await studio.mark_deposit_received(
        session, org.organisation_id, booking_id, payload, actor=org.user
    )
    await session.commit()
    return result


@router.delete(
    "/org/bookings/{booking_id}/deposit-received",
    response_model=BookingStudioDetail,
    summary="Undo a deposit marked as received",
    description=(
        "Takes back a deposit receipt recorded in error, so the booking shows the "
        "deposit as due again. Audited, with a staff-only history note. 409 with a "
        "`code` when the booking has no such deposit, is cancelled, declined or no-show, or "
        "is not marked received. Owners, admins and members granted "
        "`bookings.deposits.manage`; API keys are not accepted."
    ),
    operation_id="bookingsUndoDepositReceived",
    responses=WRITE_ERRORS,
)
async def undo_deposit_received(
    *,
    session: SessionDep,
    org: OrgDepositManager,
    booking_id: BookingId,
) -> Any:
    result = await studio.undo_deposit_received(
        session, org.organisation_id, booking_id, actor=org.user
    )
    await session.commit()
    return result


@router.post(
    "/org/bookings/{booking_id}/decline",
    response_model=BookingStudioDetail,
    summary="Decline a booking request",
    description=(
        "Cancels a `pending` request with a reason, releases the slot, refunds "
        "any captured deposit and emails the customer. 409 for any other status."
        " A member needs `bookings.bookings.decline` (owners and admins hold it); an API key needs `bookings.write`."
    ),
    operation_id="bookingsDeclineStudioBooking",
    responses=WRITE_ERRORS,
)
async def decline_studio_booking(
    *,
    session: SessionDep,
    org: BookingsOrgDecline,
    booking_id: BookingId,
    payload: BookingStudioDecline,
) -> Any:
    result = await studio.decline(
        session,
        org.organisation_id,
        booking_id,
        actor_user_id=org.actor_id,
        reason=payload.reason,
        reason_code=payload.reason_code,
    )
    await session.commit()
    return result


@router.post(
    "/org/bookings/{booking_id}/cancel",
    response_model=BookingStudioDetail,
    summary="Cancel a booking as the business",
    description=(
        "Cancels an active booking with a reason, releases the slot and emails "
        "the customer. A captured deposit is refunded unless the booking starts "
        "inside `cancel_cutoff_hours`; `refund_deposit` overrides that. 409 when "
        "the booking is already finished."
        " A member needs `bookings.bookings.cancel` (owners and admins hold it); an API key needs `bookings.write`."
    ),
    operation_id="bookingsCancelStudioBooking",
    responses=WRITE_ERRORS,
)
async def cancel_studio_booking(
    *,
    session: SessionDep,
    org: BookingsOrgCancel,
    booking_id: BookingId,
    payload: BookingStudioCancel,
) -> Any:
    result = await studio.cancel(
        session,
        org.organisation_id,
        booking_id,
        actor_user_id=org.actor_id,
        reason=payload.reason,
        refund_deposit=payload.refund_deposit,
        reason_code=payload.reason_code,
    )
    await session.commit()
    return result


@router.post(
    "/org/bookings/{booking_id}/no-show",
    response_model=BookingStudioDetail,
    summary="Mark a booking as a no-show",
    description=(
        "Moves a `confirmed` booking to `no_show`. 409 for any other status."
        " A member needs `bookings.bookings.no_show` (owners and admins hold it); an API key needs `bookings.write`."
    ),
    operation_id="bookingsNoShowStudioBooking",
    responses=WRITE_ERRORS,
)
async def no_show_studio_booking(
    *, session: SessionDep, org: BookingsOrgNoShow, booking_id: BookingId
) -> Any:
    result = await studio.no_show(
        session, org.organisation_id, booking_id, actor_user_id=org.actor_id
    )
    await session.commit()
    return result


@router.post(
    "/org/bookings/{booking_id}/complete",
    response_model=BookingStudioDetail,
    summary="Mark a booking as completed",
    description=(
        "Moves a `confirmed` booking to `completed` and queues the customer's "
        "reward when they have a linked account. 409 for any other status."
        " A member needs `bookings.bookings.complete` (owners and admins hold it); an API key needs `bookings.write`."
    ),
    operation_id="bookingsCompleteStudioBooking",
    responses=WRITE_ERRORS,
)
async def complete_studio_booking(
    *, session: SessionDep, org: BookingsOrgComplete, booking_id: BookingId
) -> Any:
    result = await studio.complete(
        session, org.organisation_id, booking_id, actor_user_id=org.actor_id
    )
    await session.commit()
    return result


# --- public ----------------------------------------------------------------------------


@router.get(
    "/public/businesses/sign-up",
    response_model=BookingBusinessSignupStatus,
    summary="Whether businesses can sign themselves up",
    description=(
        "Says whether self sign-up (`POST /bookings/me/organisations`) is switched "
        "on, and the free trial's length, so a page offers sign-up only while it "
        "works. Needs no sign-in."
    ),
    operation_id="bookingsGetBusinessSignupStatus",
    responses={429: {"model": RateLimitedBody, "description": "Too many requests"}},
)
@limiter.limit("60/minute")
async def get_business_signup_status(*, request: Request, session: SessionDep) -> Any:
    _ = request  # the rate limiter reads it
    return BookingBusinessSignupStatus(
        enabled=await signup.self_signup_enabled(session), trial_days=signup.TRIAL_DAYS
    )


@router.get(
    "/public/businesses",
    response_model=BookingPublicBusinessPage,
    summary="List businesses on the Barrels Bookings home page",
    description=(
        "Businesses that opted in to the home page and are open for booking, 24 to a "
        "page. `q` searches the name, category, description and city; `category` "
        "keeps one category; `type` keeps one business type (a fixed list, 422 for "
        "anything else). Each card has public fields only. `categories` lists the "
        "filter chips and `types_available` the business types on offer. Needs no "
        "sign-in."
    ),
    operation_id="bookingsListPublicBusinesses",
    responses={429: {"model": RateLimitedBody, "description": "Too many requests"}},
)
@limiter.limit("60/minute")
async def list_public_businesses(
    *,
    request: Request,
    session: SessionDep,
    q: Annotated[str | None, Query(max_length=80)] = None,
    category: Annotated[str | None, Query(max_length=80)] = None,
    business_type: Annotated[
        BookingBusinessType | None,
        Query(alias="type", description="Keep one business type."),
    ] = None,
    page: Annotated[int, Query(ge=1, le=1000)] = 1,
) -> Any:
    _ = request  # the rate limiter reads it
    return await service.list_public_businesses(
        session,
        q=q,
        category=category,
        page=page,
        business_type=business_type,
    )


@router.get(
    "/public/{slug}",
    response_model=BookingStorefront,
    summary="Get a business's booking page",
    description=(
        "Active services and providers for a public booking page. Unknown and "
        "disabled pages both answer 404. A business's old address, for 90 days "
        "after it moved, answers with its current page: `slug` is the new "
        "address, so redirect to it. A paused business answers 200 with "
        "`accepting_bookings: false`, its contact details and nothing to book."
    ),
    operation_id="bookingsGetStorefront",
    responses={**NOT_FOUND},
)
@limiter.limit("60/minute")
async def get_storefront(*, request: Request, session: SessionDep, slug: str) -> Any:
    _ = request
    profile = await service.get_storefront_profile(session, slug)
    return await service.storefront(session, profile)


@router.get(
    "/public/{slug}/availability",
    response_model=BookingAvailability,
    summary="List open booking slots",
    description=(
        "Open start times for a service between two local dates (at most 14 "
        "days), optionally for one provider and with `add_on_ids`, which make "
        "the slot longer. Times are UTC; `timezone` is the business's local zone "
        "for display. `due_at_booking_minor` is what booking this service with "
        "those add-ons charges now, so the storefront can show the real amount."
    ),
    operation_id="bookingsGetAvailability",
    responses={**BAD_REQUEST, **NOT_FOUND, **CONFLICT},
)
@limiter.limit("60/minute")
async def get_availability(
    *,
    request: Request,
    session: SessionDep,
    slug: str,
    service_id: uuid.UUID,
    first_day: date,
    last_day: date,
    provider_id: Annotated[uuid.UUID | None, Query()] = None,
    add_on_ids: Annotated[list[uuid.UUID] | None, Query(max_length=5)] = None,
) -> Any:
    _ = request
    profile = await service.get_public_profile(session, slug)
    service.require_taking_bookings(profile)
    slots = await service.available_slots(
        session,
        profile,
        service_id=service_id,
        provider_id=provider_id,
        first_day=first_day,
        last_day=last_day,
        add_on_ids=add_on_ids or [],
    )
    priced = await public.price_booking(
        session,
        profile,
        service_id=service_id,
        add_on_ids=add_on_ids or [],
    )
    prices = await offers.provider_offers(session, profile.organisation_id, service_id)
    response_slots: list[BookingSlot] = []
    for slot in slots:
        # Each slot is built from the providers whose offer survived the second
        # read, so its provider ids and end always agree with its offers. A slot
        # left with none is not offered.
        surviving = _surviving_offers(slot, prices)
        if not surviving:
            continue
        response_slots.append(
            BookingSlot(
                starts_at=slot.starts_at,
                ends_at=min(offer.ends_at for offer in surviving),
                provider_ids=[offer.provider_id for offer in surviving],
                offers=surviving,
            )
        )
    return BookingAvailability(
        timezone=profile.timezone,
        service_id=service_id,
        due_at_booking_minor=priced.due_minor,
        email_code_required=priced.email_code_required,
        slots=response_slots,
    )


def _surviving_offers(
    slot: availability.Slot, prices: dict[uuid.UUID, offers.Offer]
) -> list[BookingSlotOffer]:
    """The slot's providers that still have an offer, as response offers."""
    result: list[BookingSlotOffer] = []
    for pid, end in slot.provider_ends.items():
        provider_id = uuid.UUID(pid)
        offer = prices.get(provider_id)
        if offer is None:
            # Deactivated between the two reads: drop this provider only.
            continue
        result.append(
            BookingSlotOffer(
                provider_id=provider_id,
                ends_at=end,
                price_minor=offer.price_minor,
                duration_min=offer.duration_min,
            )
        )
    return result


# --- public bookings (B3) ---------------------------------------------------------------

ManageToken = Annotated[
    str,
    Path(
        min_length=16,
        max_length=100,
        description=(
            "The manage token returned when the booking was made (the readable "
            "`<REFERENCE>-<secret>`, such as `BBB-1001-` and 22 characters, or an "
            "older booking's random token), or a signed manage link from a booking "
            "email."
        ),
    ),
]

ManageBusiness = Annotated[
    str | None,
    Query(
        min_length=1,
        max_length=100,
        description=(
            "The business's public slug (the `<slug>` in its manage address). Naming "
            "it limits a readable `<REFERENCE>-<secret>` to that business's bookings, "
            "so the lookup stays within one business. Omit it for an older link."
        ),
    ),
]


@router.post(
    "/public/{slug}/bookings",
    response_model=BookingPublicReceipt,
    status_code=status.HTTP_201_CREATED,
    summary="Book a slot",
    description=(
        "Books an open slot without an account. Requires an `Idempotency-Key` "
        "header: repeating the request with the same key and body replays the "
        "first answer (header `Idempotency-Replayed: true`), the same key with a "
        "different body is 409. Turnstile is always required (a site's policy cannot "
        "turn it off). If Cloudflare cannot be reached, the booking is accepted only "
        "with a valid `email_proof`; otherwise it answers 503 and can be retried. "
        "A slot that was taken answers 409. The response carries the manage "
        "token once; only its hash is stored. Confirmation emails are queued on "
        "the outbox. Unknown, disabled and unentitled pages answer 404."
    ),
    operation_id="bookingsCreatePublicBooking",
    responses={
        **BAD_REQUEST,
        **NOT_FOUND,
        **CONFLICT,
        403: {
            "model": ApiError,
            "description": (
                "A deposit is due and the email is not verified: no valid "
                "`email_proof` and no signed-in account vouching for it "
                "(`email_verification_required`)"
            ),
        },
        503: {
            "description": (
                "Cloudflare could not be reached and no emailed-code proof was sent, "
                "or verification is unavailable: try again later"
            ),
        },
    },
)
@limiter.limit("10/minute")
async def create_public_booking(
    *,
    request: Request,
    response: Response,
    session: SessionDep,
    slug: Annotated[str, Path(max_length=60)],
    payload: BookingPublicCreate,
    idempotency_key: idempotency.RequiredIdempotencyKey,
) -> Any:
    profile = await service.get_public_profile(session, slug)
    service.require_taking_bookings(profile)
    policy = await public.booking_turnstile_policy(session, profile)
    if payload.website:
        # Honeypot: look successful, store nothing.
        public.logger.info("Booking honeypot tripped; dropped")
        return public.decoy_receipt(profile, payload)

    request_body = payload.model_dump(
        mode="json", exclude={"turnstile_token", "website", "email_proof"}
    )
    # Cloudflare is asked before the claim, never inside it (#2842), and only for a key
    # the server has no answer for: tokens are single-use, so a client retrying after a
    # lost response replays its stored receipt instead of failing a second verification.
    # The handler only judges the answer. A second request at the same moment, whose
    # token Cloudflare refuses because the first used it, waits at the claim and gets
    # the first one's receipt; if the first fails, the second judges its own answer.
    stored = await idempotency.find_stored(
        session,
        scope="bookings.create",
        organisation_id=profile.organisation_id,
        key=idempotency_key,
        request_body=request_body,
    )
    outcome = (
        None
        if stored is not None
        else await check_turnstile(
            request, payload.turnstile_token, policy, session=session
        )
    )

    # Before the claim: an ended sign-in is revoked and committed here, and that commit
    # must not take an unfinished claim with it (a claim without an answer blocks every
    # retry with this key for a day).
    payer = (
        await optional_account(request, session, app="bookings")
        if stored is None
        else None
    )

    async def create_once() -> tuple[int, dict[str, Any]]:
        if outcome is TurnstileOutcome.REJECTED or outcome is None:
            # None cannot happen (the key had an answer and the claim won anyway): refuse
            # rather than create without a check. A failed check is not stored and
            # releases the key.
            raise VerificationFailedError
        unreachable = outcome is TurnstileOutcome.UNREACHABLE
        if unreachable and not payload.email_proof:
            # Cloudflare is down: only a verified emailed code stands in for it.
            raise VerificationRetryError
        return await public.create_booking(
            session, profile, payload, payer=payer, email_only=unreachable
        )

    result = await idempotency.run_idempotent(
        session,
        scope="bookings.create",
        organisation_id=profile.organisation_id,
        key=idempotency_key,
        request_body=request_body,
        handler=create_once,
    )
    await session.commit()
    response.status_code = result.status_code
    if result.replayed:
        response.headers["Idempotency-Replayed"] = "true"
    return result.body


@router.post(
    "/public/{slug}/email-code",
    response_model=BookingEmailCodeSent,
    summary="Email a verification code before a deposit booking",
    description=(
        "When a deposit is due for the service, emails a 6-digit code (valid 10 "
        "minutes) to `customer_email`. `required: false` means no step is needed "
        "(no deposit, or the signed-in account already vouches for the email) and "
        "nothing was sent. Turnstile is always required. Limited per "
        "visitor, to 5 codes per email per business per hour and 10 per email "
        "across all businesses (the same 429 either way). Unknown, disabled and "
        "unentitled pages answer 404."
    ),
    operation_id="bookingsRequestEmailCode",
    responses={
        **BAD_REQUEST,
        **NOT_FOUND,
        **CONFLICT,
        429: {
            "model": RateLimitedBody,
            "description": "Too many codes requested or attempts made",
        },
        503: {"description": "Verification is temporarily unavailable"},
    },
)
@limiter.limit("5/minute;20/hour")
async def request_email_code(
    *,
    request: Request,
    session: SessionDep,
    slug: Annotated[str, Path(max_length=60)],
    payload: BookingEmailCodeRequest,
) -> Any:
    profile = await service.get_public_profile(session, slug)
    service.require_taking_bookings(profile)
    outcome = await check_turnstile(
        request,
        payload.turnstile_token,
        await public.booking_turnstile_policy(session, profile),
        session=session,
    )
    if outcome is TurnstileOutcome.REJECTED:
        raise VerificationFailedError
    if outcome is TurnstileOutcome.UNREACHABLE:
        raise VerificationRetryError
    payer = await optional_account(request, session, app="bookings")
    result = await public.request_email_code(session, profile, payload, payer=payer)
    await session.commit()
    return result


@router.post(
    "/public/{slug}/email-code/confirm",
    response_model=BookingEmailProof,
    summary="Exchange an emailed code for a deposit proof",
    description=(
        "Checks the code. A correct code is single use and returns a proof bound "
        "to the email, service and start time, valid 15 minutes, to send as "
        "`email_proof` when creating the booking. A wrong or expired code is 400; "
        "five wrong answers lock the email for 15 minutes (429)."
    ),
    operation_id="bookingsConfirmEmailCode",
    responses={
        **BAD_REQUEST,
        **NOT_FOUND,
        429: {
            "model": RateLimitedBody,
            "description": "Too many attempts; locked for a while",
        },
        503: {"description": "Verification is temporarily unavailable"},
    },
)
@limiter.limit("10/minute")
async def confirm_email_code(
    *,
    request: Request,
    session: SessionDep,
    slug: Annotated[str, Path(max_length=60)],
    payload: BookingEmailCodeConfirm,
) -> Any:
    _ = request
    profile = await service.get_public_profile(session, slug)
    return await public.confirm_email_code(profile, payload)


# The manage routes carry the booking's secret token in the path. slowapi keys a
# limit by the request path unless it has a scope, which would put the token in
# Redis and the in-memory fallback. Each route names a constant scope instead; a
# shared scope means every token shares one bucket per client address per route.
MANAGE_VIEW_SCOPE = "bookings-public-manage-view"
MANAGE_CANCEL_SCOPE = "bookings-public-manage-cancel"
MANAGE_RESCHEDULE_SCOPE = "bookings-public-manage-reschedule"
MANAGE_ICS_SCOPE = "bookings-public-manage-ics"
#: One-click unsubscribes arrive from mail providers' shared addresses, so the stop
#: route has its own, higher limit rather than sharing the cancel scope (#2075).
REBOOK_STOP_SCOPE = "bookings-public-rebook-stop"


@router.get(
    "/public/bookings/{token}",
    response_model=BookingPublicDetail,
    summary="Get a booking by its manage token",
    description=(
        "A customer's own booking. Unknown, expired, tampered and unentitled tokens "
        "all answer 404."
    ),
    operation_id="bookingsGetPublicBooking",
    responses={**NOT_FOUND},
)
@limiter.limit("60/minute", scope=MANAGE_VIEW_SCOPE)
async def get_public_booking(
    *,
    request: Request,
    session: SessionDep,
    token: ManageToken,
    business: ManageBusiness = None,
) -> Any:
    _ = request
    return await public.get_booking(session, token, business=business)


@router.post(
    "/public/bookings/{token}/cancel",
    response_model=BookingPublicDetail,
    summary="Cancel a booking",
    description=(
        "Cancels the booking and frees the slot. 409 inside the business's "
        "cancellation cutoff (`cancel_cutoff_hours`) or when the booking is "
        "already finished. Cancelling twice is harmless."
    ),
    operation_id="bookingsCancelPublicBooking",
    responses={**NOT_FOUND, **CONFLICT},
)
@limiter.limit("20/minute", scope=MANAGE_CANCEL_SCOPE)
async def cancel_public_booking(
    *,
    request: Request,
    session: SessionDep,
    token: ManageToken,
    payload: BookingPublicCancelBody = BookingPublicCancelBody(None),
    business: ManageBusiness = None,
) -> Any:
    _ = request
    result = await public.cancel_booking(
        session,
        token,
        reason=payload.root.reason if payload.root else None,
        business=business,
    )
    await session.commit()
    return result


@router.post(
    "/public/rebook-reminders/{token}/stop",
    status_code=204,
    summary="Stop the reminder to book again",
    description=(
        "Switches off the one reminder to book again that the customer asked for "
        "(`rebook_reminder`). `token` is the stop link from that reminder mail "
        "(also its one-click `List-Unsubscribe` target, RFC 8058, so any body is "
        "accepted) or the booking's manage token. Stopping twice is harmless. "
        "Unknown or expired tokens answer 404."
    ),
    operation_id="bookingsStopRebookReminder",
    responses={**NOT_FOUND},
)
@limiter.limit("60/minute", scope=REBOOK_STOP_SCOPE)
async def stop_rebook_reminder(
    *, request: Request, session: SessionDep, token: ManageToken
) -> None:
    _ = request
    await public.stop_rebook_reminder(session, token)
    await session.commit()


@router.post(
    "/public/bookings/{token}/reschedule",
    response_model=BookingPublicDetail,
    summary="Move a booking to another slot",
    description=(
        "Moves the booking to another open slot with the same provider and "
        "service; the booking stays active and keeps its token. 409 when the "
        "slot is taken or the booking is inside the cancellation cutoff."
    ),
    operation_id="bookingsReschedulePublicBooking",
    responses={**NOT_FOUND, **CONFLICT},
)
@limiter.limit("20/minute", scope=MANAGE_RESCHEDULE_SCOPE)
async def reschedule_public_booking(
    *,
    request: Request,
    session: SessionDep,
    token: ManageToken,
    payload: BookingPublicReschedule,
    business: ManageBusiness = None,
) -> Any:
    _ = request
    result = await public.reschedule_booking(
        session, token, payload.starts_at, business=business
    )
    await session.commit()
    return result


@router.get(
    "/public/bookings/{token}/ics",
    response_class=Response,
    summary="Download a booking as a calendar file",
    description="The booking as an iCalendar (RFC 5545) event, UTC times.",
    operation_id="bookingsGetPublicBookingIcs",
    responses={
        200: {
            "description": "iCalendar file",
            "content": {"text/calendar": {"schema": {"type": "string"}}},
        },
        **NOT_FOUND,
    },
)
@limiter.limit("60/minute", scope=MANAGE_ICS_SCOPE)
async def get_public_booking_ics(
    *,
    request: Request,
    session: SessionDep,
    token: ManageToken,
    business: ManageBusiness = None,
) -> Response:
    _ = request
    text = await public.booking_ics(session, token, business=business)
    return Response(
        content=text,
        media_type="text/calendar; charset=utf-8",
        headers={"Content-Disposition": 'inline; filename="booking.ics"'},
    )


@router.get(
    "/public/calendar/{token}.ics",
    response_class=Response,
    summary="Subscribe to a business's bookings calendar",
    description=(
        "The business's private calendar feed (text/calendar): its bookings from a week "
        "ago to the booking horizon, first names only. Unknown, rotated, disabled and "
        "unentitled feeds answer one 404. Calendar apps poll it; the response may be "
        "cached privately for five minutes."
    ),
    operation_id="bookingsGetPublicCalendarFeed",
    responses={
        200: {
            "description": "iCalendar feed",
            "content": {"text/calendar": {"schema": {"type": "string"}}},
        },
        **NOT_FOUND,
        429: {"model": RateLimitedBody, "description": "Too many requests"},
    },
)
@limiter.limit("60/minute", scope=calendar_feed.RATE_LIMIT_SCOPE)
async def get_public_calendar_feed(
    *, request: Request, session: SessionDep, token: str
) -> Response:
    _ = request  # the rate limiter reads it
    text = await calendar_feed.feed_ics(session, token)
    return Response(
        content=text,
        media_type="text/calendar; charset=utf-8",
        headers={"Cache-Control": "private, max-age=300"},
    )


# --- Barrels staff: listing review (ADR-0066) ----------------------------------------
# Admin zone: a Barrels staff account with ``bookings.listing.approve`` (superusers hold
# it). The permission is checked in ``listing_review``; these routes take no organisation.

_REVIEW_ERRORS = {**AUTHENTICATED, **NOT_FOUND, **CONFLICT}


@router.get(
    "/admin/listing-reviews",
    response_model=BookingListingReviewList,
    summary="List business listings for review (Barrels staff)",
    description=(
        "Businesses by review state, oldest business first. `queue=pending` (the "
        "default) lists businesses that asked for the home page listing and wait for "
        "approval; `approved` lists approved ones; `flagged` lists businesses whose "
        "owner left or whose sign-up name was refused for email; `all` lists every "
        "business. Page with `page` and `size`."
    ),
    operation_id="bookingsListListingReviews",
    responses=AUTHENTICATED,
)
async def list_listing_reviews(
    *,
    session: SessionDep,
    user: CurrentUser,
    pagination: PaginationDep,
    queue: Annotated[
        BookingListingQueue, Query(description="Which listings to show.")
    ] = BookingListingQueue.PENDING,
) -> Any:
    reviews, total = await listing_review.list_reviews(
        session, actor=user, queue=queue, pagination=pagination
    )
    return BookingListingReviewList(
        data=reviews, count=total, page=pagination.page, size=pagination.size
    )


@router.get(
    "/admin/businesses/{organisation_id}/listing",
    response_model=BookingListingReview,
    summary="Get a business's listing review (Barrels staff)",
    description=(
        "Whether the business asked for the home page listing, whether staff approved "
        "it, and the flags staff review (a self-created business, an owner who left)."
    ),
    operation_id="bookingsGetListingReview",
    responses=_REVIEW_ERRORS,
)
async def get_listing_review(
    *,
    session: SessionDep,
    user: CurrentUser,
    organisation_id: Annotated[str, Path(min_length=1, max_length=100)],
) -> Any:
    return await listing_review.get_review(
        session, actor=user, organisation_id=organisation_id
    )


@router.post(
    "/admin/businesses/{organisation_id}/listing/approve",
    response_model=BookingListingReview,
    summary="Approve a business's home page listing (Barrels staff)",
    description=(
        "Lets a listed business appear on the home page. Audited. 409 when it is "
        "already approved."
    ),
    operation_id="bookingsApproveListing",
    responses=_REVIEW_ERRORS,
)
async def approve_listing(
    *,
    session: SessionDep,
    user: CurrentUser,
    organisation_id: Annotated[str, Path(min_length=1, max_length=100)],
) -> Any:
    review = await listing_review.approve(
        session, actor=user, organisation_id=organisation_id
    )
    await session.commit()
    return review


@router.post(
    "/admin/businesses/{organisation_id}/listing/withdraw",
    response_model=BookingListingReview,
    summary="Withdraw a business's home page listing approval (Barrels staff)",
    description=(
        "Takes a business off the home page. Its booking page still works by its link. "
        "Audited. 409 when it is not approved."
    ),
    operation_id="bookingsWithdrawListing",
    responses=_REVIEW_ERRORS,
)
async def withdraw_listing(
    *,
    session: SessionDep,
    user: CurrentUser,
    organisation_id: Annotated[str, Path(min_length=1, max_length=100)],
) -> Any:
    review = await listing_review.withdraw(
        session, actor=user, organisation_id=organisation_id
    )
    await session.commit()
    return review


# --- waitlist for a fully booked day (#2054, gap 8) ------------------------------------

#: One-click leave links arrive from mail providers' shared addresses, so the leave
#: route has its own scope (the token is in the path, so it never keys the limit).
WAITLIST_LEAVE_SCOPE = "bookings-public-waitlist-leave"
WaitlistLeaveToken = Annotated[
    str,
    Path(
        min_length=16,
        max_length=400,
        description="The leave link from a waitlist mail.",
    ),
]
#: Staff read the waitlist with the agenda permission, change it with the booking
#: permission, and switch it on or off with the settings permission (permissions.py).
WaitlistRead = Annotated[
    OrgContext,
    Depends(
        with_tenant(
            require_org_permission("bookings.agenda.read", session_app="bookings")
        )
    ),
]
WaitlistManage = Annotated[
    OrgContext,
    Depends(
        with_tenant(
            require_org_permission("bookings.bookings.manage", session_app="bookings")
        )
    ),
]
WaitlistSettingsManage = Annotated[
    OrgContext,
    Depends(
        with_tenant(
            require_org_permission("bookings.settings.manage", session_app="bookings")
        )
    ),
]


def _waitlist_receipt(entry: Any) -> BookingWaitlistReceipt:
    return BookingWaitlistReceipt(
        id=entry.id,
        service_id=entry.service_id,
        wanted_on=entry.wanted_on,
        window=waitlist.window_of(entry.window_from, entry.window_to),
        provider_id=entry.provider_id,
    )


@router.post(
    "/public/{slug}/waitlist/email-code",
    response_model=BookingWaitlistCodeSent,
    summary="Email a code before joining the waitlist",
    description=(
        "Emails a 6-digit code (valid 10 minutes) to `customer_email` so the address "
        "can be proved before joining. `required: false` only for a signed-in account "
        "that already vouches for the address. The answer does not depend on whether "
        "the address is a customer. Turnstile is always required. A day with no working "
        "hours for the service answers 409 `WAITLIST_DAY_CLOSED`. Unknown, disabled "
        "and unentitled pages answer 404."
    ),
    operation_id="bookingsRequestWaitlistCode",
    responses={
        **BAD_REQUEST,
        **NOT_FOUND,
        **CONFLICT,
        429: {"model": RateLimitedBody, "description": "Too many codes requested"},
        503: {"description": "Verification is temporarily unavailable"},
    },
)
@limiter.limit("5/minute;20/hour")
async def request_waitlist_code(
    *,
    request: Request,
    session: SessionDep,
    slug: Annotated[str, Path(max_length=60)],
    payload: BookingWaitlistCodeRequest,
) -> Any:
    profile = await service.get_public_profile(session, slug)
    service.require_taking_bookings(profile)
    outcome = await check_turnstile(
        request,
        payload.turnstile_token,
        await public.booking_turnstile_policy(session, profile),
        session=session,
    )
    if outcome is TurnstileOutcome.REJECTED:
        raise VerificationFailedError
    if outcome is TurnstileOutcome.UNREACHABLE:
        raise VerificationRetryError
    payer = await optional_account(request, session, app="bookings")
    ttl = await waitlist.request_code(
        session,
        profile,
        service_id=payload.service_id,
        wanted_on=payload.wanted_on,
        email=str(payload.customer_email),
        payer=payer,
    )
    await session.commit()
    return BookingWaitlistCodeSent(required=ttl > 0, expires_in_seconds=ttl)


@router.post(
    "/public/{slug}/waitlist/email-code/confirm",
    response_model=BookingWaitlistProof,
    summary="Exchange the waitlist code for a proof",
    description=(
        "Checks the code from `waitlist/email-code`. A correct code is single use and "
        "returns a proof to send as `email_proof` when joining, valid 15 minutes. A "
        "wrong or expired code is 400; five wrong answers lock the email for 15 minutes."
    ),
    operation_id="bookingsConfirmWaitlistCode",
    responses={
        **BAD_REQUEST,
        **NOT_FOUND,
        429: {"model": RateLimitedBody, "description": "Too many attempts"},
        503: {"description": "Verification is temporarily unavailable"},
    },
)
@limiter.limit("10/minute")
async def confirm_waitlist_code(
    *,
    request: Request,
    session: SessionDep,
    slug: Annotated[str, Path(max_length=60)],
    payload: BookingWaitlistCodeConfirm,
) -> Any:
    _ = request
    profile = await service.get_public_profile(session, slug)
    service.require_taking_bookings(profile)
    proof, ttl = await waitlist.confirm_code(
        profile,
        service_id=payload.service_id,
        wanted_on=payload.wanted_on,
        email=str(payload.customer_email),
        code=payload.code,
    )
    return BookingWaitlistProof(proof=proof, expires_in_seconds=ttl)


@router.post(
    "/public/{slug}/waitlist",
    response_model=BookingWaitlistReceipt,
    status_code=status.HTTP_201_CREATED,
    summary="Join the waitlist for a day",
    description=(
        "Asks to be told when a time opens for one service on one date, optionally "
        "one provider and a part of the day. Needs `email_proof` (or a signed-in "
        "account that vouches for the email). Joining again for the same service and "
        "date returns the entry already held. A business with the waitlist off, or a "
        "customer with three active entries, answers 409 with a `code` "
        "(`WAITLIST_CLOSED`, `WAITLIST_FULL`); so does a day with no working hours for "
        "the service (or a whole-business closure), `WAITLIST_DAY_CLOSED`. Turnstile is "
        "always required. The receipt "
        "is the same whether or not the address is a customer."
    ),
    operation_id="bookingsJoinWaitlist",
    responses={
        **BAD_REQUEST,
        **NOT_FOUND,
        **CONFLICT,
        403: {
            "model": ApiError,
            "description": "No valid `email_proof` (`email_verification_required`)",
        },
        429: {"model": RateLimitedBody, "description": "Too many requests"},
        503: {"description": "Verification is temporarily unavailable"},
    },
)
@limiter.limit("10/minute")
async def join_public_waitlist(
    *,
    request: Request,
    session: SessionDep,
    slug: Annotated[str, Path(max_length=60)],
    payload: BookingWaitlistJoin,
) -> Any:
    profile = await service.get_public_profile(session, slug)
    service.require_taking_bookings(profile)
    if payload.website:
        # Honeypot: look successful, store nothing.
        public.logger.info("Waitlist honeypot tripped; dropped")
        return BookingWaitlistReceipt(
            id=uuid.uuid4(),
            service_id=payload.service_id,
            wanted_on=payload.wanted_on,
            window=payload.window,
            provider_id=payload.provider_id,
        )
    outcome = await check_turnstile(
        request,
        payload.turnstile_token,
        await public.booking_turnstile_policy(session, profile),
        session=session,
    )
    if outcome is TurnstileOutcome.REJECTED:
        raise VerificationFailedError
    # Unreachable Cloudflare is not fatal here: the emailed proof is always required,
    # and a signed-in payer's own verification does not stand in for it.
    payer = await optional_account(request, session, app="bookings")
    joined = await waitlist.join(
        session,
        profile,
        service_id=payload.service_id,
        wanted_on=payload.wanted_on,
        window=payload.window,
        provider_id=payload.provider_id,
        name=payload.customer_name,
        email=str(payload.customer_email),
        phone=payload.customer_phone,
        email_proof=payload.email_proof,
        payer=payer,
        email_only=outcome is TurnstileOutcome.UNREACHABLE,
    )
    receipt = _waitlist_receipt(joined.entry)
    try:
        await session.commit()
    except BaseException:
        # The commit failed, so the join never happened: give the proof back.
        await joined.proof.release()
        raise
    return receipt


@router.post(
    "/public/waitlist/{token}/leave",
    status_code=204,
    summary="Leave the waitlist",
    description=(
        "Closes the waitlist entry the leave link in a waitlist mail belongs to. The "
        "link is also the one-click `List-Unsubscribe` target (RFC 8058), so any body "
        "is accepted. Leaving twice is harmless. Unknown, expired or tampered links "
        "answer 404."
    ),
    operation_id="bookingsLeaveWaitlist",
    responses={**NOT_FOUND},
)
@limiter.limit("60/minute", scope=WAITLIST_LEAVE_SCOPE)
async def leave_waitlist(
    *, request: Request, session: SessionDep, token: WaitlistLeaveToken
) -> None:
    _ = request
    await waitlist.leave(session, token)
    await session.commit()


@router.get(
    "/org/waitlist",
    response_model=BookingWaitlistList,
    summary="List the waitlist for a day",
    description=(
        "Every waitlist entry for one service and local date, in join order, with its "
        "status and how many mails it got. `enabled` tells Studio whether the business "
        "takes waitlist requests."
    ),
    operation_id="bookingsListWaitlist",
    responses={**READ_ERRORS},
)
async def list_waitlist(
    *,
    session: SessionDep,
    org: WaitlistRead,
    service_id: uuid.UUID,
    wanted_on: date,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    offset: Annotated[int, Query(ge=0, le=100_000)] = 0,
) -> Any:
    enabled = await service.get_profile(session, org.organisation_id)
    rows = await waitlist.list_entries(
        session,
        org.organisation_id,
        service_id=service_id,
        wanted_on=wanted_on,
        limit=limit,
        offset=offset,
    )
    return BookingWaitlistList(
        enabled=enabled.waitlist_enabled,
        entries=[
            BookingWaitlistEntry(
                id=entry.id,
                status=entry.status,
                customer_name=contact.name,
                customer_email=contact.email,
                customer_phone=contact.phone,
                wanted_on=entry.wanted_on,
                window=waitlist.window_of(entry.window_from, entry.window_to),
                provider_id=entry.provider_id,
                notify_count=entry.notify_count,
                notified_at=entry.notified_at,
                created_at=entry.created_at,
                expires_at=entry.expires_at,
                closed_at=entry.closed_at,
            )
            for entry, contact in rows
        ],
    )


@router.delete(
    "/org/waitlist/{entry_id}",
    status_code=204,
    summary="Remove a waitlist entry",
    description="Staff take an entry off the waitlist. Removing a closed entry does nothing.",
    operation_id="bookingsRemoveWaitlistEntry",
    responses={**WRITE_ERRORS},
)
async def remove_waitlist_entry(
    *, session: SessionDep, org: WaitlistManage, entry_id: uuid.UUID
) -> None:
    await waitlist.remove(session, org.organisation_id, entry_id)
    await session.commit()


@router.put(
    "/org/waitlist/settings",
    response_model=BookingWaitlistSettings,
    summary="Switch the waitlist on or off",
    description=(
        "Off by default. Off stops new joins and new mails; entries held stay and "
        "resume if it is switched on again before their date ends."
    ),
    operation_id="bookingsSetWaitlistSettings",
    responses={**WRITE_ERRORS},
)
async def set_waitlist_settings(
    *,
    session: SessionDep,
    org: WaitlistSettingsManage,
    payload: BookingWaitlistSettingsUpdate,
) -> Any:
    enabled = await waitlist.set_enabled(session, org.organisation_id, payload.enabled)
    await session.commit()
    return BookingWaitlistSettings(enabled=enabled)
