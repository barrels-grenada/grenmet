"""Who reads a shift exchange: its author while it is being written, and the colleague
named on it once it is sent. Each signed copy belongs to the people named on that copy."""

import asyncio
import uuid
from typing import Any

import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.auth.models import RoleAssignmentScope, User
from src.database import async_session_factory
from src.exceptions import AppException, AuthorizationError
from src.hr.exceptions import HRPermissionDeniedError, HRValidationError
from src.hr.exchange import service
from src.hr.exchange.models import ShiftSwapRequest
from src.hr.exchange.schemas import ShiftSwapRequestCreate, ShiftSwapSubmit
from src.hr.exchange.swap_rules import check_swap_rules
from src.hr.models import EmploymentRecord, RequestStatus
from src.hr.roster.models import RosterAssignment
from src.hr.signatures import service as signatures
from src.hr.signatures.models import SignedDocument
from src.hr.workflow.models import WorkflowAction
from tests.factories import (
    assign_role,
    make_department,
    make_ready_staff,
    make_role_with_permission,
    make_user,
)
from tests.hr.test_exchange_service import _payload
from tests.hr.test_exchange_workflow import action, setup_exchange
from tests.hr.test_signatures import signature_data
from tests.utils.lock_waits import wait_until_blocked


async def _listed(db: AsyncSession, user: User) -> list[uuid.UUID]:
    rows, total = await service.list_my_shift_swap_requests(
        session=db, current_user=user
    )
    assert total == len(rows)
    return [row.id for row in rows]


async def _may_read_history(
    db: AsyncSession, user: User, request_id: uuid.UUID
) -> bool:
    try:
        history = await audit_service.list_history(
            session=db,
            actor=user,
            entity_type="shift_swap",
            entity_id=str(request_id),
        )
    except AuthorizationError:
        return False
    assert history.data
    return True


async def _draft(
    db: AsyncSession, requester: User, payload: ShiftSwapRequestCreate
) -> ShiftSwapRequest:
    return await service.create_shift_swap_request(
        session=db,
        current_user=requester,
        payload=payload.model_copy(update={"as_draft": True}),
    )


async def _submit(
    db: AsyncSession, requester: User, request_id: uuid.UUID, **sent: Any
) -> ShiftSwapRequest:
    return await service.submit_shift_swap_request(
        session=db,
        current_user=requester,
        shift_swap_id=request_id,
        payload=ShiftSwapSubmit(**sent),
    )


async def _other_colleague(
    db: AsyncSession, department_id: str, like: list[RosterAssignment]
) -> User:
    """A second colleague with the same shifts as the first."""
    user = await make_user(db)
    await make_ready_staff(db, user, department_id)
    for key in ["workflow.instance.action", "workflow.instance.view"]:
        role, _ = await make_role_with_permission(db, key)
        await assign_role(db, user=user, role=role)
    db.add_all(
        [
            RosterAssignment(
                roster_period_id=row.roster_period_id,
                user_id=user.id,
                assignment_date=row.assignment_date,
                shift_code=row.shift_code,
            )
            for row in like
        ]
    )
    await db.commit()
    return user


async def test_a_draft_reaches_the_colleague_only_when_it_is_sent(
    db_async: AsyncSession,
) -> None:
    requester, colleague, _, dept, _ = await setup_exchange(db_async)
    request = await _draft(db_async, requester, _payload(colleague.id, dept.id))
    request_id = request.id

    assert await _listed(db_async, requester) == [request_id]
    assert await _may_read_history(db_async, requester, request_id)
    assert await _listed(db_async, colleague) == []
    assert not await _may_read_history(db_async, colleague, request_id)

    await _submit(db_async, requester, request_id)

    assert await _listed(db_async, colleague) == [request_id]
    assert await _may_read_history(db_async, colleague, request_id)


async def test_a_returned_form_is_the_authors_until_it_is_sent_again(
    db_async: AsyncSession,
) -> None:
    requester, colleague, _, dept, _ = await setup_exchange(db_async)
    payload = _payload(colleague.id, dept.id)
    request = await service.create_shift_swap_request(
        session=db_async, current_user=requester, payload=payload
    )
    request_id = request.id
    await action(db_async, colleague, request, WorkflowAction.RETURN)
    await db_async.refresh(request)
    assert request.status == RequestStatus.RETURNED
    await service.update_shift_swap_request(
        session=db_async,
        current_user=requester,
        shift_swap_id=request_id,
        payload=payload.model_copy(update={"reason": "Being rewritten"}),
    )

    assert await _listed(db_async, requester) == [request_id]
    assert await _listed(db_async, colleague) == []
    assert not await _may_read_history(db_async, colleague, request_id)

    await _submit(db_async, requester, request_id)

    assert await _listed(db_async, colleague) == [request_id]


async def _department_reader(db: AsyncSession, department_id: str) -> User:
    """Decides the department's exchanges and reads its roster."""
    user = await make_user(db)
    await make_ready_staff(db, user, department_id)
    role, _ = await make_role_with_permission(
        db, "shift_swap.request.action", "roster.view"
    )
    await assign_role(
        db,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department_id,
    )
    return user


async def _may_check_rules(
    db: AsyncSession, user: User, request: ShiftSwapRequest
) -> bool:
    try:
        await check_swap_rules(session=db, current_user=user, swap=request)
    except HRPermissionDeniedError:
        return False
    return True


async def test_a_form_being_written_is_its_authors_whoever_decides_exchanges(
    db_async: AsyncSession,
) -> None:
    requester, colleague, _, dept, _ = await setup_exchange(db_async)
    decides = await _department_reader(db_async, dept.id)
    request = await _draft(db_async, requester, _payload(colleague.id, dept.id))

    async def readers() -> dict[str, list[bool]]:
        await db_async.refresh(request)
        people = (requester, colleague, decides)
        return {
            "history": [
                await _may_read_history(db_async, person, request.id)
                for person in people
            ],
            "rule check": [
                await _may_check_rules(db_async, person, request) for person in people
            ],
        }

    only_the_author = {
        "history": [True, False, False],
        "rule check": [True, False, False],
    }
    everyone = {"history": [True, True, True], "rule check": [True, True, True]}
    assert await readers() == only_the_author

    await _submit(db_async, requester, request.id)
    assert await readers() == everyone

    await db_async.refresh(request)
    await action(db_async, colleague, request, WorkflowAction.RETURN)
    assert await readers() == only_the_author


async def test_an_exchange_stays_with_the_department_it_was_filed_in(
    db_async: AsyncSession,
) -> None:
    requester, colleague, _, dept, _ = await setup_exchange(db_async)
    decides_here = await _department_reader(db_async, dept.id)
    elsewhere = await make_department(db_async)
    decides_there = await _department_reader(db_async, elsewhere.id)
    request = await _draft(db_async, requester, _payload(colleague.id, dept.id))
    await _submit(db_async, requester, request.id)
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == requester.id)
        .values(department_id=elsewhere.id, grade_id=None)
    )
    await db_async.commit()

    assert [
        await _may_read_history(db_async, person, request.id)
        for person in (requester, decides_here, decides_there)
    ] == [True, True, False]


async def _change(
    db: AsyncSession,
    change: str,
    requester: User,
    request_id: uuid.UUID,
    payload: ShiftSwapRequestCreate,
) -> None:
    if change == "edit":
        await service.update_shift_swap_request(
            session=db,
            current_user=requester,
            shift_swap_id=request_id,
            payload=payload.model_copy(update={"reason": "Too late"}),
        )
    elif change == "send":
        await _submit(db, requester, request_id)
    else:
        await service.delete_shift_swap_request(
            session=db, current_user=requester, shift_swap_id=request_id
        )


@pytest.mark.parametrize("change", ["edit", "send", "delete"])
async def test_a_form_sent_in_one_tab_is_closed_in_the_other(
    db_async: AsyncSession, change: str
) -> None:
    requester, colleague, _, dept, _ = await setup_exchange(db_async)
    payload = _payload(colleague.id, dept.id)
    request = await _draft(db_async, requester, payload)
    request_id = request.id
    async with async_session_factory() as other_tab:
        seen_as_draft = await other_tab.get(ShiftSwapRequest, request_id)
        assert seen_as_draft is not None
        await _submit(db_async, requester, request_id)

        with pytest.raises(HRValidationError):
            await _change(other_tab, change, requester, request_id, payload)

    await db_async.refresh(request)
    assert request.status == RequestStatus.SUBMITTED
    assert request.reason == payload.reason


async def test_an_edit_waits_for_a_send_in_progress_and_is_refused(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    requester, colleague, _, dept, _ = await setup_exchange(db_async)
    payload = _payload(colleague.id, dept.id)
    request = await _draft(db_async, requester, payload)
    request_id = request.id
    save = db_async.commit
    edits: list[asyncio.Task[None]] = []

    async def edit_in_another_tab() -> None:
        async with async_session_factory() as other_tab:
            await _change(other_tab, "edit", requester, request_id, payload)

    async def save_while_an_edit_waits() -> None:
        edits.append(asyncio.create_task(edit_in_another_tab()))
        await wait_until_blocked()
        await save()

    monkeypatch.setattr(db_async, "commit", save_while_an_edit_waits)
    await _submit(db_async, requester, request_id)

    with pytest.raises(HRValidationError):
        await edits[0]
    await db_async.refresh(request)
    assert request.status == RequestStatus.SUBMITTED
    assert request.reason == payload.reason


@pytest.mark.parametrize("final", [WorkflowAction.REJECT, WorkflowAction.CANCEL])
async def test_a_decided_form_stays_with_the_colleague_it_was_sent_to(
    db_async: AsyncSession, final: WorkflowAction
) -> None:
    requester, colleague, _, dept, _ = await setup_exchange(db_async)
    request = await service.create_shift_swap_request(
        session=db_async,
        current_user=requester,
        payload=_payload(colleague.id, dept.id),
    )
    await action(db_async, colleague, request, final)

    assert await _listed(db_async, colleague) == [request.id]


async def test_each_signed_copy_is_read_by_the_people_named_on_it(
    db_async: AsyncSession,
) -> None:
    requester, first, _, dept, rows = await setup_exchange(db_async)
    second = await _other_colleague(db_async, dept.id, [rows[1], rows[3]])
    saved = await signatures.save_signature(db_async, requester, signature_data())
    version = saved.version
    payload = _payload(first.id, dept.id)
    request = await _draft(db_async, requester, payload)
    request_id = request.id
    await _submit(db_async, requester, request_id, signature_version=version)
    await action(db_async, first, request, WorkflowAction.RETURN)
    await service.update_shift_swap_request(
        session=db_async,
        current_user=requester,
        shift_swap_id=request_id,
        payload=payload.model_copy(update={"counterpart_user_id": second.id}),
    )

    async def answers() -> list[list[int]]:
        documents = await db_async.scalars(
            select(SignedDocument)
            .where(SignedDocument.entity_id == request_id)
            .order_by(SignedDocument.revision)
        )
        table = []
        for document in documents.all():
            row = []
            for person in (requester, first, second):
                try:
                    await signatures.get_document(db_async, person, document.id)
                    row.append(200)
                except AppException as refused:
                    row.append(refused.status_code)
            table.append(row)
        return table

    assert await answers() == [[200, 200, 403]]

    await _submit(db_async, requester, request_id, signature_version=version)

    assert await answers() == [[200, 200, 403], [200, 403, 200]]
    assert await _listed(db_async, first) == []
    assert not await _may_read_history(db_async, first, request_id)
    assert await _listed(db_async, second) == [request_id]
