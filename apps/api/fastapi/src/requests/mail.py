"""Queue one request email in the caller's transaction."""

from collections.abc import Sequence
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import email_layout as layout
from src.notifications import dispatch
from src.notifications import service as notification_service
from src.notifications.models import OutboundEmail, OutboundEmailStatus

from .models import RequestAction, RequestEvent, SenderRequest
from .schemas import RequestMailState

#: Starts the delivery log key of every mail to a sender, so erasing one reaches this
#: module's mail and none of the organisation's other mail to the address.
KEY_PREFIX = "request:"
#: Starts the key of every notice to the site's inbox. That address can be typed as a
#: sender's too, and erasing it must leave the notices about other people's requests.
STAFF_KEY_PREFIX = "request-notice:"


def sender_prefix(request: SenderRequest) -> str:
    """Starts the key of every mail to the sender of this one request."""
    return f"{KEY_PREFIX}{request.id}:"


def received_key(request: SenderRequest) -> str:
    """The key of a request's one confirmation, so an answer can drop it unsent."""
    return f"{sender_prefix(request)}received"


def _step_key(request: SenderRequest, event: RequestEvent) -> str:
    if event.action == RequestAction.RECEIVED.value:
        return received_key(request)
    return f"{sender_prefix(request)}{event.id}"


def _queue(
    session: AsyncSession,
    *,
    request: SenderRequest,
    to: str,
    card: layout.EmailCard,
    transactional: bool = True,
    run_at: datetime | None = None,
) -> OutboundEmail:
    # The outbox row carries the delivery log's id only.
    return notification_service.enqueue_email(
        session=session,
        to_email=to,
        subject=card.subject,
        transactional=transactional,
        # Never "requested": anybody can type a stranger's address, so outside
        # production only the listed addresses get mail.
        kind="broadcast",
        template=layout.CARD_TEMPLATE,
        props=layout.to_props(card),
        organisation_id=request.organisation_id,
        run_at=run_at,
    )


def confirm(
    session: AsyncSession,
    *,
    request: SenderRequest,
    to: str,
    card: layout.EmailCard,
    run_at: datetime | None,
) -> None:
    """Confirm to an address nobody has proved to own. Not transactional: a bounce or
    a complaint that comes while it waits stops it when it is sent."""
    row = _queue(
        session,
        request=request,
        to=to,
        card=card,
        transactional=False,
        run_at=run_at,
    )
    row.dedupe_key = received_key(request)


def tell_staff(
    session: AsyncSession,
    *,
    request: SenderRequest,
    to: str,
    card: layout.EmailCard,
    run_at: datetime | None,
) -> None:
    row = _queue(session, request=request, to=to, card=card, run_at=run_at)
    row.dedupe_key = f"{STAFF_KEY_PREFIX}{request.id}"


def answer(
    session: AsyncSession,
    *,
    request: SenderRequest,
    event: RequestEvent,
    to: str,
    card: layout.EmailCard,
) -> None:
    """``event`` is the step the mail tells about; it has its id already."""
    row = _queue(session, request=request, to=to, card=card)
    row.dedupe_key = _step_key(request, event)


async def states(
    session: AsyncSession, request: SenderRequest, events: Sequence[RequestEvent]
) -> dict[int, RequestMailState]:
    """What became of each step's mail, by the step's id. The delivery log answers; a
    mail it does not hold any more is left out."""
    keys = {_step_key(request, event): event.id for event in events}
    rows = await session.scalars(
        select(OutboundEmail).where(
            OutboundEmail.organisation_id == request.organisation_id,
            OutboundEmail.dedupe_key.in_(keys),
        )
    )
    return {keys[row.dedupe_key]: _state(row) for row in rows if row.dedupe_key}


def _state(row: OutboundEmail) -> RequestMailState:
    if row.status == OutboundEmailStatus.SENT.value:
        return RequestMailState.SENT
    if dispatch.is_unsent(row):
        return RequestMailState.WAITING
    return RequestMailState.NOT_SENT
