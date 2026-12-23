"""Projects in the daily report (#1873): a name and one short note a week.

Not a project tool: no tasks, dates or budget. Notes are only added; the newest of
a week counts. Service functions flush; routers commit.
"""

from collections.abc import Sequence
from datetime import date, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.exceptions import AppValidationError
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

from .exceptions import OpsLogConflictError, OpsLogProjectNotFoundError
from .models import OpsLogProject, OpsLogProjectNote
from .report_schemas import (
    OpsLogProjectCreate,
    OpsLogProjectNoteCreate,
    OpsLogProjectNotePublic,
    OpsLogProjectPublic,
    OpsLogProjectUpdate,
)

MAX_PROJECTS = 100


def monday_of(day: date) -> date:
    return day - timedelta(days=day.weekday())


async def latest_notes(
    session: AsyncSession, project_ids: Sequence[str], *, until: date
) -> dict[str, OpsLogProjectNote]:
    """Each project's newest note of the newest week that began by ``until``."""
    rows = await session.scalars(
        select(OpsLogProjectNote)
        .distinct(OpsLogProjectNote.project_id)
        .where(
            OpsLogProjectNote.project_id.in_(project_ids),
            OpsLogProjectNote.week_of <= until,
        )
        .order_by(
            OpsLogProjectNote.project_id,
            OpsLogProjectNote.week_of.desc(),
            OpsLogProjectNote.created_at.desc(),
            OpsLogProjectNote.id.desc(),
        )
    )
    return {row.project_id: row for row in rows}


async def active_projects(
    session: AsyncSession, *, organisation_id: str
) -> Sequence[OpsLogProject]:
    return (
        await session.scalars(
            select(OpsLogProject)
            .where(
                OpsLogProject.organisation_id == organisation_id,
                OpsLogProject.archived_at.is_(None),
            )
            .order_by(OpsLogProject.name, OpsLogProject.id)
        )
    ).all()


async def _public(
    session: AsyncSession, rows: Sequence[OpsLogProject]
) -> list[OpsLogProjectPublic]:
    notes = await latest_notes(session, [r.id for r in rows], until=local_today())
    return [
        OpsLogProjectPublic(
            id=row.id,
            name=row.name,
            airport=row.airport,
            archived_at=row.archived_at,
            latest=OpsLogProjectNotePublic.model_validate(note, from_attributes=True)
            if (note := notes.get(row.id))
            else None,
        )
        for row in rows
    ]


async def list_projects(
    session: AsyncSession, *, organisation_id: str
) -> list[OpsLogProjectPublic]:
    return await _public(
        session, await active_projects(session, organisation_id=organisation_id)
    )


async def _get(
    session: AsyncSession, *, organisation_id: str, project_id: str
) -> OpsLogProject:
    project = await session.scalar(
        select(OpsLogProject).where(
            OpsLogProject.id == project_id,
            OpsLogProject.organisation_id == organisation_id,
        )
    )
    if project is None:
        raise OpsLogProjectNotFoundError()
    return project


async def create_project(
    session: AsyncSession,
    *,
    organisation_id: str,
    author: User,
    payload: OpsLogProjectCreate,
) -> OpsLogProjectPublic:
    active = await active_projects(session, organisation_id=organisation_id)
    if len(active) >= MAX_PROJECTS:
        raise OpsLogConflictError("There are 100 projects already. Archive one first.")
    project = OpsLogProject(
        organisation_id=organisation_id,
        airport=payload.airport,
        name=payload.name,
        created_by=author.id,
    )
    session.add(project)
    await session.flush()
    [public] = await _public(session, [project])
    return public


async def update_project(
    session: AsyncSession,
    *,
    organisation_id: str,
    project_id: str,
    payload: OpsLogProjectUpdate,
) -> OpsLogProjectPublic:
    project = await _get(
        session, organisation_id=organisation_id, project_id=project_id
    )
    if payload.name is not None:
        project.name = payload.name
    if payload.archived is True and project.archived_at is None:
        project.archived_at = utc_now()
    elif payload.archived is False:
        project.archived_at = None
    await session.flush()
    [public] = await _public(session, [project])
    return public


async def add_note(
    session: AsyncSession,
    *,
    organisation_id: str,
    project_id: str,
    author: User,
    payload: OpsLogProjectNoteCreate,
) -> OpsLogProjectPublic:
    project = await _get(
        session, organisation_id=organisation_id, project_id=project_id
    )
    if project.archived_at is not None:
        raise OpsLogConflictError("This project is archived")
    today = local_today()
    week = monday_of(payload.week_of or today)
    if week > today:
        raise AppValidationError("The week has not begun yet")
    session.add(
        OpsLogProjectNote(
            project_id=project.id,
            organisation_id=organisation_id,
            week_of=week,
            state=payload.state.value,
            percent=payload.percent,
            next_step=payload.next_step,
            risk=payload.risk,
            author_id=author.id,
        )
    )
    await session.flush()
    [public] = await _public(session, [project])
    return public
