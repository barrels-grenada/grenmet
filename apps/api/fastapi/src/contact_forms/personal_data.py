"""Contact forms' part of "Download your data": the forms sent from your verified address."""

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.personal_data import Person, Section, read_pages, utc_text
from src.contact_forms.models import ContactDataRequest, ContactMessage


async def about(session: AsyncSession, person: Person) -> list[Section]:
    if person.verified_email is None:
        return []
    address = person.verified_email.strip().lower()
    messages = await read_pages(
        session,
        select(
            ContactMessage.site,
            ContactMessage.name,
            ContactMessage.email,
            ContactMessage.subject,
            ContactMessage.message,
            ContactMessage.created_at,
        )
        .where(func.lower(func.trim(ContactMessage.email)) == address)
        .order_by(ContactMessage.created_at, ContactMessage.id),
    )
    requests = await read_pages(
        session,
        select(
            ContactDataRequest.site,
            ContactDataRequest.name,
            ContactDataRequest.email,
            ContactDataRequest.organisation,
            ContactDataRequest.purpose,
            ContactDataRequest.parameters,
            ContactDataRequest.stations,
            ContactDataRequest.period_start,
            ContactDataRequest.period_end,
            ContactDataRequest.data_format,
            ContactDataRequest.intended_use,
            ContactDataRequest.consent_at,
            ContactDataRequest.created_at,
        )
        .where(func.lower(func.trim(ContactDataRequest.email)) == address)
        .order_by(ContactDataRequest.created_at, ContactDataRequest.id),
    )
    return [
        Section(
            "contact_messages",
            "Messages you sent through a contact form",
            [
                {
                    "site": r.site,
                    "name": r.name,
                    "email": r.email,
                    "subject": r.subject,
                    "message": r.message,
                    "sent_at": utc_text(r.created_at),
                }
                for r in messages
            ],
            note="Found by your verified address. Kept for 24 months, then deleted.",
        ),
        Section(
            "data_requests",
            "Weather data requests you sent",
            [
                {
                    "site": r.site,
                    "name": r.name,
                    "email": r.email,
                    "organisation": r.organisation,
                    "purpose": r.purpose,
                    "parameters": list(r.parameters or []),
                    "stations": r.stations,
                    "period_start": utc_text(r.period_start),
                    "period_end": utc_text(r.period_end),
                    "format": r.data_format,
                    "intended_use": r.intended_use,
                    "agreed_at": utc_text(r.consent_at),
                    "sent_at": utc_text(r.created_at),
                }
                for r in requests
            ],
            note="Found by your verified address. Kept for 24 months, then deleted.",
        ),
    ]
