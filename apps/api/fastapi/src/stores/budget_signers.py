"""Who can take the next step of a budget request, and what happens when nobody can.

``budget`` decides about one caller; this module answers the same rule for everybody at
once. A request nobody can move on says so (``nobody_since``), and the person who asked
and whoever can repair it are told once for each time it happens. ``sweep`` runs from the
worker, because people also leave and lose roles while a request waits.
"""

import logging
import uuid
from collections import defaultdict
from collections.abc import Awaitable, Callable
from datetime import datetime
from functools import partial

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.auth.models import (
    Permission,
    Role,
    RoleAssignmentScope,
    RolePermissionLink,
    User,
    UserRoleAssignment,
)
from src.auth.organisation_scope import active_assignments
from src.auth.policy import active_assignments_of
from src.feature_flags.releases import OPS_BUDGET
from src.feature_flags.service import is_enabled
from src.organisations import grants
from src.staff.models import EmploymentRecord, EmploymentStatus
from src.utils.datetime import utc_now

from . import access, notifications, transitions
from .models import (
    BudgetDeputy,
    BudgetRequest,
    BudgetRequestDecision,
    BudgetRequestStatus,
)

logger = logging.getLogger(__name__)

S = BudgetRequestStatus
#: The states in which a request waits for somebody else than the person who asked.
WAITING = (*transitions.STEP_OF_STATE, S.APPROVED)
#: The seeded role that opens each step, named to whoever gives roles.
ROLE_OF_KEY = {
    access.BUDGET_APPROVE_MANAGER: "stores-budget-manager",
    access.BUDGET_APPROVE_DIRECTOR: "stores-budget-director",
    access.BUDGET_APPROVE_GENERAL: "stores-budget-general-manager",
    access.BUDGET_RECEIVE: "stores-budget-accounts",
    access.BUDGET_DEPUTY_MANAGE: "stores-budget-deputy-admin",
}
#: Steps a grant for one department opens; every other one needs the whole organisation.
DEPARTMENT_KEYS = frozenset(
    rule.key for rule in transitions.BUDGET_STEPS if rule.scope == "department"
)
_OPENS = frozenset({access.BUDGET_READ, access.BUDGET_READ_AS_DEPUTY})


def reference(number: int) -> str:
    return f"BUD-{number:05d}"


async def holders(
    session: AsyncSession,
    organisation_id: str,
    key: str,
    *,
    department_id: str | None = None,
    must_read: bool = True,
) -> set[uuid.UUID]:
    """Everybody who holds ``key`` here through a role in effect now, works here and can
    open budget requests: the conditions one caller has to meet (``access``).

    With ``department_id`` a grant for that department counts too; without one only a
    grant for the whole organisation. A superuser is not counted: the step belongs to
    the people the organisation gave the role to."""
    rows = (
        await session.execute(
            select(RolePermissionLink.role_id, func.lower(Permission.key))
            .join(Permission, Permission.id == RolePermissionLink.permission_id)
            .where(func.lower(Permission.key).in_({key, *_OPENS}))
        )
    ).all()
    keys_of: dict[uuid.UUID, set[str]] = defaultdict(set)
    for role_id, held in rows:
        keys_of[role_id].add(held)
    signing_roles = {role_id for role_id, held in keys_of.items() if key in held}
    if not signing_roles:
        return set()
    candidates = set(
        (
            await session.scalars(
                select(UserRoleAssignment.user_id)
                .join(User, User.id == UserRoleAssignment.user_id)
                .join(EmploymentRecord, EmploymentRecord.user_id == User.id)
                .where(
                    UserRoleAssignment.role_id.in_(signing_roles),
                    UserRoleAssignment.organisation_id == organisation_id,
                    User.is_active.is_(True),
                    EmploymentRecord.organisation_id == organisation_id,
                    EmploymentRecord.status == EmploymentStatus.ACTIVE,
                )
            )
        ).all()
    )
    if not candidates:
        return set()
    signs: set[uuid.UUID] = set()
    reads: set[uuid.UUID] = set()
    for grant in await active_assignments_of(
        session=session, user_ids=list(candidates)
    ):
        if grant.organisation_id != organisation_id:
            continue
        held_keys = keys_of.get(grant.role_id, set())
        if held_keys & _OPENS:
            reads.add(grant.user_id)
        if key in held_keys and (
            grant.scope == RoleAssignmentScope.ALL
            or (
                department_id is not None
                and grant.scope == RoleAssignmentScope.DEPARTMENT
                and grant.department_id == department_id
            )
        ):
            signs.add(grant.user_id)
    return signs & reads if must_read else signs


async def read_key_held(
    session: AsyncSession, organisation_id: str, user_id: uuid.UUID
) -> bool:
    """The person holds a key that opens budget requests in this organisation, through a role
    assignment in effect now (any scope: reading only needs a role to open the request)."""
    person = await session.get(User, user_id)
    if person is None or not person.is_active:
        return False
    if person.is_superuser:
        return True
    role_ids = {
        a.role_id
        for a in await active_assignments(session, user_id)
        if a.organisation_id == organisation_id
    }
    if not role_ids:
        return False
    roles = await session.scalars(
        select(Role)
        .where(Role.id.in_(role_ids))
        .options(selectinload(Role.permissions))
    )
    return any(
        permission.key.lower() in (access.BUDGET_READ, access.BUDGET_READ_AS_DEPUTY)
        for role in roles.all()
        for permission in role.permissions
    )


async def possible_deputies(
    session: AsyncSession, organisation_id: str
) -> set[uuid.UUID]:
    """Everybody who works here and holds a role that opens budget requests, the same
    conditions as ``deputy_can_sign``. Superusers without the role are not offered."""
    opening = (
        select(RolePermissionLink.role_id)
        .join(Permission, Permission.id == RolePermissionLink.permission_id)
        .where(func.lower(Permission.key).in_(_OPENS))
    )
    held = await session.execute(
        select(UserRoleAssignment.user_id, UserRoleAssignment.role_id)
        .join(User, User.id == UserRoleAssignment.user_id)
        .join(EmploymentRecord, EmploymentRecord.user_id == User.id)
        .where(
            UserRoleAssignment.role_id.in_(opening),
            UserRoleAssignment.organisation_id == organisation_id,
            User.is_active.is_(True),
            EmploymentRecord.organisation_id == organisation_id,
            EmploymentRecord.status == EmploymentStatus.ACTIVE,
        )
    )
    candidates = set(held.tuples().all())
    if not candidates:
        return set()
    return {
        grant.user_id
        for grant in await active_assignments_of(
            session=session, user_ids=list({user_id for user_id, _ in candidates})
        )
        if grant.organisation_id == organisation_id
        and (grant.user_id, grant.role_id) in candidates
    }


async def deputy_can_sign(
    session: AsyncSession, organisation_id: str, deputy_id: uuid.UUID
) -> bool:
    """The named deputy is still an active employee and still holds the role that
    opens the requests they sign."""
    employed = await session.scalar(
        select(EmploymentRecord.id).where(
            EmploymentRecord.user_id == deputy_id,
            EmploymentRecord.organisation_id == organisation_id,
            EmploymentRecord.status == EmploymentStatus.ACTIVE,
        )
    )
    return employed is not None and await read_key_held(
        session, organisation_id, deputy_id
    )


async def nobody_can_go_on(
    session: AsyncSession,
    req: BudgetRequest,
    *,
    known: dict[tuple[str, str | None], set[uuid.UUID]] | None = None,
    decided: set[uuid.UUID] | None = None,
) -> bool:
    """The request waits, and no holder of its next step may take it: there is none, or
    the only ones asked for it themselves or signed another step of this round.

    ``known`` keeps the holders between the requests of one list; ``decided`` are the
    people who signed in this round, when the caller has read them already."""
    if req.status not in WAITING:
        return False
    return not await _eligible_holders(session, req, known=known, decided=decided)


async def _eligible_holders(
    session: AsyncSession,
    req: BudgetRequest,
    *,
    known: dict[tuple[str, str | None], set[uuid.UUID]] | None = None,
    decided: set[uuid.UUID] | None = None,
) -> set[uuid.UUID]:
    rule = transitions.STEP_OF_STATE.get(req.status)
    cache = {} if known is None else known
    signed = decided
    if signed is None:
        signed = await _signed_in_round(session, req) if rule else set()
    if rule and rule.when_asker_holds == "deputy" and req.general_by_deputy:
        deputy = req.deputy_user_id
        if deputy is None or deputy in signed or deputy == req.requester_user_id:
            return set()
        entry = ("deputy", str(deputy))
        if entry not in cache:
            can = await deputy_can_sign(session, req.organisation_id, deputy)
            cache[entry] = {deputy} if can else set()
        return cache[entry]
    key = rule.key if rule else access.BUDGET_RECEIVE
    department = req.department_id if rule and rule.scope == "department" else None
    if (key, department) not in cache:
        cache[key, department] = await holders(
            session, req.organisation_id, key, department_id=department
        )
    # Whoever signed a step of this round may still take it over as the accounts office.
    barred = {req.requester_user_id, *(signed if rule else ())}
    return cache[key, department] - barred


async def _signed_in_round(session: AsyncSession, req: BudgetRequest) -> set[uuid.UUID]:
    rows = await session.scalars(
        select(BudgetRequestDecision.decided_by_user_id).where(
            BudgetRequestDecision.request_id == req.id,
            BudgetRequestDecision.round == req.round,
            BudgetRequestDecision.decided_by_user_id.is_not(None),
        )
    )
    return {user_id for user_id in rows.all() if user_id is not None}


async def announce_waiting(
    session: AsyncSession, req: BudgetRequest, reference: str, *, actor_id: uuid.UUID
) -> None:
    rule = transitions.STEP_OF_STATE.get(req.status)
    await notifications.budget_waiting(
        session,
        req,
        reference,
        step=rule.step if rule else None,
        deputy_id=req.deputy_user_id,
        actor_id=actor_id,
        among=await _eligible_holders(session, req) if rule else None,
    )


async def _role_givers(session: AsyncSession) -> set[uuid.UUID]:
    """The budget roles are appointments: only a superuser gives them
    (``auth.assignments.delegation_authority``)."""
    rows = await session.scalars(
        select(User.id).where(User.is_superuser.is_(True), User.is_active.is_(True))
    )
    return set(rows.all())


async def note_state(session: AsyncSession, req: BudgetRequest, reference: str) -> bool:
    """Record whether anybody can take the next step, and tell people when that
    changed. Call it under the row lock, after the request moved. True when it changed.

    ``nobody_since`` marks one time that nobody can: it is part of the key of the
    notices, so a second time is told again and a repeated check is silent."""
    if not await is_enabled(session, OPS_BUDGET.key):
        return False
    stuck = await nobody_can_go_on(session, req)
    if not stuck:
        if req.nobody_since is None:
            return False
        req.nobody_since = None
        if req.status in WAITING:
            # Somebody got the role: the people told before are not told again.
            await announce_waiting(
                session, req, reference, actor_id=req.requester_user_id
            )
        return True
    changed = req.nobody_since is None
    if req.nobody_since is None:
        req.nobody_since = utc_now()
    # A snooze can leave the episode without a notice. Retry with the same keys.
    await _tell_nobody(session, req, reference, req.nobody_since)
    return changed


async def _tell_nobody(
    session: AsyncSession, req: BudgetRequest, reference: str, since: datetime
) -> None:
    rule = transitions.STEP_OF_STATE.get(req.status)
    key = rule.key if rule else access.BUDGET_RECEIVE
    await notifications.budget_nobody_asker(session, req, reference, since=since)
    if rule and rule.when_asker_holds == "deputy" and req.general_by_deputy:
        admins = await deputy_admins(session, req.organisation_id)
        if admins - {req.requester_user_id}:
            await notifications.budget_needs_deputy(
                session, req, reference, recipients=admins, since=since
            )
            return
        key = access.BUDGET_DEPUTY_MANAGE
    await notifications.budget_needs_role(
        session,
        req,
        reference,
        role=ROLE_OF_KEY[key],
        whole_organisation=key not in DEPARTMENT_KEYS,
        recipients=await _role_givers(session),
        since=since,
    )


async def deputy_admins(session: AsyncSession, organisation_id: str) -> set[uuid.UUID]:
    return await holders(
        session, organisation_id, access.BUDGET_DEPUTY_MANAGE, must_read=False
    )


async def waiting_for_deputy(
    session: AsyncSession, organisation_id: str
) -> dict[uuid.UUID | None, int]:
    """How many requests wait at the last step for each stored deputy; ``None`` counts
    those that wait for a person to be named."""
    rows = await session.execute(
        select(BudgetRequest.deputy_user_id, func.count())
        .where(
            BudgetRequest.organisation_id == organisation_id,
            BudgetRequest.status == S.WAITING_GENERAL,
            BudgetRequest.general_by_deputy.is_(True),
        )
        .group_by(BudgetRequest.deputy_user_id)
    )
    return dict(rows.tuples().all())


async def note_deputy(session: AsyncSession, organisation_id: str) -> bool:
    """Record whether the named deputy can sign, and tell whoever names the deputy when
    that changed. True when it changed."""
    row = await session.scalar(
        select(BudgetDeputy)
        .where(BudgetDeputy.organisation_id == organisation_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if row is None:
        return False
    can_sign = await deputy_can_sign(session, organisation_id, row.user_id)
    if can_sign == row.can_sign:
        return False
    row.can_sign = can_sign
    row.can_sign_changed_at = utc_now()
    await session.flush()
    waiting = await waiting_for_deputy(session, organisation_id)
    await notifications.budget_deputy_changed(
        session,
        organisation_id=organisation_id,
        can_sign=can_sign,
        waiting_count=waiting.get(row.user_id, 0),
        recipients=await deputy_admins(session, organisation_id),
        changed_at=row.can_sign_changed_at,
    )
    return True


async def due(
    session: AsyncSession,
) -> tuple[list[str], list[tuple[uuid.UUID, uuid.UUID]]]:
    """What the job looks at: the organisations with a deputy, and every request that
    waits with who asked for it."""
    organisations = await session.scalars(
        select(BudgetDeputy.organisation_id).order_by(BudgetDeputy.organisation_id)
    )
    waiting = await session.execute(
        select(BudgetRequest.id, BudgetRequest.requester_user_id)
        .where(BudgetRequest.status.in_(WAITING))
        .order_by(BudgetRequest.id)
    )
    return list(organisations.all()), list(waiting.tuples().all())


async def check_request(
    session: AsyncSession, request_id: uuid.UUID, requester_id: uuid.UUID
) -> bool:
    """Look again at one waiting request. One that somebody is working on is left out:
    their own step looks at it."""
    # The account before the row, as in ``budget._read_request``: a notice names who
    # asked.
    await grants.hold_accounts(session, requester_id)
    req = await session.scalar(
        select(BudgetRequest)
        .where(BudgetRequest.id == request_id, BudgetRequest.status.in_(WAITING))
        .with_for_update(skip_locked=True)
        .execution_options(populate_existing=True)
    )
    return req is not None and await note_state(session, req, reference(req.number))


async def sweep(session: AsyncSession) -> int:
    """Check every deputy and every waiting request, each in its own transaction, and
    return how many changed. A failure stops nothing else: it is counted, and the run
    ends as failed so that monitoring sees it."""
    organisations, waiting = await due(session)
    # commit: ends the read, so that each check has a transaction of its own
    await session.commit()
    looks: list[Callable[[], Awaitable[bool]]] = [
        *(partial(note_deputy, session, one) for one in organisations),
        *(partial(check_request, session, one, asker) for one, asker in waiting),
    ]
    changed, failed = 0, 0
    for look in looks:
        try:
            changed += await look()
            # commit: one check of the job is saved, whatever the next one does
            await session.commit()
        except Exception as error:
            # Broad on purpose: whatever stops one check, the others go on.
            await session.rollback()
            failed += 1
            logger.warning(
                "One budget check failed", extra={"error_type": type(error).__name__}
            )
    logger.info("Budget requests checked for signers", extra={"changed": changed})
    if failed:
        raise RuntimeError(f"{failed} budget check(s) failed")
    return changed
