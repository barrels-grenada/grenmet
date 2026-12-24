"""Queue one request email in the caller's transaction."""

from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from src import email_layout as layout
from src.notifications import service as notification_service

from .models import SenderRequest

#: Starts the delivery log key of every request mail, so erasing a sender reaches
#: this module's mail and none of the organisation's other mail to the address.
KEY_PREFIX = "request:"


def received_key(request: SenderRequest) -> str:
    """The key of a request's one confirmation, so an answer can drop it unsent."""
    return f"{KEY_PREFIX}{request.id}:received"


def queue(
    session: AsyncSession,
    *,
    request: SenderRequest,
    to: str,
    card: layout.EmailCard,
    run_at: datetime | None = None,
    key: str | None = None,
) -> None:
    # The outbox row carries the delivery log's id only.
    row = notification_service.enqueue_email(
        session=session,
        to_email=to,
        subject=card.subject,
        transactional=True,
        template=layout.CARD_TEMPLATE,
        props=layout.to_props(card),
        organisation_id=request.organisation_id,
        run_at=run_at,
    )
    row.dedupe_key = key or f"{KEY_PREFIX}{request.id}:{row.id}"
