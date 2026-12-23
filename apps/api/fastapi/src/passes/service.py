"""Organisation-scoped pass operations. The caller commits."""

import logging
import uuid
from datetime import timedelta

from sqlalchemy import ColumnElement, Select, false, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import load_only

from src import outbox
from src.exceptions import AppValidationError, AuthorizationError, NotFoundError
from src.organisations import grants, team
from src.organisations.dependencies import OrgContext
from src.pagination import PaginationParams
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

from . import schemas
from .models import AccessPass, PassAction, PassLevel, PassStatus, VisitorPass
from .transitions import PassConflict, is_valid, move_pass

logger = logging.getLogger(__name__)

DEFAULT_LEVELS = {
    "restricted": "Whole restricted area",
    "ramp-terminal": "Ramp and terminal",
    "ramp-operator": "Vehicle operator on the ramp",
    "terminal": "Terminal building",
    "landside": "Landside",
}


async def levels(session: AsyncSession, org_id: str) -> list[schemas.PassLevelInput]:
    catalogue = {
        code: schemas.PassLevelInput(code=code, label=label)
        for code, label in DEFAULT_LEVELS.items()
    }
    rows = await session.scalars(
        select(PassLevel)
        .where(PassLevel.organisation_id == org_id)
        .order_by(PassLevel.code)
    )
    for row in rows:
        catalogue[row.code] = schemas.PassLevelInput.model_validate(
            row, from_attributes=True
        )
    return list(catalogue.values())


async def save_level(
    session: AsyncSession, org_id: str, payload: schemas.PassLevelInput
) -> PassLevel:
    row = await session.scalar(
        select(PassLevel)
        .where(PassLevel.organisation_id == org_id, PassLevel.code == payload.code)
        .with_for_update()
    )
    if row is None:
        row = PassLevel(organisation_id=org_id, code=payload.code)
        session.add(row)
    row.label = payload.label
    row.enabled = payload.enabled
    async with team.conflicts_as_409(PassConflict):
        await session.flush()
    return row


def _active(org_id: str) -> Select[tuple[AccessPass]]:
    return select(AccessPass).where(
        AccessPass.organisation_id == org_id, AccessPass.applicant_id.is_not(None)
    )


async def get_pass(
    session: AsyncSession, org_id: str, pass_id: uuid.UUID, *, lock: bool = False
) -> AccessPass:
    query = _active(org_id).where(AccessPass.id == pass_id)
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    row = await session.scalar(query)
    if row is None:
        raise NotFoundError()
    return row


async def _previous(
    session: AsyncSession,
    org_id: str,
    applicant: uuid.UUID,
    previous_id: uuid.UUID,
    action: str,
) -> AccessPass:
    row = await session.scalar(
        _active(org_id)
        .where(
            AccessPass.id == previous_id,
            AccessPass.applicant_id == applicant,
            AccessPass.issued_at.is_not(None),
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if row is None:
        raise NotFoundError()
    allowed = (
        {PassStatus.ISSUED.value, PassStatus.LOST.value}
        if action == PassAction.REPLACEMENT
        else {PassStatus.ISSUED.value, PassStatus.EXPIRED.value}
    )
    if row.status not in allowed:
        raise PassConflict("The previous pass is not eligible")
    return row


async def submit(
    session: AsyncSession,
    org: OrgContext,
    payload: schemas.PassApplication,
    pass_id: uuid.UUID | None = None,
) -> AccessPass:
    # Account deletion takes this same lock before clearing personal fields.
    await grants.lock_user(session, org.user.id)
    if pass_id is None:
        row = AccessPass(organisation_id=org.organisation_id, applicant_id=org.user.id)
    else:
        row = await get_pass(session, org.organisation_id, pass_id, lock=True)
        if row.applicant_id != org.user.id:
            raise NotFoundError()
        move_pass(row, PassStatus.SUBMITTED)
        row.reason = None
    if payload.previous_id is not None:
        await _previous(
            session,
            org.organisation_id,
            org.user.id,
            payload.previous_id,
            payload.action,
        )
    catalogue = await levels(session, org.organisation_id)
    level = next(
        (
            item
            for item in catalogue
            if item.code == payload.level_code and item.enabled
        ),
        None,
    )
    if level is None:
        raise AppValidationError("Choose an available access level")
    row.level_code = level.code
    row.level = level.label
    row.applicant_name = payload.applicant_name
    row.company = payload.company
    row.phone = payload.phone
    row.action = payload.action.value
    row.previous_id = payload.previous_id
    row.note = payload.note
    row.conditions_version = payload.conditions_version
    row.agreed_at = utc_now()
    session.add(row)
    await session.flush()
    return row


async def post_alert(session: AsyncSession, row: AccessPass) -> None:
    await outbox.enqueue(
        session,
        topic="opslog.entry_post",
        organisation_id=row.organisation_id,
        dedupe_key=f"passes.{row.status}:{row.id}",
        payload={
            "text": f"Access pass {row.status}.",
            "occurred_at": utc_now().isoformat() + "Z",
            "record": {"kind": "passes.access_pass", "id": str(row.id)},
        },
    )


async def decide(
    session: AsyncSession,
    org: OrgContext,
    pass_id: uuid.UUID,
    target: PassStatus,
    reason: str | None = None,
    *,
    withdraw_approval: bool = False,
) -> AccessPass:
    row = await get_pass(session, org.organisation_id, pass_id, lock=True)
    if target == PassStatus.APPROVED and row.applicant_id == org.user.id:
        raise AuthorizationError("You cannot approve your own application")
    if (
        target
        in (
            PassStatus.CHANGES_REQUESTED,
            PassStatus.REFUSED,
            PassStatus.LOST,
            PassStatus.REVOKED,
        )
        and not reason
    ):
        raise AppValidationError("Give a reason")
    if (
        target == PassStatus.REFUSED
        and row.status == PassStatus.APPROVED
        and not withdraw_approval
    ):
        # Two people deciding at once: the second must not overturn the first unseen.
        raise PassConflict("The application is already approved")
    move_pass(row, target)
    row.reason = reason
    if target in (PassStatus.LOST, PassStatus.REVOKED):
        await post_alert(session, row)
    await session.flush()
    logger.info(
        "Access pass status changed", extra={"organisation_id": org.organisation_id}
    )
    return row


async def issue(
    session: AsyncSession,
    org: OrgContext,
    pass_id: uuid.UUID,
    payload: schemas.PassIssue,
) -> AccessPass:
    # Take the applicant's account lock before the row locks, as account deletion does:
    # a replacement locks two passes and could otherwise deadlock with it.
    found = await get_pass(session, org.organisation_id, pass_id)
    assert found.applicant_id is not None
    await grants.lock_user(session, found.applicant_id, refuse_deleted=False)
    row = await get_pass(session, org.organisation_id, pass_id, lock=True)
    if payload.valid_to < local_today():
        raise AppValidationError("The pass would already have expired")
    assert row.applicant_id is not None
    if row.previous_id is not None:
        old = await _previous(
            session, org.organisation_id, row.applicant_id, row.previous_id, row.action
        )
        if row.action == PassAction.REPLACEMENT and old.status == PassStatus.ISSUED:
            move_pass(old, PassStatus.REPLACED)
    move_pass(row, PassStatus.ISSUED)
    row.number = payload.number
    row.valid_from = payload.valid_from
    row.valid_to = payload.valid_to
    row.issued_by = org.user.id
    row.issued_at = utc_now()
    async with team.conflicts_as_409(
        lambda: PassConflict("Number or predecessor already used")
    ):
        await session.flush()
    return row


async def check(
    session: AsyncSession, org_id: str, number: str
) -> schemas.PassCheckPublic:
    row = await session.scalar(
        _active(org_id)
        .where(AccessPass.number == number)
        .options(
            load_only(
                AccessPass.status,
                AccessPass.valid_from,
                AccessPass.valid_to,
                AccessPass.level,
            )
        )
    )
    if row is None:
        return schemas.PassCheckPublic(valid=False)
    return schemas.PassCheckPublic(
        valid=is_valid(row, utc_now()),
        level=row.level,
        valid_from=row.valid_from,
        valid_to=row.valid_to,
    )


async def search(
    session: AsyncSession,
    org: OrgContext,
    filters: schemas.PassSearch,
    paging: PaginationParams,
    *,
    own: bool = False,
) -> schemas.AccessPassPage:
    query = _active(org.organisation_id)
    if own:
        query = query.where(AccessPass.applicant_id == org.user.id)
    if filters.waiting:
        held = await grants.effective_keys(session, membership=org.membership)
        tasks: list[ColumnElement[bool]] = []
        if "passes.applications.approve" in held:
            tasks.append(
                (AccessPass.status == PassStatus.SUBMITTED)
                & (AccessPass.applicant_id != org.user.id)
            )
        if "passes.cards.issue" in held:
            tasks.append(AccessPass.status == PassStatus.APPROVED)
        if "passes.applications.resubmit" in held:
            tasks.append(
                (AccessPass.status == PassStatus.CHANGES_REQUESTED)
                & (AccessPass.applicant_id == org.user.id)
            )
        query = query.where(or_(false(), *tasks))
    if filters.status:
        query = query.where(AccessPass.status == filters.status.value)
    if filters.expiring_days is not None:
        today = local_today()
        query = query.where(
            AccessPass.status == PassStatus.ISSUED,
            AccessPass.valid_to.between(
                today, today + timedelta(days=filters.expiring_days)
            ),
        )
    if filters.q:
        term = filters.q.strip()
        query = query.where(
            or_(
                AccessPass.applicant_name.icontains(term, autoescape=True),
                AccessPass.company.icontains(term, autoescape=True),
                AccessPass.number.icontains(term, autoescape=True),
            )
        )
    count = await session.scalar(select(func.count()).select_from(query.subquery()))
    rows = await session.scalars(
        query.order_by(AccessPass.created_at.desc(), AccessPass.id)
        .offset(paging.skip)
        .limit(paging.size)
    )
    return schemas.AccessPassPage(
        data=[
            schemas.AccessPassPublic.model_validate(row, from_attributes=True)
            for row in rows
        ],
        count=count or 0,
        page=paging.page,
        size=paging.size,
    )


async def visit(
    session: AsyncSession, org_id: str, payload: schemas.VisitorPassCreate
) -> VisitorPass:
    now = utc_now()
    row = VisitorPass(
        organisation_id=org_id,
        visitor=payload.visitor,
        company=payload.company,
        host=payload.host,
        escort=payload.escort,
        issued_at=now,
        valid_until=now + timedelta(hours=payload.hours),
    )
    session.add(row)
    await session.flush()
    return row


async def return_visitor(
    session: AsyncSession, org_id: str, visitor_id: uuid.UUID
) -> VisitorPass:
    row = await session.scalar(
        select(VisitorPass)
        .where(VisitorPass.organisation_id == org_id, VisitorPass.id == visitor_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if row is None:
        raise NotFoundError()
    if row.returned_at is not None:
        raise PassConflict("Visitor pass already returned")
    row.returned_at = utc_now()
    await session.flush()
    return row


async def visitors_out(
    session: AsyncSession, org_id: str, paging: PaginationParams, *, overdue: bool
) -> schemas.VisitorPassPage:
    query = select(VisitorPass).where(
        VisitorPass.organisation_id == org_id, VisitorPass.returned_at.is_(None)
    )
    if overdue:
        query = query.where(VisitorPass.valid_until <= utc_now())
    count = await session.scalar(select(func.count()).select_from(query.subquery()))
    rows = await session.scalars(
        query.order_by(VisitorPass.valid_until, VisitorPass.id)
        .offset(paging.skip)
        .limit(paging.size)
    )
    return schemas.VisitorPassPage(
        data=[
            schemas.VisitorPassPublic.model_validate(row, from_attributes=True)
            for row in rows
        ],
        count=count or 0,
        page=paging.page,
        size=paging.size,
    )
