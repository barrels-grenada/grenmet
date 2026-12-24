"""A photo follows the rule of what it belongs to, like the words beside it."""

import uuid

from sqlalchemy import select, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import grants
from src.organisations.models import Membership
from src.storage import holds

from .models import Answer, Finding, Inspection, SubjectKind
from .readers import readable


async def is_held(
    session: AsyncSession, reader: Membership, file_id: uuid.UUID
) -> bool:
    """Whether the photo belongs to a person's work that ``reader`` may not read about.
    A finding they raised themselves shows them its photos."""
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
        .where(*of_a_person, Finding.photo_ids.contains(photo)),
    ).limit(1)
    if await session.scalar(hidden) is None:
        return False
    shown = await session.scalar(
        select(Finding.id)
        .where(
            Finding.organisation_id == reader.organisation_id,
            Finding.photo_ids.contains(photo),
            readable(viewer_id=reader.user_id, sees_persons=False),
        )
        .limit(1)
    )
    return shown is None


def register() -> None:
    holds.register("inspection-photo", is_held)
