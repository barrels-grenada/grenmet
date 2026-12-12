"""Photo proof on a visit or a problem report.

The photo is an organisation upload (``src/storage/uploads.py``, purpose
``janitorial-photo``: private, size and type limited, metadata stripped, read only
through short-lived signed links). A cleaner's uploads belong to their contractor's
organisation, so the organisation is read from the contractor row, never from the
client. A contractor with no organisation recorded cannot take photos: the upload
is refused (fail closed) rather than parked under a guessed owner. The attach step
checks that the finished upload is of this purpose and owned by that organisation,
then keeps only the upload id. The upload must also have been started by the
cleaner's own account: another member's upload id answers like an unknown one.
"""

from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.exceptions import AppValidationError, NotFoundError
from src.janitorial.exceptions import JanitorialConflict, PhotoProofUnavailable
from src.janitorial.models import Contractor, Problem, ProofPhoto, Staff, Visit
from src.storage import uploads

from . import schemas, service

PURPOSE = "janitorial-photo"
MAX_PER_RECORD = 5


async def contractor_organisation(session: AsyncSession, staff: Staff) -> str:
    # A shared row lock held to the end of the attach: an organisation change
    # (``PUT /contractors/{id}/organisation``) waits for it and then sees the photo.
    organisation_id = await session.scalar(
        select(Contractor.organisation_id)
        .where(Contractor.id == staff.contractor_id)
        .with_for_update(read=True)
    )
    if not organisation_id:
        raise PhotoProofUnavailable()
    return organisation_id


async def upload_setup(session: AsyncSession, user: User) -> schemas.PhotoUploadSetup:
    staff = await service.cleaner(session, user)
    organisation_id = await session.scalar(
        select(Contractor.organisation_id).where(Contractor.id == staff.contractor_id)
    )
    return schemas.PhotoUploadSetup(
        ready=bool(organisation_id), organisationId=organisation_id or None
    )


async def _attach(
    session: AsyncSession,
    staff: Staff,
    *,
    visit_id: UUID | None,
    problem_id: UUID | None,
    file_id: UUID,
) -> schemas.ProofPhoto:
    organisation_id = await contractor_organisation(session, staff)
    # Checked on the main database before the lock below is taken.
    if not await uploads.file_is_usable(
        file_id,
        organisation_id=organisation_id,
        purpose=PURPOSE,
        uploader_id=staff.user_id,
    ):
        raise AppValidationError("The photo is not a finished upload for your company")
    # Lock the parent record so two parallel attaches count one after the other and
    # cannot both pass the cap. It is the only row this transaction locks.
    parent = (
        select(Visit.id).where(Visit.id == visit_id)
        if visit_id
        else select(Problem.id).where(Problem.id == problem_id)
    )
    if await session.scalar(parent.with_for_update()) is None:
        raise NotFoundError("Record not found")
    owner = ProofPhoto.visit_id if visit_id else ProofPhoto.problem_id
    count = await session.scalar(
        select(func.count())
        .select_from(ProofPhoto)
        .where(owner == (visit_id or problem_id))
    )
    if (count or 0) >= MAX_PER_RECORD:
        raise JanitorialConflict(f"At most {MAX_PER_RECORD} photos per record")
    photo = ProofPhoto(
        visit_id=visit_id,
        problem_id=problem_id,
        file_id=file_id,
        organisation_id=organisation_id,
        added_by_staff_id=staff.id,
    )
    session.add(photo)
    try:
        await session.flush()
        await session.commit()
    except IntegrityError:
        await session.rollback()
        raise JanitorialConflict("This photo is already attached") from None
    await session.refresh(photo)
    return schemas.ProofPhoto(
        id=photo.id,
        fileId=photo.file_id,
        organisationId=photo.organisation_id,
        createdAt=photo.created_at,
    )


async def attach_to_visit(
    session: AsyncSession, user: User, visit_id: UUID, payload: schemas.PhotoAttach
) -> schemas.ProofPhoto:
    staff = await service.cleaner(session, user)
    own = await session.scalar(
        select(Visit.id).where(Visit.id == visit_id, Visit.staff_id == staff.id)
    )
    if own is None:
        raise NotFoundError("Visit not found")
    return await _attach(
        session, staff, visit_id=visit_id, problem_id=None, file_id=payload.fileId
    )


async def attach_to_problem(
    session: AsyncSession, user: User, problem_id: UUID, payload: schemas.PhotoAttach
) -> schemas.ProofPhoto:
    staff = await service.cleaner(session, user)
    own = await session.scalar(
        select(Problem.id).where(
            Problem.id == problem_id, Problem.reported_by_staff_id == staff.id
        )
    )
    if own is None:
        raise NotFoundError("Problem not found")
    return await _attach(
        session, staff, visit_id=None, problem_id=problem_id, file_id=payload.fileId
    )
