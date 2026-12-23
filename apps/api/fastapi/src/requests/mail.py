"""Queue one request email in the caller's transaction."""

from sqlalchemy.ext.asyncio import AsyncSession

from src import email_layout as layout
from src.notifications import service as notification_service


def queue(
    session: AsyncSession, *, organisation_id: str, to: str, card: layout.EmailCard
) -> None:
    # The outbox row carries the delivery log's id only. With the organisation on the
    # row, erasing a person reaches this mail too.
    notification_service.enqueue_email(
        session=session,
        to_email=to,
        subject=card.subject,
        transactional=True,
        template=layout.CARD_TEMPLATE,
        props=layout.to_props(card),
        organisation_id=organisation_id,
    )
