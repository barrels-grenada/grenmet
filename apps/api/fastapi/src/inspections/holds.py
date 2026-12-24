"""A photo follows the rule of what it belongs to, like the words beside it."""

import uuid

from sqlalchemy import select, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import grants
from src.organisations.models import Membership
from src.storage import holds

from .models import Answer, Finding, Inspection, Photo, SubjectKind


async def is_held(
    session: AsyncSession, reader: Membership, file_id: uuid.UUID
) -> bool:
    """Whether the photo belongs to a person's work that ``reader`` may not read about,
    or was not sent with anything yet, so that nobody knows what it is of.
    Their own uploads and the inspections they started are theirs to see."""
    if await grants.has_org_permission(
        session, membership=reader, permission_key="inspections.persons.read"
    ):
        return False
    of_a_person = (
        Inspection.organisation_id == reader.organisation_id,
        Inspection.subject_kind == SubjectKind.PERSON_WORK.value,
    )
    photo = [str(file_id)]
    hidden = union_all(
        select(Answer.id)
        .join(Inspection, Inspection.id == Answer.inspection_id)
        .where(
            *of_a_person,
            Inspection.started_by != reader.user_id,
            Answer.photo_ids.contains(photo),
        ),
        select(Finding.id)
        .join(Inspection, Inspection.id == Finding.inspection_id)
        .where(
            *of_a_person,
            Inspection.started_by != reader.user_id,
            Finding.photo_ids.contains(photo),
        ),
    ).limit(1)
    sent = select(Photo.file_id).where(
        Photo.organisation_id == reader.organisation_id, Photo.file_id == file_id
    )
    if await session.scalar(sent) and await session.scalar(hidden) is None:
        return False
    from src.storage import uploads  # needs the database, and this loads at start

    return not await uploads.uploaded_by(session, reader.user_id, [file_id])


def register() -> None:
    holds.register("inspection-photo", is_held)
