"""Passes' part of "Download your data": the airport pass requests the person made.

Found by the account that applied (``applicant_id``), never by an address. The file has
the request as the person typed it (name, company, phone, note) and where it stands: the
organisation, the level, what was asked, the status, the reason given for a decision, the
number and the dates. The applicant reads the reason with the request in the app, so the
file has it too.
"""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.personal_data import Person, Section, read_pages, utc_text
from src.organisations.models import PlatformOrganisation
from src.passes.models import AccessPass


async def about(session: AsyncSession, person: Person) -> list[Section]:
    rows = await read_pages(
        session,
        select(
            PlatformOrganisation.name.label("organisation"),
            AccessPass.action,
            AccessPass.level,
            AccessPass.status,
            AccessPass.reason,
            AccessPass.number,
            AccessPass.applicant_name,
            AccessPass.company,
            AccessPass.phone,
            AccessPass.note,
            AccessPass.valid_from,
            AccessPass.valid_to,
            AccessPass.agreed_at,
            AccessPass.created_at,
            AccessPass.issued_at,
        )
        .join(
            PlatformOrganisation, PlatformOrganisation.id == AccessPass.organisation_id
        )
        .where(AccessPass.applicant_id == person.user_id)
        .order_by(AccessPass.created_at, AccessPass.id),
    )
    return [
        Section(
            "airport_passes",
            "Airport pass requests you made",
            [
                {
                    "organisation": r.organisation,
                    "asked_for": r.action,
                    "level": r.level,
                    "status": r.status,
                    "reason": r.reason,
                    "number": r.number,
                    "name_on_request": r.applicant_name,
                    "company": r.company,
                    "phone": r.phone,
                    "note": r.note,
                    "valid_from": utc_text(r.valid_from),
                    "valid_to": utc_text(r.valid_to),
                    "conditions_agreed_at": utc_text(r.agreed_at),
                    "requested_at": utc_text(r.created_at),
                    "issued_at": utc_text(r.issued_at),
                }
                for r in rows
            ],
            note="The reason is as the security team wrote it for you.",
        )
    ]
