"""Table-driven checks for the budget request lifecycle (src/stores/transitions.py).

The expected rows are written out here, so a change to the lifecycle is an explicit
edit of this file. No database is needed.
"""

from types import SimpleNamespace
from typing import Any

import pytest

from src.stores import transitions as bt
from src.stores.exceptions import StoresStateError
from src.stores.models import BudgetRequestStatus as S
from src.stores.models import BudgetStep
from src.stores.transitions import BudgetMove

EXPECTED_MOVES: dict[BudgetMove, tuple[frozenset[S], S]] = {
    "submit": (frozenset({S.DRAFT}), S.WAITING_MANAGER),
    "cancel": (
        frozenset({S.DRAFT, S.WAITING_MANAGER, S.WAITING_DIRECTOR, S.WAITING_GENERAL}),
        S.CANCELLED,
    ),
    "approve_manager": (frozenset({S.WAITING_MANAGER}), S.WAITING_DIRECTOR),
    "approve_director": (frozenset({S.WAITING_DIRECTOR}), S.WAITING_GENERAL),
    "approve_general": (frozenset({S.WAITING_GENERAL}), S.APPROVED),
    "reject": (
        frozenset({S.WAITING_MANAGER, S.WAITING_DIRECTOR, S.WAITING_GENERAL}),
        S.REJECTED,
    ),
    "return_for_changes": (
        frozenset({S.WAITING_MANAGER, S.WAITING_DIRECTOR, S.WAITING_GENERAL}),
        S.DRAFT,
    ),
    "receive": (frozenset({S.APPROVED}), S.RECEIVED),
}


def test_declared_moves_are_exactly_the_expected_rows() -> None:
    assert set(bt.BUDGET_TRANSITIONS) == set(EXPECTED_MOVES)
    for move, (allowed_from, target) in EXPECTED_MOVES.items():
        assert bt.BUDGET_TRANSITIONS[move].allowed_from == allowed_from, move
        assert bt.BUDGET_TRANSITIONS[move].target == target, move


def test_named_groups_match_the_table() -> None:
    assert frozenset({S.DRAFT}) == bt.BUDGET_EDITABLE
    assert (
        S.WAITING_MANAGER,
        S.WAITING_DIRECTOR,
        S.WAITING_GENERAL,
    ) == bt.BUDGET_WAITING


@pytest.mark.parametrize("move", sorted(EXPECTED_MOVES))
@pytest.mark.parametrize("state", list(S))
def test_move_from_every_state(move: BudgetMove, state: S) -> None:
    allowed_from, target = EXPECTED_MOVES[move]
    request: Any = SimpleNamespace(status=state)

    assert bt.can_move_budget(state, move) is (state in allowed_from)
    if state in allowed_from:
        bt.move_budget_request(request, move)
        assert request.status is target
    else:
        with pytest.raises(StoresStateError) as raised:
            bt.move_budget_request(request, move)
        assert raised.value.status_code == 409
        assert request.status is state


def test_a_finished_request_has_no_way_out() -> None:
    for state in (S.RECEIVED, S.REJECTED, S.CANCELLED):
        assert not any(bt.can_move_budget(state, move) for move in EXPECTED_MOVES)


def test_the_step_table_says_who_signs_and_what_a_holder_who_asks_means() -> None:
    rows = [
        (r.step.value, r.key, r.scope, r.when_asker_holds, r.waiting)
        for r in bt.BUDGET_STEPS
    ]
    assert rows == [
        (
            "manager",
            "stores.budget_request.approve_manager",
            "department",
            "skip",
            S.WAITING_MANAGER,
        ),
        (
            "director",
            "stores.budget_request.approve_director",
            "department",
            "skip",
            S.WAITING_DIRECTOR,
        ),
        (
            "general",
            "stores.budget_request.approve_general",
            "organisation",
            "deputy",
            S.WAITING_GENERAL,
        ),
    ]
    # Each step's move is in the transition table, from its own waiting state.
    for rule in bt.BUDGET_STEPS:
        assert bt.BUDGET_TRANSITIONS[rule.move].allowed_from == {rule.waiting}


def test_the_last_step_is_never_left_out() -> None:
    last = bt.BUDGET_STEPS[-1]
    assert last.when_asker_holds == "deputy"
    every_step = {rule.step for rule in bt.BUDGET_STEPS}
    assert bt.next_state_after(None, every_step - {last.step}) is S.WAITING_GENERAL


@pytest.mark.parametrize(
    ("after", "not_needed", "expected"),
    [
        (None, set(), S.WAITING_MANAGER),
        (None, {BudgetStep.MANAGER}, S.WAITING_DIRECTOR),
        (None, {BudgetStep.DIRECTOR}, S.WAITING_MANAGER),
        (None, {BudgetStep.MANAGER, BudgetStep.DIRECTOR}, S.WAITING_GENERAL),
        (BudgetStep.MANAGER, set(), S.WAITING_DIRECTOR),
        (BudgetStep.MANAGER, {BudgetStep.DIRECTOR}, S.WAITING_GENERAL),
        (BudgetStep.DIRECTOR, set(), S.WAITING_GENERAL),
        (BudgetStep.GENERAL, set(), S.APPROVED),
    ],
)
def test_the_next_state_passes_over_steps_that_are_not_needed(
    after: BudgetStep | None, not_needed: set[BudgetStep], expected: S
) -> None:
    assert bt.next_state_after(after, not_needed) is expected


def test_a_move_may_pass_over_a_step_only_where_the_table_lists_it() -> None:
    request: Any = SimpleNamespace(status=S.WAITING_MANAGER)
    bt.move_budget_request(request, "approve_manager", target=S.WAITING_GENERAL)
    assert request.status is S.WAITING_GENERAL

    request = SimpleNamespace(status=S.WAITING_DIRECTOR)
    with pytest.raises(StoresStateError):
        bt.move_budget_request(request, "approve_director", target=S.WAITING_MANAGER)
    assert request.status is S.WAITING_DIRECTOR
    with pytest.raises(StoresStateError):
        bt.move_budget_request(request, "approve_director", target=S.RECEIVED)


def test_what_a_move_may_pass_over_follows_from_the_step_table_alone() -> None:
    """The allowed targets are worked out from ``BUDGET_STEPS``: a step may be passed
    over only when the table says ``skip``, and never the last one."""
    assert bt.budget_targets("submit") == {
        S.WAITING_MANAGER,
        S.WAITING_DIRECTOR,
        S.WAITING_GENERAL,
    }
    assert bt.budget_targets("approve_manager") == {
        S.WAITING_DIRECTOR,
        S.WAITING_GENERAL,
    }
    assert bt.budget_targets("approve_director") == {S.WAITING_GENERAL}
    assert bt.budget_targets("approve_general") == {S.APPROVED}
    plain: tuple[BudgetMove, ...] = (
        "cancel",
        "reject",
        "return_for_changes",
        "receive",
    )
    for move in plain:
        assert bt.budget_targets(move) == {bt.BUDGET_TRANSITIONS[move].target}


@pytest.mark.parametrize(
    ("state", "move"),
    [
        (S.WAITING_MANAGER, "approve_manager"),
        (S.WAITING_DIRECTOR, "approve_director"),
    ],
)
def test_no_step_before_the_last_one_may_end_in_approved(
    state: S, move: BudgetMove
) -> None:
    request: Any = SimpleNamespace(status=state)
    with pytest.raises(StoresStateError):
        bt.move_budget_request(request, move, target=S.APPROVED)
    assert request.status is state


def test_a_step_that_must_be_signed_is_never_passed_over(monkeypatch: Any) -> None:
    """Change the table so the director must always sign: the manager may no longer
    jump to the last step, with no second table to edit."""
    rows = tuple(
        rule._replace(when_asker_holds="deputy")
        if rule.step is BudgetStep.DIRECTOR
        else rule
        for rule in bt.BUDGET_STEPS
    )
    monkeypatch.setattr(bt, "BUDGET_STEPS", rows)
    assert bt.budget_targets("approve_manager") == {S.WAITING_DIRECTOR}


def test_the_steps_run_in_one_order_with_no_skipping() -> None:
    order: tuple[BudgetMove, ...] = (
        "approve_manager",
        "approve_director",
        "approve_general",
    )
    state = S.WAITING_MANAGER
    request: Any = SimpleNamespace(status=state)
    for move in order:
        for other in order:
            assert bt.can_move_budget(request.status, other) is (other == move)
        bt.move_budget_request(request, move)
    assert request.status is S.APPROVED
