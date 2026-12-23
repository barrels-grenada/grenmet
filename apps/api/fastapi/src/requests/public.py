"""The public side: which forms are open, sending one, looking up its state (#1892).

Built on the contact form's parts: the site key, its Turnstile policy, its inbox and
the delivery log. Functions flush; the router commits.
"""

import logging
from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppValidationError
from src.organisations import service as organisation_service
from src.organisations import sites
from src.organisations.exceptions import PublicSiteNotFoundError
from src.organisations.sites import ResolvedSite
from src.utils.datetime import utc_now
from src.utils.email_hash import normalise_email

from . import email_cards, mail
from .exceptions import FormNotOpenError, LookupFailedError
from .models import (
    DEFAULT_RETENTION_DAYS,
    RequestAction,
    RequestEvent,
    RequestSettings,
    SenderRequest,
)
from .schemas import RequestFormsPublic, SenderRequestCreate

logger = logging.getLogger(__name__)

PRODUCT = "requests"
#: Confirmations one address gets in a day: a stranger can type any address.
MAX_CONFIRMATIONS_A_DAY = 5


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


async def _may_confirm(session: AsyncSession, request: SenderRequest) -> bool:
    sent_today = await session.scalar(
        select(func.count())
        .select_from(SenderRequest)
        .where(
            SenderRequest.organisation_id == request.organisation_id,
            SenderRequest.email == request.email,
            SenderRequest.created_at > utc_now() - timedelta(days=1),
        )
    )
    return (sent_today or 0) <= MAX_CONFIRMATIONS_A_DAY


async def submit(
    session: AsyncSession, site: ResolvedSite, body: SenderRequestCreate
) -> SenderRequest:
    """Store the request, tell the site's inbox and confirm to the sender."""
    open_forms = await forms(session, site)
    kind = body.details.kind
    if kind not in open_forms.kinds:
        raise FormNotOpenError()
    _check_airport(body.airport, open_forms.airports)
    request = SenderRequest(
        organisation_id=site.organisation_id,
        kind=kind.value,
        airport=body.airport,
        name=body.name,
        email=normalise_email(str(body.email)),
        phone=body.phone,
        details=body.details.model_dump(mode="json"),
    )
    session.add(request)
    await session.flush()
    session.add(
        RequestEvent(
            request_id=request.id,
            organisation_id=site.organisation_id,
            action=RequestAction.RECEIVED.value,
        )
    )
    if site.contact_recipient:
        mail.queue(
            session,
            organisation_id=site.organisation_id,
            to=site.contact_recipient,
            card=email_cards.for_staff(kind=request.kind, reference=request.reference),
        )
    if request.email and await _may_confirm(session, request):
        mail.queue(
            session,
            organisation_id=site.organisation_id,
            to=request.email,
            card=email_cards.received(
                site_name=site.name, kind=request.kind, reference=request.reference
            ),
        )
    logger.info(
        "Public request received",
        extra={"organisation_id": site.organisation_id, "subject_id": request.id},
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
