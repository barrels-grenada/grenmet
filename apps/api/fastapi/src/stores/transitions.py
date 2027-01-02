"""Requisition lifecycle as a declared table. No database access.

One requisition (``Requisition.status``), one move per action:

    submit           DRAFT -> SUBMITTED                  the requester sends it for decision
    cancel           DRAFT, SUBMITTED -> CANCELLED       the requester withdraws it
    approve          SUBMITTED -> APPROVED               an approver of the department decides
    reject           SUBMITTED -> REJECTED               an approver of the department declines
    deliver_partly   APPROVED, PARTIALLY_DELIVERED -> PARTIALLY_DELIVERED
    deliver_in_full  APPROVED, PARTIALLY_DELIVERED -> DELIVERED

Creating a requisition with ``submit`` set inserts it as SUBMITTED; an insert is not a
move. A draft's lines and purpose change while it is DRAFT (``EDITABLE``); that is a
content edit, not a status move, so it has no row in ``TRANSITIONS``.

Every write to ``Requisition.status`` made by ``service.py`` goes through
``move_requisition``, which checks ``TRANSITIONS`` first. The API's ``can_*`` flags are
derived from the same table through ``can_move``, so a flag and the write it offers
cannot disagree. The refusal messages stay with the callers.

Named groups: ``OPEN_FOR_DELIVERY`` is the set of requisitions that stores may still
deliver against. Its name and value are unchanged from before the table existed.
"""

from typing import Any, Literal, NamedTuple

from . import access
from .exceptions import StoresStateError
from .models import (
    BudgetRequestStatus,
    BudgetStep,
    PurchaseAction,
    PurchaseOrder,
    PurchaseStatus,
    RequisitionStatus,
)

RequisitionMove = Literal[
    "submit", "cancel", "approve", "reject", "deliver_partly", "deliver_in_full"
]


class Transition(NamedTuple):
    allowed_from: frozenset[RequisitionStatus]
    target: RequisitionStatus


_D = RequisitionStatus.DRAFT
_S = RequisitionStatus.SUBMITTED
_A = RequisitionStatus.APPROVED
_R = RequisitionStatus.REJECTED
_P = RequisitionStatus.PARTIALLY_DELIVERED
_F = RequisitionStatus.DELIVERED
_C = RequisitionStatus.CANCELLED

TRANSITIONS: dict[RequisitionMove, Transition] = {
    "submit": Transition(frozenset({_D}), _S),
    "cancel": Transition(frozenset({_D, _S}), _C),
    "approve": Transition(frozenset({_S}), _A),
    "reject": Transition(frozenset({_S}), _R),
    "deliver_partly": Transition(frozenset({_A, _P}), _P),
    "deliver_in_full": Transition(frozenset({_A, _P}), _F),
}

#: Content (purpose, needed-by and lines) may change only while a draft.
EDITABLE: frozenset[RequisitionStatus] = frozenset({_D})
#: Stores may still deliver against these.
OPEN_FOR_DELIVERY: frozenset[RequisitionStatus] = TRANSITIONS[
    "deliver_partly"
].allowed_from


BudgetMove = Literal[
    "submit",
    "cancel",
    "approve_manager",
    "approve_director",
    "approve_general",
    "reject",
    "return_for_changes",
    "receive",
]


class BudgetTransition(NamedTuple):
    allowed_from: frozenset[BudgetRequestStatus]
    target: BudgetRequestStatus


_BD = BudgetRequestStatus.DRAFT
_BM = BudgetRequestStatus.WAITING_MANAGER
_BR = BudgetRequestStatus.WAITING_DIRECTOR
_BG = BudgetRequestStatus.WAITING_GENERAL
_BA = BudgetRequestStatus.APPROVED
_BV = BudgetRequestStatus.RECEIVED
_BX = BudgetRequestStatus.REJECTED
_BC = BudgetRequestStatus.CANCELLED

#: Budget requests (``BudgetRequest.status``). Three steps in a fixed order, then the
#: accounts office. Cancel ends at the first yes: the table allows it from every
#: waiting state because a step that is not needed may leave the request waiting at
#: the director or the general manager with no yes given yet; the service refuses it
#: once the round holds a yes. A return goes back to DRAFT and the next submit begins
#: at the first needed step again (the round number counts the returns).
BUDGET_TRANSITIONS: dict[BudgetMove, BudgetTransition] = {
    "submit": BudgetTransition(frozenset({_BD}), _BM),
    "cancel": BudgetTransition(frozenset({_BD, _BM, _BR, _BG}), _BC),
    "approve_manager": BudgetTransition(frozenset({_BM}), _BR),
    "approve_director": BudgetTransition(frozenset({_BR}), _BG),
    "approve_general": BudgetTransition(frozenset({_BG}), _BA),
    "reject": BudgetTransition(frozenset({_BM, _BR, _BG}), _BX),
    "return_for_changes": BudgetTransition(frozenset({_BM, _BR, _BG}), _BD),
    "receive": BudgetTransition(frozenset({_BA}), _BV),
}

#: Content may change only while a draft.
BUDGET_EDITABLE: frozenset[BudgetRequestStatus] = frozenset({_BD})
#: The three waiting states, in the order of the steps.
BUDGET_WAITING: tuple[BudgetRequestStatus, ...] = (_BM, _BR, _BG)


class StepRule(NamedTuple):
    """One approval step: who decides it and what happens when the asker holds it."""

    step: BudgetStep
    #: The permission key the deciders hold.
    key: str
    #: ``department``: the right must cover the request's department;
    #: ``organisation``: it must be held for the whole organisation.
    scope: Literal["department", "organisation"]
    #: ``skip``: nobody signs this step this round (recorded as not needed);
    #: ``deputy``: the organisation's named deputy signs it in their place.
    when_asker_holds: Literal["skip", "deputy"]
    waiting: BudgetRequestStatus
    move: BudgetMove


#: The steps in order. The one place that says who signs each step and what happens
#: when the person who asks holds it: nothing of this stands anywhere else, so the
#: organisation can change it later by editing these rows.
BUDGET_STEPS: tuple[StepRule, ...] = (
    StepRule(
        BudgetStep.MANAGER,
        access.BUDGET_APPROVE_MANAGER,
        "department",
        "skip",
        _BM,
        "approve_manager",
    ),
    StepRule(
        BudgetStep.DIRECTOR,
        access.BUDGET_APPROVE_DIRECTOR,
        "department",
        "skip",
        _BR,
        "approve_director",
    ),
    StepRule(
        BudgetStep.GENERAL,
        access.BUDGET_APPROVE_GENERAL,
        "organisation",
        "deputy",
        _BG,
        "approve_general",
    ),
)
STEP_OF_STATE: dict[BudgetRequestStatus, StepRule] = {
    rule.waiting: rule for rule in BUDGET_STEPS
}


def next_state_after(
    step: BudgetStep | None, not_needed: set[BudgetStep]
) -> BudgetRequestStatus:
    """The state after ``step`` (``None``: at submit): the waiting state of the first
    later step that is needed, or APPROVED when none is left."""
    order = [rule.step for rule in BUDGET_STEPS]
    start = 0 if step is None else order.index(step) + 1
    for rule in BUDGET_STEPS[start:]:
        if rule.step not in not_needed:
            return rule.waiting
    return _BA


def budget_targets(move: BudgetMove) -> frozenset[BudgetRequestStatus]:
    """Where ``move`` may end: its default target, and further along only when every
    step in between is one the table lets pass (``skip``). Worked out from
    ``BUDGET_STEPS`` alone, so there is no second table to keep in step with it. A step
    that must be signed (``deputy``) stops the walk: nothing passes the last step."""
    default = BUDGET_TRANSITIONS[move].target
    if move == "submit":
        later = BUDGET_STEPS
    else:
        own = [rule for rule in BUDGET_STEPS if rule.move == move]
        if not own:
            return frozenset({default})
        later = BUDGET_STEPS[BUDGET_STEPS.index(own[0]) + 1 :]
    targets = {default}
    for index, rule in enumerate(later):
        if rule.when_asker_holds != "skip":
            break
        targets.add(later[index + 1].waiting if index + 1 < len(later) else _BA)
    return frozenset(targets)


def can_move_budget(state: BudgetRequestStatus, move: BudgetMove) -> bool:
    return state in BUDGET_TRANSITIONS[move].allowed_from


def move_budget_request(
    request: Any,
    move: BudgetMove,
    *,
    target: BudgetRequestStatus | None = None,
    refusal: str | None = None,
) -> None:
    """Set ``request.status`` to the move's target; 409 when the table forbids it.

    ``target`` is for a move that passes over steps that are not needed; it must be
    one of ``budget_targets(move)``, which follows from ``BUDGET_STEPS``."""
    state = BudgetRequestStatus(request.status)
    if not can_move_budget(state, move):
        raise StoresStateError(
            refusal or f"A budget request cannot {move} from status {state.value}"
        )
    chosen = BUDGET_TRANSITIONS[move].target
    if target is not None and target != chosen:
        if target not in budget_targets(move):
            raise StoresStateError(f"A budget request cannot {move} to {target.value}")
        chosen = target
    request.status = chosen
    # Who can take the next step is another question: ``budget_signers`` answers it.
    request.nobody_since = None


def can_move(state: RequisitionStatus, move: RequisitionMove) -> bool:
    return state in TRANSITIONS[move].allowed_from


def move_requisition(
    requisition: Any, move: RequisitionMove, *, refusal: str | None = None
) -> None:
    """Set ``requisition.status`` to the move's target. Raises a 409 when the table does
    not allow the move from the current status."""
    state = RequisitionStatus(requisition.status)
    if not can_move(state, move):
        raise StoresStateError(
            refusal or f"A requisition cannot {move} from status {state.value}"
        )
    requisition.status = TRANSITIONS[move].target


PURCHASE_MOVES = {
    PurchaseAction.SUBMIT: ({PurchaseStatus.DRAFT}, PurchaseStatus.WAITING),
    PurchaseAction.APPROVE: ({PurchaseStatus.WAITING}, PurchaseStatus.APPROVED),
    PurchaseAction.RETURN: ({PurchaseStatus.WAITING}, PurchaseStatus.DRAFT),
    PurchaseAction.REJECT: ({PurchaseStatus.WAITING}, PurchaseStatus.REJECTED),
    PurchaseAction.WITHDRAW: (
        {PurchaseStatus.DRAFT, PurchaseStatus.WAITING},
        PurchaseStatus.WITHDRAWN,
    ),
}


def move_purchase(
    order: PurchaseOrder, action: PurchaseAction, *, next_step: int | None = None
) -> None:
    allowed, target = PURCHASE_MOVES[action]
    if order.status not in allowed:
        raise StoresStateError("The purchase order has moved on")
    order.status = PurchaseStatus.WAITING if next_step is not None else target
    order.step = next_step
    if next_step is None:
        order.candidates = []
    order.version += 1
