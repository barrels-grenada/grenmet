"""Other people's notices lose the words that name somebody who deleted the account
(``src/notifications/named_people.py``)."""

import re
import uuid
from datetime import date, timedelta

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import service
from src.auth.models import User
from src.hr import notifications as hr
from src.hr.documents.models import EmployeeDocument
from src.hr.parking.models import ParkingPermit
from src.hr.training.models import TrainingRecord
from src.hr.workflow.models import WorkflowInstance, WorkflowTemplate
from src.notifications import events, notices
from src.notifications.models import Notification, NotificationSetting
from src.notifications.named_people import (
    ABOUT_DELETED,
    FORMER_SENDER,
    SENT_BY_DELETED,
)
from src.stores import notifications as stores
from src.stores.models import BudgetRequest, Requisition
from src.utils.datetime import utc_now
from tests.factories import make_department, make_employee, make_user
from tests.notifications.test_notices import URL, _headers, _inbox, _sender

#: The words of a notice that are a person's name.
A_PERSON = {"employee_name", "requester_name", "sender"}
#: Looked at: things, places, times, organisations and what staff wrote about their work.
NOT_A_PERSON = {
    "action",
    "area",
    "can_retry",
    "category",
    "count",
    "course_name",
    "day",
    "days_left",
    "days_waiting",
    "decal_number",
    "department",
    "detail",
    "document_title",
    "documents",
    "due",
    "due_date",
    "end",
    "end_date",
    "expires",
    "expiry_date",
    "heading",
    "headline",
    "hour",
    "identifier",
    "kind",
    "log",
    "message",
    "more",
    "number",
    "organiser",
    "period",
    "place",
    "problem",
    "product",
    "reason",
    "reference",
    "request_type",
    "source",
    "start_date",
    "starts",
    "station",
    "step_label",
    "subject",
    "summary",
    "title",
    "unit",
    "reach",
    "waiting_count",
    "advice",
    "role",
    "state",
    "what",
}
#: Each is cleared by the module that sends it, when the person deletes the account.
CLEARED = {
    *hr.NAME_THE_REQUESTER,
    "document.expiring",
    "training.expiring",
    "parking.insurance_expiring",
    *stores.NAME_THE_REQUESTER,
    *stores.BUDGET_NAME_THE_REQUESTER,
    notices.NOTICE,
}


def test_every_notice_that_can_name_a_person_is_cleared() -> None:
    """An organisation can write its own text with any of an event's variables, so these
    count, not only the words of our own text."""
    naming = set()
    # Other cases register events of their own, all of them "test.<name>".
    for event in events.all_events():
        if event.key.startswith("test."):
            continue
        words = set(event.variables) | set(
            re.findall(r"[{%]\s*(?:if\s+)?(\w+)", event.title + event.body)
        )
        unknown = words - A_PERSON - NOT_A_PERSON - {"endif", "else", "were"}
        assert not unknown, (
            f"{event.key}: {sorted(unknown)}: a person's name? Then clear the notice when "
            "that person deletes the account (src/notifications/named_people.py)."
        )
        if words & A_PERSON:
            naming.add(event.key)
    assert naming == CLEARED - {stores.BUDGET_NEEDS_DEPUTY}


async def _about(
    db: AsyncSession, user: User, department_id: str
) -> dict[str, tuple[str, str]]:
    """What a notice of each event points to, for records of this person."""
    template = WorkflowTemplate(
        department_id=department_id, workflow_type="LEAVE_REQUEST", name="Any"
    )
    db.add(template)
    await db.flush()
    leave, exchange = (
        WorkflowInstance(
            workflow_template_id=template.id,
            department_id=department_id,
            workflow_type="LEAVE_REQUEST",
            entity_type=entity_type,
            entity_id=uuid.uuid4(),
            requested_by_user_id=user.id,
        )
        for entity_type in ("leave_request", "shift_swap")
    )
    document = EmployeeDocument(
        organisation_id="gaa",
        user_id=user.id,
        title="Licence",
        object_key=uuid.uuid4().hex,
        original_filename="licence.pdf",
        content_type="application/pdf",
        size_bytes=1,
    )
    training = TrainingRecord(
        organisation_id="gaa",
        department_id=department_id,
        user_id=user.id,
        created_by=user.id,
        course_name="First aid",
        provider="Red Cross",
        completed_on=date(2026, 1, 1),
        result="completed",
    )
    permit = ParkingPermit(
        user_id=user.id,
        department_id=department_id,
        submitted_by_user_id=user.id,
        vehicle_registration_no="P1",
    )
    requisition = Requisition(
        organisation_id="gaa",
        department_id=department_id,
        requester_user_id=user.id,
    )
    budget_request = BudgetRequest(
        organisation_id="gaa",
        department_id=department_id,
        requester_user_id=user.id,
        budget_year=2027,
        item="Tables",
        details="For the training room",
        budget_line="Furniture",
        basis="budgeted",
        currency="XCD",
        budgeted_amount_minor=500_00,
        requested_amount_minor=450_00,
    )
    sent = str(uuid.uuid4())
    db.add_all(
        [leave, exchange, document, training, permit, requisition, budget_request]
    )
    db.add(
        AuditEntry(
            entity_type=notices.AUDIT_ENTITY,
            entity_id=sent,
            record_type=notices.AUDIT_ENTITY,
            record_id=sent,
            action="create",
            actor_user_id=user.id,
        )
    )
    await db.flush()
    requests = (
        dict.fromkeys(hr.NAME_THE_REQUESTER, ("leave_request", str(leave.entity_id)))
        | dict.fromkeys(stores.NAME_THE_REQUESTER, (stores.ENTITY, str(requisition.id)))
        | dict.fromkeys(
            stores.BUDGET_NAME_THE_REQUESTER,
            (stores.BUDGET_ENTITY, str(budget_request.id)),
        )
    )
    return requests | {
        "exchange.requested": ("shift_swap", str(exchange.entity_id)),
        "document.expiring": ("employee_document", str(document.id)),
        "training.expiring": ("training_record", str(training.id)),
        "parking.insurance_expiring": ("parking_permit", str(permit.id)),
        notices.NOTICE: (notices.AUDIT_ENTITY, sent),
    }


@pytest.mark.parametrize("name", ["Maria Joseph", "maria.joseph@example.com"])
async def test_the_notices_of_one_person_change_and_those_of_a_namesake_stay(
    db_async: AsyncSession, name: str
) -> None:
    """Two people are written the same way, with a name or with the address that stands in
    for a missing one. Only the record that a notice points to tells them apart. The titles
    are an organisation's own and print the name, also where ours do not."""
    leaver = await make_user(db_async)
    namesake = await make_user(db_async)
    colleague = await make_user(db_async)
    department = await make_department(db_async)
    colleague_id, leaver_id = colleague.id, leaver.id
    rows: dict[tuple[str, bool], tuple[uuid.UUID, str, str]] = {}
    for person in (leaver, namesake):
        about = await _about(db_async, person, department.id)
        assert set(about) == CLEARED
        for key, (entity_type, entity_id) in about.items():
            event = events.get(key)
            if key == stores.BUDGET_NEEDS_DEPUTY:
                # Account deletion also clears stored notices about a missing deputy.
                who = "requester_name"
            else:
                (who,) = A_PERSON & set(event.variables)
            context = dict.fromkeys(event.variables, "something") | {who: name}
            notice = Notification(
                recipient_user_id=colleague_id,
                event_key=key,
                entity_type=entity_type,
                entity_id=entity_id,
                title=events.render(f"{{{{ {who} }}}}: {event.title}", context),
                body=events.render(event.body, context),
                link_path="/hr/approvals",
            )
            db_async.add(notice)
            await db_async.flush()
            assert name in notice.title, key
            rows[key, person.id == leaver_id] = (notice.id, notice.title, notice.body)
    await db_async.commit()

    await service.delete_user(session=db_async, user=leaver)
    db_async.expire_all()

    for (key, about_leaver), (notice_id, title, body) in rows.items():
        notice = await db_async.scalar(
            select(Notification).where(Notification.id == notice_id)
        )
        assert notice is not None, key
        assert notice.link_path == "/hr/approvals"
        if not about_leaver:
            assert (notice.title, notice.body) == (title, body), key
        elif key == notices.NOTICE:
            # This send has no title and no message in its audit entry.
            assert notice.title == events.get(key).label
            assert notice.body == SENT_BY_DELETED
        else:
            assert notice.title == events.get(key).label
            assert notice.body == ABOUT_DELETED


@pytest.mark.parametrize(
    ("title", "body"),
    [
        (None, None),
        ("{{ sender }}: {{ title }}", "{{ message }}"),
        ("{{ title }}", "{{ message }} ({{ sender }})"),
    ],
)
async def test_a_notice_that_somebody_wrote_stays_without_the_name(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    title: str | None,
    body: str | None,
) -> None:
    """An organisation can put the sender anywhere, also where no colon follows. The notice
    of a namesake stays as it is."""
    department = await make_department(db_async)
    colleague = await make_user(db_async)
    department_id = department.id
    await make_employee(db_async, user=colleague, department_id=department_id)
    db_async.add(
        NotificationSetting(
            organisation_id="gaa",
            event_key=notices.NOTICE,
            title_template=title,
            body_template=body,
        )
    )
    leaver, namesake = await _sender(db_async), await _sender(db_async)
    for sender in (leaver, namesake):
        sender.first_name, sender.last_name = "Maria", "Joseph"
    await db_async.commit()
    for sender, what in ((leaver, "Fire drill"), (namesake, "Water off")):
        answer = await async_client.post(
            URL,
            headers=await _headers(async_client, sender),
            json={
                "title": what,
                "message": "At 10:00: use gate 2",
                "department_id": department_id,
            },
        )
        assert answer.status_code == 201, answer.text
    await db_async.refresh(colleague)
    sent = {notice.id: notice for notice in await _inbox(db_async, colleague)}
    (mine,) = [i for i, notice in sent.items() if "Fire drill" in notice.title]
    (theirs,) = set(sent) - {mine}
    assert "Maria Joseph" in sent[mine].title + sent[mine].body
    before = (sent[theirs].title, sent[theirs].body)

    await service.delete_user(session=db_async, user=leaver)
    db_async.expire_all()
    await db_async.refresh(colleague)

    left = {notice.id: notice for notice in await _inbox(db_async, colleague)}
    assert left[mine].title == "Fire drill"
    assert left[mine].body == f"{FORMER_SENDER}At 10:00: use gate 2"
    assert (left[theirs].title, left[theirs].body) == before


@pytest.mark.parametrize("who_leaves", [0, 1])
async def test_each_sending_of_one_record_has_its_own_notices(
    db_async: AsyncSession, who_leaves: int
) -> None:
    """A pay period is sent by one person, returned, and sent again by another. The notices
    about both point to the same period."""
    senders = [await make_user(db_async) for _ in range(2)]
    colleague = await make_user(db_async)
    department = await make_department(db_async)
    template = WorkflowTemplate(
        department_id=department.id, workflow_type="PAYROLL_RUN", name="Any"
    )
    db_async.add(template)
    await db_async.flush()
    period_id = uuid.uuid4()
    notices_of: list[uuid.UUID] = []
    for number, sender in enumerate(senders):
        sent_at = utc_now() - timedelta(hours=3 - number)
        notice = Notification(
            recipient_user_id=colleague.id,
            event_key="workflow.step_awaiting",
            entity_type="pay_period",
            entity_id=str(period_id),
            title="Pay period waiting for your approval",
            body=f"Sender {number}",
            link_path="/hr/payroll",
            created_at=sent_at + timedelta(minutes=5),
        )
        db_async.add_all(
            [
                WorkflowInstance(
                    workflow_template_id=template.id,
                    department_id=department.id,
                    workflow_type="PAYROLL_RUN",
                    entity_type="pay_period",
                    entity_id=period_id,
                    requested_by_user_id=sender.id,
                    created_at=sent_at,
                ),
                notice,
            ]
        )
        await db_async.flush()
        notices_of.append(notice.id)
    await db_async.commit()

    await service.delete_user(session=db_async, user=senders[who_leaves])
    db_async.expire_all()

    left = [
        (await db_async.get_one(Notification, notice_id)).body
        for notice_id in notices_of
    ]
    stays = 1 - who_leaves
    assert left[who_leaves] == ABOUT_DELETED
    assert left[stays] == f"Sender {stays}"
