"""Request routes a visitor uses without signing in (#1892, ADR-0025 zone ``public``).

Order of work for a form: the size of the body, the fields, a limit per visitor
address, the site and its open kind, the bot check with no transaction open, a limit
on tries that passed it, then the site again and the locked replay or write. The first limit
is wide because a whole terminal can share one address; the second is the one that
bounds what a person who solves the check can send.
"""

import logging
from collections.abc import Callable, Coroutine
from typing import Annotated, Any

from fastapi import APIRouter, Path, Request, Response, status
from fastapi.routing import APIRoute
from limits import parse
from sqlalchemy.exc import DBAPIError
from starlette.concurrency import run_in_threadpool

from src.db_io import end_transaction
from src.dependencies import SessionDep
from src.models import ApiError
from src.openapi_responses import BAD_REQUEST, CONFLICT, NOT_FOUND, RateLimitedBody
from src.rate_limit import limiter, visitor_address
from src.turnstile import require_turnstile

from . import public
from .exceptions import PublicBodyError, SendingBusyError, TooManyRequestsError
from .models import RequestKind, RequestState
from .schemas import (
    RequestFormsPublic,
    RequestStatusLookup,
    RequestStatusPublic,
    SenderRequestCreate,
    SenderRequestReceived,
)
from .transitions import decision_of

logger = logging.getLogger(__name__)

#: The longest form with every character escaped, and a bot check token.
MAX_BODY_BYTES = 32 * 1024
SENDS_PER_MINUTE = "10/minute"
#: Postgres ``lock_not_available``: a lock was not free within ``public.LOCK_WAIT``.
LOCK_NOT_AVAILABLE = "55P03"
#: Counted only after the bot check, so failed tries cannot use it up.
PASSED_PER_HOUR = "60/hour"


def _require_small_body(request: Request) -> None:
    """Refuse a body of unknown or too large size before any of it is read."""
    declared = request.headers.get("content-length")
    if declared is None:
        raise PublicBodyError(
            "The length of the request is required", status.HTTP_411_LENGTH_REQUIRED
        )
    if not (declared.isascii() and declared.isdigit()):
        raise PublicBodyError("Malformed request", status.HTTP_400_BAD_REQUEST)
    if int(declared) > MAX_BODY_BYTES:
        raise PublicBodyError(
            "The request is too large", status.HTTP_413_CONTENT_TOO_LARGE
        )


class _BoundedRoute(APIRoute):
    """FastAPI reads a JSON body before any dependency runs, so the size is checked
    around the route handler."""

    def get_route_handler(
        self,
    ) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def bounded(request: Request) -> Response:
            if request.method == "POST":
                _require_small_body(request)
            return await handler(request)

        return bounded


router = APIRouter(route_class=_BoundedRoute)

SiteKey = Annotated[str, Path(max_length=40)]

FORM_ERRORS: dict[int | str, dict[str, Any]] = {
    **BAD_REQUEST,
    **NOT_FOUND,
    411: {"model": ApiError, "description": "The length of the request is required"},
    413: {"model": ApiError, "description": "The request is too large"},
    429: {"model": RateLimitedBody, "description": "Too many tries"},
}


async def _within_hourly_limit(request: Request) -> None:
    if not limiter.enabled:
        return
    try:
        allowed = await run_in_threadpool(
            limiter.limiter.hit,
            parse(PASSED_PER_HOUR),
            "requests-public-passed",
            visitor_address(request),
        )
    except Exception:  # the limiter's store is down: take the request, but say so
        logger.warning("Request form limiter unavailable; allowing the request")
        return
    if not allowed:
        raise TooManyRequestsError()


@router.get(
    "/public/{site_key}/forms",
    response_model=RequestFormsPublic,
    status_code=status.HTTP_200_OK,
    summary="Which request forms a site offers",
    description=(
        "The kinds the organisation has opened, the airports to choose from and how "
        "long details are kept. 404 when the site takes no requests."
    ),
    responses={
        **NOT_FOUND,
        429: {"model": RateLimitedBody, "description": "Too many tries"},
    },
)
@limiter.limit("60/minute")
async def read_request_forms(
    *, request: Request, session: SessionDep, site_key: SiteKey
) -> RequestFormsPublic:
    del request  # slowapi reads it from the signature to key the limit
    site = await public.require_site(session, site_key)
    return await public.forms(session, site)


@router.post(
    "/public/{site_key}/requests",
    response_model=SenderRequestReceived,
    status_code=status.HTTP_201_CREATED,
    summary="Send a request to a site",
    description=(
        "Stores the request, tells the site's inbox and mails the sender the "
        "reference. Applies the site's Turnstile policy. The same request again with "
        "the same `request_key` answers the first reference. With `airport_corrected`, "
        "a corrected airport also gets the first reference if the other answers match. "
        "Other answers with that key are a 409. "
        "404 when the site takes no requests or this kind is not open; a "
        "request stored before the form closed still answers its reference. "
        "At most 10 a minute, and 60 an hour that passed the bot check, per visitor. "
        "503 when many people send at once and this one waited too long: nothing is "
        "stored, and the same request may be sent again."
    ),
    responses={
        **FORM_ERRORS,
        **CONFLICT,
        503: {"model": ApiError, "description": "Too many people are sending at once"},
    },
)
@limiter.limit(SENDS_PER_MINUTE)
async def send_request(
    *,
    request: Request,
    session: SessionDep,
    site_key: SiteKey,
    body: SenderRequestCreate,
) -> SenderRequestReceived:
    try:
        site = await public.require_site(session, site_key)
        await public.require_open_or_stored(session, site, body)
        # No transaction is open while Cloudflare is asked.
        await end_transaction(session)
        await require_turnstile(
            request, body.turnstile_token, site.turnstile, session=session
        )
        await _within_hourly_limit(request)
        # The site or the form may have been closed while the visitor was checked.
        # The session would answer from memory, so make it read again.
        session.expire_all()
        site = await public.require_site(session, site_key)
        stored = await public.submit(session, site, body)
        await session.commit()
    except DBAPIError as error:
        if getattr(error.orig, "sqlstate", None) != LOCK_NOT_AVAILABLE:
            raise
        await session.rollback()
        logger.warning("Public request refused: a lock was not free in time")
        raise SendingBusyError() from error
    return SenderRequestReceived(
        reference=stored.reference,
        kind=RequestKind(stored.kind),
        state=RequestState(stored.state),
        received_at=stored.created_at,
    )


@router.post(
    "/public/{site_key}/status",
    response_model=RequestStatusPublic,
    status_code=status.HTTP_200_OK,
    summary="Look up the state of a request",
    description=(
        "Needs the reference and the email the request was sent with; both travel in "
        "the body, never in the address. Answers the state, the decision and the "
        "date only. Every mismatch is the same 404."
    ),
    responses=FORM_ERRORS,
)
@limiter.limit("10/minute")
async def look_up_request_status(
    *,
    request: Request,
    session: SessionDep,
    site_key: SiteKey,
    body: RequestStatusLookup,
) -> RequestStatusPublic:
    site = await public.require_site(session, site_key)
    await end_transaction(session)
    await require_turnstile(
        request, body.turnstile_token, site.turnstile, session=session
    )
    found = await public.look_up(
        session, site, reference=body.reference, email=str(body.email)
    )
    return RequestStatusPublic(
        state=RequestState(found.state),
        decision=decision_of(found),
        state_changed_at=found.state_changed_at,
    )
