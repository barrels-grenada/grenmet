"""Organisation-scoped pass operations. The caller commits."""

import logging
import uuid
from calendar import monthrange
from collections.abc import Sequence
from datetime import date, timedelta

from sqlalchemy import ColumnElement, Select, false, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import load_only

from src import outbox
from src.auth import shown_names
from src.auth.models import User
from src.exceptions import AppValidationError, AuthorizationError, NotFoundError
from src.organisations import grants, team
from src.organisations.dependencies import OrgContext
from src.organisations.models import Membership, MembershipStatus
from src.pagination import PaginationParams
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

from . import schemas
from .models import (
    AccessPass,
    PassAction,
    PassConditions,
    PassLevel,
    PassStatus,
    VisitorPass,
)
from .transitions import PassConflict, invalid_reason, is_valid, move_pass

#: This module's record kind on its log entries (``day_section.py``).
RECORD_KIND = "passes.access_pass"

logger = logging.getLogger(__name__)
SUCCESSOR_ONLY = (PassStatus.EXPIRED, PassStatus.REPLACED)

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
    session: AsyncSession, org_id: str, payload: schemas.PassLevelSave
) -> PassLevel:
    row = await session.scalar(
        select(PassLevel)
        .where(PassLevel.organisation_id == org_id, PassLevel.code == payload.code)
        .with_for_update()
    )
    # Read after the lock, so that this is what the last save left.
    now = next(
        (one for one in await levels(session, org_id) if one.code == payload.code), None
    )
    if "replaces" in payload.model_fields_set and now != payload.replaces:
        raise PassConflict(
            "There is a level with this code already. Change that one"
            if payload.replaces is None
            else "Somebody else changed this level meanwhile. Nothing was saved. "
            "Open the page again to see it as it is now"
        )
    if row is None:
        row = PassLevel(organisation_id=org_id, code=payload.code)
        session.add(row)
    row.label = payload.label
    row.enabled = payload.enabled
    row.max_months = payload.max_months
    async with team.conflicts_as_409(PassConflict):
        await session.flush()
    return row


async def conditions(
    session: AsyncSession, org_id: str
) -> schemas.PassConditionsPublic | None:
    """The text in force: the last one that was published."""
    row = await session.scalar(
        select(PassConditions)
        .where(PassConditions.organisation_id == org_id)
        .order_by(PassConditions.version.desc())
        .limit(1)
    )
    if row is None:
        return None
    return schemas.PassConditionsPublic(
        version=str(row.version), text=row.text, published_at=row.published_at
    )


async def publish_conditions(
    session: AsyncSession, org_id: str, payload: schemas.PassConditionsInput
) -> schemas.PassConditionsPublic:
    current = await conditions(session, org_id)
    if payload.replaces != (current and current.version):
        raise PassConflict("The conditions changed after you read them")
    row = PassConditions(
        organisation_id=org_id,
        version=int(current.version) + 1 if current else 1,
        text=payload.text,
    )
    session.add(row)
    # Two people at once: the version is taken once.
    async with team.conflicts_as_409(
        lambda: PassConflict("The conditions changed after you read them")
    ):
        await session.flush()
    return schemas.PassConditionsPublic(
        version=str(row.version), text=row.text, published_at=row.published_at
    )


def _active(org_id: str) -> Select[tuple[AccessPass]]:
    return select(AccessPass).where(
        AccessPass.organisation_id == org_id, AccessPass.applicant_id.is_not(None)
    )


def _left() -> ColumnElement[bool]:
    """The holder is no longer an active member, or their account is switched off.

    Read live, so nothing has to run."""
    return ~(
        select(Membership.id)
        .join(User, User.id == Membership.user_id)
        .where(
            Membership.organisation_id == AccessPass.organisation_id,
            Membership.user_id == AccessPass.applicant_id,
            Membership.status == MembershipStatus.ACTIVE.value,
            User.is_active,
        )
        .correlate(AccessPass)
        .exists()
    )


def _to_collect() -> ColumnElement[bool]:
    """The card is out and the pass is over. The expiry job may be late, so the date
    counts too."""
    return or_(
        AccessPass.status.in_((PassStatus.EXPIRED, PassStatus.REPLACED)),
        (AccessPass.status == PassStatus.REVOKED) & AccessPass.collected_at.is_(None),
        (AccessPass.status == PassStatus.ISSUED)
        & (_left() | (AccessPass.valid_to < local_today())),
    )


async def _revoked_ids(
    session: AsyncSession, org_id: str, holders: set[uuid.UUID]
) -> dict[uuid.UUID, set[uuid.UUID]]:
    """The revoked passes of each of these people."""
    found: dict[uuid.UUID, set[uuid.UUID]] = {}
    rows = await session.execute(
        select(AccessPass.applicant_id, AccessPass.id).where(
            AccessPass.organisation_id == org_id,
            AccessPass.applicant_id.in_(holders),
            AccessPass.status == PassStatus.REVOKED,
        )
    )
    for holder, pass_id in rows:
        if holder is not None:
            found.setdefault(holder, set()).add(pass_id)
    return found


async def present(
    session: AsyncSession,
    org: OrgContext,
    rows: Sequence[AccessPass],
    *,
    show_successors: bool = False,
) -> list[schemas.AccessPassPublic]:
    """What this reader may see. A reviewer and the applicant see notes and reasons; the
    desk sees why a card is lost or revoked. The applicant never sees who issued it."""
    held = await grants.effective_keys(session, membership=org.membership)
    decides = "passes.applications.approve" in held
    holders = {row.applicant_id for row in rows if row.applicant_id is not None}
    names = await shown_names.names_of(session, holders)
    revoked = (
        await _revoked_ids(session, org.organisation_id, holders) if decides else {}
    )
    now_of = {
        pass_id: (left, collect)
        for pass_id, left, collect in await session.execute(
            select(AccessPass.id, _left(), _to_collect()).where(
                AccessPass.id.in_([row.id for row in rows])
            )
        )
    }
    result = []
    for row in rows:
        holder_deleted = row.applicant_id is None
        mine = row.applicant_id == org.user.id
        full = mine or decides
        left, to_collect = now_of[row.id]
        ended = row.status in (PassStatus.LOST, PassStatus.REVOKED)
        stored = {
            name: getattr(row, name)
            for name in schemas.AccessPassPublic.model_fields
            if name in AccessPass.__mapper__.columns
        }
        if holder_deleted:
            stored.update(
                applicant_name="",
                company="",
                phone="",
                conditions_version="",
                level="",
                level_code="",
                previous_id=None,
            )
        stored |= {
            "holder_deleted": holder_deleted,
            "has_issued_successors": (
                show_successors
                and "passes.cards.revoke" in held
                and row.status in SUCCESSOR_ONLY
                and not holder_deleted
                and bool(await session.scalar(select(_issued_successors(row).exists())))
            ),
            "account_name": (
                names.get(row.applicant_id) if row.applicant_id is not None else None
            ),
            "mine": mine,
            "note": row.note if full else None,
            "reason": row.reason if full or ended else None,
            "issued_by": None if mine or holder_deleted else row.issued_by,
            "left": left,
            "to_collect": to_collect,
            "revoked_before": (
                bool(revoked.get(row.applicant_id, set()) - {row.id})
                if decides and row.applicant_id is not None
                else None
            ),
        }
        result.append(schemas.AccessPassPublic.model_validate(stored))
    return result


async def get_pass(
    session: AsyncSession,
    org_id: str,
    pass_id: uuid.UUID,
    *,
    lock: bool = False,
    include_unlinked_card: bool = False,
) -> AccessPass:
    query = select(AccessPass).where(
        AccessPass.organisation_id == org_id, AccessPass.id == pass_id
    )
    linked: ColumnElement[bool] = AccessPass.applicant_id.is_not(None)
    if include_unlinked_card:
        linked = linked | AccessPass.status.in_(
            (
                PassStatus.REVOKED,
                PassStatus.REPLACED,
                PassStatus.EXPIRED,
                PassStatus.RETURNED,
            )
        )
    query = query.where(linked)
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
    *,
    issuing: bool = False,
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
    # A damaged card may already have been handed in when it is replaced.
    allowed = {
        PassAction.REPLACEMENT: (
            PassStatus.ISSUED,
            PassStatus.LOST,
            PassStatus.RETURNED,
        ),
        PassAction.CHANGE_DETAILS: (PassStatus.ISSUED,),
        PassAction.RENEWAL: (PassStatus.ISSUED, PassStatus.EXPIRED),
    }
    # A card handed in after its last day is renewed like any other that ended.
    ended = (
        action == PassAction.RENEWAL
        and row.status == PassStatus.RETURNED
        # At the desk the old card may come back just before the new one goes out.
        and (issuing or (row.valid_to is not None and row.valid_to < local_today()))
    )
    if not ended and PassStatus(row.status) not in allowed[PassAction(action)]:
        raise PassConflict("The previous pass is not eligible")
    return row


async def submit(
    session: AsyncSession,
    org: OrgContext,
    payload: schemas.PassApplication,
    pass_id: uuid.UUID | None = None,
    *,
    version: int | None = None,
) -> AccessPass:
    # Account deletion takes this same lock before clearing personal fields.
    await grants.lock_user(session, org.user.id)
    if pass_id is None:
        row = AccessPass(organisation_id=org.organisation_id, applicant_id=org.user.id)
    else:
        row = await get_pass(session, org.organisation_id, pass_id, lock=True)
        if row.applicant_id != org.user.id:
            raise NotFoundError()
        if version is not None and row.version != version:
            raise PassConflict("The application changed after you read it")
        move_pass(row, PassStatus.SUBMITTED)
        row.reason = None
    previous = None
    if payload.previous_id is not None:
        previous = await _previous(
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
    if payload.action == PassAction.RENEWAL and previous is not None:
        _refuse_early_renewal(previous, level.max_months)
    in_force = await conditions(session, org.organisation_id)
    if in_force is None:
        raise PassConflict("The conditions for a pass are not published yet")
    if payload.conditions_version != in_force.version:
        raise PassConflict("The conditions changed. Read them again before you agree")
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
            "record": {"kind": RECORD_KIND, "id": str(row.id)},
        },
    )


def _months_after(day: date, months: int) -> date:
    year, month = divmod(day.year * 12 + day.month - 1 + months, 12)
    return date(year, month + 1, min(day.day, monthrange(year, month + 1)[1]))


def _day(day: date) -> str:
    return f"{day:%-d %B %Y}"


def _refuse_early_renewal(present: AccessPass, months: int) -> None:
    """A renewal starts after the present pass, and ends within the longest time from today."""
    if present.status != PassStatus.ISSUED or present.valid_to is None:
        return
    end = present.valid_to
    if _months_after(local_today(), months) > end:
        return
    first = _months_after(end, -months)
    while _months_after(first, months) <= end:
        first += timedelta(days=1)
    raise PassConflict(
        f"Your present pass runs until {_day(end)}, as long as a pass of this level "
        f"can run now. You can ask for the renewal from {_day(first)}"
    )


async def _require_member(session: AsyncSession, row: AccessPass) -> None:
    if await session.scalar(select(_left()).where(AccessPass.id == row.id)):
        raise PassConflict("The applicant is no longer a member of the organisation")


async def _level_in_use(
    session: AsyncSession, row: AccessPass
) -> schemas.PassLevelInput:
    for level in await levels(session, row.organisation_id):
        if level.code == row.level_code and level.enabled:
            return level
    raise PassConflict("The access level is no longer in use")


def _refuse_own(
    org: OrgContext,
    row: AccessPass,
    *,
    message: str = "You cannot decide on or issue your own pass",
) -> None:
    if row.applicant_id == org.user.id:
        raise AuthorizationError(message)


async def _for_review(
    session: AsyncSession, org: OrgContext, pass_id: uuid.UUID, version: int
) -> AccessPass:
    row = await get_pass(session, org.organisation_id, pass_id, lock=True)
    _refuse_own(org, row)
    if row.version != version:
        raise PassConflict("The application changed after you read it")
    return row


def _log_move(org: OrgContext) -> None:
    logger.info(
        "Access pass status changed", extra={"organisation_id": org.organisation_id}
    )


async def approve(
    session: AsyncSession,
    org: OrgContext,
    pass_id: uuid.UUID,
    payload: schemas.PassApproval,
) -> AccessPass:
    # As in ``end``: a revocation of this person's card finds the approval, or comes first.
    found = await get_pass(session, org.organisation_id, pass_id)
    if found.applicant_id is not None:
        await grants.lock_user(session, found.applicant_id, refuse_deleted=False)
    row = await _for_review(session, org, pass_id, payload.version)
    move_pass(row, PassStatus.APPROVED)
    await _require_member(session, row)
    level = await _level_in_use(session, row)
    today = local_today()
    if not today <= payload.last_day <= _months_after(today, level.max_months):
        raise AppValidationError(
            f"The last day must be within {level.max_months} months from today"
        )
    if row.action == PassAction.RENEWAL and not payload.allow_second:
        assert row.previous_id is not None
        present = await get_pass(session, org.organisation_id, row.previous_id)
        if (
            present.status == PassStatus.ISSUED
            and present.valid_to is not None
            and payload.last_day <= present.valid_to
        ):
            raise AppValidationError(
                f"The present pass runs until {_day(present.valid_to)}. "
                "Choose a later last day for the renewal"
            )
    row.valid_to = payload.last_day
    row.second_allowed = payload.allow_second
    row.reason = None
    await session.flush()
    _log_move(org)
    return row


async def turn_down(
    session: AsyncSession,
    org: OrgContext,
    pass_id: uuid.UUID,
    target: PassStatus,
    payload: schemas.PassReviewReason,
) -> AccessPass:
    """Refuse, or return for corrections."""
    row = await _for_review(session, org, pass_id, payload.version)
    move_pass(row, target)
    row.valid_to = None
    row.second_allowed = False
    row.reason = payload.reason
    await session.flush()
    _log_move(org)
    return row


async def end(
    session: AsyncSession,
    org: OrgContext,
    pass_id: uuid.UUID,
    target: PassStatus,
    reason: str | None = None,
) -> AccessPass:
    """A card is lost, revoked or handed back."""
    # As in issue, lock the account, then the current card, then related cards.
    taking_back = target == PassStatus.RETURNED
    found = await get_pass(
        session, org.organisation_id, pass_id, include_unlinked_card=taking_back
    )
    if found.applicant_id is not None:
        await grants.lock_user(session, found.applicant_id, refuse_deleted=False)
    row = await get_pass(
        session,
        org.organisation_id,
        pass_id,
        lock=True,
        include_unlinked_card=taking_back,
    )
    if taking_back:
        _refuse_own(org, row, message="You cannot take back your own card")
    if taking_back and row.status == PassStatus.REVOKED:
        if row.collected_at is not None:
            raise PassConflict("This card is back already")
        row.collected_at = utc_now()
        await session.flush()
        return row
    if target == PassStatus.REVOKED and row.status in SUCCESSOR_ONLY:
        if not await _revoke_successors(session, row, reason):
            raise PassConflict("No later issued pass to revoke")
        await _invalidate_reviews(session, row)
        await session.flush()
        _log_move(org)
        return row
    was_issued = row.status == PassStatus.ISSUED
    move_pass(row, target)
    row.reason = reason
    if target == PassStatus.REVOKED:
        await _revoke_successors(session, row, reason)
    if was_issued:
        # The search for other issued cards must not find this one.
        await session.flush()
        await _restore_previous(session, row)
    if target == PassStatus.REVOKED:
        await _invalidate_reviews(session, row)
    if target in (PassStatus.LOST, PassStatus.REVOKED):
        await post_alert(session, row)
    await session.flush()
    _log_move(org)
    return row


def _issued_successors(row: AccessPass) -> Select[tuple[AccessPass]]:
    """Follow issued cards through any intermediate status, including replaced."""
    cards = select(AccessPass.id).where(
        AccessPass.organisation_id == row.organisation_id,
        AccessPass.applicant_id == row.applicant_id,
        AccessPass.issued_at.is_not(None),
    )
    chain = cards.where(AccessPass.previous_id == row.id).cte(recursive=True)
    chain = chain.union(cards.where(AccessPass.previous_id == chain.c.id))
    return _active(row.organisation_id).where(
        AccessPass.applicant_id == row.applicant_id,
        AccessPass.id.in_(select(chain.c.id)),
        AccessPass.status == PassStatus.ISSUED,
    )


async def _revoke_successors(
    session: AsyncSession, row: AccessPass, reason: str | None
) -> bool:
    successors = (
        await session.scalars(
            _issued_successors(row)
            .order_by(AccessPass.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).all()
    today = local_today()
    for card in successors:
        move_pass(card, PassStatus.REVOKED)
        card.reason = reason
        # Only the selected card can restore days to its predecessor.
        card.previous_valid_to = None
        if card.valid_from is not None and card.valid_from > today:
            card.cancelled_before_use_at = utc_now()
        await post_alert(session, card)
    return bool(successors)


async def _restore_previous(session: AsyncSession, row: AccessPass) -> None:
    today = local_today()
    if row.valid_from is None or row.valid_from <= today:
        row.previous_valid_to = None
        return
    while row.previous_id is not None:
        if (
            row.cancelled_before_use_at is None
            and row.valid_from is not None
            and row.valid_from > today
        ):
            row.cancelled_before_use_at = utc_now()
        last_day = row.previous_valid_to
        previous = await session.scalar(
            _active(row.organisation_id)
            .where(
                AccessPass.id == row.previous_id,
                AccessPass.applicant_id == row.applicant_id,
                AccessPass.issued_at.is_not(None),
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if previous is None or previous.status in (
            PassStatus.EXPIRED,
            PassStatus.REVOKED,
        ):
            return
        if previous.status == PassStatus.ISSUED:
            if last_day is not None:
                await _extend_previous(session, previous, last_day)
            return
        if last_day is None and not (
            previous.status == PassStatus.REPLACED
            and previous.valid_from is not None
            and previous.valid_from > today
        ):
            return
        row = previous


async def _extend_previous(
    session: AsyncSession, previous: AccessPass, last_day: date
) -> None:
    assert previous.valid_to is not None
    # Another card may have been issued for the days freed by the cut.
    next_start = await session.scalar(
        select(func.min(AccessPass.valid_from)).where(
            AccessPass.organisation_id == previous.organisation_id,
            AccessPass.applicant_id == previous.applicant_id,
            AccessPass.id != previous.id,
            AccessPass.status == PassStatus.ISSUED,
            AccessPass.valid_from <= last_day,
            AccessPass.valid_to > previous.valid_to,
        )
    )
    if next_start is not None:
        if next_start <= previous.valid_to:
            return
        last_day = min(last_day, next_start - timedelta(days=1))
    previous.valid_to = max(previous.valid_to, last_day)


async def _invalidate_reviews(session: AsyncSession, revoked: AccessPass) -> None:
    """End old approvals and make reviewers reload the revocation warning."""
    rows = await session.scalars(
        _active(revoked.organisation_id)
        .where(
            AccessPass.applicant_id == revoked.applicant_id,
            AccessPass.status.in_((PassStatus.APPROVED, PassStatus.SUBMITTED)),
        )
        .order_by(AccessPass.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    for row in rows:
        if row.status == PassStatus.SUBMITTED:
            row.version += 1
            continue
        move_pass(row, PassStatus.REFUSED)
        row.valid_to = None
        row.second_allowed = False
        row.reason = "Another pass of this person was revoked after the approval"


async def _refuse_second(session: AsyncSession, row: AccessPass) -> None:
    """One person has one valid pass on any day, unless the approver allowed a second."""
    if row.second_allowed:
        return
    other = await session.scalar(
        _active(row.organisation_id)
        .where(
            AccessPass.applicant_id == row.applicant_id,
            AccessPass.id != row.id,
            AccessPass.status == PassStatus.ISSUED,
            AccessPass.valid_from <= row.valid_to,
            AccessPass.valid_to >= row.valid_from,
        )
        .limit(1)
    )
    if other is not None:
        raise PassConflict("This person already has a valid pass in that period")


async def issue(
    session: AsyncSession,
    org: OrgContext,
    pass_id: uuid.UUID,
    payload: schemas.PassIssue,
) -> AccessPass:
    # Take the applicant's account lock before the row locks, as account deletion does:
    # a replacement locks two passes and could otherwise deadlock with it. It also puts
    # two issues for the same person one after the other.
    found = await get_pass(session, org.organisation_id, pass_id)
    _refuse_own(org, found)
    assert found.applicant_id is not None
    await grants.lock_user(session, found.applicant_id, refuse_deleted=False)
    row = await get_pass(session, org.organisation_id, pass_id, lock=True)
    assert row.applicant_id is not None
    move_pass(row, PassStatus.ISSUED)
    await _require_member(session, row)
    level = await _level_in_use(session, row)
    assert row.valid_to is not None
    today = local_today()
    if row.valid_to < today:
        raise AppValidationError("The approved last day has passed")
    if not (
        payload.valid_from
        <= row.valid_to
        <= _months_after(payload.valid_from, level.max_months)
    ):
        raise AppValidationError(
            "The first day must be on or before the approved last day and within "
            f"{level.max_months} months of it"
        )
    if row.previous_id is not None:
        old = await _previous(
            session,
            org.organisation_id,
            row.applicant_id,
            row.previous_id,
            row.action,
            issuing=True,
        )
        if old.status == PassStatus.ISSUED:
            assert old.valid_from is not None
            assert old.valid_to is not None
            if payload.valid_from > today and old.valid_from < payload.valid_from:
                handover = payload.valid_from - timedelta(days=1)
                if old.valid_from <= today <= old.valid_to < handover:
                    raise AppValidationError(
                        "Choose a first day no later than the day after the current pass ends"
                    )
                if row.action != PassAction.RENEWAL:
                    if handover < old.valid_to or (
                        old.valid_from > today and old.previous_valid_to is not None
                    ):
                        row.previous_valid_to = old.valid_to
                    old.valid_to = min(old.valid_to, handover)
            elif row.action != PassAction.RENEWAL:
                if old.valid_from <= today:
                    old.previous_valid_to = None
                elif payload.valid_from > today and old.previous_valid_to is not None:
                    row.previous_valid_to = old.valid_to
                move_pass(old, PassStatus.REPLACED)
    row.number = payload.number
    row.valid_from = payload.valid_from
    row.issued_by = org.user.id
    row.issued_at = utc_now()
    async with team.conflicts_as_409(
        lambda: PassConflict("Number or predecessor already used")
    ):
        await session.flush()
    await _refuse_second(session, row)
    _log_move(org)
    return row


async def check(
    session: AsyncSession, org_id: str, number: str
) -> schemas.PassCheckPublic:
    found = (
        await session.execute(
            _active(org_id)
            .add_columns(_left())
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
    ).one_or_none()
    if found is None:
        return schemas.PassCheckPublic(valid=False)
    row, left = found
    now = utc_now()
    return schemas.PassCheckPublic(
        valid=is_valid(row, now, left=left),
        reason=invalid_reason(row, now, left=left),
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
    if (
        filters.to_collect
        and not own
        and "passes.cards.return"
        in await grants.effective_keys(session, membership=org.membership)
    ):
        query = select(AccessPass).where(
            AccessPass.organisation_id == org.organisation_id
        )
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
            tasks.append(
                (AccessPass.status == PassStatus.APPROVED)
                & (AccessPass.applicant_id != org.user.id)
            )
        if "passes.applications.resubmit" in held:
            tasks.append(
                (AccessPass.status == PassStatus.CHANGES_REQUESTED)
                & (AccessPass.applicant_id == org.user.id)
            )
        query = query.where(or_(false(), *tasks))
    if filters.to_collect:
        query = query.where(_to_collect())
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
        data=await present(session, org, rows.all()),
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


async def get_visitor(
    session: AsyncSession, org_id: str, visitor_id: uuid.UUID, *, lock: bool = False
) -> VisitorPass:
    query = select(VisitorPass).where(
        VisitorPass.organisation_id == org_id, VisitorPass.id == visitor_id
    )
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    row = await session.scalar(query)
    if row is None:
        raise NotFoundError()
    return row


async def return_visitor(
    session: AsyncSession, org_id: str, visitor_id: uuid.UUID
) -> VisitorPass:
    row = await get_visitor(session, org_id, visitor_id, lock=True)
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
