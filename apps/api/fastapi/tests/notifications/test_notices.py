"""Notices to one department or role of an organisation (#3454)."""

from datetime import timedelta

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import RoleAssignmentScope, User
from src.exceptions import AppException
from src.notifications import notices
from src.notifications.models import (
    Notification,
    NotificationPreference,
    NotificationSetting,
    NotificationSnooze,
)
from src.notifications.schemas import NoticeCreate
from src.rate_limit import limiter
from src.staff.models import Organisation
from src.utils.datetime import utc_now
from src.utils.timezones import local_today
from tests.factories import (
    assign_role,
    drop_name,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)
from tests.utils.user import user_authentication_headers_async

URL = "/api/v1/notifications/notices?organisation_id=gaa"
OPTIONS_URL = "/api/v1/notifications/notices/options?organisation_id=gaa"
EVENT = "notifications.notice"


async def _headers(client: httpx.AsyncClient, user: User) -> dict[str, str]:
    return await user_authentication_headers_async(
        client=client, email=user.email, password="password123"
    )


async def _sender(db: AsyncSession) -> User:
    user = await make_user(db)
    role, _ = await make_role_with_permission(db, "notifications.notice.send")
    await assign_role(
        db, user=user, role=role, scope=RoleAssignmentScope.ALL, organisation_id="gaa"
    )
    return user


async def _inbox(db: AsyncSession, user: User) -> list[Notification]:
    return list(
        (
            await db.execute(
                select(Notification).where(
                    Notification.recipient_user_id == user.id,
                    Notification.event_key == EVENT,
                )
            )
        ).scalars()
    )


async def test_department_notice_reaches_only_that_department(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    sender = await _sender(db_async)
    await make_department(db_async, "notice_ops")
    await make_department(db_async, "notice_fin")
    inside = await make_user(db_async)
    outside = await make_user(db_async)
    await make_employee(db_async, user=inside, department_id="notice_ops")
    await make_employee(db_async, user=outside, department_id="notice_fin")

    response = await async_client.post(
        URL,
        headers=await _headers(async_client, sender),
        json={
            "title": "Fire drill",
            "message": "Assemble at gate 2 at 10:00",
            "department_id": "notice_ops",
        },
    )

    assert response.status_code == 201, response.text
    assert response.json() == {"recipients": 1}
    (told,) = await _inbox(db_async, inside)
    assert told.title == "Fire drill"
    assert told.body == f"From {sender.full_name}: Assemble at gate 2 at 10:00"
    assert told.entity_type == "notification_notice"
    assert await _inbox(db_async, outside) == []


async def test_a_sender_without_a_name_never_shows_part_of_their_email(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    sender = await _sender(db_async)
    await drop_name(db_async, sender)
    await make_department(db_async, "notice_unnamed")
    member = await make_user(db_async)
    await make_employee(db_async, user=member, department_id="notice_unnamed")

    response = await async_client.post(
        URL,
        headers=await _headers(async_client, sender),
        json={"title": "Hello", "message": "Body", "department_id": "notice_unnamed"},
    )

    assert response.status_code == 201, response.text
    (told,) = await _inbox(db_async, member)
    assert told.body == "From a staff member: Body"


async def test_role_notice_reaches_holders_and_not_the_sender(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    sender = await _sender(db_async)
    role, _ = await make_role_with_permission(
        db_async, "roster.view", role_name="notice_duty_officer"
    )
    holder = await make_user(db_async)
    other = await make_user(db_async)
    await assign_role(
        db_async,
        user=holder,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="gaa",
    )
    await assign_role(
        db_async,
        user=sender,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="gaa",
    )

    response = await async_client.post(
        URL,
        headers=await _headers(async_client, sender),
        json={"title": "Handover", "message": "Read the log", "role": role.name},
    )

    assert response.status_code == 201, response.text
    assert response.json() == {"recipients": 1}
    assert len(await _inbox(db_async, holder)) == 1
    assert await _inbox(db_async, other) == []
    assert await _inbox(db_async, sender) == []


async def test_notice_is_audited(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    sender = await _sender(db_async)
    await make_department(db_async, "notice_audit")
    member = await make_user(db_async)
    await make_employee(db_async, user=member, department_id="notice_audit")

    response = await async_client.post(
        URL,
        headers=await _headers(async_client, sender),
        json={"title": "Hello", "message": "Body", "department_id": "notice_audit"},
    )

    assert response.status_code == 201, response.text
    entries = (
        (
            await db_async.execute(
                select(AuditEntry).where(
                    AuditEntry.entity_type == "notification_notice",
                    AuditEntry.actor_user_id == sender.id,
                )
            )
        )
        .scalars()
        .all()
    )
    assert len(entries) == 1
    assert entries[0].organisation_id == "gaa"
    (told,) = await _inbox(db_async, member)
    assert told.entity_id == entries[0].entity_id == entries[0].record_id
    assert any(
        c["field"] == "message" and c["new"] == "Body" for c in entries[0].changes
    )


async def test_sending_needs_the_notice_permission(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    manager = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, "notifications.manage")
    await assign_role(
        db_async,
        user=manager,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="gaa",
    )
    await make_department(db_async, "notice_perm")

    response = await async_client.post(
        URL,
        headers=await _headers(async_client, manager),
        json={"title": "No", "message": "No", "department_id": "notice_perm"},
    )

    assert response.status_code == 403


async def test_notice_needs_a_target_and_known_target(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    sender = await _sender(db_async)
    headers = await _headers(async_client, sender)

    nothing = await async_client.post(
        URL, headers=headers, json={"title": "A", "message": "B"}
    )
    bad_department = await async_client.post(
        URL,
        headers=headers,
        json={"title": "A", "message": "B", "department_id": "nowhere"},
    )
    bad_role = await async_client.post(
        URL,
        headers=headers,
        json={"title": "A", "message": "B", "role": "no-such-role"},
    )

    assert nothing.status_code == 400
    assert bad_department.status_code == 404
    assert bad_role.status_code == 404


async def test_department_in_another_organisation_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    sender = await _sender(db_async)
    db_async.add(Organisation(id="notice-other", code="notice-other", name="Other"))
    await db_async.commit()
    await make_department(db_async, "notice_foreign", organisation_id="notice-other")

    response = await async_client.post(
        URL,
        headers=await _headers(async_client, sender),
        json={"title": "A", "message": "B", "department_id": "notice_foreign"},
    )

    assert response.status_code == 404


async def test_a_sender_may_send_ten_notices_an_hour(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    sender = await _sender(db_async)
    other = await _sender(db_async)
    await make_department(db_async, "notice_limit")
    headers = await _headers(async_client, sender)
    body = {"title": "Hi", "message": "Again", "department_id": "notice_limit"}

    codes = [
        (await async_client.post(URL, headers=headers, json=body)).status_code
        for _ in range(11)
    ]
    elsewhere = await async_client.post(
        URL, headers=await _headers(async_client, other), json=body
    )

    assert codes == [201] * 10 + [429]
    assert elsewhere.status_code == 201
    refused = await async_client.post(URL, headers=headers, json=body)
    assert 3500 < int(refused.headers["Retry-After"]) <= 3600
    assert refused.json()["retry_after"] == int(refused.headers["Retry-After"])


async def test_sends_by_one_sender_take_a_per_sender_lock() -> None:
    import inspect

    from src.notifications import notices

    source = inspect.getsource(notices.send_notice)
    assert source.index("pg_advisory_xact_lock") < source.index("sent_lately")


async def test_options_need_the_notice_permission(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    manager = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, "notifications.manage")
    await assign_role(
        db_async,
        user=manager,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="gaa",
    )

    response = await async_client.get(
        OPTIONS_URL, headers=await _headers(async_client, manager)
    )

    assert response.status_code == 403


async def test_options_never_show_another_organisation(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    sender = await _sender(db_async)
    db_async.add(Organisation(id="notice-else", code="notice-else", name="Else"))
    await db_async.commit()
    await make_department(db_async, "notice_far", organisation_id="notice-else")
    role, _ = await make_role_with_permission(
        db_async, "roster.view", role_name="notice_far_role"
    )
    await assign_role(
        db_async,
        user=await make_user(db_async),
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="notice-else",
    )
    headers = await _headers(async_client, sender)

    own = await async_client.get(OPTIONS_URL, headers=headers)
    foreign = await async_client.get(
        OPTIONS_URL.replace("gaa", "notice-else"), headers=headers
    )

    assert own.status_code == 200, own.text
    assert "notice_far" not in [d["id"] for d in own.json()["departments"]]
    assert role.name not in [r["key"] for r in own.json()["roles"]]
    assert foreign.status_code == 403


async def test_option_counts_equal_the_number_notified(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    sender = await _sender(db_async)
    await make_department(db_async, "notice_count")
    await make_department(db_async, "notice_empty")
    role, _ = await make_role_with_permission(
        db_async, "roster.view", role_name="notice_counted"
    )
    told, muted, inactive = [await make_user(db_async) for _ in range(3)]
    for user in (sender, told, muted, inactive):
        await make_employee(db_async, user=user, department_id="notice_count")
        await assign_role(
            db_async,
            user=user,
            role=role,
            scope=RoleAssignmentScope.ALL,
            organisation_id="gaa",
        )
    db_async.add(
        NotificationPreference(
            user_id=muted.id, event_key=EVENT, bell_enabled=False, email_enabled=False
        )
    )
    inactive.is_active = False
    await db_async.commit()
    headers = await _headers(async_client, sender)

    options = (await async_client.get(OPTIONS_URL, headers=headers)).json()

    departments = {d["id"]: d for d in options["departments"]}
    roles = {r["key"]: r for r in options["roles"]}
    assert departments["notice_empty"]["recipients"] == 0
    assert departments["notice_count"]["recipients"] == 1
    assert roles[role.name] == {
        "key": role.name,
        "name": "Notice counted",
        "recipients": 1,
    }
    assert str(told.id) not in str(options)
    assert told.email not in str(options)
    for target, expected in (
        ({"department_id": "notice_empty"}, 0),
        ({"department_id": "notice_count"}, 1),
        ({"role": role.name}, 1),
    ):
        sent = await async_client.post(
            URL, headers=headers, json={"title": "A", "message": "B", **target}
        )
        assert sent.json() == {"recipients": expected}, target


async def _counts(
    client: httpx.AsyncClient, headers: dict[str, str]
) -> tuple[dict[str, int], dict[str, int]]:
    response = await client.get(OPTIONS_URL, headers=headers)
    assert response.status_code == 200, response.text
    body = response.json()
    return (
        {d["id"]: d["recipients"] for d in body["departments"]},
        {r["key"]: r["recipients"] for r in body["roles"]},
    )


async def test_a_key_for_one_department_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await make_department(db_async, "notice_scoped")
    head = await make_user(db_async)
    await make_employee(db_async, user=head, department_id="notice_scoped")
    role, _ = await make_role_with_permission(db_async, "notifications.notice.send")
    await assign_role(
        db_async,
        user=head,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id="notice_scoped",
        organisation_id="gaa",
    )
    headers = await _headers(async_client, head)

    listed = await async_client.get(OPTIONS_URL, headers=headers)
    sent = await async_client.post(
        URL,
        headers=headers,
        json={"title": "A", "message": "B", "department_id": "notice_scoped"},
    )

    assert (listed.status_code, sent.status_code) == (403, 403)


async def test_counts_follow_employment_and_grants(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    sender = await _sender(db_async)
    await make_department(db_async, "notice_live")
    role, _ = await make_role_with_permission(
        db_async, "roster.view", role_name="notice_live_role"
    )
    first, second, left, expired, scoped = [await make_user(db_async) for _ in range(5)]
    records = {
        user.id: await make_employee(db_async, user=user, department_id="notice_live")
        for user in (first, second, left, scoped)
    }
    for user in (first, second, left):
        await assign_role(
            db_async,
            user=user,
            role=role,
            scope=RoleAssignmentScope.ALL,
            organisation_id="gaa",
        )
    old = await assign_role(
        db_async,
        user=expired,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="gaa",
    )
    await assign_role(
        db_async,
        user=scoped,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id="notice_live",
        organisation_id="gaa",
    )
    records[left.id].end_date = local_today() - timedelta(days=1)
    old.effective_from = utc_now() - timedelta(days=2)
    old.effective_to = utc_now() - timedelta(days=1)
    await db_async.commit()

    departments, roles = await _counts(
        async_client, await _headers(async_client, sender)
    )

    # first, second and scoped work there; the one who left is not counted.
    assert departments["notice_live"] == 3
    # first, second and the department grant; not the leaver or the expired grant.
    assert roles[role.name] == 3


async def test_counts_include_a_configured_event_role(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    sender = await _sender(db_async)
    await make_department(db_async, "notice_extra")
    member, copied = await make_user(db_async), await make_user(db_async)
    await make_employee(db_async, user=member, department_id="notice_extra")
    role, _ = await make_role_with_permission(
        db_async, "roster.view", role_name="notice_copied"
    )
    await assign_role(
        db_async,
        user=copied,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="gaa",
    )
    db_async.add(
        NotificationSetting(
            organisation_id="gaa", event_key=EVENT, recipient_roles=[role.name]
        )
    )
    await db_async.commit()

    departments, _ = await _counts(async_client, await _headers(async_client, sender))

    assert departments["notice_extra"] == 2


@pytest.mark.parametrize("silence", ["disabled", "snoozed"])
async def test_a_silenced_event_reaches_nobody(
    async_client: httpx.AsyncClient, db_async: AsyncSession, silence: str
) -> None:
    sender = await _sender(db_async)
    await make_department(db_async, "notice_quiet")
    member = await make_user(db_async)
    await make_employee(db_async, user=member, department_id="notice_quiet")
    headers = await _headers(async_client, sender)
    assert (await _counts(async_client, headers))[0]["notice_quiet"] == 1
    db_async.add(
        NotificationSetting(organisation_id="gaa", event_key=EVENT, enabled=False)
        if silence == "disabled"
        else NotificationSnooze(
            organisation_id="gaa",
            event_key=EVENT,
            until=utc_now() + timedelta(hours=1),
        )
    )
    await db_async.commit()

    departments, _ = await _counts(async_client, headers)

    assert departments["notice_quiet"] == 0


async def test_options_reads_are_limited_per_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers = await _headers(async_client, await _sender(db_async))
    other = await _headers(async_client, await _sender(db_async))
    limiter.enabled = True
    try:
        codes = [
            (await async_client.get(OPTIONS_URL, headers=headers)).status_code
            for _ in range(31)
        ]
        elsewhere = await async_client.get(OPTIONS_URL, headers=other)
    finally:
        limiter.enabled = False

    assert codes == [200] * 30 + [429]
    assert elsewhere.status_code == 200


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("GET", "/api/v1/notifications/notices/options", None),
        (
            "POST",
            "/api/v1/notifications/notices",
            {"title": "Hello", "message": "Body", "department_id": "notice_any"},
        ),
    ],
    ids=["options", "send"],
)
async def test_a_member_of_several_organisations_must_name_one(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    method: str,
    path: str,
    body: dict[str, str] | None,
) -> None:
    sender = await _sender(db_async)
    db_async.add(Organisation(id="notice_second", code="NOTICE2", name="Second"))
    await db_async.commit()
    role, _ = await make_role_with_permission(db_async, "notifications.notice.send")
    await assign_role(
        db_async,
        user=sender,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="notice_second",
    )

    response = await async_client.request(
        method, path, headers=await _headers(async_client, sender), json=body
    )

    assert response.status_code == 400, response.text
    assert "Select an organisation" in response.text


async def test_a_notice_that_waited_for_the_deletion_of_its_sender_is_refused(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The sender was let in, and the account is deleted before the words are stored."""
    from src.auth import organisation_scope, service
    from src.database import async_session_factory

    sender = await _sender(db_async)
    department = await make_department(db_async)
    colleague = await make_user(db_async)
    await make_employee(db_async, user=colleague, department_id=department.id)

    async def deleted_meanwhile(*_args: object) -> None:
        async with async_session_factory() as other:
            gone = await other.get_one(User, sender.id)
            await service.delete_user(session=other, user=gone)

    monkeypatch.setattr(
        organisation_scope, "require_organisation_permission", deleted_meanwhile
    )
    with pytest.raises(AppException) as refused:
        await notices.send_notice(
            session=db_async,
            actor=sender,
            organisation_id="gaa",
            payload=NoticeCreate(
                title="Late", message="Too late", department_id=department.id
            ),
        )

    assert refused.value.status_code == 409
    await db_async.rollback()
    await db_async.refresh(colleague)
    assert await _inbox(db_async, colleague) == []
