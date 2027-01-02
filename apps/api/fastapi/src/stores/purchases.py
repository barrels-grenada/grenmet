"""Department purchasing. Only submitted terms and levels determine a signature."""

from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import ColumnElement, Select, false, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import lazyload

from src.auth import shown_names
from src.auth.models import User
from src.auth.policy import has_permission
from src.feature_flags import service as flags
from src.feature_flags.releases import PURCHASE_ORDERS
from src.organisations import grants, product_hooks
from src.organisations.dependencies import OrgContext
from src.organisations.models import (
    Membership,
    OrganisationStatus,
    PlatformOrganisation,
)
from src.pagination import PaginationParams
from src.staff.models import EmploymentRecord, live_employment_clause
from src.utils.filenames import grenada_date

from . import access, service, transitions
from . import purchase_schemas as s
from .exceptions import (
    StoresNotFoundError,
    StoresPermissionError,
    StoresStateError,
    StoresValidationError,
)
from .models import (
    LIVE_PURCHASE_STATUSES,
    BudgetCurrency,
    PurchaseCounter,
    PurchaseDecision,
    PurchaseLine,
    PurchaseOrder,
    PurchasePolicy,
    PurchaseRound,
    Requisition,
    RequisitionStatus,
)
from .models import (
    PurchaseAction as Action,
)
from .models import (
    PurchaseStatus as Status,
)

ASSET_READ = "workorders.assets.read"
WRITE = "purchasing.orders.write"
SUBMIT = "purchasing.orders.submit"
WITHDRAW = "purchasing.orders.withdraw"
READ = "purchasing.orders.read"
DECIDE = "purchasing.orders.decide"
CONFIGURE = "purchasing.settings.manage"
RECOVER = "purchasing.orders.recover"


@dataclass(frozen=True)
class Desk:
    org: str
    department: str
    user: User
    keys: frozenset[str]

    @property
    def actor(self) -> UUID:
        return self.user.id

    @property
    def can_view_sources(self) -> bool:
        return ASSET_READ in self.keys and has_permission(
            current_user=self.user, permission_key=access.VIEW
        )


def _staff(org: str, key: str) -> Select[tuple[UUID]]:
    return (
        select(Membership.user_id)
        .join(EmploymentRecord, EmploymentRecord.user_id == Membership.user_id)
        .join(User, User.id == Membership.user_id)
        .join(
            PlatformOrganisation, PlatformOrganisation.id == Membership.organisation_id
        )
        .where(
            grants.holds_key(organisation_id=org, permission_key=key),
            PlatformOrganisation.status == OrganisationStatus.ACTIVE.value,
            User.is_active.is_(True),
            EmploymentRecord.organisation_id == org,
            live_employment_clause(grenada_date()),
        )
    )


async def can_read_approved_sources(db: AsyncSession, ctx: access.Context) -> bool:
    """Stores already checked stores.view. Match the live desk without requiring
    an organisation header or denying ordinary readers without a purchase desk.
    """
    if not await flags.is_enabled(db, PURCHASE_ORDERS.key):
        return False
    org = ctx.organisation_id
    query = _staff(org, READ).where(
        Membership.user_id == ctx.user.id,
        EmploymentRecord.department_id == ctx.department_id,
        grants.holds_key(organisation_id=org, permission_key=WRITE),
        grants.holds_key(organisation_id=org, permission_key=ASSET_READ),
    )
    return await db.scalar(query) is not None


async def desk(db: AsyncSession, org: OrgContext, *, writing: bool = False) -> Desk:
    user_id = org.user.id
    org_id = org.organisation_id
    if writing:
        await grants.refuse_deleted_account(db, user_id)
        # Grant changes lock the membership for update. Independent orders can
        # share this lock while the holder's employment and grants are checked.
        await db.scalar(
            select(Membership.id)
            .where(Membership.id == org.membership.id)
            .with_for_update(read=True)
        )
    query = (
        _staff(org_id, READ)
        .add_columns(EmploymentRecord.department_id)
        .where(Membership.user_id == user_id)
    )
    if writing:
        query = query.with_for_update(read=True, of=EmploymentRecord)
    row = (await db.execute(query)).one_or_none()
    if not row:
        raise StoresPermissionError(
            "You need a live department and purchase order access"
        )
    return Desk(
        org_id,
        row.department_id,
        org.user,
        await grants.effective_keys(db, membership=org.membership),
    )


def _visible(here: Desk) -> tuple[ColumnElement[bool], ...]:
    return (
        PurchaseOrder.organisation_id == here.org,
        PurchaseOrder.department_id == here.department,
        or_(PurchaseOrder.preparer_id == here.actor, PurchaseOrder.round > 0),
    )


async def history_visible(
    db: AsyncSession, user: User, identity: UUID, *, policy: bool
) -> bool:
    record = (
        await db.get(PurchasePolicy, identity)
        if policy
        else await db.get(PurchaseOrder, identity)
    )
    if record is None:
        return False
    if (
        isinstance(record, PurchaseOrder)
        and not record.round
        and record.preparer_id != user.id
    ):
        return False
    return (
        await db.scalar(
            _staff(record.organisation_id, CONFIGURE if policy else READ).where(
                Membership.user_id == user.id,
                EmploymentRecord.department_id == record.department_id,
            )
        )
        is not None
    )


async def orders(
    db: AsyncSession,
    here: Desk,
    paging: PaginationParams,
    status: Status | None,
    waiting_for_me: bool,
    mine: bool,
    asset_id: str | None,
    budget_year: int | None,
    requisition_id: UUID | None,
) -> s.PurchasePage:
    query = (
        select(PurchaseOrder)
        .options(lazyload(PurchaseOrder.lines))
        .where(*_visible(here))
    )
    if status:
        query = query.where(PurchaseOrder.status == status)
    if mine:
        query = query.where(PurchaseOrder.preparer_id == here.actor)
    if waiting_for_me:
        query = query.where(
            PurchaseOrder.status == Status.WAITING,
            PurchaseOrder.candidates.contains([here.actor])
            if DECIDE in here.keys
            else false(),
        )
    if asset_id:
        query = query.where(PurchaseOrder.asset_id == asset_id)
    if budget_year:
        query = query.where(PurchaseOrder.budget_year == budget_year)
    if requisition_id:
        query = query.where(PurchaseOrder.requisition_id == requisition_id)
    count = await db.scalar(select(func.count()).select_from(query.subquery()))
    rows = await db.scalars(
        query.order_by(PurchaseOrder.created_at.desc(), PurchaseOrder.id.desc())
        .offset(paging.skip)
        .limit(paging.size)
    )
    return s.PurchasePage(
        data=[s.PurchaseSummary.model_validate(r, from_attributes=True) for r in rows],
        can_create=WRITE in here.keys and here.can_view_sources,
        can_manage_settings=CONFIGURE in here.keys,
        count=count or 0,
        page=paging.page,
        size=paging.size,
    )


async def load(
    db: AsyncSession, here: Desk, order_id: UUID, *, writing: bool = False
) -> PurchaseOrder:
    query = select(PurchaseOrder).where(*_visible(here), PurchaseOrder.id == order_id)
    order = await db.scalar(
        query.with_for_update(read=not writing).execution_options(
            populate_existing=True
        )
    )
    if order is None:
        raise StoresNotFoundError("Purchase order")
    return order


async def _eligible_ids(
    db: AsyncSession, here: Desk, ids: list[UUID] | None = None
) -> set[UUID]:
    query = _staff(here.org, DECIDE).where(
        EmploymentRecord.department_id == here.department
    )
    if ids is not None:
        if not ids:
            return set()
        query = query.where(Membership.user_id.in_(ids))
    return set(await db.scalars(query))


async def people(db: AsyncSession, here: Desk) -> list[s.PurchasePerson]:
    names = await shown_names.names_of(db, await _eligible_ids(db, here))
    return [s.PurchasePerson(id=uid, name=name) for uid, name in names.items()]


async def settings(
    db: AsyncSession, here: Desk, currency: BudgetCurrency
) -> PurchasePolicy | None:
    latest: PurchasePolicy | None = await db.scalar(
        select(PurchasePolicy)
        .where(
            PurchasePolicy.organisation_id == here.org,
            PurchasePolicy.department_id == here.department,
            PurchasePolicy.currency == currency.value,
        )
        .order_by(PurchasePolicy.version.desc())
        .limit(1)
    )
    return latest


async def configure(
    db: AsyncSession, here: Desk, body: s.PurchaseSettings
) -> PurchasePolicy:
    assigned = {
        person for level in body.levels for person in level.signers + level.backups
    }
    if here.actor in assigned or assigned != await _eligible_ids(
        db, here, list(assigned)
    ):
        raise StoresValidationError(
            "Choose other authorised signers from this department"
        )
    await db.execute(
        select(
            func.pg_advisory_xact_lock(
                func.hashtextextended(
                    f"purchase-policy:{here.org}:{here.department}:{body.currency.value}",
                    0,
                )
            )
        )
    )
    current = await settings(db, here, body.currency)
    if (current.version if current else 0) != body.version:
        raise StoresStateError("Reload the current approval settings")
    policy = PurchasePolicy(
        organisation_id=here.org,
        department_id=here.department,
        currency=body.currency.value,
        levels=body.model_dump(mode="json")["levels"],
        version=body.version + 1,
        set_by=here.actor,
    )
    db.add(policy)
    await db.flush()
    return policy


async def _source(
    db: AsyncSession,
    here: Desk,
    body: s.PurchaseDraft | PurchaseOrder,
    *,
    lock: bool = True,
) -> Requisition:
    if len(body.lines) != 1:
        raise StoresValidationError("Use exactly one purchase line")
    if ASSET_READ not in here.keys:
        raise StoresPermissionError("Asset access required")
    if not await product_hooks.active_asset_exists(db, here.org, body.asset_id):
        raise StoresNotFoundError("Active asset")
    req = await service.get_requisition(
        db, access.Context(here.user, here.org, here.department), body.requisition_id
    )
    if req.department_id != here.department:
        raise StoresNotFoundError("Requisition")
    if lock:
        await db.refresh(req, attribute_names=["status"], with_for_update=True)
    if (
        req.status != RequisitionStatus.APPROVED
        or len(req.lines) != 1
        or not req.lines[0].approved_quantity
        or req.lines[0].id != body.lines[0].source_line_id
    ):
        raise StoresValidationError(
            "Use one approved, undelivered requisition and its line"
        )
    return req


async def save_draft(
    db: AsyncSession,
    here: Desk,
    body: s.PurchaseDraft,
    order: PurchaseOrder | None = None,
) -> PurchaseOrder:
    req = await _source(db, here, body)
    source = req.lines[0]
    if order is None:
        if await db.scalar(
            select(PurchaseOrder.id).where(
                PurchaseOrder.requisition_id == req.id,
                PurchaseOrder.status.in_(LIVE_PURCHASE_STATUSES),
            )
        ):
            raise StoresStateError("This requisition already has a purchase order")
        order = PurchaseOrder(
            organisation_id=here.org,
            department_id=here.department,
            requester_id=req.requester_user_id,
            preparer_id=here.actor,
            requisition_id=req.id,
            lines=[
                PurchaseLine(
                    source_line_id=source.id,
                    item=source.item.name,
                    unit=source.item.unit,
                    quantity=source.approved_quantity,
                )
            ],
        )
        db.add(order)
    else:
        if order.preparer_id != here.actor:
            raise StoresPermissionError()
        if order.status != Status.DRAFT or order.requisition_id != req.id:
            raise StoresStateError(
                "Only an unsubmitted draft for the same requisition can change"
            )
        order.version += 1
    order.asset_id = body.asset_id
    order.budget_reference = body.budget_reference
    order.budget_year = body.budget_year
    order.supplier = body.supplier
    order.currency = order.lines[0].currency = body.currency.value
    order.total_minor = order.lines[0].amount_minor = body.lines[0].amount_minor
    await db.flush()
    return order


def _assign(order: PurchaseOrder, level: s.PurchaseLevel, signed: set[UUID]) -> None:
    excluded = signed | {order.requester_id, order.preparer_id}
    order.candidates = [
        uid for uid in level.signers + level.backups if uid not in excluded
    ]


async def _submission_policy(
    db: AsyncSession, here: Desk, order: PurchaseOrder, *, lock: bool
) -> PurchasePolicy:
    await _source(db, here, order, lock=lock)
    policy = await settings(db, here, BudgetCurrency(order.currency))
    if not policy:
        raise StoresStateError(
            "Ask the department policy administrator to set levels for this currency"
        )
    if policy.set_by in (order.preparer_id, order.requester_id):
        raise StoresStateError("An independent administrator must set the levels")
    reached = [
        level
        for row in policy.levels
        if (level := s.PurchaseLevel.model_validate(row)).minimum_minor
        <= order.total_minor
    ]
    candidates = {uid for level in reached for uid in level.signers + level.backups}
    candidates.difference_update((order.preparer_id, order.requester_id))
    live = set(
        await db.scalars(
            _staff(here.org, DECIDE).where(
                EmploymentRecord.department_id == here.department,
                Membership.user_id.in_(candidates),
            )
        )
    )
    for level in reached:
        if live.isdisjoint(level.signers + level.backups):
            raise StoresStateError(
                f"No eligible signer for {level.name}. Ask the department policy administrator to review this level."
            )
    return policy


async def submit(db: AsyncSession, here: Desk, order: PurchaseOrder) -> None:
    if order.preparer_id != here.actor:
        raise StoresPermissionError()
    if order.status != Status.DRAFT:
        raise StoresStateError("Only a draft can be submitted")
    policy = await _submission_policy(db, here, order, lock=True)
    content = s.PurchaseContent.model_validate(order, from_attributes=True)
    transitions.move_purchase(order, Action.SUBMIT, next_step=1)
    order.round += 1
    db.add(
        PurchaseRound(
            order_id=order.id,
            round=order.round,
            content=content.model_dump(mode="json"),
            levels=policy.levels,
            policy_version=policy.version,
        )
    )
    _assign(order, s.PurchaseLevel.model_validate(policy.levels[0]), set())


async def _number(db: AsyncSession, order: PurchaseOrder) -> None:
    year = grenada_date()
    # PostgreSQL locks this organisation/year counter through the decision commit.
    number = await db.scalar(
        insert(PurchaseCounter)
        .values(organisation_id=order.organisation_id, year=year.year, last_number=1)
        .on_conflict_do_update(
            index_elements=["organisation_id", "year"],
            set_={"last_number": PurchaseCounter.last_number + 1},
        )
        .returning(PurchaseCounter.last_number)
    )
    order.issue_year = year.year
    order.number = number


async def decide(
    db: AsyncSession,
    here: Desk,
    order: PurchaseOrder,
    action: Action,
    seen: s.PurchaseVote,
) -> None:
    if order.step != seen.step or order.round != seen.round:
        raise StoresStateError("This step is no longer waiting")
    eligible = await _eligible_ids(db, here, order.candidates)
    signing = here.actor in eligible
    recovering = (
        not eligible
        and action == Action.RETURN
        and RECOVER in here.keys
        and here.actor not in (order.requester_id, order.preparer_id)
    )
    if not signing and not recovering:
        raise StoresPermissionError("Only a current independent signer can decide")
    signed = set(
        await db.scalars(
            select(PurchaseDecision.actor_id).where(
                PurchaseDecision.order_id == order.id,
                PurchaseDecision.round == order.round,
            )
        )
    )
    if here.actor in signed:
        raise StoresPermissionError("Already decided in this round")
    next_step = None
    if action == Action.APPROVE:
        frozen = await db.get_one(PurchaseRound, (order.id, order.round))
        if order.step < len(frozen.levels):
            level = s.PurchaseLevel.model_validate(frozen.levels[order.step])
            if level.minimum_minor <= order.total_minor:
                next_step = order.step + 1
                _assign(order, level, signed | {here.actor})
        if next_step is None:
            await _number(db, order)
    db.add(
        PurchaseDecision(
            order_id=order.id,
            round=order.round,
            step=order.step,
            actor_id=here.actor,
            action=action,
            reason=seen.reason if isinstance(seen, s.PurchaseReason) else None,
        )
    )
    transitions.move_purchase(order, action, next_step=next_step)


async def detail(
    db: AsyncSession, here: Desk, order: PurchaseOrder
) -> s.PurchaseDetail:
    snapshots = await db.scalars(
        select(PurchaseRound)
        .where(PurchaseRound.order_id == order.id)
        .order_by(PurchaseRound.round)
    )
    rounds = [
        s.PurchaseRoundPublic.model_validate(row, from_attributes=True)
        for row in snapshots
    ]
    decisions = await db.scalars(
        select(PurchaseDecision)
        .where(PurchaseDecision.order_id == order.id)
        .order_by(PurchaseDecision.round, PurchaseDecision.step)
    )
    for decision in decisions:
        rounds[decision.round - 1].decisions.append(
            s.PurchaseDecisionPublic.model_validate(decision, from_attributes=True)
        )
    eligible_ids = await _eligible_ids(db, here, order.candidates)
    ids = {order.requester_id, order.preparer_id, *eligible_ids}
    for round_ in rounds:
        ids.update(decision.actor_id for decision in round_.decisions)
        for level in round_.levels:
            ids.update(level.signers, level.backups)
    names = await shown_names.names_of(db, ids)
    people_by_id = {
        uid: s.PurchasePerson(id=uid, name=names.get(uid)) for uid in sorted(ids)
    }
    blocked = order.step is not None and not eligible_ids
    can_sign = here.actor in eligible_ids
    mine = order.preparer_id == here.actor
    draft = mine and order.status == Status.DRAFT
    recover = (
        blocked
        and RECOVER in here.keys
        and here.actor not in (order.requester_id, order.preparer_id)
        and all(d.actor_id != here.actor for d in rounds[-1].decisions)
    )
    remedy = None
    if blocked:
        remedy = "Ask the organisation owner to restore a signer or the department policy administrator to return the order."
    elif draft and SUBMIT in here.keys:
        try:
            await _submission_policy(db, here, order, lock=False)
        except (
            StoresStateError,
            StoresNotFoundError,
            StoresPermissionError,
            StoresValidationError,
        ) as exc:
            remedy = exc.message
    return s.PurchaseDetail(
        **s.PurchaseSummary.model_validate(order, from_attributes=True).model_dump(),
        lines=s.PurchaseContent.model_validate(order, from_attributes=True).lines,
        rounds=rounds,
        people=list(people_by_id.values()),
        eligible=[people_by_id[uid] for uid in sorted(eligible_ids)],
        blocked=blocked,
        remedy=remedy,
        can_edit=draft and WRITE in here.keys and here.can_view_sources,
        can_submit=draft and SUBMIT in here.keys and not remedy,
        can_withdraw=mine
        and order.status in transitions.PURCHASE_MOVES[Action.WITHDRAW][0]
        and WITHDRAW in here.keys,
        can_approve=can_sign,
        can_reject=can_sign,
        can_return=can_sign or recover,
        can_print=order.status == Status.APPROVED,
    )


async def print_data(
    db: AsyncSession, here: Desk, order: PurchaseOrder
) -> s.PurchasePrint:
    if order.status != Status.APPROVED:
        raise StoresStateError("Approval is incomplete")
    last = await db.get_one(PurchaseRound, (order.id, order.round))
    approved_at = await db.scalar(
        select(PurchaseDecision.decided_at)
        .where(
            PurchaseDecision.order_id == order.id, PurchaseDecision.round == order.round
        )
        .order_by(PurchaseDecision.step.desc())
        .limit(1)
    )
    return s.PurchasePrint.model_validate(
        {
            **last.content,
            "organisation_id": here.org,
            "department_id": here.department,
            "number": order.number,
            "issue_year": order.issue_year,
            "approved_at": approved_at,
        }
    )
