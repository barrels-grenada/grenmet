"""Subscriptions' part of "Download your data": the mailing lists on your address.

Found by the keyed hash of the account's address, or by the address itself for old rows
that have no hash, and only when the address is verified.
"""

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.personal_data import Person, Section, read_pages, utc_text
from src.subscriptions.models import ListSubscription
from src.utils.email_hash import hash_email


async def about(session: AsyncSession, person: Person) -> list[Section]:
    if person.verified_email is None:
        return []
    rows = await read_pages(
        session,
        select(
            ListSubscription.list_key,
            ListSubscription.email,
            ListSubscription.status,
            ListSubscription.requested_at,
            ListSubscription.confirmed_at,
            ListSubscription.unsubscribed_at,
        )
        .where(
            or_(
                ListSubscription.email_hash == hash_email(person.verified_email),
                # Old rows have no hash, only the address.
                func.lower(func.trim(ListSubscription.email))
                == person.verified_email.strip().lower(),
            )
        )
        .order_by(ListSubscription.requested_at, ListSubscription.id),
    )
    return [
        Section(
            "mailing_lists",
            "Mailing lists on your address",
            [
                {
                    "list": r.list_key,
                    "email": r.email,
                    "status": r.status,
                    "requested_at": utc_text(r.requested_at),
                    "confirmed_at": utc_text(r.confirmed_at),
                    "unsubscribed_at": utc_text(r.unsubscribed_at),
                }
                for r in rows
            ],
        )
    ]
