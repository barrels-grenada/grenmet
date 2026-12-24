"""Projects in the daily report (#1873): a name and one short note a week.

Not a project tool: no tasks, dates or budget. Notes are only added; the newest of
a week counts. Service functions flush; routers commit.
"""

from collections.abc import Sequence
from datetime import date, datetime, timedelta

from sqlalchemy import ColumnElement, and_, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.exceptions import AppValidationError
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

from .exceptions import OpsLogConflictError, OpsLogProjectNotFoundError
from .models import OpsLogProject, OpsLogProjectArchivedPeriod, OpsLogProjectNote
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
    session: AsyncSession, *, organisation_id: str, at: datetime | None = None
) -> Sequence[OpsLogProject]:
    """Those in the list now; with ``at`` those that were in it just before then."""
    in_list: ColumnElement[bool] = OpsLogProject.archived_at.is_(None)
    if at is not None:
        away = OpsLogProjectArchivedPeriod
        in_list = and_(
            OpsLogProject.created_at < at,
            or_(in_list, OpsLogProject.archived_at >= at),
            ~exists().where(
                away.project_id == OpsLogProject.id,
                away.archived_at < at,
                away.restored_at >= at,
            ),
        )
    return (
        await session.scalars(
            select(OpsLogProject)
            .where(OpsLogProject.organisation_id == organisation_id, in_list)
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
    session: AsyncSession,
    *,
    organisation_id: str,
    project_id: str,
    for_update: bool = False,
) -> OpsLogProject:
    query = select(OpsLogProject).where(
        OpsLogProject.id == project_id,
        OpsLogProject.organisation_id == organisation_id,
    )
    if for_update:
        # Two people restoring it at once must not record the period twice, and of
        # two notes written at once the second must see the first.
        query = query.with_for_update()
    project = await session.scalar(query)
    if project is None:
        raise OpsLogProjectNotFoundError()
    return project


async def get_project(
    session: AsyncSession, *, organisation_id: str, project_id: str
) -> OpsLogProjectPublic:
    project = await _get(
        session, organisation_id=organisation_id, project_id=project_id
    )
    [public] = await _public(session, [project])
    return public


async def _require_room(session: AsyncSession, organisation_id: str) -> None:
    """Refuse one project too many. The lock lasts until the commit, so two people
    cannot both take the last place."""
    await session.execute(
        select(
            func.pg_advisory_xact_lock(
                func.hashtextextended(f"opslog-projects:{organisation_id}", 0)
            )
        )
    )
    active = await session.scalar(
        select(func.count())
        .select_from(OpsLogProject)
        .where(
            OpsLogProject.organisation_id == organisation_id,
            OpsLogProject.archived_at.is_(None),
        )
    )
    if (active or 0) >= MAX_PROJECTS:
        raise OpsLogConflictError(
            f"There are {MAX_PROJECTS} projects already. Archive one first."
        )


async def create_project(
    session: AsyncSession,
    *,
    organisation_id: str,
    author: User,
    payload: OpsLogProjectCreate,
) -> OpsLogProjectPublic:
    await _require_room(session, organisation_id)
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
        session, organisation_id=organisation_id, project_id=project_id, for_update=True
    )
    if payload.name is not None:
        project.name = payload.name
    if payload.archived is True and project.archived_at is None:
        project.archived_at = utc_now()
    elif payload.archived is False and project.archived_at is not None:
        await _require_room(session, organisation_id)
        session.add(
            OpsLogProjectArchivedPeriod(
                project_id=project.id,
                organisation_id=organisation_id,
                archived_at=project.archived_at,
                restored_at=utc_now(),
            )
        )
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
        session, organisation_id=organisation_id, project_id=project_id, for_update=True
    )
    if project.archived_at is not None:
        raise OpsLogConflictError("This project is archived")
    today = local_today()
    week = monday_of(payload.week_of or today)
    if week > today:
        raise AppValidationError("The week has not begun yet")
    if "expected_latest_id" in payload.model_fields_set:
        latest = (await latest_notes(session, [project.id], until=today)).get(
            project.id
        )
        if (latest.id if latest else None) != payload.expected_latest_id:
            raise OpsLogConflictError(
                "Somebody wrote a newer note for this project after you opened the "
                "page, so yours was not saved. Read it first, then write yours."
            )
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
