"""Organisations' part of "Download your data": your memberships, and what you asked to join.

Access keys and uploads belong to the organisation and are not in the file."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.personal_data import Person, Section, read_pages, utc_text
from src.organisations.models import JoinRequest, Membership, PlatformOrganisation


async def about(session: AsyncSession, person: Person) -> list[Section]:
    memberships = await read_pages(
        session,
        select(
            PlatformOrganisation.name,
            Membership.role,
            Membership.status,
            Membership.created_at,
            Membership.updated_at,
        )
        .select_from(Membership)
        .join(
            PlatformOrganisation, PlatformOrganisation.id == Membership.organisation_id
        )
        .where(Membership.user_id == person.user_id)
        .order_by(Membership.created_at, Membership.id),
    )
    asked = await read_pages(
        session,
        select(
            JoinRequest.typed_name,
            JoinRequest.status,
            JoinRequest.created_at,
            JoinRequest.updated_at,
        )
        .where(JoinRequest.user_id == person.user_id)
        .order_by(JoinRequest.created_at, JoinRequest.id),
    )
    return [
        Section(
            "organisations",
            "Organisations you belong to",
            [
                {
                    "organisation": r.name,
                    "role": r.role,
                    "status": r.status,
                    "joined_at": utc_text(r.created_at),
                    "changed_at": utc_text(r.updated_at),
                }
                for r in memberships
            ],
        ),
        Section(
            "organisation_join_requests",
            "Organisations you asked to join",
            [
                {
                    "typed_name": r.typed_name,
                    "status": r.status,
                    "asked_at": utc_text(r.created_at),
                    "changed_at": utc_text(r.updated_at),
                }
                for r in asked
            ],
        ),
    ]
