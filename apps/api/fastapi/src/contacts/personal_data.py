"""Contacts' part of "Download your data": what each business holds about you.

A business keeps its own record of a customer. It stays after the account is deleted
unless the person asks for it to be erased (ADR-0033 amendment 3), and this section
says so. Never the business's private notes, never a keyed hash, never ``source``.
"""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.personal_data import Person, Section, read_pages, utc_text
from src.contacts.models import Contact, ContactConsent
from src.organisations.models import PlatformOrganisation

NOTE = (
    "Each business keeps its own record of you as its customer. It stays after you "
    "delete your account unless you ask to have it erased."
)


async def about(session: AsyncSession, person: Person) -> list[Section]:
    contacts = await read_pages(
        session,
        select(
            Contact.name,
            Contact.email,
            Contact.phone,
            Contact.created_at,
            PlatformOrganisation.name.label("business"),
        )
        .select_from(Contact)
        .join(PlatformOrganisation, PlatformOrganisation.id == Contact.organisation_id)
        .where(Contact.user_id == person.user_id, Contact.erased_at.is_(None))
        .order_by(Contact.created_at, Contact.id),
    )
    consents = await read_pages(
        session,
        select(
            ContactConsent.purpose,
            ContactConsent.granted,
            ContactConsent.granted_at,
            ContactConsent.revoked_at,
            ContactConsent.recorded_at,
            PlatformOrganisation.name.label("business"),
        )
        .select_from(ContactConsent)
        .join(Contact, Contact.id == ContactConsent.contact_id)
        .join(
            PlatformOrganisation,
            PlatformOrganisation.id == ContactConsent.organisation_id,
        )
        .where(Contact.user_id == person.user_id, Contact.erased_at.is_(None))
        .order_by(ContactConsent.recorded_at, ContactConsent.id),
    )
    return [
        Section(
            "business_records",
            "What businesses hold about you",
            [
                {
                    "business": r.business,
                    "name": r.name,
                    "email": r.email,
                    "phone": r.phone,
                    "added_at": utc_text(r.created_at),
                }
                for r in contacts
            ],
            note=NOTE,
        ),
        Section(
            "business_consents",
            "Your choices recorded by businesses",
            [
                {
                    "business": r.business,
                    "purpose": r.purpose,
                    "granted": r.granted,
                    "granted_at": utc_text(r.granted_at),
                    "revoked_at": utc_text(r.revoked_at),
                    "recorded_at": utc_text(r.recorded_at),
                }
                for r in consents
            ],
        ),
    ]
