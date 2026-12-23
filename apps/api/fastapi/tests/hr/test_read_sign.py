"""Read and sign: publish, open, confirm, follow up, remind, withdraw (#1890)."""

import uuid
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import RoleAssignmentScope, User
from src.auth.utils import create_access_token
from src.hr.documents import service as documents_service
from src.hr.documents.models import EmployeeDocument
from src.hr.models import Department, EmploymentRecord, Organisation
from src.hr.read_sign import service
from src.notifications.models import Notification
from src.storage.service import StorageNotConfiguredError
from src.utils.timezones import local_today
from tests.factories import (
    assign_role,
    drop_name,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

API = "/api/v1/hr"
DOCUMENTS = f"{API}/read-sign-documents"
MINE = f"{API}/me/read-sign"
PDF = b"%PDF-1.4 procedure"
HR_KEYS = (
    "hr.document.manage",
    "hr.read_sign.publish",
    "hr.read_sign.withdraw",
    "hr.read_sign.read",
    "hr.read_sign.remind",
)


def headers(user: User) -> dict[str, str]:
    token = create_access_token(user.id, expires_delta=timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


@dataclass
class Place:
    hr: User
    manager: User
    staff: User
    colleague: User
    department: Department
    elsewhere: Department
    stored: list[str] = field(default_factory=list)
    removed: list[str] = field(default_factory=list)


@pytest.fixture
async def place(db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> Place:
    """HR for the organisation, a manager and one person in a department, and one
    person in another department."""
    department = await make_department(db_async)
    elsewhere = await make_department(db_async)
    hr, manager, staff, colleague = [await make_user(db_async) for _ in range(4)]
    await make_employee(db_async, user=staff, department_id=department.id)
    await make_employee(db_async, user=colleague, department_id=elsewhere.id)
    hr_role, _ = await make_role_with_permission(db_async, *HR_KEYS)
    await assign_role(db_async, user=hr, role=hr_role, scope=RoleAssignmentScope.ALL)
    manager_role, _ = await make_role_with_permission(
        db_async, "hr.read_sign.read", "hr.read_sign.remind"
    )
    await assign_role(
        db_async,
        user=manager,
        role=manager_role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department.id,
    )
    found = Place(hr, manager, staff, colleague, department, elsewhere)

    async def store(**kwargs: Any) -> None:
        found.stored.append(kwargs["key"])

    def clean(**kwargs: Any) -> None:
        found.removed.append(kwargs["key"])

    monkeypatch.setattr(documents_service, "_store_object", store)
    monkeypatch.setattr(documents_service, "_schedule_orphan_cleanup", clean)
    monkeypatch.setattr(
        documents_service.storage_service,
        "presigned_download_url",
        lambda *_args, **_kwargs: "https://storage.example.test/file",
    )
    return found


async def publish(
    client: httpx.AsyncClient,
    user: User,
    *departments: Department,
    path: str = DOCUMENTS,
    file: bytes = PDF,
    **changes: Any,
) -> httpx.Response:
    data: dict[str, Any] = {
        "due_on": (local_today() + timedelta(days=14)).isoformat(),
        "department_ids": [department.id for department in departments],
        **changes,
    }
    if path == DOCUMENTS:
        data = {"organisation_id": "gaa", "title": "Ramp procedure", **data}
    return await client.post(
        path,
        headers=headers(user),
        data=data,
        files={"file": ("procedure.pdf", file, "application/pdf")},
    )


async def mine(client: httpx.AsyncClient, user: User) -> Any:
    response = await client.get(
        MINE, headers=headers(user), params={"organisation_id": "gaa"}
    )
    assert response.status_code == 200, response.text
    return response.json()


async def open_file(
    client: httpx.AsyncClient, user: User, version_id: str
) -> httpx.Response:
    return await client.get(f"{MINE}/{version_id}/download", headers=headers(user))


async def confirm(
    client: httpx.AsyncClient, user: User, version_id: str
) -> httpx.Response:
    return await client.post(f"{MINE}/{version_id}/confirm", headers=headers(user))


async def told(db: AsyncSession, user: User, event: str) -> int:
    return (
        await db.scalar(
            select(func.count())
            .select_from(Notification)
            .where(
                Notification.recipient_user_id == user.id,
                Notification.event_key == event,
            )
        )
        or 0
    )


async def test_open_then_confirm_by_name_and_hr_sees_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession, place: Place
) -> None:
    published = await publish(async_client, place.hr, place.department)
    assert published.status_code == 201, published.text
    document = published.json()
    assert (document["needed"], document["confirmed"]) == (1, 0)
    assert await told(db_async, place.staff, "read_sign.requested") == 1
    assert await told(db_async, place.colleague, "read_sign.requested") == 0

    version_id = document["version_id"]
    early = await confirm(async_client, place.staff, version_id)
    assert early.status_code == 409  # it was not opened yet
    opened = await open_file(async_client, place.staff, version_id)
    assert opened.status_code == 307, opened.text
    assert opened.headers["cache-control"] == "private, no-store"
    confirmed = await confirm(async_client, place.staff, version_id)
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["signer_name"] == "Test User"
    again = await confirm(async_client, place.staff, version_id)
    assert again.json()["confirmed_at"] == confirmed.json()["confirmed_at"]
    assert (await mine(async_client, place.staff))["waiting"] == 0

    readers = await async_client.get(
        f"{DOCUMENTS}/{document['id']}/readers", headers=headers(place.hr)
    )
    assert readers.status_code == 200, readers.text
    [person] = readers.json()["data"]
    assert person["user_id"] == str(place.staff.id)
    assert person["signer_name"] == "Test User"
    assert readers.json()["document"]["confirmed"] == 1

    entries = (
        await db_async.scalars(
            select(AuditEntry).where(AuditEntry.entity_id == document["id"])
        )
    ).all()
    assert [entry.action for entry in entries].count("confirm") == 1
    history = str([entry.changes for entry in entries])
    assert "Test User" not in history
    assert "Ramp procedure" not in history


async def test_a_new_version_asks_again_and_the_old_one_is_closed(
    async_client: httpx.AsyncClient, db_async: AsyncSession, place: Place
) -> None:
    document = (await publish(async_client, place.hr, place.department)).json()
    first = document["version_id"]
    await open_file(async_client, place.staff, first)
    await confirm(async_client, place.staff, first)
    renewed = await publish(
        async_client,
        place.hr,
        place.department,
        path=f"{DOCUMENTS}/{document['id']}/versions",
        change_note="New speed limit",
    )
    assert renewed.status_code == 201, renewed.text
    assert (renewed.json()["version_number"], renewed.json()["confirmed"]) == (2, 0)
    [asked] = (await mine(async_client, place.staff))["data"]
    assert (asked["version_number"], asked["confirmed_at"]) == (2, None)
    assert asked["change_note"] == "New speed limit"
    assert (await confirm(async_client, place.staff, first)).status_code == 409
    assert (await open_file(async_client, place.staff, first)).status_code == 409
    assert await told(db_async, place.staff, "read_sign.requested") == 2


async def test_only_the_people_it_is_for_can_open_or_confirm(
    async_client: httpx.AsyncClient, place: Place
) -> None:
    version_id = (await publish(async_client, place.hr, place.department)).json()[
        "version_id"
    ]
    for user in (place.colleague, place.hr):
        assert (await open_file(async_client, user, version_id)).status_code == 404
        assert (await confirm(async_client, user, version_id)).status_code == 404
    assert (await mine(async_client, place.colleague))["count"] == 0


async def test_the_file_is_not_an_employee_document(
    async_client: httpx.AsyncClient, db_async: AsyncSession, place: Place
) -> None:
    await publish(async_client, place.hr, place.department)
    [key] = place.stored
    file = await db_async.scalar(
        select(EmployeeDocument).where(EmployeeDocument.object_key == key)
    )
    assert file is not None
    assert file.user_id is None
    for user in (place.hr, place.staff):
        listed = await async_client.get(f"{API}/documents", headers=headers(user))
        assert str(file.id) not in listed.text
        for suffix in ("", "/download"):
            hidden = await async_client.get(
                f"{API}/documents/{file.id}{suffix}", headers=headers(user)
            )
            assert hidden.status_code in {403, 404}


async def test_a_manager_follows_up_on_their_own_department_only(
    async_client: httpx.AsyncClient, db_async: AsyncSession, place: Place
) -> None:
    both = (
        await publish(async_client, place.hr, place.department, place.elsewhere)
    ).json()
    other = (await publish(async_client, place.hr, place.elsewhere)).json()
    listed = await async_client.get(
        DOCUMENTS, headers=headers(place.manager), params={"organisation_id": "gaa"}
    )
    assert listed.status_code == 200, listed.text
    [seen] = listed.json()["data"]
    assert (seen["id"], seen["needed"]) == (both["id"], 1)
    assert [item["id"] for item in seen["departments"]] == [place.department.id]
    assert (seen["can_publish"], seen["can_withdraw"]) == (False, False)
    assert listed.json()["can_publish"] is False

    readers = await async_client.get(
        f"{DOCUMENTS}/{both['id']}/readers",
        headers=headers(place.manager),
        params={"waiting_only": True},
    )
    assert [person["user_id"] for person in readers.json()["data"]] == [
        str(place.staff.id)
    ]
    reminded = await async_client.post(
        f"{DOCUMENTS}/{both['id']}/reminders", headers=headers(place.manager)
    )
    assert reminded.json() == {"waiting": 1, "reminded": 1}
    assert await told(db_async, place.staff, "read_sign.reminder") == 1
    assert await told(db_async, place.colleague, "read_sign.reminder") == 0
    twice = await async_client.post(
        f"{DOCUMENTS}/{both['id']}/reminders", headers=headers(place.manager)
    )
    assert twice.json() == {"waiting": 1, "reminded": 0}

    for path in ("readers", "download"):
        hidden = await async_client.get(
            f"{DOCUMENTS}/{other['id']}/{path}", headers=headers(place.manager)
        )
        assert hidden.status_code == 404
    download = await async_client.get(
        f"{DOCUMENTS}/{both['id']}/download", headers=headers(place.manager)
    )
    assert download.status_code == 307
    refused = await publish(async_client, place.manager, place.department)
    withdrawn = await async_client.post(
        f"{DOCUMENTS}/{both['id']}/withdraw", headers=headers(place.manager)
    )
    assert refused.status_code == withdrawn.status_code == 403
    staff = await async_client.get(
        DOCUMENTS, headers=headers(place.staff), params={"organisation_id": "gaa"}
    )
    assert staff.status_code == 403


async def test_a_department_publisher_cannot_reach_beyond_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession, place: Place
) -> None:
    role, _ = await make_role_with_permission(
        db_async, "hr.read_sign.publish", "hr.read_sign.withdraw"
    )
    await assign_role(
        db_async,
        user=place.manager,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=place.department.id,
    )
    everyone = await publish(async_client, place.manager, everyone="true")
    beyond = await publish(
        async_client, place.manager, place.department, place.elsewhere
    )
    assert everyone.status_code == beyond.status_code == 403
    # A document that also goes to others is not theirs to replace or withdraw.
    shared = (
        await publish(async_client, place.hr, place.department, place.elsewhere)
    ).json()
    renewed = await publish(
        async_client,
        place.manager,
        place.department,
        path=f"{DOCUMENTS}/{shared['id']}/versions",
    )
    withdrawn = await async_client.post(
        f"{DOCUMENTS}/{shared['id']}/withdraw", headers=headers(place.manager)
    )
    assert renewed.status_code == withdrawn.status_code == 403
    own = await publish(async_client, place.manager, place.department)
    assert own.status_code == 201, own.text


async def test_a_newcomer_is_asked_and_a_leaver_drops_out(
    async_client: httpx.AsyncClient, db_async: AsyncSession, place: Place
) -> None:
    document = (await publish(async_client, place.hr, everyone="true")).json()
    version_id = document["version_id"]
    await open_file(async_client, place.staff, version_id)
    await confirm(async_client, place.staff, version_id)
    newcomer = await make_user(db_async)
    await make_employee(db_async, user=newcomer, department_id=place.department.id)
    assert (await mine(async_client, newcomer))["waiting"] == 1
    employment = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == place.staff.id)
    )
    assert employment is not None
    employment.end_date = local_today() - timedelta(days=1)
    await db_async.commit()
    readers = await async_client.get(
        f"{DOCUMENTS}/{document['id']}/readers",
        headers=headers(place.manager),
        params={"size": 100},
    )
    assert [person["user_id"] for person in readers.json()["data"]] == [
        str(newcomer.id)
    ]
    assert (await open_file(async_client, place.staff, version_id)).status_code == 404


async def test_withdrawn_asks_nobody_and_keeps_the_confirmations(
    async_client: httpx.AsyncClient, place: Place
) -> None:
    document = (await publish(async_client, place.hr, place.department)).json()
    version_id = document["version_id"]
    await open_file(async_client, place.staff, version_id)
    await confirm(async_client, place.staff, version_id)
    withdrawn = await async_client.post(
        f"{DOCUMENTS}/{document['id']}/withdraw", headers=headers(place.hr)
    )
    assert withdrawn.status_code == 200, withdrawn.text
    assert withdrawn.json()["confirmed"] == 1
    assert (await mine(async_client, place.staff))["count"] == 0
    for path in ("versions", "reminders"):
        target = f"{DOCUMENTS}/{document['id']}/{path}"
        late = (
            await publish(async_client, place.hr, place.department, path=target)
            if path == "versions"
            else await async_client.post(target, headers=headers(place.hr))
        )
        assert late.status_code == 409
    for include, expected in ((False, 0), (True, 1)):
        listed = await async_client.get(
            DOCUMENTS,
            headers=headers(place.manager),
            params={"organisation_id": "gaa", "include_withdrawn": include},
        )
        assert listed.json()["count"] == expected


async def test_nobody_confirms_without_a_name(
    async_client: httpx.AsyncClient, db_async: AsyncSession, place: Place
) -> None:
    version_id = (await publish(async_client, place.hr, place.department)).json()[
        "version_id"
    ]
    await open_file(async_client, place.staff, version_id)
    await drop_name(db_async, place.staff)
    refused = await confirm(async_client, place.staff, version_id)
    assert refused.status_code == 409
    assert "name" in refused.json()["detail"]


async def test_what_cannot_be_published(
    async_client: httpx.AsyncClient, place: Place
) -> None:
    yesterday = (local_today() - timedelta(days=1)).isoformat()
    past = await publish(async_client, place.hr, place.department, due_on=yesterday)
    nobody = await publish(async_client, place.hr)
    fake = await publish(async_client, place.hr, place.department, file=b"<html>")
    assert past.status_code == nobody.status_code == fake.status_code == 400
    assert place.stored == []


async def test_a_failed_save_leaves_no_file_behind(
    async_client: httpx.AsyncClient, place: Place, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def fail(*_args: Any, **_kwargs: Any) -> int:
        raise RuntimeError("notifications are down")

    monkeypatch.setattr(service.hr_notifications, "read_sign_requested", fail)
    with pytest.raises(RuntimeError):
        await publish(async_client, place.hr, place.department)
    assert place.stored == place.removed
    assert len(place.stored) == 1


async def test_without_storage_the_answer_is_503(
    async_client: httpx.AsyncClient, place: Place, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def missing(**_kwargs: Any) -> None:
        raise StorageNotConfiguredError("no bucket")

    monkeypatch.setattr(documents_service, "_store_object", missing)
    refused = await publish(async_client, place.hr, place.department)
    assert refused.status_code == 503


async def test_another_organisation_sees_and_guesses_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession, place: Place
) -> None:
    document = (await publish(async_client, place.hr, everyone="true")).json()
    db_async.add(Organisation(id="other-rs", code="OTHERRS", name="Other"))
    await db_async.commit()
    department = await make_department(db_async, organisation_id="other-rs")
    outsider = await make_user(db_async)
    await make_employee(db_async, user=outsider, department_id=department.id)
    role, _ = await make_role_with_permission(db_async, *HR_KEYS)
    await assign_role(
        db_async,
        user=outsider,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="other-rs",
    )
    listed = await async_client.get(
        DOCUMENTS, headers=headers(outsider), params={"organisation_id": "gaa"}
    )
    assert listed.status_code == 403
    for target in (document["id"], str(uuid.uuid4())):
        for method, path in (
            ("GET", "readers"),
            ("GET", "download"),
            ("POST", "withdraw"),
            ("POST", "reminders"),
        ):
            answer = await async_client.request(
                method, f"{DOCUMENTS}/{target}/{path}", headers=headers(outsider)
            )
            assert answer.status_code == 404, path
            assert answer.json()["detail"] == "Document not found"
    assert (
        await open_file(async_client, outsider, document["version_id"])
    ).status_code == 404
