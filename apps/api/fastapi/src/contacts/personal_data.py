"""Contacts' part of "Download your data": what each business holds about you.

A business keeps its own record of a customer. It stays after the account is deleted
unless the person asks for it to be erased (ADR-0033 amendment 3), and this section
says so. The record has the business and the time of the latest link to the account,
never the address, the name or the phone the business holds (the account's own address is
already in the file). Consent choices are given only when recorded since that link, or
after a claim (``contacts.link_history``). Never the business's private notes, a keyed hash or ``source``.
"""

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.personal_data import Person, Section, read_pages, utc_text
from src.contacts.link_history import Linked, linked_contacts, made_since_link
from src.contacts.models import Contact, ContactConsent
from src.organisations.models import PlatformOrganisation

NOTE = (
    "Each business keeps its own record of you as its customer. It stays after you "
    "delete your account unless you ask to have it erased. The name and phone it holds "
    "are not in this file: the record does not show which account typed them."
)


def _linked_at(linked: dict[str, Linked], contact_id: str) -> datetime | None:
    link = linked.get(contact_id)
    return link.linked_at if link else None


async def about(session: AsyncSession, person: Person) -> list[Section]:
    linked = await linked_contacts(session, person.user_id)
    contacts = await read_pages(
        session,
        select(
            Contact.id,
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
        .where(
            Contact.user_id == person.user_id,
            Contact.erased_at.is_(None),
            made_since_link(linked, Contact.id, ContactConsent.recorded_at),
        )
        .order_by(ContactConsent.recorded_at, ContactConsent.id),
    )
    return [
        Section(
            "business_records",
            "What businesses hold about you",
            [
                {
                    "business": r.business,
                    "linked_at": utc_text(_linked_at(linked, r.id)),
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
            note="Only choices recorded since the business's record was linked to your account, or that you claimed. If we have no date for the link, none are in the file.",
        ),
    ]
