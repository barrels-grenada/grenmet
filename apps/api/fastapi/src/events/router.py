"""Barrels Events API: /api/v1/events/...

Public reads need no sign-in (an Events token personalises them). Member
writes need an Events app session (ADR-0016). Organiser and moderator routes
add ``events.organiser.manage`` / ``events.moderate``.
"""

import uuid
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Path, Query, Request, Response, status

from src import idempotency
from src.dependencies import StepUpAdminUser
from src.models import ApiError, Message
from src.openapi_responses import UNAUTHENTICATED, RateLimitedBody
from src.rate_limit import account_address, limiter
from src.turnstile import events_turnstile_policy, require_turnstile

from . import schemas, service
from .dependencies import (
    EventsMember,
    EventsModerator,
    EventsOrganiser,
    EventsSession,
    EventsViewer,
    LimitedMember,
    LimitedViewer,
    OrganiserScope,
)
from .service import org_orders

router = APIRouter(prefix="/events", tags=["events"])

Slug = Annotated[str, Path(pattern=schemas.SLUG_PATTERN)]
Handle = Annotated[str, Path(pattern=schemas.HANDLE_PATTERN)]
# Counted per account, or per visitor when signed out (``account_address``). The scope
# makes one count of all addresses: without it each would have a count of its own.
MEMBER_PAGE_LIMIT = "60/minute;600/hour"
PROFILE_LIMIT = "10/minute;60/hour"
BLOCK_LIMIT = "30/minute;300/hour"
_ManagedSlug = Annotated[
    str | None,
    Query(
        pattern=schemas.SLUG_PATTERN,
        description="Organiser to act for when the member manages several.",
    ),
]

_NOT_FOUND: dict[int | str, dict[str, Any]] = {
    404: {"model": ApiError, "description": "Not found"}
}
_MEMBER: dict[int | str, dict[str, Any]] = {
    401: {"model": ApiError, "description": "Sign in to Barrels Events"},
    404: {"model": ApiError, "description": "Not found"},
    429: {"model": RateLimitedBody, "description": "Rate limit exceeded"},
}
_MEMBER_PAGE: dict[int | str, dict[str, Any]] = {**_NOT_FOUND, 429: _MEMBER[429]}
_ORGANISER: dict[int | str, dict[str, Any]] = {
    **_MEMBER,
    403: {"model": ApiError, "description": "Organiser access required"},
    409: {"model": ApiError, "description": "Invalid listing"},
}
_MODERATOR: dict[int | str, dict[str, Any]] = {
    **_MEMBER,
    403: {"model": ApiError, "description": "Moderator access required"},
}


def _viewer_id(viewer: Any) -> uuid.UUID | None:
    return viewer.id if viewer is not None else None


# --- Public reads -------------------------------------------------------------------


@router.get(
    "/listings",
    response_model=schemas.ListingCardList,
    status_code=status.HTTP_200_OK,
    summary="List upcoming events",
    description="Published public events, soonest first, filtered by Grenada-calendar window, category, parish, price, tag or text; and by catalogue type, category and subcategory slug, pricing type, access (public only: private listings are never listed) and booking mode.",
    responses={
        **UNAUTHENTICATED,
    },
)
async def list_listings(
    *,
    session: EventsSession,
    viewer: EventsViewer,
    when: schemas.When | None = None,
    category: schemas.Category | None = None,
    parish: schemas.Parish | None = None,
    price: Literal["free", "paid"] | None = None,
    type: schemas.ListingType | None = None,
    category_slug: Annotated[str | None, Query(pattern=schemas.SLUG_PATTERN)] = None,
    subcategory_slug: Annotated[str | None, Query(pattern=schemas.SLUG_PATTERN)] = None,
    pricing: schemas.PricingType | None = None,
    access: Literal["public"] | None = None,
    booking_mode: schemas.BookingMode | None = None,
    tag: Annotated[str | None, Query(max_length=30)] = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    organiser: Annotated[str | None, Query(pattern=schemas.SLUG_PATTERN)] = None,
    include_past: bool = False,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0, le=100000)] = 0,
) -> schemas.ListingCardList:
    data, count = await service.list_listings(
        session,
        viewer_id=_viewer_id(viewer),
        when=when,
        category=category,
        parish=parish,
        price=price,
        listing_type=type,
        category_slug=category_slug,
        subcategory_slug=subcategory_slug,
        pricing=pricing,
        access=access,
        booking_mode=booking_mode,
        tag=tag,
        query=q,
        organiser_slug=organiser,
        include_past=include_past,
        limit=limit,
        offset=offset,
    )
    return schemas.ListingCardList(data=data, count=count)


@router.get(
    "/public/categories",
    response_model=schemas.EventCategoryTree,
    status_code=status.HTTP_200_OK,
    summary="List event categories",
    description="Active categories with their subcategories and the number of upcoming published public listings in each (ADR-0046).",
)
async def list_categories(*, session: EventsSession) -> schemas.EventCategoryTree:
    return schemas.EventCategoryTree(data=await service.category_tree(session))


@router.get(
    "/listings/{slug}",
    response_model=schemas.ListingDetail,
    status_code=status.HTTP_200_OK,
    summary="Get an event",
    description="A published event with organiser, group and ticket tiers.",
    responses=_NOT_FOUND,
)
async def get_listing(
    *, session: EventsSession, viewer: EventsViewer, slug: Slug
) -> schemas.ListingDetail:
    return await service.get_listing(session, slug, _viewer_id(viewer))


@router.get(
    "/organisers/{slug}",
    response_model=schemas.OrganiserPublic,
    status_code=status.HTTP_200_OK,
    summary="Get an organiser",
    description="Public organiser profile with follower count and public links.",
    responses=_NOT_FOUND,
)
async def get_organiser(
    *, session: EventsSession, viewer: EventsViewer, slug: Slug
) -> schemas.OrganiserPublic:
    return await service.get_organiser(session, slug, _viewer_id(viewer))


@router.get(
    "/groups",
    response_model=list[schemas.GroupSummary],
    status_code=status.HTTP_200_OK,
    summary="List groups",
    description="Every group with member counts and its next meetup.",
    responses={
        **UNAUTHENTICATED,
    },
)
async def list_groups(
    *, session: EventsSession, viewer: EventsViewer
) -> list[schemas.GroupSummary]:
    return await service.list_groups(session, _viewer_id(viewer))


@router.get(
    "/groups/{slug}",
    response_model=schemas.GroupDetail,
    status_code=status.HTTP_200_OK,
    summary="Get a group",
    description="Group with members, announcements, upcoming meetups and (for members) its chat.",
    responses=_NOT_FOUND,
)
async def get_group(
    *, session: EventsSession, viewer: EventsViewer, slug: Slug
) -> schemas.GroupDetail:
    return await service.get_group(session, slug, _viewer_id(viewer))


@router.get(
    "/people/{handle}",
    response_model=schemas.ProfilePublic,
    status_code=status.HTTP_200_OK,
    summary="Get a member profile",
    description="Respects profile visibility and blocks; restricted profiles show only name and headline.",
    responses=_MEMBER_PAGE,
)
@limiter.limit(MEMBER_PAGE_LIMIT, key_func=account_address, scope="events-member-page")
async def get_person(
    *, request: Request, session: EventsSession, viewer: LimitedViewer, handle: Handle
) -> schemas.ProfilePublic:
    _ = request
    return await service.get_person(session, handle, _viewer_id(viewer))


@router.post(
    "/suggestions",
    response_model=Message,
    status_code=status.HTTP_201_CREATED,
    summary="Suggest a missing event",
    description="A signed-in member may suggest an event; suggestions are reviewed before anything is published.",
    responses=_MEMBER,
)
@limiter.limit("5/minute")
async def create_suggestion(
    *,
    request: Request,
    session: EventsSession,
    user: EventsMember,
    body: schemas.SuggestionCreate,
) -> Message:
    _ = request
    await service.create_suggestion(session, user, body)
    return Message(message="Thanks — we'll review it before it appears.")


# --- Member --------------------------------------------------------------------------


@router.get(
    "/me/profile",
    response_model=schemas.MyProfile,
    status_code=status.HTTP_200_OK,
    summary="Get my profile",
    description="The signed-in member's editable profile, created on first use.",
    responses=_MEMBER,
)
async def get_my_profile(
    *, session: EventsSession, user: EventsMember
) -> schemas.MyProfile:
    profile = await service.get_or_create_profile(session, user)
    return await service.my_profile(session, profile)


@router.patch(
    "/me/profile",
    response_model=schemas.MyProfile,
    status_code=status.HTTP_200_OK,
    summary="Update my profile",
    description="Change handle, name, headline, bio, parish, interests, intents or visibility.",
    responses={**_MEMBER, 409: {"model": ApiError, "description": "Handle taken"}},
)
@limiter.limit(PROFILE_LIMIT, key_func=account_address, scope="events-profile")
async def update_my_profile(
    *,
    request: Request,
    session: EventsSession,
    user: LimitedMember,
    body: schemas.ProfileUpdate,
) -> schemas.MyProfile:
    _ = request
    profile = await service.update_profile(session, user, body)
    return await service.my_profile(session, profile)


@router.get(
    "/me/plans",
    response_model=schemas.PlansPublic,
    status_code=status.HTTP_200_OK,
    summary="Get my plans",
    description="Upcoming events I'm going to or saved, my groups and organisers I follow.",
    responses=_MEMBER,
)
async def get_my_plans(
    *, session: EventsSession, user: EventsMember
) -> schemas.PlansPublic:
    return await service.plans(session, user)


@router.put(
    "/listings/{slug}/rsvp",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="RSVP to an event",
    description="Mark yourself as going. Idempotent.",
    responses=_MEMBER,
)
@limiter.limit("30/minute")
async def rsvp_listing(
    *, request: Request, session: EventsSession, user: EventsMember, slug: Slug
) -> Response:
    _ = request
    await service.set_rsvp(session, user, slug, going=True)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete(
    "/listings/{slug}/rsvp",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Cancel an RSVP",
    description="Remove yourself from an event's going list. Idempotent.",
    responses=_MEMBER,
)
async def cancel_listing_rsvp(
    *, session: EventsSession, user: EventsMember, slug: Slug
) -> Response:
    await service.set_rsvp(session, user, slug, going=False)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put(
    "/listings/{slug}/save",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Save an event",
    description="Bookmark an event. Idempotent.",
    responses=_MEMBER,
)
@limiter.limit("60/minute")
async def save_listing(
    *, request: Request, session: EventsSession, user: EventsMember, slug: Slug
) -> Response:
    _ = request
    await service.set_saved(session, user, slug, saved=True)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete(
    "/listings/{slug}/save",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Unsave an event",
    description="Remove a bookmark. Idempotent.",
    responses=_MEMBER,
)
async def unsave_listing(
    *, session: EventsSession, user: EventsMember, slug: Slug
) -> Response:
    await service.set_saved(session, user, slug, saved=False)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put(
    "/organisers/{slug}/follow",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Follow an organiser",
    description="Follow to hear about new events. Idempotent.",
    responses=_MEMBER,
)
@limiter.limit("30/minute")
async def follow_organiser(
    *, request: Request, session: EventsSession, user: EventsMember, slug: Slug
) -> Response:
    _ = request
    await service.set_follow(session, user, slug, following=True)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete(
    "/organisers/{slug}/follow",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Unfollow an organiser",
    description="Stop following. Idempotent.",
    responses=_MEMBER,
)
async def unfollow_organiser(
    *, session: EventsSession, user: EventsMember, slug: Slug
) -> Response:
    await service.set_follow(session, user, slug, following=False)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put(
    "/groups/{slug}/membership",
    response_model=Message,
    status_code=status.HTTP_200_OK,
    summary="Join a group",
    description="Join an open group, or request to join an approval group.",
    responses=_MEMBER,
)
@limiter.limit("30/minute")
async def join_group(
    *, request: Request, session: EventsSession, user: EventsMember, slug: Slug
) -> Message:
    _ = request
    result = await service.set_membership(session, user, slug, member=True)
    return Message(message="Request sent" if result == "pending" else "Joined")


@router.delete(
    "/groups/{slug}/membership",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Leave a group",
    description="Leave a group or withdraw a join request. Idempotent.",
    responses=_MEMBER,
)
async def leave_group(
    *, session: EventsSession, user: EventsMember, slug: Slug
) -> Response:
    await service.set_membership(session, user, slug, member=False)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/me/network",
    response_model=schemas.NetworkPublic,
    status_code=status.HTTP_200_OK,
    summary="Get my network",
    description="Connections, pending requests both ways, and people you may know.",
    responses=_MEMBER,
)
async def get_my_network(
    *, session: EventsSession, user: EventsMember
) -> schemas.NetworkPublic:
    return await service.network(session, user)


@router.post(
    "/connections",
    response_model=Message,
    status_code=status.HTTP_200_OK,
    summary="Request a connection",
    description="Send a connection request; accepts theirs if they already asked you.",
    responses={**_MEMBER, 409: {"model": ApiError, "description": "Not allowed"}},
)
@limiter.limit("20/minute")
async def request_connection(
    *,
    request: Request,
    session: EventsSession,
    user: EventsMember,
    body: schemas.ConnectionCreate,
) -> Message:
    _ = request
    await service.request_connection(session, user, body.handle)
    return Message(message="Request sent")


@router.post(
    "/connections/{connection_id}/accept",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Accept a connection request",
    description="Accept a request addressed to you.",
    responses=_MEMBER,
)
async def accept_connection(
    *, session: EventsSession, user: EventsMember, connection_id: uuid.UUID
) -> Response:
    await service.accept_connection(session, user, connection_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete(
    "/connections/{connection_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Remove a connection",
    description="Remove a connection, cancel your request or decline theirs.",
    responses=_MEMBER,
)
async def remove_connection(
    *, session: EventsSession, user: EventsMember, connection_id: uuid.UUID
) -> Response:
    await service.remove_connection(session, user, connection_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put(
    "/blocks/{handle}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Block a member",
    description="Hide each of you from the other and end any connection. Idempotent.",
    responses={**_MEMBER, 409: {"model": ApiError, "description": "Not allowed"}},
)
@limiter.limit(BLOCK_LIMIT, key_func=account_address, scope="events-block")
async def block_member(
    *, request: Request, session: EventsSession, user: LimitedMember, handle: Handle
) -> Response:
    _ = request
    await service.set_block(session, user, handle, blocked=True)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete(
    "/blocks/{handle}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Unblock a member",
    description="Remove a block. Idempotent.",
    responses=_MEMBER,
)
@limiter.limit(BLOCK_LIMIT, key_func=account_address, scope="events-block")
async def unblock_member(
    *, request: Request, session: EventsSession, user: LimitedMember, handle: Handle
) -> Response:
    _ = request
    await service.set_block(session, user, handle, blocked=False)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/reports",
    response_model=Message,
    status_code=status.HTTP_201_CREATED,
    summary="Report something",
    description="Report a profile, message, group or event to the moderators.",
    responses=_MEMBER,
)
@limiter.limit("10/minute")
async def create_report(
    *,
    request: Request,
    session: EventsSession,
    user: EventsMember,
    body: schemas.ReportCreate,
) -> Message:
    _ = request
    await service.create_report(session, user, body)
    return Message(message="Thanks. Our team will review your report.")


@router.get(
    "/threads",
    response_model=list[schemas.ThreadSummary],
    status_code=status.HTTP_200_OK,
    summary="List my conversations",
    description="Direct and group conversations, most recent first.",
    responses=_MEMBER,
)
async def list_threads(
    *, session: EventsSession, user: EventsMember
) -> list[schemas.ThreadSummary]:
    return await service.list_threads(session, user)


@router.post(
    "/threads",
    response_model=schemas.ThreadSummary,
    status_code=status.HTTP_200_OK,
    summary="Open a direct conversation",
    description="Open (or reuse) a direct thread. Allowed only between connections or members of a shared group.",
    responses={
        **_MEMBER,
        403: {"model": ApiError, "description": "Messaging not allowed"},
    },
)
@limiter.limit("20/minute")
async def open_thread(
    *,
    request: Request,
    session: EventsSession,
    user: EventsMember,
    body: schemas.ThreadCreate,
) -> schemas.ThreadSummary:
    _ = request
    thread_id = await service.open_direct_thread(session, user, body.handle)
    detail = await service.get_thread(session, user, thread_id)
    return schemas.ThreadSummary(
        id=detail.id,
        kind=detail.kind,
        title=detail.title,
        group_slug=detail.group_slug,
        last_message=detail.messages[-1].body if detail.messages else None,
        last_sent_at=detail.messages[-1].sent_at if detail.messages else None,
    )


@router.get(
    "/threads/{thread_id}",
    response_model=schemas.ThreadDetail,
    status_code=status.HTTP_200_OK,
    summary="Get a conversation",
    description="Messages in a conversation you take part in; blocked members are hidden.",
    responses=_MEMBER,
)
async def get_thread(
    *, session: EventsSession, user: EventsMember, thread_id: uuid.UUID
) -> schemas.ThreadDetail:
    return await service.get_thread(session, user, thread_id)


@router.post(
    "/threads/{thread_id}/messages",
    response_model=schemas.MessagePublic,
    status_code=status.HTTP_201_CREATED,
    summary="Send a message",
    description="Post to a conversation. The messaging rule is re-checked on every send.",
    responses={
        **_MEMBER,
        403: {"model": ApiError, "description": "Messaging not allowed"},
    },
)
@limiter.limit("30/minute")
async def send_message(
    *,
    request: Request,
    session: EventsSession,
    user: EventsMember,
    thread_id: uuid.UUID,
    body: schemas.MessageCreate,
) -> schemas.MessagePublic:
    _ = request
    return await service.send_message(session, user, thread_id, body)


# --- Organiser -----------------------------------------------------------------------


@router.get(
    "/manage",
    response_model=schemas.ManagedOrganiser,
    status_code=status.HTTP_200_OK,
    summary="Get my organiser workspace",
    description="The organiser I belong to and all its listings, including drafts.",
    responses=_ORGANISER,
)
async def get_managed_organiser(
    *,
    session: EventsSession,
    user: EventsOrganiser,
    scope: OrganiserScope,
    organiser: _ManagedSlug = None,
) -> schemas.ManagedOrganiser:
    return await service.managed_organiser(session, user, scope, organiser)


@router.post(
    "/manage/organiser",
    response_model=schemas.OrganiserPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Request an organiser account",
    description=(
        "Create an organiser backed by a new platform organisation with me as owner. "
        "It starts unverified (pending) until a moderator verifies it."
    ),
    responses={
        **_MEMBER,
        409: {
            "model": ApiError,
            "description": "Name taken or request already pending",
        },
    },
)
@limiter.limit("5/hour")
async def request_organiser(
    *,
    request: Request,
    session: EventsSession,
    user: EventsMember,
    body: schemas.OrganiserCreate,
) -> schemas.OrganiserPublic:
    _ = request
    return await service.request_organiser(session, user, body)


@router.put(
    "/manage/organiser/logo",
    response_model=schemas.OrganiserPublic,
    status_code=status.HTTP_200_OK,
    summary="Set the organiser logo",
    description=(
        "Attach a completed `organiser-logo` upload of the organiser's organisation "
        "(see `POST /storage/uploads`), or send null to clear it."
    ),
    responses=_ORGANISER,
)
async def set_organiser_logo(
    *,
    session: EventsSession,
    user: EventsOrganiser,
    scope: OrganiserScope,
    body: schemas.OrganiserLogoUpdate,
    organiser: _ManagedSlug = None,
) -> schemas.OrganiserPublic:
    return await service.set_organiser_logo(
        session, user, body.file_id, scope, organiser
    )


@router.post(
    "/manage/organiser/resubmit",
    response_model=schemas.OrganiserPublic,
    status_code=status.HTTP_200_OK,
    summary="Resubmit a rejected organiser for review",
    description=(
        "Owners and admins of an organiser whose verification was rejected put it "
        "back in the moderation queue (pending). 409 unless it is rejected."
    ),
    responses=_ORGANISER,
)
async def resubmit_organiser(
    *,
    session: EventsSession,
    user: EventsOrganiser,
    scope: OrganiserScope,
    organiser: _ManagedSlug = None,
) -> schemas.OrganiserPublic:
    return await service.resubmit_organiser(session, user, scope, organiser)


@router.patch(
    "/manage/organiser",
    response_model=schemas.OrganiserPublic,
    status_code=status.HTTP_200_OK,
    summary="Edit my approved organiser's profile",
    description=(
        "Owners and admins of an approved organiser change its public name, bio, "
        "brand colour and public links (website, email, phone, WhatsApp, Instagram, "
        "Facebook, TikTok); null or blank clears a colour or link. Links are "
        "validated and stored normalised (https website, E.164 phone, handles). "
        "Send only the fields to change; the slug is fixed and the approval stays. "
        "Each real change is logged. Pass ?organiser=<slug> when you manage several."
    ),
    responses={
        **_ORGANISER,
        422: {
            "model": ApiError,
            "description": "Invalid profile or organiser not chosen",
        },
    },
)
async def update_organiser_profile(
    *,
    session: EventsSession,
    user: EventsOrganiser,
    scope: OrganiserScope,
    body: schemas.OrganiserProfileUpdate,
    organiser: _ManagedSlug = None,
) -> schemas.OrganiserPublic:
    return await service.update_organiser_profile(session, user, body, scope, organiser)


@router.post(
    "/manage/listings",
    response_model=schemas.ManagedListing,
    status_code=status.HTTP_201_CREATED,
    summary="Create an event listing",
    description="Create a draft or published listing for my organiser, with ticket tiers.",
    responses=_ORGANISER,
)
async def create_managed_listing(
    *,
    session: EventsSession,
    user: EventsOrganiser,
    scope: OrganiserScope,
    body: schemas.ListingUpsert,
    organiser: _ManagedSlug = None,
) -> schemas.ManagedListing:
    return await service.create_listing(session, user, body, scope, organiser)


@router.get(
    "/manage/{listing_id}/activity",
    response_model=list[schemas.ActivityEntry],
    status_code=status.HTTP_200_OK,
    summary="Get a listing's activity history",
    description="Append-only record of who changed the listing and what, newest first.",
    responses=_ORGANISER,
)
async def get_listing_activity(
    *,
    session: EventsSession,
    user: EventsOrganiser,
    scope: OrganiserScope,
    listing_id: uuid.UUID,
    organiser: _ManagedSlug = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> list[schemas.ActivityEntry]:
    return await service.listing_activity(
        session, user, listing_id, scope, organiser, limit
    )


@router.post(
    "/manage/{listing_id}/admissions",
    response_model=schemas.AdmissionPublic,
    status_code=status.HTTP_200_OK,
    summary="Admit a ticket at the door",
    description="Scan a ticket's QR token or enter its code. A ticket is admitted once; a second scan is refused with who admitted it and when, unless it repeats the same idempotency key.",
    responses={
        **_ORGANISER,
        409: {
            "model": ApiError,
            "description": "Already admitted, cancelled or for another event",
        },
    },
)
async def admit_ticket(
    *,
    session: EventsSession,
    user: EventsOrganiser,
    scope: OrganiserScope,
    listing_id: uuid.UUID,
    body: schemas.AdmissionCreate,
    organiser: _ManagedSlug = None,
) -> schemas.AdmissionPublic:
    return await service.admit_ticket(session, user, listing_id, body, scope, organiser)


@router.get(
    "/manage/{listing_id}/manifest",
    response_model=schemas.Manifest,
    status_code=status.HTTP_200_OK,
    summary="Get the door manifest",
    description="Every valid ticket for the event with its holder and admission time, plus live counts. Used for the printable door list.",
    responses=_ORGANISER,
)
async def get_manifest(
    *,
    session: EventsSession,
    user: EventsOrganiser,
    scope: OrganiserScope,
    listing_id: uuid.UUID,
    organiser: _ManagedSlug = None,
) -> schemas.Manifest:
    return await service.manifest(session, user, listing_id, scope, organiser)


@router.get(
    "/manage/settlement",
    response_model=schemas.SettlementOverview,
    status_code=status.HTTP_200_OK,
    summary="Settlement across my events",
    description="One summary row per ticketed event: issued, claimed, admitted, cancelled and cash, with a count of discrepancies.",
    responses=_ORGANISER,
)
async def get_organiser_settlement(
    *,
    session: EventsSession,
    user: EventsOrganiser,
    scope: OrganiserScope,
    organiser: _ManagedSlug = None,
) -> schemas.SettlementOverview:
    return await service.organiser_settlement(session, user, scope, organiser)


@router.get(
    "/manage/{listing_id}/settlement",
    response_model=schemas.Settlement,
    status_code=status.HTTP_200_OK,
    summary="Get an event's settlement report",
    description="Issued vs claimed vs admitted vs cancelled by channel, per-tier stock, and cash expected vs counted per till, with discrepancies listed.",
    responses=_ORGANISER,
)
async def get_settlement(
    *,
    session: EventsSession,
    user: EventsOrganiser,
    scope: OrganiserScope,
    listing_id: uuid.UUID,
    organiser: _ManagedSlug = None,
) -> schemas.Settlement:
    return await service.settlement(session, user, listing_id, scope, organiser)


@router.get(
    "/manage/{listing_id}/settlement.csv",
    response_class=Response,
    status_code=status.HTTP_200_OK,
    summary="Export an event's settlement report as CSV",
    description="The settlement report as a spreadsheet-ready CSV download.",
    responses={
        **_ORGANISER,
        200: {"content": {"text/csv": {"schema": {"type": "string"}}}},
    },
)
async def get_settlement_csv(
    *,
    session: EventsSession,
    user: EventsOrganiser,
    scope: OrganiserScope,
    listing_id: uuid.UUID,
    organiser: _ManagedSlug = None,
) -> Response:
    body = await service.settlement_csv(session, user, listing_id, scope, organiser)
    return Response(
        content=body,
        media_type="text/csv",
        headers={
            "Content-Disposition": f'attachment; filename="settlement-{listing_id}.csv"'
        },
    )


@router.post(
    "/manage/{listing_id}/cancel",
    response_model=schemas.CancelResult,
    status_code=status.HTTP_200_OK,
    summary="Cancel an event",
    description="Cancel a published event: every valid ticket is cancelled and going, saved and ticket-holding members are notified. Money already paid online is always refunded in full; `refund` is accepted for compatibility and ignored. Outlet cash tickets are refunded by hand.",
    responses={
        **_ORGANISER,
        409: {"model": ApiError, "description": "Not a published event"},
    },
)
async def cancel_event(
    *,
    session: EventsSession,
    user: EventsOrganiser,
    scope: OrganiserScope,
    listing_id: uuid.UUID,
    body: schemas.CancelEvent,
    organiser: _ManagedSlug = None,
) -> schemas.CancelResult:
    async with org_orders.conflict_on_deadlock(session):
        return await service.cancel_event(
            session, user, listing_id, scope, organiser, refund=body.refund
        )


@router.post(
    "/manage/{listing_id}/postpone",
    response_model=schemas.PostponeResult,
    status_code=status.HTTP_200_OK,
    summary="Postpone an event",
    description="Move a published event to new times. Tickets stay valid and holders are notified.",
    responses={
        **_ORGANISER,
        409: {"model": ApiError, "description": "Invalid times or not published"},
    },
)
async def postpone_event(
    *,
    session: EventsSession,
    user: EventsOrganiser,
    scope: OrganiserScope,
    listing_id: uuid.UUID,
    body: schemas.PostponeEvent,
    organiser: _ManagedSlug = None,
) -> schemas.PostponeResult:
    return await service.postpone_event(
        session, user, listing_id, body, scope, organiser
    )


@router.post(
    "/manage/{listing_id}/tickets/{ticket_id}/refund",
    response_model=schemas.RefundPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Record a manual refund",
    description="Record cash or bank money handed back for an outlet cash ticket. The ticket becomes refunded and can no longer be admitted. Online tickets are free and cannot be refunded.",
    responses={
        **_ORGANISER,
        409: {
            "model": ApiError,
            "description": "Not refundable, already refunded or amount too high",
        },
    },
)
async def refund_ticket(
    *,
    session: EventsSession,
    user: EventsOrganiser,
    scope: OrganiserScope,
    listing_id: uuid.UUID,
    ticket_id: uuid.UUID,
    body: schemas.RefundCreate,
    organiser: _ManagedSlug = None,
) -> schemas.RefundPublic:
    return await service.refund_ticket(
        session, user, listing_id, ticket_id, body, scope, organiser
    )


_OUTLET: dict[int | str, dict[str, Any]] = {
    **_ORGANISER,
    409: {
        "model": ApiError,
        "description": "Sold out, wrong amount, till not open or event ended",
    },
}


@router.get(
    "/manage/{listing_id}/outlet",
    response_model=schemas.OutletOverview,
    status_code=status.HTTP_200_OK,
    summary="Get the outlet sale screen",
    description="Tier stock, the caller's cash till and recent outlet sales for an event. Organiser admins and owners only.",
    responses=_ORGANISER,
)
async def get_outlet(
    *,
    session: EventsSession,
    user: EventsOrganiser,
    scope: OrganiserScope,
    listing_id: uuid.UUID,
    organiser: _ManagedSlug = None,
) -> schemas.OutletOverview:
    return await service.outlet_overview(session, user, listing_id, scope, organiser)


@router.post(
    "/manage/{listing_id}/outlet/till",
    response_model=schemas.TillPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Open my cash till",
    description="Start today's till with an opening float. One till per staff member, event and Grenada day.",
    responses=_OUTLET,
)
async def open_till(
    *,
    session: EventsSession,
    user: EventsOrganiser,
    scope: OrganiserScope,
    listing_id: uuid.UUID,
    body: schemas.TillOpen,
    organiser: _ManagedSlug = None,
) -> schemas.TillPublic:
    return await service.open_till(session, user, listing_id, body, scope, organiser)


@router.post(
    "/manage/{listing_id}/outlet/till/close",
    response_model=schemas.TillPublic,
    status_code=status.HTTP_200_OK,
    summary="Close my cash till",
    description="Record the counted cash. The response shows expected cash and the difference.",
    responses=_OUTLET,
)
async def close_till(
    *,
    session: EventsSession,
    user: EventsOrganiser,
    scope: OrganiserScope,
    listing_id: uuid.UUID,
    body: schemas.TillClose,
    organiser: _ManagedSlug = None,
) -> schemas.TillPublic:
    return await service.close_till(session, user, listing_id, body, scope, organiser)


@router.post(
    "/manage/{listing_id}/outlet/sales",
    response_model=schemas.OutletSale,
    status_code=status.HTTP_201_CREATED,
    summary="Sell tickets for cash",
    description="Issue tickets against the shared inventory and record the cash collected. Needs an open till. The buyer needs no account.",
    responses=_OUTLET,
)
async def sell_outlet_tickets(
    *,
    session: EventsSession,
    user: EventsOrganiser,
    scope: OrganiserScope,
    listing_id: uuid.UUID,
    body: schemas.OutletSaleCreate,
    organiser: _ManagedSlug = None,
) -> schemas.OutletSale:
    return await service.sell_tickets(session, user, listing_id, body, scope, organiser)


@router.get(
    "/manage/{listing_id}/outlet/sales/{order_id}",
    response_model=schemas.OutletSale,
    status_code=status.HTTP_200_OK,
    summary="Get an outlet sale",
    description="One outlet sale with its tickets and QR tokens, for printing or reprinting.",
    responses=_ORGANISER,
)
async def get_outlet_sale(
    *,
    session: EventsSession,
    user: EventsOrganiser,
    scope: OrganiserScope,
    listing_id: uuid.UUID,
    order_id: uuid.UUID,
    organiser: _ManagedSlug = None,
) -> schemas.OutletSale:
    return await service.get_sale(session, user, listing_id, order_id, scope, organiser)


@router.put(
    "/manage/listings/{listing_id}",
    response_model=schemas.ManagedListing,
    status_code=status.HTTP_200_OK,
    summary="Update an event listing",
    description="Replace a listing's details and tiers.",
    responses=_ORGANISER,
)
async def update_managed_listing(
    *,
    session: EventsSession,
    user: EventsOrganiser,
    scope: OrganiserScope,
    listing_id: uuid.UUID,
    body: schemas.ListingUpsert,
    organiser: _ManagedSlug = None,
) -> schemas.ManagedListing:
    async with org_orders.conflict_on_deadlock(session):
        return await service.update_listing(
            session, user, listing_id, body, scope, organiser
        )


# --- Tickets -------------------------------------------------------------------------

_CLAIM: dict[int | str, dict[str, Any]] = {
    **_MEMBER,
    400: {"model": ApiError, "description": "Verification failed (Turnstile)"},
    503: {
        "model": ApiError,
        "description": "Verification is switched on but cannot run",
    },
    409: {
        "model": ApiError,
        "description": "Sold out, over the per-account limit, not payable or ended",
    },
}


@router.post(
    "/listings/{slug}/orders",
    response_model=schemas.OrderPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Claim or order tickets",
    description='Claim tickets as the signed-in member. Free tiers issue tickets at once. A paid tier creates the order as `pending_payment`, holds the stock until `payment_expires_at` and returns `checkout_url` (null when the organiser records the payment by hand); the tickets appear once the payment is captured. Each tier has an allocation and a per-account limit. An optional `Idempotency-Key` header makes a retry return the same order (a different request with the same key is 409). While the API has EVENTS_TURNSTILE_ENABLED (separate from the TURNSTILE_ENABLED switch of the other public forms), a missing or rejected Cloudflare Turnstile token (`turnstile_token`) is 400 "Verification failed" before anything is held; a replay of an order already started with the same `Idempotency-Key` is not checked again.',
    responses=_CLAIM,
)
@limiter.limit("20/minute")
async def claim_tickets(
    *,
    request: Request,
    session: EventsSession,
    user: EventsMember,
    slug: Slug,
    body: schemas.OrderCreate,
    idempotency_key: idempotency.OptionalIdempotencyKey,
) -> schemas.OrderPublic:
    policy = events_turnstile_policy()
    if policy.mode != "off" and (
        idempotency_key is None
        or not await service.has_order_for_key(session, user, slug, idempotency_key)
    ):
        await require_turnstile(request, body.turnstile_token, policy, session=session)
    return await service.claim_tickets(
        session, user, slug, body, idempotency_key=idempotency_key
    )


@router.get(
    "/me/orders/{order_id}",
    response_model=schemas.OrderPublic,
    status_code=status.HTTP_200_OK,
    summary="Get one of my orders",
    description="The member's own order: its status, the tickets once issued and, while a paid order waits for money, the checkout link. Poll this after returning from checkout.",
    responses=_MEMBER,
)
async def get_my_order(
    *,
    session: EventsSession,
    user: EventsMember,
    order_id: uuid.UUID,
) -> schemas.OrderPublic:
    return await service.my_order(session, user, order_id)


@router.get(
    "/me/tickets",
    response_model=list[schemas.TicketSummary],
    status_code=status.HTTP_200_OK,
    summary="List my tickets",
    description="The member's tickets, soonest event first, including cancelled ones.",
    responses=_MEMBER,
)
async def list_my_tickets(
    *, session: EventsSession, user: EventsMember
) -> list[schemas.TicketSummary]:
    return await service.my_tickets(session, user)


@router.get(
    "/me/tickets/{ticket_id}",
    response_model=schemas.TicketDetail,
    status_code=status.HTTP_200_OK,
    summary="Get one of my tickets",
    description="A ticket with the signed token to render as its QR code.",
    responses=_MEMBER,
)
async def get_my_ticket(
    *, session: EventsSession, user: EventsMember, ticket_id: uuid.UUID
) -> schemas.TicketDetail:
    return await service.my_ticket(session, user, ticket_id)


@router.post(
    "/me/tickets/{ticket_id}/cancel",
    response_model=schemas.TicketSummary,
    status_code=status.HTTP_200_OK,
    summary="Cancel my ticket",
    description="Cancel an unused ticket before the event starts; the seat goes back on sale.",
    responses={
        **_MEMBER,
        409: {"model": ApiError, "description": "Already cancelled or event started"},
    },
)
async def cancel_my_ticket(
    *, session: EventsSession, user: EventsMember, ticket_id: uuid.UUID
) -> schemas.TicketSummary:
    return await service.cancel_ticket(session, user, ticket_id)


# --- Moderation ----------------------------------------------------------------------


@router.get(
    "/moderation/reports",
    response_model=list[schemas.ReportPublic],
    status_code=status.HTTP_200_OK,
    summary="List open reports",
    description="Reports awaiting review.",
    responses=_MODERATOR,
)
async def list_reports(
    *, session: EventsSession, user: EventsModerator
) -> list[schemas.ReportPublic]:
    _ = user
    return [
        schemas.ReportPublic.model_validate(row, from_attributes=True)
        for row in await service.list_reports(session)
    ]


@router.patch(
    "/moderation/reports/{report_id}",
    response_model=schemas.ReportPublic,
    status_code=status.HTTP_200_OK,
    summary="Resolve a report",
    description="Mark a report actioned or dismissed.",
    responses=_MODERATOR,
)
async def update_report(
    *,
    session: EventsSession,
    user: EventsModerator,
    report_id: uuid.UUID,
    body: schemas.ReportUpdate,
) -> schemas.ReportPublic:
    row = await service.update_report(session, report_id, body, user)
    return schemas.ReportPublic.model_validate(row, from_attributes=True)


@router.get(
    "/moderation/suggestions",
    response_model=list[schemas.SuggestionPublic],
    status_code=status.HTTP_200_OK,
    summary="List pending suggestions",
    description="Resident event suggestions awaiting review.",
    responses=_MODERATOR,
)
async def list_suggestions(
    *, session: EventsSession, user: EventsModerator
) -> list[schemas.SuggestionPublic]:
    _ = user
    return [
        schemas.SuggestionPublic.model_validate(row, from_attributes=True)
        for row in await service.list_suggestions(session)
    ]


@router.patch(
    "/moderation/suggestions/{suggestion_id}",
    response_model=schemas.SuggestionPublic,
    status_code=status.HTTP_200_OK,
    summary="Review a suggestion",
    description="Approve or reject a resident suggestion.",
    responses=_MODERATOR,
)
async def update_suggestion(
    *,
    session: EventsSession,
    user: EventsModerator,
    suggestion_id: uuid.UUID,
    body: schemas.SuggestionUpdate,
) -> schemas.SuggestionPublic:
    row = await service.update_suggestion(session, suggestion_id, body, user)
    return schemas.SuggestionPublic.model_validate(row, from_attributes=True)


@router.get(
    "/moderation/organisers",
    response_model=list[schemas.OrganiserPublic],
    status_code=status.HTTP_200_OK,
    summary="List organiser requests",
    description="Organisers awaiting verification (pending; rejected ones are not listed).",
    responses=_MODERATOR,
)
async def list_pending_organisers(
    *, session: EventsSession, user: EventsModerator
) -> list[schemas.OrganiserPublic]:
    rows = await service.pending_organisers(session)
    return [await service.organiser_public(session, row, user.id) for row in rows]


@router.patch(
    "/moderation/organisers/{organiser_id}",
    response_model=schemas.OrganiserPublic,
    status_code=status.HTTP_200_OK,
    summary="Verify an organiser",
    description=(
        "MFA superuser only (a staff session, not an Events token) with a fresh "
        "step-up (403 `step_up_required`). Approve or "
        "withdraw approval of an organiser account through the same path as "
        "`/admin/moderation/organisers`. 409 for a rejected organiser, which "
        "must be resubmitted first."
    ),
    responses={
        **_MODERATOR,
        409: {
            "model": ApiError,
            "description": "Organiser was rejected and must be resubmitted",
        },
    },
)
async def review_organiser(
    *,
    session: EventsSession,
    admin: StepUpAdminUser,
    organiser_id: uuid.UUID,
    body: schemas.OrganiserReview,
) -> schemas.OrganiserPublic:
    row = await service.review_organiser(session, organiser_id, body.verified, admin)
    return await service.organiser_public(session, row, admin.id)
