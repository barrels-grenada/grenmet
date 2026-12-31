"""Budget item requests: a department asks to spend from its budget on one item.

The steps (who signs, in what order, and what happens when the person who asks holds
a step) are the table ``transitions.BUDGET_STEPS``; nothing of that rule is written
here. Every decision is an inserted row in ``BudgetRequestDecision``; rows are never
changed.
"""

import logging
import uuid
from dataclasses import dataclass
from datetime import timedelta

from sqlalchemy import ColumnElement, and_, exists, false, func, or_, select, true
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.auth.models import User
from src.idempotency import IdempotencyKeyReuseError, hash_request
from src.organisations import grants
from src.staff.models import Department, EmploymentRecord, EmploymentStatus
from src.utils.datetime import utc_now

from . import access, budget_signers, notifications, transitions
from .access import Context
from .budget_signers import deputy_can_sign, read_key_held, reference
from .exceptions import (
    StoresNotFoundError,
    StoresPermissionError,
    StoresStateError,
    StoresValidationError,
)
from .models import (
    BudgetCurrency,
    BudgetDecisionKind,
    BudgetDeputy,
    BudgetRequest,
    BudgetRequestDecision,
    BudgetRequestStatus,
    BudgetStep,
)
from .schemas import (
    BudgetCancel,
    BudgetDecisionPublic,
    BudgetDeputyPerson,
    BudgetDeputyPublic,
    BudgetDeputySet,
    BudgetRequestCreate,
    BudgetRequestFields,
    BudgetRequestPublic,
    BudgetRequestUpdate,
    BudgetSeen,
    BudgetStepPublic,
    BudgetStepState,
    BudgetSubmit,
    StoresAccessPublic,
)
from .transitions import BUDGET_STEPS, StepRule

logger = logging.getLogger(__name__)

S = BudgetRequestStatus


# --- Reach: what the caller may see and sign -----------------------------------


@dataclass(frozen=True)
class Reach:
    """What the caller may read and sign, worked out once per call."""

    #: Departments where the caller holds each department-scoped step.
    step_departments: dict[BudgetStep, frozenset[str]]
    #: Steps the caller holds for the whole organisation.
    wide_steps: frozenset[BudgetStep]
    #: Departments whose (non-draft) requests the caller may read.
    readable_departments: frozenset[str]
    can_receive: bool
    #: The organisation's named deputy, if any, and whether that is the caller.
    deputy_user_id: uuid.UUID | None
    is_deputy: bool
    #: Who named that deputy: a deputy the asker named does not count for the
    #: asker's own requests.
    deputy_named_by: uuid.UUID | None = None

    @property
    def reads_whole_organisation(self) -> bool:
        return self.can_receive or BudgetStep.GENERAL in self.wide_steps


async def read_reach(session: AsyncSession, ctx: Context) -> Reach:
    step_departments: dict[BudgetStep, frozenset[str]] = {}
    wide: set[BudgetStep] = set()
    for rule in BUDGET_STEPS:
        if rule.scope == "organisation":
            if await access.holds_wide(session, ctx, rule.key):
                wide.add(rule.step)
                step_departments[rule.step] = frozenset(
                    await access.organisation_departments(session, ctx)
                )
            else:
                step_departments[rule.step] = frozenset()
        else:
            step_departments[rule.step] = frozenset(
                await access.scoped_departments(session, ctx, rule.key)
            )
    reading = await access.scoped_departments(session, ctx, access.BUDGET_READ)
    readable = frozenset(reading.union(*step_departments.values()))
    deputy = await session.get(BudgetDeputy, ctx.organisation_id)
    return Reach(
        step_departments=step_departments,
        wide_steps=frozenset(wide),
        readable_departments=readable,
        can_receive=await access.holds_wide(session, ctx, access.BUDGET_RECEIVE),
        deputy_user_id=deputy.user_id if deputy else None,
        is_deputy=bool(deputy and deputy.user_id == ctx.user.id),
        deputy_named_by=deputy.named_by_user_id if deputy else None,
    )


def holds_step(reach: Reach, rule: StepRule, department_id: str) -> bool:
    """The caller holds ``rule``'s key for the request's department (or the whole
    organisation, for a step the table scopes to it)."""
    if rule.scope == "organisation":
        return rule.step in reach.wide_steps
    return department_id in reach.step_departments[rule.step]


def _readable(
    ctx: Context, req: BudgetRequest, reach: Reach, *, decided_by_me: bool
) -> bool:
    """The one reading rule (the list query ``_visible`` says the same in SQL).

    The deputy sees a request only while it waits for them (the person stored on it
    when it reached the last step, not whoever is deputy today), or once they have
    decided on it: never every request that ever went to a deputy."""
    if req.organisation_id != ctx.organisation_id:
        return False
    if req.requester_user_id == ctx.user.id:
        return True
    # What was not sent is private to the person who asks: a draft, and a draft that
    # was cancelled (``submitted_at`` is empty until sent, and again after a return).
    if req.status == S.DRAFT or req.submitted_at is None:
        return False
    return (
        req.department_id in reach.readable_departments
        or reach.reads_whole_organisation
        or (
            req.deputy_user_id == ctx.user.id
            and (req.status == S.WAITING_GENERAL or decided_by_me)
        )
    )


async def _decided_by_me(
    session: AsyncSession, ctx: Context, request_id: uuid.UUID
) -> bool:
    found = await session.scalar(
        select(BudgetRequestDecision.id)
        .where(
            BudgetRequestDecision.request_id == request_id,
            BudgetRequestDecision.decided_by_user_id == ctx.user.id,
        )
        .limit(1)
    )
    return found is not None


# --- Access --------------------------------------------------------------------


async def read_access_flags(session: AsyncSession, ctx: Context) -> dict[str, object]:
    reach = await read_reach(session, ctx)
    held = [
        rule.step
        for rule in BUDGET_STEPS
        if reach.step_departments[rule.step] or rule.step in reach.wide_steps
    ]
    return {
        "can_read_budget_requests": await access.may_open_budget_requests(session, ctx),
        "can_write_budget_requests": await access.holds_in_organisation(
            session, ctx, access.BUDGET_WRITE, at_own_desk=True
        ),
        "budget_steps_held": held,
        "is_budget_deputy": reach.is_deputy,
        "can_receive_budget_requests": reach.can_receive,
        "can_manage_budget_deputy": await access.holds_wide(
            session, ctx, access.BUDGET_DEPUTY_MANAGE
        ),
    }


def with_budget_access(
    base: StoresAccessPublic, flags: dict[str, object]
) -> StoresAccessPublic:
    return base.model_copy(update=flags)


# --- The deputy ----------------------------------------------------------------


def _deputy_state_key(deputy: BudgetDeputy) -> str:
    return hash_request([deputy.user_id, deputy.named_by_user_id, deputy.named_at])


async def _lock_deputy(
    session: AsyncSession, organisation_id: str
) -> BudgetDeputy | None:
    # Lock even when there is no appointment. Account locks precede this lock,
    # then come the appointment row and any request rows.
    await session.execute(
        select(
            func.pg_advisory_xact_lock(
                func.hashtextextended(f"stores:budget-deputy:{organisation_id}", 0)
            )
        )
    )
    deputy: BudgetDeputy | None = await session.scalar(
        select(BudgetDeputy)
        .where(BudgetDeputy.organisation_id == organisation_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return deputy


async def get_deputy(session: AsyncSession, ctx: Context) -> BudgetDeputyPublic:
    if not await access.holds_wide(session, ctx, access.BUDGET_DEPUTY_MANAGE):
        raise StoresPermissionError("Insufficient permission")
    deputy = await session.get(BudgetDeputy, ctx.organisation_id)
    waiting = await budget_signers.waiting_for_deputy(session, ctx.organisation_id)
    # A request stays with the deputy it reached the last step with, while that person
    # can still sign.
    nobody, other = waiting.get(None, 0), 0
    for person, count in waiting.items():
        if person is None or (deputy and person == deputy.user_id):
            continue
        if await deputy_can_sign(session, ctx.organisation_id, person):
            other += count
        else:
            nobody += count
    if deputy is None:
        return BudgetDeputyPublic(
            user_id=None,
            name=None,
            named_by_name=None,
            named_at=None,
            can_sign=False,
            waiting_count=0,
            waiting_for_other_count=other,
            waiting_for_nobody_count=nobody,
        )
    names = await _names(session, {deputy.user_id, deputy.named_by_user_id})
    return BudgetDeputyPublic(
        user_id=deputy.user_id,
        name=names.get(deputy.user_id),
        named_by_name=names.get(deputy.named_by_user_id),
        named_at=deputy.named_at,
        state_key=_deputy_state_key(deputy),
        can_sign=await deputy_can_sign(session, ctx.organisation_id, deputy.user_id),
        waiting_count=waiting.get(deputy.user_id, 0),
        waiting_for_other_count=other,
        waiting_for_nobody_count=nobody,
    )


async def list_possible_deputies(
    session: AsyncSession, ctx: Context
) -> list[BudgetDeputyPerson]:
    """Who the caller may name: never themselves."""
    if not await access.holds_wide(session, ctx, access.BUDGET_DEPUTY_MANAGE):
        raise StoresPermissionError("Insufficient permission")
    found = await budget_signers.possible_deputies(session, ctx.organisation_id)
    found.discard(ctx.user.id)
    names = await _names(session, found)
    departments = dict(
        (
            await session.execute(
                select(EmploymentRecord.user_id, Department.name)
                .join(Department, Department.id == EmploymentRecord.department_id)
                .where(
                    EmploymentRecord.user_id.in_(found),
                    EmploymentRecord.organisation_id == ctx.organisation_id,
                )
            )
        )
        .tuples()
        .all()
    )
    people = [
        BudgetDeputyPerson(
            user_id=one, name=names.get(one), department_name=departments.get(one)
        )
        for one in found
    ]
    return sorted(people, key=lambda one: ((one.name or "").lower(), str(one.user_id)))


async def _hand_over_waiting(
    session: AsyncSession,
    organisation_id: str,
    deputy_id: uuid.UUID,
    *,
    named_by: uuid.UUID,
) -> int:
    """Requests at the last step that nobody who can sign holds: the person just
    named takes them, never one they asked themselves or already signed a step of,
    and never one asked by the person who names (a deputy chosen by the asker does
    not count for the asker's own requests). A request whose stored deputy can still
    sign stays with that person. Returns how many requests now wait for
    ``deputy_id``."""
    waiting = list(
        (
            await session.scalars(
                select(BudgetRequest)
                .where(
                    BudgetRequest.organisation_id == organisation_id,
                    BudgetRequest.status == S.WAITING_GENERAL,
                    BudgetRequest.general_by_deputy.is_(True),
                )
                .order_by(BudgetRequest.id)
                .with_for_update()
            )
        ).all()
    )
    can_sign: dict[uuid.UUID, bool] = {}
    for req in waiting:
        if req.requester_user_id in (
            deputy_id,
            named_by,
        ) or await _decided_in_round(session, req, deputy_id):
            continue
        stored = req.deputy_user_id
        if stored is not None and stored != deputy_id:
            if stored not in can_sign:
                can_sign[stored] = await deputy_can_sign(
                    session, organisation_id, stored
                )
            if can_sign[stored] and not await _decided_in_round(session, req, stored):
                continue
        req.deputy_user_id = deputy_id
        # The notice of the naming says how many requests wait.
        req.nobody_since = None
    await session.flush()
    return sum(1 for req in waiting if req.deputy_user_id == deputy_id)


OTHER_DEPUTY = (
    "Somebody else named a deputy meanwhile. Nothing was saved. "
    "Open the page again to see who it is."
)


async def set_deputy(
    session: AsyncSession, ctx: Context, payload: BudgetDeputySet
) -> BudgetDeputyPublic:
    user_id = payload.user_id
    if not await access.holds_wide(session, ctx, access.BUDGET_DEPUTY_MANAGE):
        raise StoresPermissionError("Insufficient permission")
    if user_id == ctx.user.id:
        raise StoresValidationError(
            "Nobody names themselves as deputy. Ask another administrator to do it."
        )
    await grants.refuse_deleted_account(session, ctx.user.id, user_id)
    employed = await session.scalar(
        select(EmploymentRecord.id).where(
            EmploymentRecord.user_id == user_id,
            EmploymentRecord.organisation_id == ctx.organisation_id,
            EmploymentRecord.status == EmploymentStatus.ACTIVE,
        )
    )
    if employed is None:
        raise StoresValidationError(
            "The deputy must be an active employee of the organisation"
        )
    if not await read_key_held(session, ctx.organisation_id, user_id):
        raise StoresValidationError(
            "Give this person the role stores-budget-deputy first: without it "
            "they cannot open the requests they are asked to sign"
        )
    audit_service.set_actor(session, ctx.user.id)
    deputy = await _lock_deputy(session, ctx.organisation_id)
    current = deputy.user_id if deputy else None
    if ("replaces" in payload.model_fields_set and current != payload.replaces) or (
        "state_key" in payload.model_fields_set
        and payload.state_key != (_deputy_state_key(deputy) if deputy else None)
    ):
        raise StoresStateError(
            "This was saved already: this person is the deputy."
            if deputy and current == user_id and deputy.named_by_user_id == ctx.user.id
            else OTHER_DEPUTY
        )
    now = utc_now()
    if deputy is None:
        deputy = BudgetDeputy(organisation_id=ctx.organisation_id, named_at=now)
        session.add(deputy)
    else:
        deputy.named_at = max(now, deputy.named_at + timedelta(microseconds=1))
    # Naming the same person again is how somebody else takes over a deputy the
    # asker named: it always records who named and when, hands over, and tells.
    deputy.user_id = user_id
    deputy.named_by_user_id = ctx.user.id
    deputy.can_sign = True
    deputy.can_sign_changed_at = deputy.named_at
    await session.flush()
    waiting = await _hand_over_waiting(
        session, ctx.organisation_id, user_id, named_by=ctx.user.id
    )
    await notifications.budget_deputy_named(
        session,
        organisation_id=ctx.organisation_id,
        deputy_id=user_id,
        named_at=deputy.named_at.isoformat(),
        waiting_count=waiting,
        actor_id=ctx.user.id,
    )
    return await get_deputy(session, ctx)


# --- Loading -------------------------------------------------------------------


async def _read_request(
    session: AsyncSession,
    ctx: Context,
    request_id: uuid.UUID,
    *,
    lock: bool = False,
    advance: bool = False,
) -> tuple[BudgetRequest, Reach]:
    await access.require_budget_reading(session, ctx)
    # The organisation is in the query that takes the lock: a request of another
    # organisation is never locked, so it cannot be told from a missing one.
    statement = select(BudgetRequest).where(
        BudgetRequest.id == request_id,
        BudgetRequest.organisation_id == ctx.organisation_id,
    )
    if lock:
        # The accounts before the row, as in ``service._load``: the notices of a change
        # name whoever asked. A deleted person changes and decides nothing.
        requester_id = await session.scalar(
            select(BudgetRequest.requester_user_id).where(
                BudgetRequest.id == request_id,
                BudgetRequest.organisation_id == ctx.organisation_id,
            )
        )
        await grants.hold_accounts(session, ctx.user.id, requester_id or ctx.user.id)
        await grants.refuse_deleted_account(session, ctx.user.id)
        if advance:
            await _lock_deputy(session, ctx.organisation_id)
        statement = statement.with_for_update(of=BudgetRequest).execution_options(
            populate_existing=True
        )
    req = await session.scalar(statement)
    if req is None:
        raise StoresNotFoundError("Budget request")
    reach = await read_reach(session, ctx)
    if not _readable(
        ctx, req, reach, decided_by_me=await _decided_by_me(session, ctx, req.id)
    ):
        raise StoresNotFoundError("Budget request")
    return req, reach


async def read_visibility(
    session: AsyncSession, actor: User, request_id: uuid.UUID
) -> bool:
    """May ``actor`` read this request (and so its history)? Active employment, the
    read key and what is visible: the same rule as the request itself."""
    try:
        ctx = await access.context_for(session, actor)
    except StoresPermissionError:
        return False
    if not await access.may_open_budget_requests(session, ctx):
        return False
    req = await session.get(BudgetRequest, request_id)
    if req is None:
        return False
    reach = await read_reach(session, ctx)
    return _readable(
        ctx, req, reach, decided_by_me=await _decided_by_me(session, ctx, req.id)
    )


def _require_owner(ctx: Context, req: BudgetRequest) -> None:
    if req.requester_user_id != ctx.user.id:
        raise StoresPermissionError("Only the person who asks can do this")


async def _round_decisions(
    session: AsyncSession, req: BudgetRequest
) -> list[BudgetRequestDecision]:
    rows = await session.scalars(
        select(BudgetRequestDecision).where(
            BudgetRequestDecision.request_id == req.id,
            BudgetRequestDecision.round == req.round,
        )
    )
    return list(rows.all())


# --- Ask, change, submit, cancel -----------------------------------------------


@dataclass(frozen=True)
class SubmitPlan:
    """Worked out once, at submit, for the round that begins."""

    not_needed: frozenset[BudgetStep]
    by_deputy: bool


def _in_own_department(ctx: Context, req: BudgetRequest) -> bool:
    return (
        req.organisation_id == ctx.organisation_id
        and req.department_id == ctx.department_id
    )


def _require_own_department(ctx: Context, req: BudgetRequest) -> None:
    """A draft belongs to the budget of the department it was written in. After a
    move the person cannot change or send it from the new one."""
    if not _in_own_department(ctx, req):
        raise StoresStateError(
            "You have moved to another department, so this draft is for your old "
            "department's budget. Cancel this draft and ask again."
        )


async def _plan_submit(
    session: AsyncSession, ctx: Context, reach: Reach, department_id: str
) -> SubmitPlan:
    not_needed: set[BudgetStep] = set()
    by_deputy = False
    for rule in BUDGET_STEPS:
        if not holds_step(reach, rule, department_id):
            continue
        if rule.when_asker_holds == "skip":
            not_needed.add(rule.step)
        else:
            by_deputy = True
    if by_deputy and (reach.deputy_user_id is None or reach.is_deputy):
        raise StoresStateError(
            "You hold the last approval step yourself, so the organisation's "
            "named deputy must sign it. No deputy is named, or the deputy is you. "
            "Ask an administrator to name a deputy, then submit again."
        )
    if by_deputy and reach.deputy_named_by == ctx.user.id:
        raise StoresStateError(
            "You named this deputy yourself. Another administrator has to name "
            "the deputy."
        )
    if (
        by_deputy
        and reach.deputy_user_id is not None
        and not await deputy_can_sign(
            session, ctx.organisation_id, reach.deputy_user_id
        )
    ):
        raise StoresStateError(
            "You hold the last approval step yourself, so the organisation's "
            "named deputy must sign it, but the named deputy no longer works here "
            "or no longer has the role stores-budget-deputy. Ask an administrator "
            "to name another deputy, then submit again."
        )
    return SubmitPlan(frozenset(not_needed), by_deputy)


async def _decided_at(
    session: AsyncSession,
    req: BudgetRequest,
    user_id: uuid.UUID,
    seen: tuple[BudgetStep, int],
) -> bool:
    """The same decision came in twice, for example from a second press."""
    step, round_ = seen
    found = await session.scalar(
        select(BudgetRequestDecision.id).where(
            BudgetRequestDecision.request_id == req.id,
            BudgetRequestDecision.decided_by_user_id == user_id,
            BudgetRequestDecision.step == step,
            BudgetRequestDecision.round == round_,
        )
    )
    return found is not None


async def _decided_in_round(
    session: AsyncSession, req: BudgetRequest, user_id: uuid.UUID
) -> bool:
    """The person already signed an earlier step of this round: nobody decides twice
    in a round, so they cannot also sign the last step."""
    found = await session.scalar(
        select(BudgetRequestDecision.id)
        .where(
            BudgetRequestDecision.request_id == req.id,
            BudgetRequestDecision.round == req.round,
            BudgetRequestDecision.decided_by_user_id == user_id,
        )
        .limit(1)
    )
    return found is not None


async def _announce(
    session: AsyncSession,
    req: BudgetRequest,
    target: BudgetRequestStatus,
    *,
    actor_id: uuid.UUID,
) -> None:
    """Tell whoever decides next. Nobody is told about a step that is not needed:
    ``target`` is already the first needed one.

    When the request reaches the last step and the deputy signs it, the deputy of
    this moment is read under the appointment lock and stored on it. It keeps that
    person, whoever is named later. When the current deputy cannot sign this
    request, the column stays empty and the request waits for the next appointment.

    When nobody can take the step, the person who asked and whoever can repair it are
    told instead (``budget_signers.note_state``)."""
    if target is S.WAITING_GENERAL and req.general_by_deputy:
        row = await session.get(BudgetDeputy, req.organisation_id)
        deputy_id = row.user_id if row else None
        usable = (
            row is not None
            and deputy_id is not None
            and deputy_id != req.requester_user_id
            and row.named_by_user_id != req.requester_user_id
            and await deputy_can_sign(session, req.organisation_id, deputy_id)
            and not await _decided_in_round(session, req, deputy_id)
        )
        req.deputy_user_id = deputy_id if usable else None
    await budget_signers.announce_waiting(
        session, req, reference(req.number), actor_id=actor_id
    )
    await budget_signers.note_state(session, req, reference(req.number))


async def _apply_submit(
    session: AsyncSession,
    req: BudgetRequest,
    plan: SubmitPlan,
) -> BudgetRequestStatus:
    for step in sorted(plan.not_needed, key=lambda s: s.value):
        session.add(
            BudgetRequestDecision(
                request_id=req.id,
                round=req.round,
                step=step,
                decision=BudgetDecisionKind.NOT_NEEDED,
                decided_by_user_id=None,
                requested_amount_minor=req.requested_amount_minor,
                currency=req.currency,
                by_deputy=False,
            )
        )
    target = transitions.next_state_after(None, set(plan.not_needed))
    transitions.move_budget_request(req, "submit", target=target)
    req.revision += 1
    req.general_by_deputy = plan.by_deputy
    req.submitted_at = utc_now()
    await session.flush()
    await session.refresh(req)
    await _announce(session, req, target, actor_id=req.requester_user_id)
    return target


def _require_seen(req: BudgetRequest, seen: BudgetSeen) -> None:
    """Call it under the row lock."""
    if (seen.revision, seen.round) != (req.revision, req.round):
        raise StoresStateError(
            "This budget request has changed since you opened it: reload it, read it "
            "and try again"
        )


def _fill(req: BudgetRequest, fields: BudgetRequestFields) -> None:
    req.budget_year = fields.budget_year
    req.item = fields.item
    req.details = fields.details
    req.budget_line = fields.budget_line
    req.basis = fields.basis
    req.replaces_item = fields.replaces_item
    req.substitute_reason = fields.substitute_reason
    req.currency = fields.currency.value
    req.budgeted_amount_minor = fields.budgeted_amount_minor
    req.requested_amount_minor = fields.requested_amount_minor


async def _asked_before(
    session: AsyncSession, ctx: Context, client_key: str, client_hash: str
) -> BudgetRequest | None:
    """The request the person made with this key: 409 when the key came with other
    content."""
    first = await session.scalar(
        select(BudgetRequest).where(
            BudgetRequest.requester_user_id == ctx.user.id,
            BudgetRequest.client_key == client_key,
        )
    )
    if first is not None and (
        first.client_hash != client_hash or first.organisation_id != ctx.organisation_id
    ):
        raise IdempotencyKeyReuseError
    return first


async def create_request(
    session: AsyncSession,
    user: User,
    payload: BudgetRequestCreate,
    client_key: str,
    *,
    page_organisation: str | None,
) -> tuple[Context, BudgetRequest]:
    """Save a draft, once for each ``client_key``: the same request sent again answers
    the first one as it is now."""
    # Holds the person's account until the end, so two tries of one person come in turn.
    await grants.refuse_deleted_account(session, user.id)
    ctx = await access.context_for(session, user, lock_employment=True)
    if page_organisation is not None and page_organisation != ctx.organisation_id:
        raise StoresPermissionError(
            "You no longer work for the organisation on this page. "
            "Open the budget page for your current organisation."
        )
    await access.require_at_own_desk(session, ctx, access.BUDGET_WRITE)
    client_hash = hash_request(payload.model_dump(mode="json"))
    first = await _asked_before(session, ctx, client_key, client_hash)
    if first is not None:
        return ctx, first
    audit_service.set_actor(session, ctx.user.id)
    req = BudgetRequest(
        organisation_id=ctx.organisation_id,
        department_id=ctx.department_id,
        requester_user_id=ctx.user.id,
        status=S.DRAFT,
        round=1,
        client_key=client_key,
        client_hash=client_hash,
    )
    _fill(req, payload)
    session.add(req)
    await session.flush()
    await session.refresh(req)
    logger.info("Budget request created", extra={"budget_request_id": str(req.id)})
    return ctx, req


async def update_request(
    session: AsyncSession,
    ctx: Context,
    request_id: uuid.UUID,
    payload: BudgetRequestUpdate,
) -> BudgetRequest:
    await access.require_at_own_desk(session, ctx, access.BUDGET_WRITE)
    req, _ = await _read_request(session, ctx, request_id, lock=True)
    _require_owner(ctx, req)
    if req.status not in transitions.BUDGET_EDITABLE:
        raise StoresStateError("Only a draft budget request can be changed")
    _require_seen(req, payload)
    _require_own_department(ctx, req)
    audit_service.set_actor(session, ctx.user.id)
    # The schema fills in a currency when none was sent. On a change that would turn
    # the amounts of a draft in another currency into XCD, so the stored one stays.
    stored_currency = req.currency
    _fill(req, payload)
    if "currency" not in payload.model_fields_set:
        req.currency = stored_currency
    req.revision += 1
    req.updated_at = utc_now()
    await session.flush()
    await session.refresh(req)
    return req


async def submit_request(
    session: AsyncSession, ctx: Context, request_id: uuid.UUID, seen: BudgetSubmit
) -> BudgetRequest:
    await access.require_at_own_desk(session, ctx, access.BUDGET_SUBMIT)
    req, reach = await _read_request(session, ctx, request_id, lock=True, advance=True)
    _require_owner(ctx, req)
    if not transitions.can_move_budget(req.status, "submit"):
        raise StoresStateError("Only a draft budget request can be submitted")
    _require_seen(req, seen)
    _require_own_department(ctx, req)
    plan = await _plan_submit(session, ctx, reach, req.department_id)
    audit_service.set_actor(session, ctx.user.id)
    await _apply_submit(session, req, plan)
    await session.flush()
    await session.refresh(req)
    return req


async def cancel_request(
    session: AsyncSession, ctx: Context, request_id: uuid.UUID, seen: BudgetCancel
) -> BudgetRequest:
    req, _ = await _read_request(session, ctx, request_id, lock=True)
    _require_owner(ctx, req)
    if not transitions.can_move_budget(req.status, "cancel"):
        raise StoresStateError("This budget request can no longer be cancelled")
    _require_seen(req, seen)
    decisions = await _round_decisions(session, req)
    if any(d.decision is BudgetDecisionKind.APPROVED for d in decisions):
        raise StoresStateError(
            "Someone has already approved this budget request, so it can no "
            "longer be cancelled"
        )
    audit_service.set_actor(session, ctx.user.id)
    transitions.move_budget_request(req, "cancel")
    await session.flush()
    await session.refresh(req)
    return req


# --- Decide: approve, reject, return for changes ---------------------------------


async def _check_decider(
    session: AsyncSession,
    ctx: Context,
    req: BudgetRequest,
    reach: Reach,
    seen: tuple[BudgetStep, int],
) -> tuple[StepRule, list[BudgetRequestDecision]]:
    """The step the request waits at, and the proof the caller may sign it now.

    ``seen`` is the step and round the caller was looking at. It is compared under the
    row lock: a request that has moved on since gets 409, so a person who holds the
    next step too never signs it unseen.

    Nobody decides about their own request, and nobody decides twice in one round,
    whatever they hold. A caller who holds some other step of this request, or who is
    asked at a step that has just moved on, gets 409; anyone else gets 403."""
    rule = transitions.STEP_OF_STATE.get(req.status)
    if rule is None:
        raise StoresStateError("This budget request is not waiting for a decision")
    if seen != (rule.step, req.round):
        if await _decided_at(session, req, ctx.user.id, seen):
            raise StoresStateError(
                "This was saved already: your decision on this step is recorded. "
                "Open the request to see where it is now."
            )
        raise StoresStateError(
            "This budget request has moved on since you opened it: reload it and "
            "decide again on the step it waits at now"
        )
    if req.requester_user_id == ctx.user.id:
        raise StoresPermissionError("Nobody decides about their own budget request")
    by_deputy = rule.when_asker_holds == "deputy" and req.general_by_deputy
    if by_deputy and req.deputy_user_id is None:
        raise StoresStateError(
            "This budget request waits for a deputy: there was none who could sign "
            "when it reached the last step. An administrator names one, and the "
            "request goes to that person."
        )
    if (
        by_deputy
        and req.deputy_user_id is not None
        and not await deputy_can_sign(session, req.organisation_id, req.deputy_user_id)
    ):
        # The stored person left or lost the role since: nobody can sign it until
        # the organisation names a deputy again.
        raise StoresStateError(
            "This budget request waits for a deputy: the person it was given to can "
            "no longer sign. An administrator names a deputy, and the request goes "
            "to that person."
        )
    authorised = (
        req.deputy_user_id == ctx.user.id
        if by_deputy
        else holds_step(reach, rule, req.department_id)
    )
    if not authorised:
        holds_another = any(
            holds_step(reach, other, req.department_id)
            for other in BUDGET_STEPS
            if other.step != rule.step
        ) or (req.general_by_deputy and req.deputy_user_id == ctx.user.id)
        if holds_another:
            raise StoresStateError(
                "This budget request is not waiting for your step "
                "(it may have just moved on)"
            )
        raise StoresPermissionError("No approval authority for this budget request")
    decisions = await _round_decisions(session, req)
    if any(d.decided_by_user_id == ctx.user.id for d in decisions):
        raise StoresStateError(
            "You have already decided on this budget request in this round; "
            "it waits for someone else. If nobody else holds the role, the "
            "organisation gives the role to one more person, and the request goes on"
        )
    return rule, decisions


async def _record(
    session: AsyncSession,
    ctx: Context,
    req: BudgetRequest,
    rule: StepRule,
    kind: BudgetDecisionKind,
    note: str | None,
) -> None:
    session.add(
        BudgetRequestDecision(
            request_id=req.id,
            round=req.round,
            step=rule.step,
            decision=kind,
            decided_by_user_id=ctx.user.id,
            note=note,
            requested_amount_minor=req.requested_amount_minor,
            currency=req.currency,
            by_deputy=rule.when_asker_holds == "deputy" and req.general_by_deputy,
        )
    )
    try:
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        raise StoresStateError(
            "This step was decided a moment ago; reload the request"
        ) from error


async def approve_request(
    session: AsyncSession,
    ctx: Context,
    request_id: uuid.UUID,
    step: BudgetStep,
    round_: int,
    note: str | None,
) -> BudgetRequest:
    req, reach = await _read_request(session, ctx, request_id, lock=True, advance=True)
    rule, decisions = await _check_decider(session, ctx, req, reach, (step, round_))
    not_needed = {
        d.step for d in decisions if d.decision is BudgetDecisionKind.NOT_NEEDED
    }
    audit_service.set_actor(session, ctx.user.id)
    await _record(session, ctx, req, rule, BudgetDecisionKind.APPROVED, note)
    target = transitions.next_state_after(rule.step, not_needed)
    transitions.move_budget_request(req, rule.move, target=target)
    if target is S.APPROVED:
        # The last yes: tell the person who asked, then the accounts office.
        await notifications.budget_told(
            session,
            req,
            reference(req.number),
            event_key=notifications.BUDGET_APPROVED,
            round_=req.round,
            actor_id=ctx.user.id,
        )
    await _announce(session, req, target, actor_id=ctx.user.id)
    await session.flush()
    await session.refresh(req)
    logger.info("Budget request approved", extra={"budget_request_id": str(req.id)})
    return req


async def reject_request(
    session: AsyncSession,
    ctx: Context,
    request_id: uuid.UUID,
    step: BudgetStep,
    round_: int,
    note: str,
) -> BudgetRequest:
    req, reach = await _read_request(session, ctx, request_id, lock=True)
    rule, _ = await _check_decider(session, ctx, req, reach, (step, round_))
    audit_service.set_actor(session, ctx.user.id)
    await _record(session, ctx, req, rule, BudgetDecisionKind.REJECTED, note)
    transitions.move_budget_request(req, "reject")
    await notifications.budget_told(
        session,
        req,
        reference(req.number),
        event_key=notifications.BUDGET_REJECTED,
        round_=req.round,
        actor_id=ctx.user.id,
    )
    await session.flush()
    await session.refresh(req)
    logger.info("Budget request rejected", extra={"budget_request_id": str(req.id)})
    return req


async def return_request(
    session: AsyncSession,
    ctx: Context,
    request_id: uuid.UUID,
    step: BudgetStep,
    round_: int,
    note: str,
) -> BudgetRequest:
    """Send it back to the person who asks. The next round begins at the first
    needed step; this round's rows stay as they are."""
    req, reach = await _read_request(session, ctx, request_id, lock=True)
    rule, _ = await _check_decider(session, ctx, req, reach, (step, round_))
    audit_service.set_actor(session, ctx.user.id)
    await _record(session, ctx, req, rule, BudgetDecisionKind.RETURNED, note)
    transitions.move_budget_request(req, "return_for_changes")
    returned_round = req.round
    req.round += 1
    # The new round has not been sent: cancelled now, its text stays private.
    req.submitted_at = None
    req.general_by_deputy = False
    req.deputy_user_id = None
    await notifications.budget_told(
        session,
        req,
        reference(req.number),
        event_key=notifications.BUDGET_RETURNED,
        round_=returned_round,
        actor_id=ctx.user.id,
    )
    await session.flush()
    await session.refresh(req)
    logger.info("Budget request returned", extra={"budget_request_id": str(req.id)})
    return req


# --- Receive: the accounts office ------------------------------------------------


async def receive_request(
    session: AsyncSession, ctx: Context, request_id: uuid.UUID, note: str | None
) -> BudgetRequest:
    req, reach = await _read_request(session, ctx, request_id, lock=True)
    if not reach.can_receive:
        raise StoresPermissionError("No authority to receive budget requests")
    if req.requester_user_id == ctx.user.id:
        raise StoresPermissionError(
            "Nobody receives their own budget request. If you are the only holder "
            "of the role, the organisation gives the role to one more person, "
            "and the request goes on"
        )
    audit_service.set_actor(session, ctx.user.id)
    transitions.move_budget_request(
        req, "receive", refusal="Only an approved budget request can be received"
    )
    req.received_at = utc_now()
    req.received_by_user_id = ctx.user.id
    req.receipt_note = note
    await notifications.budget_told(
        session,
        req,
        reference(req.number),
        event_key=notifications.BUDGET_RECEIVED,
        round_=req.round,
        actor_id=ctx.user.id,
    )
    await session.flush()
    await session.refresh(req)
    logger.info("Budget request received", extra={"budget_request_id": str(req.id)})
    return req


# --- Read and list -------------------------------------------------------------


async def get_request(
    session: AsyncSession, ctx: Context, request_id: uuid.UUID
) -> BudgetRequest:
    req, _ = await _read_request(session, ctx, request_id)
    return req


def _visible(ctx: Context, reach: Reach) -> ColumnElement[bool]:
    own: ColumnElement[bool] = BudgetRequest.requester_user_id == ctx.user.id
    others: list[ColumnElement[bool]] = []
    if reach.readable_departments:
        others.append(BudgetRequest.department_id.in_(reach.readable_departments))
    if reach.reads_whole_organisation:
        others.append(BudgetRequest.organisation_id == ctx.organisation_id)
    # The same rule as ``_readable``: a request stored with this person as its
    # deputy that waits for them, or one they have decided on.
    decided_by_me = exists().where(
        BudgetRequestDecision.request_id == BudgetRequest.id,
        BudgetRequestDecision.decided_by_user_id == ctx.user.id,
    )
    others.append(
        and_(
            BudgetRequest.deputy_user_id == ctx.user.id,
            or_(BudgetRequest.status == S.WAITING_GENERAL, decided_by_me),
        )
    )
    if not others:
        return own
    sent = and_(
        BudgetRequest.status != S.DRAFT, BudgetRequest.submitted_at.is_not(None)
    )
    return or_(own, and_(sent, or_(*others)))


def _waiting_for_me(ctx: Context, reach: Reach) -> ColumnElement[bool]:
    """Exactly the requests the caller can decide now, the same rule as
    ``can_decide`` but in SQL: it is part of the query, so paging never hides one."""
    decided_already = exists().where(
        BudgetRequestDecision.request_id == BudgetRequest.id,
        BudgetRequestDecision.round == BudgetRequest.round,
        BudgetRequestDecision.decided_by_user_id == ctx.user.id,
    )
    per_step: list[ColumnElement[bool]] = []
    for rule in BUDGET_STEPS:
        held: ColumnElement[bool]
        if rule.scope == "organisation":
            held = true() if rule.step in reach.wide_steps else false()
        elif reach.step_departments[rule.step]:
            held = BudgetRequest.department_id.in_(reach.step_departments[rule.step])
        else:
            held = false()
        if rule.when_asker_holds == "deputy":
            # The deputy signs instead of the holders when the asker holds the step.
            held = and_(held, BudgetRequest.general_by_deputy.is_(False))
            held = or_(
                held,
                and_(
                    BudgetRequest.general_by_deputy.is_(True),
                    BudgetRequest.deputy_user_id == ctx.user.id,
                ),
            )
        per_step.append(and_(BudgetRequest.status == rule.waiting, held))
    return and_(
        BudgetRequest.requester_user_id != ctx.user.id,
        ~decided_already,
        or_(*per_step),
    )


async def list_requests(
    session: AsyncSession,
    ctx: Context,
    *,
    statuses: list[BudgetRequestStatus] | None,
    department_id: str | None,
    mine: bool,
    waiting_for_me: bool = False,
    skip: int,
    limit: int,
) -> tuple[list[BudgetRequest], int]:
    await access.require_budget_reading(session, ctx)
    reach = await read_reach(session, ctx)
    visible = (
        BudgetRequest.requester_user_id == ctx.user.id if mine else _visible(ctx, reach)
    )
    filters: list[ColumnElement[bool]] = [
        BudgetRequest.organisation_id == ctx.organisation_id,
        visible,
    ]
    if waiting_for_me:
        filters.append(_waiting_for_me(ctx, reach))
    if statuses:
        filters.append(BudgetRequest.status.in_(statuses))
    if department_id:
        filters.append(BudgetRequest.department_id == department_id)
    total = await session.scalar(
        select(func.count()).select_from(BudgetRequest).where(*filters)
    )
    rows = await session.scalars(
        select(BudgetRequest)
        .where(*filters)
        .order_by(BudgetRequest.created_at.desc(), BudgetRequest.number.desc())
        .offset(skip)
        .limit(limit)
    )
    return list(rows.all()), total or 0


async def _names(
    session: AsyncSession, user_ids: set[uuid.UUID]
) -> dict[uuid.UUID, str]:
    if not user_ids:
        return {}
    users = await session.scalars(select(User).where(User.id.in_(user_ids)))
    return {user.id: user.full_name for user in users.all()}


def _step_rows(
    req: BudgetRequest, decisions: list[BudgetRequestDecision]
) -> dict[BudgetStep, BudgetRequestDecision]:
    return {d.step: d for d in decisions if d.round == req.round}


def can_decide(
    ctx: Context,
    req: BudgetRequest,
    reach: Reach,
    decisions: list[BudgetRequestDecision],
) -> bool:
    """The caller may sign the step the request now waits at, right now."""
    rule = transitions.STEP_OF_STATE.get(req.status)
    if rule is None or req.requester_user_id == ctx.user.id:
        return False
    if any(
        d.round == req.round and d.decided_by_user_id == ctx.user.id for d in decisions
    ):
        return False
    if rule.when_asker_holds == "deputy" and req.general_by_deputy:
        return req.deputy_user_id == ctx.user.id
    return holds_step(reach, rule, req.department_id)


async def read_ask_rights(session: AsyncSession, ctx: Context) -> tuple[bool, bool]:
    """Whether the caller holds the keys to change and to send a request."""
    return (
        await access.holds_in_organisation(
            session, ctx, access.BUDGET_WRITE, at_own_desk=True
        ),
        await access.holds_in_organisation(
            session, ctx, access.BUDGET_SUBMIT, at_own_desk=True
        ),
    )


async def to_public(
    session: AsyncSession, ctx: Context, requests: list[BudgetRequest]
) -> list[BudgetRequestPublic]:
    reach = await read_reach(session, ctx)
    may_write, may_submit = await read_ask_rights(session, ctx)
    ids = [req.id for req in requests]
    all_rows = (
        list(
            (
                await session.scalars(
                    select(BudgetRequestDecision)
                    .where(BudgetRequestDecision.request_id.in_(ids))
                    .order_by(
                        BudgetRequestDecision.round,
                        BudgetRequestDecision.decided_at,
                        BudgetRequestDecision.step,
                    )
                )
            ).all()
        )
        if ids
        else []
    )
    by_request: dict[uuid.UUID, list[BudgetRequestDecision]] = {}
    for row in all_rows:
        by_request.setdefault(row.request_id, []).append(row)
    user_ids = {req.requester_user_id for req in requests}
    user_ids |= {req.received_by_user_id for req in requests if req.received_by_user_id}
    user_ids |= {row.decided_by_user_id for row in all_rows if row.decided_by_user_id}
    names = await _names(session, user_ids)
    department_ids = {req.department_id for req in requests}
    departments = {
        row.id: row.name
        for row in (
            await session.execute(
                select(Department.id, Department.name).where(
                    Department.id.in_(department_ids or {""})
                )
            )
        ).all()
    }
    # The holders of each step are read once, not once for each request.
    known: dict[tuple[str, str | None], set[uuid.UUID]] = {}
    public: list[BudgetRequestPublic] = []
    for req in requests:
        decisions = by_request.get(req.id, [])
        nobody = await budget_signers.nobody_can_go_on(
            session,
            req,
            known=known,
            decided={
                d.decided_by_user_id
                for d in decisions
                if d.round == req.round and d.decided_by_user_id
            },
        )
        stuck = nobody and req.status is S.WAITING_GENERAL and req.general_by_deputy
        own = req.requester_user_id == ctx.user.id
        in_department = _in_own_department(ctx, req)
        rows = _step_rows(req, decisions)
        steps = []
        for rule in BUDGET_STEPS:
            signed = rows.get(rule.step)
            if signed is not None:
                state = BudgetStepState(signed.decision.value)
            elif req.status == rule.waiting:
                state = BudgetStepState.WAITING
            else:
                state = BudgetStepState.PENDING
            steps.append(
                BudgetStepPublic(
                    step=rule.step,
                    state=state,
                    decided_by_user_id=signed.decided_by_user_id if signed else None,
                    decided_by_name=names.get(signed.decided_by_user_id)
                    if signed and signed.decided_by_user_id
                    else None,
                    note=signed.note if signed else None,
                    decided_at=signed.decided_at if signed else None,
                    by_deputy=rule.when_asker_holds == "deputy"
                    and req.general_by_deputy,
                )
            )
        public.append(
            BudgetRequestPublic(
                id=req.id,
                number=req.number,
                reference=reference(req.number),
                status=req.status,
                round=req.round,
                revision=req.revision,
                organisation_id=req.organisation_id,
                department_id=req.department_id,
                department_name=departments.get(req.department_id, req.department_id),
                requester_user_id=req.requester_user_id,
                requester_name=names.get(req.requester_user_id, ""),
                budget_year=req.budget_year,
                item=req.item,
                details=req.details,
                budget_line=req.budget_line,
                basis=req.basis,
                replaces_item=req.replaces_item,
                substitute_reason=req.substitute_reason,
                currency=BudgetCurrency(req.currency),
                budgeted_amount_minor=req.budgeted_amount_minor,
                requested_amount_minor=req.requested_amount_minor,
                balance_minor=req.budgeted_amount_minor - req.requested_amount_minor,
                over_budget=req.requested_amount_minor > req.budgeted_amount_minor,
                general_by_deputy=req.general_by_deputy,
                waiting_for_deputy=stuck,
                nobody_can_sign=nobody,
                steps=steps,
                decisions=[
                    BudgetDecisionPublic(
                        id=d.id,
                        round=d.round,
                        step=d.step,
                        decision=d.decision,
                        decided_by_user_id=d.decided_by_user_id,
                        decided_by_name=names.get(d.decided_by_user_id)
                        if d.decided_by_user_id
                        else None,
                        note=d.note,
                        requested_amount_minor=d.requested_amount_minor,
                        currency=BudgetCurrency(d.currency),
                        by_deputy=d.by_deputy,
                        decided_at=d.decided_at,
                    )
                    for d in decisions
                ],
                submitted_at=req.submitted_at,
                received_at=req.received_at,
                received_by_user_id=req.received_by_user_id,
                received_by_name=names.get(req.received_by_user_id)
                if req.received_by_user_id
                else None,
                receipt_note=req.receipt_note,
                created_at=req.created_at,
                updated_at=req.updated_at,
                can_edit=own
                and may_write
                and in_department
                and req.status in transitions.BUDGET_EDITABLE,
                can_submit=own
                and may_submit
                and in_department
                and transitions.can_move_budget(req.status, "submit"),
                can_cancel=own
                and transitions.can_move_budget(req.status, "cancel")
                and not any(
                    d.round == req.round and d.decision is BudgetDecisionKind.APPROVED
                    for d in decisions
                ),
                can_decide=can_decide(ctx, req, reach, decisions) and not stuck,
                can_receive=(
                    not own and req.status is S.APPROVED and reach.can_receive
                ),
            )
        )
    return public
