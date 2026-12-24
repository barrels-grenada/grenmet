"""Invoice emails, queued through the notifications outbox (``OutboundEmail``).

The outbox has no attachments, so the email carries the invoice summary and, when
object storage is configured, a time-limited link to the stored PDF. The content is
an ``EmailCard`` (``email_cards.py``), queued as the ``card`` template and rendered
at delivery.
"""

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from src import email_layout as layout
from src.notifications import service as notifications_service
from src.notifications.models import OutboundEmail, OutboundEmailStatus

from . import email_cards
from .models import Invoice, ReminderStage


def queue_invoice_email(
    session: AsyncSession,
    *,
    invoice: Invoice,
    to_email: str,
    pdf_url: str | None,
    organisation_id: str,
) -> OutboundEmail:
    """``organisation_id`` is the customer's organisation: the billing address is its
    contact, so erasure must reach this mail (see ``notifications.service``)."""
    return _queue(session, _issued_card(invoice, pdf_url), to_email, organisation_id)


def _issued_card(invoice: Invoice, pdf_url: str | None) -> layout.EmailCard:
    assert invoice.number is not None
    return email_cards.invoice_issued(
        number=invoice.number,
        entity=invoice.legal_entity_name or "",
        total_minor=invoice.total_minor,
        outstanding_minor=invoice.total_minor - invoice.paid_minor,
        currency=invoice.currency,
        due=invoice.due_date,
        pdf_url=pdf_url,
    )


async def add_pdf_link(
    session: AsyncSession, email_id: uuid.UUID, *, invoice: Invoice, pdf_url: str
) -> bool:
    """Put the PDF link into the issue mail queued before the PDF was stored.

    Only a mail still waiting to be sent is changed (row locked, so the sender cannot
    claim it half-way); one already sent keeps its "another copy on request" text."""
    row = await session.get(
        OutboundEmail, email_id, with_for_update=True, populate_existing=True
    )
    if row is None or row.status != OutboundEmailStatus.PENDING.value:
        return False
    row.props = layout.to_props(_issued_card(invoice, pdf_url))
    return True


def queue_reminder_email(
    session: AsyncSession,
    *,
    invoice: Invoice,
    stage: ReminderStage,
    to_email: str,
    pdf_url: str | None,
    organisation_id: str,
) -> None:
    """``organisation_id`` is the customer's organisation (see ``queue_invoice_email``)."""
    assert invoice.number is not None
    card = email_cards.invoice_reminder(
        stage=stage,
        number=invoice.number,
        entity=invoice.legal_entity_name or "",
        total_minor=invoice.total_minor,
        outstanding_minor=invoice.total_minor - invoice.paid_minor,
        currency=invoice.currency,
        due=invoice.due_date,
        pdf_url=pdf_url,
    )
    _queue(session, card, to_email, organisation_id)


def _queue(
    session: AsyncSession, card: layout.EmailCard, to_email: str, organisation_id: str
) -> OutboundEmail:
    return notifications_service.enqueue_email(
        session=session,
        to_email=to_email,
        kind="broadcast",
        subject=card.subject,
        transactional=True,
        template=layout.CARD_TEMPLATE,
        props=layout.to_props(card),
        organisation_id=organisation_id,
    )
