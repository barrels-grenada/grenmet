"""Notices to one department or role of an organisation (#3454).

A person with ``notifications.notice.send`` writes a short notice and names a
department, a role, or both. It lands in each recipient's inbox as the
``notifications.notice`` event, so every person's own bell and email choice
applies. Nothing is stored beyond the notifications and one audit entry.
"""

import math
import uuid
from datetime import timedelta

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.audit.models import AuditEntry
from src.auth.models import Role, User, UserRoleAssignment
from src.exceptions import AppException, NotFoundError
from src.staff.models import Department, EmploymentRecord, live_employment_clause
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

from . import events
from . import service as notification_service
from .schemas import (
    NoticeCreate,
    NoticeDepartmentOption,
    NoticeRoleOption,
    NoticeSentPublic,
    NoticeTargetsPublic,
)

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


async def _department_ids(
    session: AsyncSession, organisation_id: str
) -> tuple[str, ...]:
    ids = await session.scalars(
        select(Department.id).where(Department.organisation_id == organisation_id)
    )
    return tuple(ids.all())


async def _recipients(
    session: AsyncSession,
    organisation_id: str,
    *,
    department_id: str | None = None,
    role_name: str | None = None,
    every_department: tuple[str, ...] | None = None,
) -> set[uuid.UUID]:
    if department_id is not None:
        department = await session.get(Department, department_id)
        if department is None or department.organisation_id != organisation_id:
            raise NotFoundError("Unknown department")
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
    if department_id is None and every_department is None:
        every_department = await _department_ids(session, organisation_id)
    return await notification_service.users_with_roles(
        session,
        [role_name],
        organisation_id=organisation_id,
        department_id=department_id,
        department_ids=every_department or (),
    )


def _role_label(name: str) -> str:
    words = name.replace("_", "-").split("-")
    label = " ".join(
        word.upper() if word in {"cap", "gms", "hr", "mbia"} else word for word in words
    )
    return label[:1].upper() + label[1:]


async def list_targets(
    *, session: AsyncSession, actor: User, organisation_id: str | None
) -> NoticeTargetsPublic:
    """What this sender may name in a notice, with how many people each reaches.

    Counts use the send's own recipient query and channel rules, sender excluded.
    Only roles held in this organisation are listed, so another organisation's
    role names never appear.
    """
    from src.auth import organisation_scope

    organisation_id = await organisation_scope.resolve_organisation(
        session, actor, organisation_id
    )
    await organisation_scope.require_organisation_permission(
        session, actor, organisation_id, SEND_PERMISSION
    )

    # The same for every row, so read once per request.
    setting = await notification_service.effective_setting(
        session, organisation_id, NOTICE
    )
    silenced = not setting.enabled or await notification_service.is_snoozed(
        session, organisation_id, NOTICE, None, None
    )
    every_department = await _department_ids(session, organisation_id)

    async def reach(recipients: set[uuid.UUID]) -> int:
        if silenced:
            return 0
        return await notification_service.count_reachable(
            session,
            event_key=NOTICE,
            setting=setting,
            organisation_id=organisation_id,
            recipients=recipients,
            exclude=(actor.id,),
        )

    departments = [
        NoticeDepartmentOption(
            id=department.id,
            name=department.name,
            recipients=await reach(
                await _recipients(session, organisation_id, department_id=department.id)
            ),
        )
        for department in (
            await session.scalars(
                select(Department)
                .where(Department.organisation_id == organisation_id)
                .order_by(Department.name)
            )
        ).all()
    ]
    role_names = await session.scalars(
        select(Role.name)
        .join(UserRoleAssignment, UserRoleAssignment.role_id == Role.id)
        .where(UserRoleAssignment.organisation_id == organisation_id)
        .distinct()
        .order_by(Role.name)
    )
    roles = []
    for name in role_names.all():
        holders = await _recipients(
            session,
            organisation_id,
            role_name=name,
            every_department=every_department,
        )
        # A role nobody holds now (ended or own-record-only grants) is left out.
        if holders:
            roles.append(
                NoticeRoleOption(
                    key=name, name=_role_label(name), recipients=await reach(holders)
                )
            )
    return NoticeTargetsPublic(departments=departments, roles=roles)


async def send_notice(
    *,
    session: AsyncSession,
    actor: User,
    organisation_id: str | None,
    payload: NoticeCreate,
) -> NoticeSentPublic:
    from src.auth import organisation_scope, shown_names
    from src.organisations import grants

    organisation_id = await organisation_scope.resolve_organisation(
        session, actor, organisation_id
    )
    await organisation_scope.require_organisation_permission(
        session, actor, organisation_id, SEND_PERMISSION
    )
    if payload.department_id is None and payload.role is None:
        raise AppException("Name a department, a role, or both", 400)
    await grants.refuse_deleted_account(session, actor.id)
    # Serialise one sender's sends: parallel requests would all count the same
    # total before any audit row exists. The lock lasts until this transaction
    # commits the audit entry, so the next request counts it.
    await session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"notifications.notice.send:{actor.id}"},
    )
    window = timedelta(hours=1)
    sent_lately = (
        await session.scalars(
            select(AuditEntry.created_at)
            .where(
                AuditEntry.entity_type == AUDIT_ENTITY,
                AuditEntry.actor_user_id == actor.id,
                AuditEntry.created_at >= utc_now() - window,
            )
            .order_by(AuditEntry.created_at.desc())
            .limit(HOURLY_LIMIT)
        )
    ).all()
    if len(sent_lately) >= HOURLY_LIMIT:
        # A place frees up when the oldest counted send leaves the window.
        wait = (sent_lately[-1] + window - utc_now()).total_seconds()
        seconds = max(1, math.ceil(wait))
        refusal = AppException(
            "Too many notices sent this hour; try again later",
            429,
            headers={"Retry-After": str(seconds)},
        )
        # In the body too: the web apps' API client does not pass headers on.
        refusal.extra["retry_after"] = seconds
        raise refusal
    recipients = await _recipients(
        session,
        organisation_id,
        department_id=payload.department_id,
        role_name=payload.role,
    )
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
