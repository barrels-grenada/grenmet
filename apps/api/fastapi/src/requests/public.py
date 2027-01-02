"""The public side: which forms are open, sending one, looking up its state (#1892).

Built on the contact form's parts: the site key, its Turnstile policy, its inbox and
the delivery log. Functions flush; the router commits.
"""

import logging
from datetime import datetime, timedelta

from sqlalchemy import ColumnElement, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.contact_forms import service as contact_service
from src.exceptions import AppValidationError
from src.notifications import service as notification_service
from src.organisations import service as organisation_service
from src.organisations import sites
from src.organisations.exceptions import PublicSiteNotFoundError
from src.organisations.sites import ResolvedSite
from src.utils.datetime import utc_now
from src.utils.email_hash import hash_email_variant, normalise_email

from . import email_cards, mail, notifications, service
from .exceptions import FormNotOpenError, LookupFailedError, RequestConflictError
from .kinds import check_dates
from .models import (
    DEFAULT_RETENTION_DAYS,
    MIN_RETENTION_DAYS,
    RequestAction,
    RequestEvent,
    RequestKind,
    RequestSettings,
    SenderRequest,
)
from .schemas import RequestFormsPublic, SenderRequestCreate

logger = logging.getLogger(__name__)

PRODUCT = "requests"
#: Confirmations one address gets per queue in a day.
MAX_CONFIRMATIONS_A_DAY = 5
#: What the staff history says when a request got no confirmation.
OVER_DAILY_LIMIT = (
    "No confirmation was mailed: the daily limit of "
    f"{MAX_CONFIRMATIONS_A_DAY} confirmations to this address was reached."
)
SUPPRESSED = "No confirmation was mailed: this address cannot get our mail."
FLOOD_FULL = "No confirmation was mailed: too many requests came in at once."
#: Requests per organisation and queue in an hour before its mails slow down.
BUSY_AN_HOUR = 30
#: The longest a mail waits in a flood. A request past it is stored without mails, so a
#: flood that lasts for days leaves no queue of days behind it.
MAX_MAIL_WAIT = timedelta(hours=4)
#: How long one wait for a lock may last before the sender is asked to try again.
LOCK_WAIT = "5s"


async def require_site(session: AsyncSession, site_key: str) -> ResolvedSite:
    """The site, when it takes messages and its organisation has this product."""
    site = await sites.require_public_site(session, site_key)
    if not site.accepts_contact or not await organisation_service.is_app_enabled(
        session, organisation_id=site.organisation_id, app_key=PRODUCT
    ):
        raise PublicSiteNotFoundError()
    return site


async def forms(session: AsyncSession, site: ResolvedSite) -> RequestFormsPublic:
    settings = await session.get(RequestSettings, site.organisation_id)
    if settings is None:
        return RequestFormsPublic(
            kinds=[], airports=[], retention_days=DEFAULT_RETENTION_DAYS
        )
    return RequestFormsPublic.model_validate(
        {
            "kinds": settings.open_kinds,
            "airports": settings.airports,
            "retention_days": settings.retention_days,
        }
    )


def _check_airport(airport: str | None, airports: list[str]) -> None:
    if airports and airport not in airports:
        raise AppValidationError("Choose one of the airports")
    if airport is not None and not airports:
        raise AppValidationError("This form does not ask for an airport")


async def require_target(
    session: AsyncSession, site: ResolvedSite, body: SenderRequestCreate
) -> RequestFormsPublic:
    """The form is open, the airport is one it offers and the dates are possible today;
    answers today's forms."""
    open_forms = await forms(session, site)
    if body.details.kind not in open_forms.kinds:
        raise FormNotOpenError()
    _check_airport(body.airport, open_forms.airports)
    try:
        check_dates(body.details)
    except ValueError as error:
        raise AppValidationError(str(error)) from error
    return open_forms


async def _lock(session: AsyncSession, name: str) -> None:
    """Hold ``name`` until the caller's transaction ends."""
    await session.execute(
        select(func.pg_advisory_xact_lock(func.hashtextextended(name, 0)))
    )


async def _already_stored(
    session: AsyncSession, site: ResolvedSite, body: SenderRequestCreate
) -> SenderRequest | None:
    """The request a first try stored, when its answer was lost on the way back."""
    request: SenderRequest | None = await session.scalar(
        select(SenderRequest).where(
            SenderRequest.site_key == site.key,
            SenderRequest.request_key == body.request_key,
        )
    )
    if request is None:
        return None
    if (
        request.organisation_id != site.organisation_id
        or request.email != normalise_email(str(body.email))
        or request.details != body.details.model_dump(mode="json")
        or (request.name, request.phone, request.airport)
        != (body.name, body.phone, body.airport)
    ):
        raise RequestConflictError("This form was already sent with other answers")
    return request


async def require_sendable(
    session: AsyncSession, site: ResolvedSite, body: SenderRequestCreate
) -> None:
    """The form is open, or this is a second try of a request that is stored: its
    sender gets the reference even when the form was closed or a date passed in
    between."""
    if await _already_stored(session, site, body) is None:
        await require_target(session, site, body)


def _queue_key(request: SenderRequest) -> str:
    prefix = "restricted:" if request.kind == RequestKind.FOOTAGE.value else ""
    return f"{prefix}{request.organisation_id}"


def _same_queue(request: SenderRequest) -> ColumnElement[bool]:
    """Footage has its own daily and hourly limits and mail schedule."""
    footage = SenderRequest.kind == RequestKind.FOOTAGE.value
    return footage if request.kind == RequestKind.FOOTAGE.value else ~footage


async def _saved_since(
    session: AsyncSession, request: SenderRequest, age: timedelta, *, same_sender: bool
) -> int:
    where = [
        SenderRequest.organisation_id == request.organisation_id,
        SenderRequest.created_at > utc_now() - age,
        _same_queue(request),
    ]
    if same_sender:
        where.append(SenderRequest.sender_hash == request.sender_hash)
    count = await session.scalar(
        select(func.count()).select_from(SenderRequest).where(*where)
    )
    return count or 0


async def _why_unconfirmed(session: AsyncSession, request: SenderRequest) -> str | None:
    """Why this request gets no confirmation, for the staff history; None when it does.

    Two requests at once must not both be the last one allowed, so the count is
    taken under a lock. ``sender_hash`` counts spellings of one mailbox together."""
    assert request.email is not None
    await _lock(
        session, f"requests-confirm:{_queue_key(request)}:{request.sender_hash}"
    )
    if await notification_service.is_suppressed(session=session, email=request.email):
        return SUPPRESSED
    today = await _saved_since(session, request, timedelta(days=1), same_sender=True)
    return OVER_DAILY_LIMIT if today > MAX_CONFIRMATIONS_A_DAY else None


async def _ring(
    session: AsyncSession, request: SenderRequest, *, flood_hour: str | None = None
) -> None:
    footage = request.kind == RequestKind.FOOTAGE.value
    keys = (
        service.reader_keys(request.kind) if footage else frozenset({service.READ_KEY})
    )
    people = await service.readers(session, request.organisation_id, keys)
    notified = await notification_service.notify(
        session,
        event_key=notifications.MANY_RECEIVED if flood_hour else notifications.RECEIVED,
        organisation_id=request.organisation_id,
        recipients=[person.id for person in people],
        context={"count": BUSY_AN_HOUR} if flood_hour else {},
        dedupe_key=(
            f"requests-many:{_queue_key(request)}:{flood_hour}" if flood_hour else None
        ),
        recipients_only=True,
    )
    # A repeat of the hourly notice can legitimately reach zero new readers.
    if not people or (not flood_hour and not notified):
        logger.warning(
            "No reader notified for an incoming request",
            extra={"organisation_id": request.organisation_id},
        )


async def _pace(
    session: AsyncSession, request: SenderRequest
) -> tuple[bool, datetime | None]:
    """Whether this request is mailed about, and when: now (None), or later in a flood.

    A flood never closes a form: past ``BUSY_AN_HOUR`` the mails go one request a
    minute and staff hear of it once in each clock hour. When the next free minute is
    past ``MAX_MAIL_WAIT`` the request takes none: the sender has the reference on the
    page and staff have the inbox and the notice. One lock covers the count, the
    minute taken and the notice: without it two requests at once would take the same
    minute, and the second notice would fail on its unique key and undo its request."""
    await _lock(session, f"requests-pace:{_queue_key(request)}")
    now = utc_now()
    over = (
        await _saved_since(session, request, timedelta(hours=1), same_sender=False)
        - BUSY_AN_HOUR
    )
    if over <= 0:
        if request.kind == RequestKind.FOOTAGE.value:
            await _ring(session, request)
        return True, None
    await _ring(session, request, flood_hour=f"{now:%Y%m%d%H}")
    last = await session.scalar(
        select(func.max(SenderRequest.mails_at)).where(
            SenderRequest.organisation_id == request.organisation_id,
            _same_queue(request),
        )
    )
    due = max(now, last or now) + timedelta(minutes=1)
    if due - now > MAX_MAIL_WAIT:
        return False, None
    request.mails_at = due
    return True, due


async def submit(
    session: AsyncSession, site: ResolvedSite, body: SenderRequestCreate
) -> SenderRequest:
    """Store the request, alert its readers and confirm to the sender.

    Raises the driver's ``lock_not_available`` after ``LOCK_WAIT``; the router answers it."""
    await session.execute(
        text("SELECT set_config('lock_timeout', :value, true)"), {"value": LOCK_WAIT}
    )
    await _lock(session, f"requests-send:{site.key}:{body.request_key}")
    stored = await _already_stored(session, site, body)
    if stored is not None:
        return stored
    open_forms = await require_target(session, site, body)
    email = normalise_email(str(body.email))
    request = SenderRequest(
        organisation_id=site.organisation_id,
        site_key=site.key,
        request_key=body.request_key,
        kind=body.details.kind.value,
        airport=body.airport,
        name=body.name,
        email=email,
        sender_hash=hash_email_variant(email),
        phone=body.phone,
        details=body.details.model_dump(mode="json"),
        # The setting may have changed since the page was read: the shorter one holds.
        promised_days=MIN_RETENTION_DAYS
        if body.details.kind == RequestKind.FOOTAGE
        else min(body.retention_days, open_forms.retention_days),
    )
    session.add(request)
    await session.flush()
    received = RequestEvent(
        request_id=request.id,
        organisation_id=site.organisation_id,
        action=RequestAction.RECEIVED.value,
    )
    session.add(received)
    footage = request.kind == RequestKind.FOOTAGE.value
    if not footage:
        logger.info(
            "Public request received",
            extra={"organisation_id": site.organisation_id, "subject_id": request.id},
        )
    mailed, run_at = await _pace(session, request)
    if not mailed:
        if not footage:
            logger.warning(
                "Public request stored without mails: the queue of a flood is full",
                extra={
                    "organisation_id": site.organisation_id,
                    "subject_id": request.id,
                },
            )
        received.text = FLOOD_FULL
        return request
    inbox = None if footage else contact_service.site_recipient(site.key, site)
    if inbox:
        mail.tell_staff(
            session,
            request=request,
            to=inbox,
            card=email_cards.for_staff(),
            run_at=run_at,
        )
    elif not footage:
        logger.warning(
            "Public request received, but the site has no inbox to tell",
            extra={"organisation_id": site.organisation_id, "subject_id": request.id},
        )
    received.text = await _why_unconfirmed(session, request)
    if received.text is None:
        mail.confirm(
            session,
            request=request,
            to=email,
            card=email_cards.received(
                site_name=site.name, kind=request.kind, reference=request.reference
            ),
            run_at=run_at,
        )
    return request


async def look_up(
    session: AsyncSession, site: ResolvedSite, *, reference: str, email: str
) -> SenderRequest:
    """One query on both values and one refusal, so neither is ever confirmed alone."""
    request: SenderRequest | None = await session.scalar(
        select(SenderRequest).where(
            SenderRequest.organisation_id == site.organisation_id,
            SenderRequest.reference == reference.upper(),
            SenderRequest.email == normalise_email(email),
        )
    )
    if request is None:
        raise LookupFailedError()
    return request
