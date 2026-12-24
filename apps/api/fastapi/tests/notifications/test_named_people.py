"""Other people's notices lose the words that name somebody who deleted the account
(``src/notifications/named_people.py``)."""

import re
import uuid
from datetime import date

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
from src.notifications.models import Notification
from src.notifications.named_people import ABOUT_DELETED
from src.stores import notifications as stores
from src.stores.models import Requisition
from tests.factories import make_department, make_user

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
    "days_left",
    "days_waiting",
    "decal_number",
    "department",
    "detail",
    "document_title",
    "due",
    "end_date",
    "expires",
    "expiry_date",
    "headline",
    "hour",
    "identifier",
    "kind",
    "log",
    "message",
    "more",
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
    "what",
}
#: Each is cleared by the module that sends it, when the person deletes the account.
CLEARED = {
    *hr.NAME_THE_REQUESTER,
    "document.expiring",
    "training.expiring",
    "parking.insurance_expiring",
    stores.SUBMITTED,
    notices.NOTICE,
}


def test_every_notice_that_names_a_person_is_cleared() -> None:
    naming = set()
    # Other cases register events of their own, all of them "test.<name>".
    for event in events.all_events():
        if event.key.startswith("test."):
            continue
        words = set(re.findall(r"[{%]\s*(?:if\s+)?(\w+)", event.title + event.body))
        unknown = words - A_PERSON - NOT_A_PERSON - {"endif", "else", "were"}
        assert not unknown, (
            f"{event.key}: {sorted(unknown)}: a person's name? Then clear the notice when "
            "that person deletes the account (src/notifications/named_people.py)."
        )
        if words & A_PERSON:
            naming.add(event.key)
    assert naming == CLEARED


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
    sent = str(uuid.uuid4())
    db.add_all([leave, exchange, document, training, permit, requisition])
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
    requests = dict.fromkeys(
        hr.NAME_THE_REQUESTER, ("leave_request", str(leave.entity_id))
    )
    return requests | {
        "exchange.requested": ("shift_swap", str(exchange.entity_id)),
        "document.expiring": ("employee_document", str(document.id)),
        "training.expiring": ("training_record", str(training.id)),
        "parking.insurance_expiring": ("parking_permit", str(permit.id)),
        stores.SUBMITTED: (stores.ENTITY, str(requisition.id)),
        notices.NOTICE: (notices.AUDIT_ENTITY, sent),
    }


@pytest.mark.parametrize("name", ["Maria Joseph", "maria.joseph@example.com"])
async def test_the_notices_of_one_person_change_and_those_of_a_namesake_stay(
    db_async: AsyncSession, name: str
) -> None:
    """Two people are written the same way, with a name or with the address that stands in
    for a missing one. Only the record that a notice points to tells them apart."""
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
            context = dict.fromkeys(event.variables, "something") | dict.fromkeys(
                A_PERSON & set(event.variables), name
            )
            notice = Notification(
                recipient_user_id=colleague_id,
                event_key=key,
                entity_type=entity_type,
                entity_id=entity_id,
                title=events.render(event.title, context),
                body=events.render(event.body, context),
                link_path="/hr/approvals",
            )
            db_async.add(notice)
            await db_async.flush()
            assert name in notice.title + notice.body, key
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
            assert notice.title == title
            assert notice.body == "From a former staff member: something"
        else:
            assert notice.title == events.get(key).label
            assert notice.body == ABOUT_DELETED
