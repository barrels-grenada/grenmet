"""Subscriptions' part of "Download your data": the mailing lists on your address.

Found by the keyed hash of the account's address, or by the address itself for old rows
that have no hash, and only when the address is verified. Only a list that is confirmed,
and only its name: a row that is pending or ended is left out, and so are its dates.
"""

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.personal_data import Person, Section, read_pages
from src.subscriptions.models import ListSubscription, SubscriptionStatus
from src.utils.email_hash import hash_email


async def about(session: AsyncSession, person: Person) -> list[Section]:
    if person.verified_email is None:
        return []
    rows = await read_pages(
        session,
        select(
            ListSubscription.list_key,
        )
        .where(
            ListSubscription.status == SubscriptionStatus.CONFIRMED.value,
            or_(
                ListSubscription.email_hash == hash_email(person.verified_email),
                # Old rows have no hash, only the address.
                func.lower(func.trim(ListSubscription.email))
                == person.verified_email.strip().lower(),
            ),
        )
        .order_by(ListSubscription.requested_at, ListSubscription.id),
    )
    return [
        Section(
            "mailing_lists",
            "Mailing lists confirmed on your address",
            [{"list": r.list_key} for r in rows],
            note="Only the names of the lists confirmed on your address.",
        )
    ]
