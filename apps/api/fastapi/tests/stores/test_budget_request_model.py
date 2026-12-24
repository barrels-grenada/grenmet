"""Budget request tables: the database refuses what the service must never write."""

from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.stores.models import (
    BudgetBasis,
    BudgetDecisionKind,
    BudgetRequest,
    BudgetRequestDecision,
    BudgetRequestStatus,
    BudgetStep,
)
from src.utils.datetime import utc_now
from tests.factories import make_department, make_employee, make_user


async def _request(db: AsyncSession, **changes: Any) -> BudgetRequest:
    department = await make_department(db, "dept_budget_model")
    user = await make_user(db)
    await make_employee(db, user=user, department_id=department.id)
    values: dict[str, Any] = {
        "organisation_id": department.organisation_id,
        "department_id": department.id,
        "requester_user_id": user.id,
        "budget_year": 2027,
        "item": "Folding tables",
        "basis": BudgetBasis.BUDGETED,
        "currency": "XCD",
        "budgeted_amount_minor": 500_00,
        "requested_amount_minor": 450_00,
    }
    values.update(changes)
    request = BudgetRequest(**values)
    db.add(request)
    await db.flush()
    return request


async def test_a_valid_request_starts_as_a_draft_in_round_one(
    db_async: AsyncSession,
) -> None:
    request = await _request(db_async)
    await db_async.refresh(request)
    assert request.status is BudgetRequestStatus.DRAFT
    assert request.round == 1
    assert request.number > 0


@pytest.mark.parametrize(
    "changes",
    [
        {"requested_amount_minor": -1},
        {"requested_amount_minor": 0},
        {"budgeted_amount_minor": -1},
        {"currency": "xcd"},
        {"currency": "XC"},
        {"currency": "JPY"},
        {"budget_year": 1999},
        {"round": 0},
        {"basis": BudgetBasis.SUBSTITUTE},
        {"basis": BudgetBasis.SUBSTITUTE, "replaces_item": "Chairs"},
        {"basis": BudgetBasis.SUBSTITUTE, "substitute_reason": "Cheaper"},
        {"received_at": utc_now()},
    ],
)
async def test_the_database_refuses_a_bad_request(
    db_async: AsyncSession, changes: dict[str, Any]
) -> None:
    with pytest.raises(IntegrityError):
        await _request(db_async, **changes)
    await db_async.rollback()


async def test_the_database_refuses_an_unknown_status(db_async: AsyncSession) -> None:
    request = await _request(db_async)
    with pytest.raises(IntegrityError):
        await db_async.execute(
            text("UPDATE stores.budget_request SET status = 'bogus' WHERE id = :id"),
            {"id": request.id},
        )
    await db_async.rollback()


async def test_a_request_above_its_budget_is_allowed(db_async: AsyncSession) -> None:
    request = await _request(
        db_async, budgeted_amount_minor=100_00, requested_amount_minor=900_00
    )
    assert request.requested_amount_minor > request.budgeted_amount_minor


async def test_a_substitute_with_what_it_replaces_and_why_is_allowed(
    db_async: AsyncSession,
) -> None:
    request = await _request(
        db_async,
        basis=BudgetBasis.SUBSTITUTE,
        replaces_item="Chairs",
        substitute_reason="The tables are needed first",
    )
    assert request.basis is BudgetBasis.SUBSTITUTE


def _decision(request: BudgetRequest, user_id: Any, **changes: Any) -> Any:
    values: dict[str, Any] = {
        "request_id": request.id,
        "round": 1,
        "step": BudgetStep.MANAGER,
        "decision": BudgetDecisionKind.APPROVED,
        "decided_by_user_id": user_id,
        "requested_amount_minor": 450_00,
        "currency": "XCD",
    }
    values.update(changes)
    return BudgetRequestDecision(**values)


@pytest.mark.parametrize(
    "changes",
    [
        {"decision": BudgetDecisionKind.REJECTED},
        {"decision": BudgetDecisionKind.RETURNED},
    ],
)
async def test_a_rejection_or_return_needs_a_note(
    db_async: AsyncSession, changes: dict[str, Any]
) -> None:
    request = await _request(db_async)
    db_async.add(_decision(request, request.requester_user_id, **changes))
    with pytest.raises(IntegrityError):
        await db_async.flush()
    await db_async.rollback()


async def test_a_step_that_is_not_needed_has_no_person(db_async: AsyncSession) -> None:
    request = await _request(db_async)
    db_async.add(
        _decision(
            request,
            None,
            decision=BudgetDecisionKind.NOT_NEEDED,
        )
    )
    await db_async.flush()


@pytest.mark.parametrize("decision", list(BudgetDecisionKind))
async def test_only_a_step_that_is_not_needed_may_have_no_person(
    db_async: AsyncSession, decision: BudgetDecisionKind
) -> None:
    if decision is BudgetDecisionKind.NOT_NEEDED:
        pytest.skip("covered above")
    request = await _request(db_async)
    db_async.add(_decision(request, None, decision=decision, note="x"))
    with pytest.raises(IntegrityError):
        await db_async.flush()
    await db_async.rollback()


async def test_a_step_that_is_not_needed_cannot_name_a_person(
    db_async: AsyncSession,
) -> None:
    request = await _request(db_async)
    db_async.add(
        _decision(
            request,
            request.requester_user_id,
            decision=BudgetDecisionKind.NOT_NEEDED,
        )
    )
    with pytest.raises(IntegrityError):
        await db_async.flush()
    await db_async.rollback()


async def test_one_decision_per_step_and_one_per_person_in_a_round(
    db_async: AsyncSession,
) -> None:
    request = await _request(db_async)
    first = await make_user(db_async)
    second = await make_user(db_async)
    db_async.add(_decision(request, first.id))
    await db_async.flush()

    # The same step again, by another person.
    db_async.add(_decision(request, second.id))
    with pytest.raises(IntegrityError):
        await db_async.flush()
    await db_async.rollback()


async def test_the_same_person_cannot_decide_twice_in_a_round(
    db_async: AsyncSession,
) -> None:
    request = await _request(db_async)
    person = await make_user(db_async)
    db_async.add(_decision(request, person.id))
    await db_async.flush()

    db_async.add(_decision(request, person.id, step=BudgetStep.DIRECTOR))
    with pytest.raises(IntegrityError):
        await db_async.flush()
    await db_async.rollback()


async def test_the_same_person_may_decide_again_in_a_later_round(
    db_async: AsyncSession,
) -> None:
    request = await _request(db_async)
    person = await make_user(db_async)
    db_async.add(_decision(request, person.id))
    db_async.add(_decision(request, person.id, round=2))
    await db_async.flush()
