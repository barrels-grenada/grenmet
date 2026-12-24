"""Rewards' part of "Download your data": your ledger, with the name of each programme."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.personal_data import Person, Section, read_pages, utc_text
from src.organisations.models import PlatformOrganisation
from src.rewards.models import Entry, Program


async def about(session: AsyncSession, person: Person) -> list[Section]:
    rows = await read_pages(
        session,
        select(
            Program.name.label("programme"),
            PlatformOrganisation.name.label("organisation"),
            Entry.kind,
            Entry.amount,
            Entry.status,
            Entry.source_type,
            Entry.reason,
            Entry.created_at,
            Entry.settled_at,
        )
        .select_from(Entry)
        .join(Program, Program.id == Entry.program_id)
        .join(PlatformOrganisation, PlatformOrganisation.id == Entry.organisation_id)
        .where(Entry.account_id == person.user_id)
        .order_by(Entry.created_at, Entry.id),
    )
    return [
        Section(
            "rewards_ledger",
            "Your rewards ledger",
            [
                {
                    "programme": r.programme,
                    "organisation": r.organisation,
                    "kind": r.kind,
                    "amount": r.amount,
                    "status": r.status,
                    "earned_from": r.source_type,
                    "reason": r.reason,
                    "at": utc_text(r.created_at),
                    "settled_at": utc_text(r.settled_at),
                }
                for r in rows
            ],
        )
    ]
