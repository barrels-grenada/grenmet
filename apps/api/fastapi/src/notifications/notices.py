"""Notices to one department or role of an organisation (#3454).

A person with ``notifications.notice.send`` writes a short notice and names a
department, a role, or both. It lands in each recipient's inbox as the
``notifications.notice`` event, so every person's own bell and email choice
applies. Nothing is stored beyond the notifications and one audit entry.
"""

import uuid
from datetime import timedelta

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.audit.models import AuditEntry
from src.auth.models import Role, User
from src.exceptions import AppException, NotFoundError
from src.staff.models import Department, EmploymentRecord, live_employment_clause
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

from . import events
from . import service as notification_service
from .schemas import NoticeCreate, NoticeSentPublic

NOTICE = "notifications.notice"
SEND_PERMISSION = "notifications.notice.send"
AUDIT_ENTITY = "notification_notice"
# Notices one person may send per hour (counted from the audit log).
HOURLY_LIMIT = 10


def register() -> None:
    events.register(
        events.EventDef(
            key=NOTICE,
            label="Notice from your organisation",
            description="A notice sent to your department or role by a colleague who may send notices.",
            audience="The department or role the notice names",
            title="{{ title }}",
            body="From {{ sender }}: {{ message }}",
            variables=("title", "message", "sender"),
            receivers=events.EVERYONE,
        )
    )


async def _recipients(
    session: AsyncSession, organisation_id: str, payload: NoticeCreate
) -> set[uuid.UUID]:
    department_id = payload.department_id
    if department_id is not None:
        department = await session.get(Department, department_id)
        if department is None or department.organisation_id != organisation_id:
            raise NotFoundError("Unknown department")
    role_name = payload.role
    if role_name is not None:
        known = await session.scalar(select(Role.id).where(Role.name == role_name))
        if known is None:
            raise NotFoundError("Unknown role")
    if role_name is None:
        rows = await session.execute(
            select(EmploymentRecord.user_id)
            .join(User, User.id == EmploymentRecord.user_id)
            .where(
                live_employment_clause(local_today()),
                EmploymentRecord.organisation_id == organisation_id,
                EmploymentRecord.department_id == department_id,
                User.is_active.is_(True),
            )
        )
        return set(rows.scalars().all())
    # A role grant limited to a department still counts when no department is named.
    every_department = (
        ()
        if department_id is not None
        else tuple(
            (
                await session.execute(
                    select(Department.id).where(
                        Department.organisation_id == organisation_id
                    )
                )
            )
            .scalars()
            .all()
        )
    )
    return await notification_service.users_with_roles(
        session,
        [role_name],
        organisation_id=organisation_id,
        department_id=department_id,
        department_ids=every_department,
    )


async def send_notice(
    *,
    session: AsyncSession,
    actor: User,
    organisation_id: str | None,
    payload: NoticeCreate,
) -> NoticeSentPublic:
    from src.auth import organisation_scope, shown_names

    organisation_id = await organisation_scope.resolve_organisation(
        session, actor, organisation_id
    )
    await organisation_scope.require_organisation_permission(
        session, actor, organisation_id, SEND_PERMISSION
    )
    if payload.department_id is None and payload.role is None:
        raise AppException("Name a department, a role, or both", 400)
    # Serialise one sender's sends: parallel requests would all count the same
    # total before any audit row exists. The lock lasts until this transaction
    # commits the audit entry, so the next request counts it.
    await session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"notifications.notice.send:{actor.id}"},
    )
    sent_lately = await session.scalar(
        select(func.count())
        .select_from(AuditEntry)
        .where(
            AuditEntry.entity_type == AUDIT_ENTITY,
            AuditEntry.actor_user_id == actor.id,
            AuditEntry.created_at >= utc_now() - timedelta(hours=1),
        )
    )
    if (sent_lately or 0) >= HOURLY_LIMIT:
        raise AppException("Too many notices sent this hour; try again later", 429)
    recipients = await _recipients(session, organisation_id, payload)
    notice_id = str(uuid.uuid4())
    count = await notification_service.notify(
        session,
        event_key=NOTICE,
        organisation_id=organisation_id,
        recipients=recipients,
        context={
            "title": payload.title,
            "message": payload.message,
            "sender": shown_names.name_of(actor) or "a staff member",
        },
        entity_type=AUDIT_ENTITY,
        entity_id=notice_id,
        exclude=(actor.id,),
    )
    await audit_service.record_change(
        session,
        entity_type=AUDIT_ENTITY,
        entity_id=notice_id,
        record_type=AUDIT_ENTITY,
        record_id=notice_id,
        action="create",
        changes={
            "title": (None, payload.title),
            "message": (None, payload.message),
            "department_id": (None, payload.department_id),
            "role": (None, payload.role),
            "recipients": (None, count),
        },
        organisation_id=organisation_id,
    )
    await session.commit()
    return NoticeSentPublic(recipients=count)
