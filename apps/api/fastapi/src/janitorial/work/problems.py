"""Problem reports: from a cleaner on shift, or public through an area's QR label.

A cleaner's report is tied to their own staff record (from the session) and an
area on their current shift window, the same rule as a visit. A public report
needs only the signed label token; it stores no reporter, and every refusal of a
bad token is the same answer so labels cannot be used to probe for areas. A
supervisor sees the problems of the buildings they hold grants for and resolves
them. Times are written by the database clock.
"""

import logging
from dataclasses import dataclass
from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import TypeAdapter
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service as auth_service
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.policy import require_permission
from src.exceptions import AppValidationError, AuthorizationError, NotFoundError
from src.janitorial import access, history
from src.janitorial.exceptions import JanitorialConflict, TooManyReports
from src.janitorial.models import (
    Area,
    Building,
    ChangeEvent,
    Problem,
    ProofPhoto,
    Visit,
)
from src.storage import uploads
from src.utils import signed_token

from . import photos as photos_module
from . import qr, schemas, service

logger = logging.getLogger(__name__)

#: Public reports one area takes per hour. The label is printed in a public place,
#: so this bounds what anyone holding a photo of it can do, on top of the
#: per-address rate limit and Turnstile on the route.
PUBLIC_PER_AREA_PER_HOUR = 10
#: ...and one address may send this many to one area an hour, so a single sender
#: cannot use up the area's whole allowance.
PUBLIC_PER_ADDRESS_PER_AREA_PER_HOUR = 2
_LOCK_CLASS = 2892
MAX_LIST = 200
#: Stored when a cleaner sends no text: the column takes 1 to 1000 characters, and
#: a sent text is stripped, so a lone space is never somebody's words.
NO_TEXT = " "


def _photo(photo: ProofPhoto) -> schemas.ProofPhoto:
    return schemas.ProofPhoto(
        id=photo.id,
        fileId=photo.file_id,
        organisationId=photo.organisation_id,
        createdAt=photo.created_at,
    )


async def _photos(
    session: AsyncSession, problem_ids: list[UUID]
) -> dict[UUID, list[schemas.ProofPhoto]]:
    found: dict[UUID, list[schemas.ProofPhoto]] = {}
    if problem_ids:
        rows = await session.scalars(
            select(ProofPhoto)
            .where(ProofPhoto.problem_id.in_(problem_ids))
            .order_by(ProofPhoto.created_at)
        )
        for photo in rows:
            if photo.problem_id is not None:
                found.setdefault(photo.problem_id, []).append(_photo(photo))
    return found


@dataclass
class Trail:
    """What a report's row does not say: from its history and the accounts."""

    handled_by: str | None = None
    handled_by_id: UUID | None = None
    handled_since: datetime | None = None
    resolved_by: str | None = None
    scanned_at: datetime | None = None


async def _trails(
    session: AsyncSession, main: AsyncSession, listed: list[Problem]
) -> dict[UUID, Trail]:
    if not listed:
        return {}
    events = (
        await session.execute(
            select(
                ChangeEvent.entity_id,
                ChangeEvent.action,
                ChangeEvent.actor_id,
                ChangeEvent.recorded_at,
                ChangeEvent.changes,
            )
            .where(
                ChangeEvent.entity == "problem",
                ChangeEvent.entity_id.in_([str(p.id) for p in listed]),
            )
            .order_by(ChangeEvent.revision)
        )
    ).all()
    actors = [e.actor_id for e in events if e.action == "taken"] + [
        p.resolved_by for p in listed if p.resolved_by is not None
    ]
    users = await auth_service.get_users_by_ids(session=main, user_ids=actors)

    def name(user_id: UUID | None) -> str | None:
        user = users.get(user_id) if user_id is not None else None
        if user is None:
            return None
        return " ".join(part for part in (user.first_name, user.last_name) if part)

    found = {p.id: Trail(resolved_by=name(p.resolved_by)) for p in listed}
    for event in events:
        trail = found[UUID(event.entity_id)]
        if event.action == "taken":
            trail.handled_by = name(event.actor_id)
            trail.handled_by_id = event.actor_id
            trail.handled_since = event.recorded_at
        elif event.action == "reported" and "scannedAt" in event.changes:
            trail.scanned_at = datetime.fromisoformat(event.changes["scannedAt"][1])
    return found


_CATEGORY = TypeAdapter(schemas.ProblemCategory)
_STATUS = TypeAdapter(schemas.ProblemStatus)
_SOURCE = TypeAdapter(Literal["cleaner", "public"])


def _cleaner_view(
    problem: Problem,
    area: Area,
    photos: list[schemas.ProofPhoto],
    trail: Trail | None = None,
) -> schemas.CleanerProblem:
    trail = trail or Trail()
    return schemas.CleanerProblem(
        id=problem.id,
        areaId=area.id,
        areaCode=area.code,
        areaName=area.name,
        category=_CATEGORY.validate_python(problem.category),
        description=problem.description.strip(),
        status=_STATUS.validate_python(problem.status),
        reportedAt=problem.created_at,
        resolvedAt=problem.resolved_at,
        handledBy=trail.handled_by,
        handledSince=trail.handled_since,
        resolvedBy=trail.resolved_by,
        scannedAt=trail.scanned_at,
        photos=photos,
    )


def _supervisor_view(
    problem: Problem,
    area: Area,
    photos: list[schemas.ProofPhoto],
    trail: Trail,
    *,
    viewer_id: UUID,
) -> schemas.SupervisorProblem:
    return schemas.SupervisorProblem(
        **_cleaner_view(problem, area, photos, trail).model_dump(),
        resolutionNote=problem.resolution_note,
        handledByMe=trail.handled_by_id == viewer_id,
        buildingId=area.building_id,
        source=_SOURCE.validate_python(problem.source),
        reporterStaffId=problem.reported_by_staff_id,
    )


async def _replay(
    session: AsyncSession,
    main: AsyncSession,
    staff_id: UUID,
    key: str,
    payload: schemas.ProblemCreate,
) -> schemas.CleanerProblem | None:
    """The cleaner's earlier report under this key, or None; other content is a 409."""
    earlier = await session.scalar(
        select(Problem).where(
            Problem.reported_by_staff_id == staff_id,
            Problem.idempotency_key == key,
        )
    )
    if earlier is None:
        return None
    if (
        earlier.area_id != payload.areaId
        or earlier.category != payload.category
        or earlier.description.strip() != payload.description
    ):
        raise JanitorialConflict("This key was used for another report")
    area = await session.get(Area, earlier.area_id)
    if area is None:
        return None
    shown = await _photos(session, [earlier.id])
    trails = await _trails(session, main, [earlier])
    return _cleaner_view(earlier, area, shown.get(earlier.id, []), trails[earlier.id])


async def report_as_cleaner(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    payload: schemas.ProblemCreate,
) -> schemas.CleanerProblem:
    staff = await service.cleaner(session, user)
    staff_id = staff.id
    key = payload.idempotencyKey
    if key is not None:
        replay = await _replay(session, main, staff_id, key, payload)
        if replay is not None:
            return replay
    # Before the area is looked up, so a time that is too old is refused alike for
    # an area that exists and one that does not.
    scanned = service.scan_time(payload.scannedAt)
    area = await session.scalar(
        select(Area)
        .join(Building, Building.id == Area.building_id)
        .where(
            Area.id == payload.areaId, Area.active.is_(True), Building.active.is_(True)
        )
    )
    if area is None:
        # The same 403 as an area that exists but is off the shift, so a cleaner
        # cannot tell which area ids exist.
        raise AuthorizationError(service.NOT_ON_SHIFT)
    # The same rule as a visit: the time chooses among the cleaner's own shifts,
    # so it never opens an area they are not rostered on.
    assignment = await service.assignment_for(session, user, staff, area.id, scanned)
    problem = Problem(
        area_id=area.id,
        category=payload.category,
        description=payload.description or NO_TEXT,
        source="cleaner",
        reported_by_staff_id=staff.id,
        shift_assignment_id=assignment.id,
        idempotency_key=key,
    )
    session.add(problem)
    try:
        await history.flush(session, "This problem was already reported")
    except JanitorialConflict:
        # A retry of the same key that raced this request won the unique index:
        # answer with its report instead of a refusal (the phone would show a
        # filed report as refused).
        if key is not None:
            replay = await _replay(session, main, staff_id, key, payload)
            if replay is not None:
                return replay
        raise
    history.record(
        session,
        entity="problem",
        entity_id=problem.id,
        revision=1,
        action="reported",
        actor_id=user.id,
        changes={
            "areaId": [None, area.id],
            "category": [None, payload.category],
            **service.sent_late(scanned),
        },
    )
    await history.commit(session, "This problem was already reported")
    await session.refresh(problem)
    trails = await _trails(session, main, [problem])
    return _cleaner_view(problem, area, [], trails[problem.id])


def address_key(address: str) -> str:
    """A keyed hash of the sender's address (the rate limiter's grouping: IPv6 per
    /64): enough to count per address, and not the address itself."""
    key = signed_token.derive_key(
        auth_settings.SECRET_KEY.get_secret_value(),
        info=b"janitorial-public-report-address-v1",
    )
    return signed_token.tag(key, address.encode(), length=32, encoding="hex")


async def report_public(
    session: AsyncSession, payload: schemas.PublicProblemCreate, address: str
) -> UUID:
    """Record a report from a public label scan; every bad token looks alike."""
    code = qr.verify_area(payload.qrToken)
    area = None
    if code is not None:
        area = await session.scalar(
            select(Area)
            .join(Building, Building.id == Area.building_id)
            .where(Area.code == code, Area.active.is_(True), Building.active.is_(True))
        )
    if area is None:
        logger.warning("Refused a public report with an unusable area label")
        raise AppValidationError(service.BAD_CODE)
    # One transaction-scoped lock per area: parallel reports queue here, so the
    # counts below include every report already committed and the caps hold.
    await session.execute(
        text("SELECT pg_advisory_xact_lock(:class, :area)"),
        {"class": _LOCK_CLASS, "area": area.id},
    )
    # Keys are only needed for the cap window: clear every older one (rows another
    # request holds are left for its next pass).
    await session.execute(
        text(
            """
            UPDATE problems SET reporter_key = NULL WHERE id IN (
              SELECT id FROM problems
              WHERE reporter_key IS NOT NULL
                AND created_at < now() - interval '1 hour'
              FOR UPDATE SKIP LOCKED)
            """
        )
    )
    key = address_key(address)
    since = Problem.created_at > func.now() - text("interval '1 hour'")
    in_area, from_address = (
        await session.execute(
            select(
                func.count(),
                func.count().filter(Problem.reporter_key == key),
            ).where(Problem.area_id == area.id, Problem.source == "public", since)
        )
    ).one()
    if (
        in_area >= PUBLIC_PER_AREA_PER_HOUR
        or from_address >= PUBLIC_PER_ADDRESS_PER_AREA_PER_HOUR
    ):
        await session.rollback()
        raise TooManyReports()
    problem = Problem(
        area_id=area.id,
        category=payload.category,
        description=payload.description.strip(),
        source="public",
        reporter_key=key,
    )
    session.add(problem)
    await session.flush()
    problem_id = problem.id
    await session.commit()
    return problem_id


async def my_problems(
    session: AsyncSession, main: AsyncSession, user: User
) -> list[schemas.CleanerProblem]:
    """The cleaner's own reports, newest first (the latest 50)."""
    staff = await service.cleaner(session, user)
    rows = (
        await session.execute(
            select(Problem, Area)
            .join(Area, Area.id == Problem.area_id)
            .where(Problem.reported_by_staff_id == staff.id)
            .order_by(Problem.created_at.desc())
            .limit(50)
        )
    ).all()
    photos = await _photos(session, [problem.id for problem, _ in rows])
    trails = await _trails(session, main, [problem for problem, _ in rows])
    return [_cleaner_view(p, a, photos.get(p.id, []), trails[p.id]) for p, a in rows]


async def list_problems(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    status: schemas.ProblemStatus | None,
    building_id: int | None,
    limit: int,
    offset: int,
) -> list[schemas.SupervisorProblem]:
    """Supervisor list, filtered and paged in SQL, limited to granted buildings."""
    access.require_shifts(user)
    scope = await access.building_scope(session, user)
    statement = (
        select(Problem, Area)
        .join(Area, Area.id == Problem.area_id)
        .order_by(Problem.created_at.desc(), Problem.id)
        .limit(min(limit, MAX_LIST))
        .offset(offset)
    )
    if scope is not None:
        statement = statement.where(Area.building_id.in_(scope))
    if status is not None:
        statement = statement.where(Problem.status == status)
    if building_id is not None:
        statement = statement.where(Area.building_id == building_id)
    rows = (await session.execute(statement)).all()
    photos = await _photos(session, [problem.id for problem, _ in rows])
    trails = await _trails(session, main, [problem for problem, _ in rows])
    return [
        _supervisor_view(p, a, photos.get(p.id, []), trails[p.id], viewer_id=user.id)
        for p, a in rows
    ]


async def _open_in_scope(
    session: AsyncSession, user: User, problem_id: UUID
) -> tuple[Problem, Area]:
    """An open problem of the caller's buildings, locked until commit."""
    found = (
        await session.execute(
            select(Problem, Area)
            .join(Area, Area.id == Problem.area_id)
            .where(Problem.id == problem_id)
            .with_for_update(of=Problem)
        )
    ).first()
    if found is None:
        raise NotFoundError("Problem not found")
    problem, area = found
    # Out of scope looks like missing: a supervisor learns nothing about other sites.
    scope = await access.building_scope(session, user)
    if scope is not None and area.building_id not in scope:
        raise NotFoundError("Problem not found")
    if problem.status == "resolved":
        raise JanitorialConflict("This problem is already resolved")
    return problem, area


async def _next_revision(session: AsyncSession, problem_id: UUID) -> int:
    latest = await session.scalar(
        select(func.max(ChangeEvent.revision)).where(
            ChangeEvent.entity == "problem",
            ChangeEvent.entity_id == str(problem_id),
        )
    )
    return (latest or 0) + 1


async def set_handler(
    session: AsyncSession, main: AsyncSession, user: User, problem_id: UUID
) -> schemas.SupervisorProblem:
    """Say that the caller is handling an open problem; repeating it changes nothing."""
    access.require_shifts(user)
    problem, area = await _open_in_scope(session, user, problem_id)
    holder = await session.scalar(
        select(ChangeEvent.actor_id)
        .where(
            ChangeEvent.entity == "problem",
            ChangeEvent.entity_id == str(problem.id),
            ChangeEvent.action == "taken",
        )
        .order_by(ChangeEvent.revision.desc())
        .limit(1)
    )
    if holder != user.id:
        history.record(
            session,
            entity="problem",
            entity_id=problem.id,
            revision=await _next_revision(session, problem.id),
            action="taken",
            actor_id=user.id,
        )
        # commit: the route's whole write is this one history row, as in resolve
        await history.commit(session, "Someone else just took this problem")
        await session.refresh(problem)
    photos = await _photos(session, [problem.id])
    trails = await _trails(session, main, [problem])
    return _supervisor_view(
        problem, area, photos.get(problem.id, []), trails[problem.id], viewer_id=user.id
    )


async def resolve(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    problem_id: UUID,
    payload: schemas.ProblemResolve,
) -> schemas.SupervisorProblem:
    access.require_shifts(user)
    problem, area = await _open_in_scope(session, user, problem_id)
    problem.status = "resolved"
    problem.resolved_at = func.now()
    problem.resolved_by = user.id
    problem.resolution_note = (payload.note or "").strip() or None
    history.record(
        session,
        entity="problem",
        entity_id=problem.id,
        revision=await _next_revision(session, problem.id),
        action="resolved",
        actor_id=user.id,
    )
    await history.commit(session, "This problem is already resolved")
    await session.refresh(problem)
    photos = await _photos(session, [problem.id])
    trails = await _trails(session, main, [problem])
    return _supervisor_view(
        problem, area, photos.get(problem.id, []), trails[problem.id], viewer_id=user.id
    )


async def photo_link(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    problem_id: UUID,
    photo_id: UUID,
) -> schemas.PhotoLink:
    """A short-lived link to one photo of a problem the supervisor can see.

    Same rule as the list: ``janitorial.shifts.manage`` and the area's building in
    scope. Anything else, including a photo of another problem, is the same 404.
    """
    access.require_shifts(user)
    found = (
        await session.execute(
            select(ProofPhoto, Area)
            .join(Problem, Problem.id == ProofPhoto.problem_id)
            .join(Area, Area.id == Problem.area_id)
            .where(ProofPhoto.id == photo_id, ProofPhoto.problem_id == problem_id)
        )
    ).first()
    scope = await access.building_scope(session, user)
    if found is None or (scope is not None and found[1].building_id not in scope):
        raise NotFoundError("Photo not found")
    photo = found[0]
    url = await uploads.authorised_private_link(
        photo.file_id,
        organisation_id=photo.organisation_id,
        purpose=photos_module.PURPOSE,
        session=main,
        actor_id=user.id,
        subject=f"janitorial.problem:{problem_id}",
    )
    await main.commit()
    return schemas.PhotoLink(url=url, expiresIn=uploads.PRIVATE_READ_SECONDS)


VISIT_PHOTOS_OPEN = "janitorial.visit_photos.open"


async def visit_photo_link(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    visit_id: UUID,
    photo_id: UUID,
) -> schemas.PhotoLink:
    """A short-lived link to one photo of a visit the supervisor can see.

    Needs ``janitorial.visit_photos.open`` (no role holds it by default) and the
    area's building in scope; ``janitorial.shifts.manage`` alone is not enough.
    Superusers pass the key check and see every building, as for problem photos.
    Anything else out of scope is the same 404.
    """
    require_permission(current_user=user, permission_key=VISIT_PHOTOS_OPEN)
    found = (
        await session.execute(
            select(ProofPhoto, Area)
            .join(Visit, Visit.id == ProofPhoto.visit_id)
            .join(Area, Area.id == Visit.area_id)
            .where(ProofPhoto.id == photo_id, ProofPhoto.visit_id == visit_id)
        )
    ).first()
    scope = await access.building_scope(session, user)
    if found is None or (scope is not None and found[1].building_id not in scope):
        raise NotFoundError("Photo not found")
    photo = found[0]
    url = await uploads.authorised_private_link(
        photo.file_id,
        organisation_id=photo.organisation_id,
        purpose=photos_module.PURPOSE,
        session=main,
        actor_id=user.id,
        subject=f"janitorial.visit:{visit_id}",
    )
    await main.commit()
    return schemas.PhotoLink(url=url, expiresIn=uploads.PRIVATE_READ_SECONDS)
