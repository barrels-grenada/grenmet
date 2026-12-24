"""Read and sign: publish, open, confirm, follow up, remind, withdraw (#1890)."""

import asyncio
import hashlib
import uuid
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import (
    RoleAssignmentScope,
    RolePermissionLink,
    User,
    UserRoleAssignment,
)
from src.auth.utils import create_access_token
from src.hr.documents import service as documents_service
from src.hr.documents.models import EmployeeDocument
from src.hr.models import Department, EmploymentRecord, Organisation
from src.hr.notifications import sweep_read_sign_newcomers
from src.hr.read_sign import service
from src.hr.read_sign.models import ReadSignDocument, ReadSignVersion
from src.notifications.models import Notification
from src.storage.service import StorageNotConfiguredError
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
from tests.utils.lock_waits import wait_until_blocked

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


async def test_the_history_is_for_whoever_follows_up_on_the_whole_audience(
    async_client: httpx.AsyncClient, place: Place
) -> None:
    """It names everybody who confirmed, so a manager of one department reads it only
    when no version ever went to another department."""
    both = (
        await publish(async_client, place.hr, place.department, place.elsewhere)
    ).json()
    everybody = (await publish(async_client, place.hr, everyone="true")).json()
    own = (await publish(async_client, place.hr, place.department)).json()
    narrowed = (await publish(async_client, place.hr, place.elsewhere)).json()
    for document in (both, everybody, narrowed):
        await open_file(async_client, place.colleague, document["version_id"])
        confirmed = await confirm(async_client, place.colleague, document["version_id"])
        assert confirmed.status_code == 200, confirmed.text
    # The newest version reaches only the manager's department, the first did not.
    again = await publish(
        async_client,
        place.hr,
        place.department,
        path=f"{DOCUMENTS}/{narrowed['id']}/versions",
    )
    assert again.status_code == 201, again.text

    async def history(user: User, document: dict[str, Any]) -> httpx.Response:
        return await async_client.get(
            f"/api/v1/audit/read_sign_document/{document['id']}", headers=headers(user)
        )

    for document in (both, everybody, narrowed):
        refused = await history(place.manager, document)
        assert refused.status_code == 403, refused.text
        assert str(place.colleague.id) not in refused.text
        seen = await history(place.hr, document)
        assert seen.status_code == 200, seen.text
        [entry] = [e for e in seen.json()["data"] if e["action"] == "confirm"]
        assert entry["actor_user_id"] == str(place.colleague.id)
        assert entry["actor_name"] == "Test User"
    assert (await history(place.manager, own)).status_code == 200
    for user in (place.staff, place.colleague):
        assert (await history(user, own)).status_code == 403


async def test_counts_and_readers_follow_the_same_departments(
    async_client: httpx.AsyncClient, db_async: AsyncSession, place: Place
) -> None:
    """Somebody who follows up on one department and only puts documents out to another
    counts the first one, and nothing for a document that reaches only the other."""
    role, _ = await make_role_with_permission(
        db_async, "hr.read_sign.publish", "hr.read_sign.withdraw"
    )
    await assign_role(
        db_async,
        user=place.manager,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=place.elsewhere.id,
    )
    both = (
        await publish(async_client, place.hr, place.department, place.elsewhere)
    ).json()
    other = (await publish(async_client, place.hr, place.elsewhere)).json()
    await open_file(async_client, place.colleague, both["version_id"])
    await confirm(async_client, place.colleague, both["version_id"])
    listed = await async_client.get(
        DOCUMENTS, headers=headers(place.manager), params={"organisation_id": "gaa"}
    )
    counts = {
        item["id"]: (item["needed"], item["confirmed"])
        for item in listed.json()["data"]
    }
    assert counts == {both["id"]: (1, 0), other["id"]: (None, None)}
    readers = await async_client.get(
        f"{DOCUMENTS}/{both['id']}/readers", headers=headers(place.manager)
    )
    assert [person["user_id"] for person in readers.json()["data"]] == [
        str(place.staff.id)
    ]


async def confirmations(
    client: httpx.AsyncClient, user: User, document_id: str, **params: Any
) -> httpx.Response:
    return await client.get(
        f"{DOCUMENTS}/{document_id}/confirmations",
        headers=headers(user),
        params=params,
    )


async def test_the_proof_stays_after_a_move_a_new_version_and_a_leaver(
    async_client: httpx.AsyncClient, db_async: AsyncSession, place: Place
) -> None:
    document = (
        await publish(async_client, place.hr, place.department, place.elsewhere)
    ).json()
    for person in (place.staff, place.colleague):
        await open_file(async_client, person, document["version_id"])
        done = await confirm(async_client, person, document["version_id"])
        assert done.status_code == 200, done.text
    # A new version for the other department only; one person moves, one leaves.
    await publish(
        async_client,
        place.hr,
        place.elsewhere,
        path=f"{DOCUMENTS}/{document['id']}/versions",
    )
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == place.staff.id)
        .values(department_id=place.elsewhere.id)
    )
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == place.colleague.id)
        .values(end_date=local_today() - timedelta(days=1))
    )
    await db_async.commit()

    newest = await confirmations(async_client, place.hr, document["id"])
    assert newest.status_code == 200, newest.text
    assert (newest.json()["version_number"], newest.json()["count"]) == (2, 0)
    assert [(v["number"], v["confirmed"]) for v in newest.json()["versions"]] == [
        (2, 0),
        (1, 2),
    ]
    first = await confirmations(
        async_client, place.hr, document["id"], version_number=1
    )
    assert {(c["signer_name"], c["department_name"]) for c in first.json()["data"]} == {
        ("Test User", place.department.name),
        ("Test User", place.elsewhere.name),
    }
    assert {c["user_id"] for c in first.json()["data"]} == {
        str(place.staff.id),
        str(place.colleague.id),
    }

    # The manager sees what was given in their own department, and only there.
    own = await confirmations(async_client, place.manager, document["id"])
    assert own.status_code == 200, own.text
    assert [v["number"] for v in own.json()["versions"]] == [1]
    assert [c["department_name"] for c in own.json()["data"]] == [place.department.name]
    for user, params in (
        (place.manager, {"version_number": 2}),
        (place.hr, {"version_number": 9}),
    ):
        hidden = await confirmations(async_client, user, document["id"], **params)
        assert hidden.status_code == 404, hidden.text
    staff = await confirmations(async_client, place.staff, document["id"])
    assert staff.status_code == 403


async def test_the_proof_names_the_account_behind_a_borrowed_name(
    async_client: httpx.AsyncClient, db_async: AsyncSession, place: Place
) -> None:
    """Somebody who takes a colleague's name, confirms and changes it back."""
    document = (await publish(async_client, place.hr, place.department)).json()
    await open_file(async_client, place.staff, document["version_id"])

    async def rename(first: str) -> None:
        await db_async.execute(
            update(User).where(User.id == place.staff.id).values(first_name=first)
        )
        await db_async.commit()

    await rename("Borrowed")
    done = await confirm(async_client, place.staff, document["version_id"])
    assert done.status_code == 200, done.text
    await rename("Real")
    proof = (await confirmations(async_client, place.hr, document["id"])).json()
    [given] = proof["data"]
    assert (given["signer_name"], given["account_name"]) == (
        "Borrowed User",
        "Real User",
    )
    assert given["user_id"] == str(place.staff.id)
    assert proof["versions"][0]["file_sha256"] == hashlib.sha256(PDF).hexdigest()


@pytest.mark.parametrize("action", ["publish", "withdraw", "remind"])
async def test_one_document_opens_for_a_holder_of_any_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession, place: Place, action: str
) -> None:
    holder = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, f"hr.read_sign.{action}")
    await assign_role(
        db_async,
        user=holder,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=place.department.id,
    )
    own = (await publish(async_client, place.hr, place.department)).json()
    other = (await publish(async_client, place.hr, place.elsewhere)).json()

    async def read(user: User, document: dict[str, Any]) -> httpx.Response:
        return await async_client.get(
            f"{DOCUMENTS}/{document['id']}", headers=headers(user)
        )

    seen = await read(holder, own)
    assert seen.status_code == 200, seen.text
    assert seen.json()[f"can_{action}"] is True
    # Who confirmed, and how many, needs the read key.
    assert (seen.json()["needed"], seen.json()["confirmed"]) == (None, None)
    assert (await read(holder, other)).status_code == 404
    assert (await read(place.staff, own)).status_code == 404
    assert (await read(place.hr, own)).json()["needed"] == 1


async def test_everybody_and_departments_together_are_refused(
    async_client: httpx.AsyncClient, place: Place
) -> None:
    refused = await publish(async_client, place.hr, place.department, everyone="true")
    assert refused.status_code == 400, refused.text
    assert place.stored == []


async def test_a_file_of_a_person_is_never_opened_as_a_document_to_sign(
    async_client: httpx.AsyncClient, db_async: AsyncSession, place: Place
) -> None:
    document = (await publish(async_client, place.hr, place.department)).json()
    await db_async.execute(
        update(EmployeeDocument)
        .where(EmployeeDocument.object_key == place.stored[0])
        .values(user_id=place.colleague.id)
    )
    await db_async.commit()
    opened = await open_file(async_client, place.staff, document["version_id"])
    followed = await async_client.get(
        f"{DOCUMENTS}/{document['id']}/download", headers=headers(place.hr)
    )
    assert opened.status_code == followed.status_code == 404


async def test_a_new_version_can_be_reminded_at_once(
    async_client: httpx.AsyncClient, db_async: AsyncSession, place: Place
) -> None:
    document = (await publish(async_client, place.hr, place.department)).json()
    path = f"{DOCUMENTS}/{document['id']}"
    for expected in (1, 0):
        reminded = await async_client.post(
            f"{path}/reminders", headers=headers(place.hr)
        )
        assert reminded.json() == {"waiting": 1, "reminded": expected}
    await publish(async_client, place.hr, place.department, path=f"{path}/versions")
    reminded = await async_client.post(f"{path}/reminders", headers=headers(place.hr))
    assert reminded.json() == {"waiting": 1, "reminded": 1}
    assert await told(db_async, place.staff, "read_sign.reminder") == 2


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


NEWCOMER = "read_sign.newcomer"


async def newcomer(
    db: AsyncSession,
    department: Department,
    *,
    entered: int = 0,
    starts: int | None = None,
) -> User:
    """Somebody entered ``entered`` days ago, first day ``starts`` days from today."""
    user = await make_user(db)
    employment = await make_employee(db, user=user, department_id=department.id)
    employment.created_at = utc_now() - timedelta(days=entered)
    if starts is not None:
        employment.start_date = local_today() + timedelta(days=starts)
    await db.commit()
    return user


async def put_out(
    client: httpx.AsyncClient, db: AsyncSession, place: Place, *, days_ago: int
) -> dict[str, Any]:
    response = await publish(client, place.hr, place.department)
    assert response.status_code == 201, response.text
    document: dict[str, Any] = response.json()
    await db.execute(
        update(ReadSignVersion)
        .where(ReadSignVersion.id == uuid.UUID(document["version_id"]))
        .values(published_at=utc_now() - timedelta(days=days_ago))
    )
    await db.commit()
    return document


async def withdraw(
    client: httpx.AsyncClient, place: Place, document: dict[str, Any]
) -> None:
    response = await client.post(
        f"{DOCUMENTS}/{document['id']}/withdraw", headers=headers(place.hr)
    )
    assert response.status_code == 200, response.text


async def sweep(db: AsyncSession) -> None:
    await sweep_read_sign_newcomers(db)
    await db.commit()


async def test_a_newcomer_gets_one_message_about_everything_that_waits(
    async_client: httpx.AsyncClient, db_async: AsyncSession, place: Place
) -> None:
    for _ in range(2):
        await put_out(async_client, db_async, place, days_ago=5)
    await withdraw(
        async_client, place, await put_out(async_client, db_async, place, days_ago=5)
    )
    person = await newcomer(db_async, place.department, entered=10, starts=0)
    other = await newcomer(db_async, place.elsewhere, entered=10, starts=0)
    await sweep(db_async)
    await sweep(db_async)
    message = await db_async.scalar(
        select(Notification).where(
            Notification.recipient_user_id == person.id,
            Notification.event_key == NEWCOMER,
        )
    )
    assert message is not None
    assert message.title == "You have 2 documents to read and sign"
    assert await told(db_async, person, NEWCOMER) == 1
    # Nothing waits for the other department.
    assert await told(db_async, other, NEWCOMER) == 0

    # HR corrects the start date the next day: still one message.
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == person.id)
        .values(start_date=local_today() - timedelta(days=1))
    )
    await db_async.commit()
    await sweep(db_async)
    assert await told(db_async, person, NEWCOMER) == 1


@pytest.mark.parametrize(
    ("entered", "starts", "messages"),
    [
        pytest.param(20, 1, 0, id="starts-tomorrow"),
        pytest.param(20, 0, 1, id="starts-today"),
        pytest.param(20, -4, 1, id="job-missed-days"),
        pytest.param(65, -60, 0, id="long-employed"),
        pytest.param(0, -60, 1, id="entered-late"),
        pytest.param(0, None, 1, id="no-start-date"),
    ],
)
async def test_the_message_comes_on_the_first_day(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    place: Place,
    entered: int,
    starts: int | None,
    messages: int,
) -> None:
    await put_out(async_client, db_async, place, days_ago=70)
    person = await newcomer(db_async, place.department, entered=entered, starts=starts)
    await sweep(db_async)
    assert await told(db_async, person, NEWCOMER) == messages


async def test_no_newcomer_message_when_nothing_waits(
    async_client: httpx.AsyncClient, db_async: AsyncSession, place: Place
) -> None:
    await withdraw(
        async_client, place, await put_out(async_client, db_async, place, days_ago=5)
    )
    read = await put_out(async_client, db_async, place, days_ago=5)
    person = await newcomer(db_async, place.department, entered=10, starts=0)
    await open_file(async_client, person, read["version_id"])
    confirmed = await confirm(async_client, person, read["version_id"])
    assert confirmed.status_code == 200, confirmed.text
    # Put out after the first day began: the audience was told of it at once.
    await publish(async_client, place.hr, place.department)
    await sweep(db_async)
    assert await told(db_async, person, NEWCOMER) == 0
    assert await told(db_async, person, "read_sign.requested") == 1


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


@pytest.mark.parametrize("lost", ["assignment", "key", "superuser", "account"])
@pytest.mark.parametrize("new_version", [False, True])
async def test_access_lost_during_the_upload_stops_the_publication(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    place: Place,
    monkeypatch: pytest.MonkeyPatch,
    lost: str,
    new_version: bool,
) -> None:
    role, _ = await make_role_with_permission(db_async, "hr.read_sign.publish")
    by_flag = lost in {"superuser", "account"}
    publisher = await make_user(db_async, superuser=by_flag)
    for department in () if by_flag else (place.department, place.elsewhere):
        await assign_role(
            db_async,
            user=publisher,
            role=role,
            scope=RoleAssignmentScope.DEPARTMENT,
            department_id=department.id,
        )
    path = DOCUMENTS
    if new_version:
        first = await publish(async_client, publisher, place.department)
        assert first.status_code == 201, first.text
        path = f"{DOCUMENTS}/{first.json()['id']}/versions"
    place.stored.clear()

    async def store(**kwargs: Any) -> None:
        place.stored.append(kwargs["key"])
        changes = {
            "assignment": delete(UserRoleAssignment).where(
                UserRoleAssignment.user_id == publisher.id,
                UserRoleAssignment.department_id == place.elsewhere.id,
            ),
            "key": delete(RolePermissionLink).where(
                RolePermissionLink.role_id == role.id
            ),
            "superuser": update(User)
            .where(User.id == publisher.id)
            .values(is_superuser=False),
            "account": update(User)
            .where(User.id == publisher.id)
            .values(is_active=False),
        }
        # Another session makes the change, so the loaded account does not hear of it.
        await db_async.execute(
            changes[lost], execution_options={"synchronize_session": False}
        )
        await db_async.commit()

    monkeypatch.setattr(documents_service, "_store_object", store)
    refused = await publish(
        async_client, publisher, place.department, place.elsewhere, path=path
    )
    assert refused.status_code == 403, refused.text
    assert await told(db_async, place.colleague, "read_sign.requested") == 0
    assert len(place.stored) == 1
    assert place.removed == place.stored


@pytest.mark.parametrize(
    ("change", "status"), [("new version", 409), ("withdrawal", 404)]
)
async def test_a_confirmation_waits_for_a_change_of_the_document(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    place: Place,
    change: str,
    status: int,
) -> None:
    document = (await publish(async_client, place.hr, place.department)).json()
    version_id = document["version_id"]
    await open_file(async_client, place.staff, version_id)
    file = await db_async.scalar(
        select(EmployeeDocument).where(EmployeeDocument.object_key == place.stored[0])
    )
    assert file is not None
    async with AsyncSession(bind=db_async.bind, expire_on_commit=False) as editing:
        held = await editing.scalar(
            select(ReadSignDocument)
            .where(ReadSignDocument.id == uuid.UUID(document["id"]))
            .with_for_update()
        )
        assert held is not None
        if change == "withdrawal":
            held.withdrawn_at, held.withdrawn_by = utc_now(), place.hr.id
        else:
            copy = EmployeeDocument(
                organisation_id=file.organisation_id,
                user_id=None,
                category=file.category,
                title=file.title,
                object_key=f"{file.object_key}-2",
                original_filename=file.original_filename,
                content_type=file.content_type,
                size_bytes=file.size_bytes,
            )
            editing.add(copy)
            await editing.flush()
            editing.add(
                ReadSignVersion(
                    document_id=held.id,
                    number=2,
                    employee_document_id=copy.id,
                    file_sha256="0" * 64,
                    due_on=local_today(),
                    everyone=True,
                    published_by=place.hr.id,
                )
            )
        await editing.flush()
        task = asyncio.create_task(confirm(async_client, place.staff, version_id))
        try:
            await wait_until_blocked()
            assert not task.done()
            await editing.commit()
            late = await asyncio.wait_for(task, 10)
        finally:
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
    assert late.status_code == status, late.text
    proof = await confirmations(
        async_client, place.hr, document["id"], version_number=1
    )
    assert proof.json()["count"] == 0


async def test_nobody_is_asked_before_their_first_day(
    async_client: httpx.AsyncClient, db_async: AsyncSession, place: Place
) -> None:
    person = await newcomer(db_async, place.department, starts=7)
    document = (await publish(async_client, place.hr, place.department)).json()
    version_id = document["version_id"]
    assert document["needed"] == 1  # the colleague who works there already
    assert await told(db_async, person, "read_sign.requested") == 0
    assert (await mine(async_client, person))["count"] == 0
    assert (await open_file(async_client, person, version_id)).status_code == 404
    assert (await confirm(async_client, person, version_id)).status_code == 404
    readers = await async_client.get(
        f"{DOCUMENTS}/{document['id']}/readers", headers=headers(place.hr)
    )
    assert [reader["user_id"] for reader in readers.json()["data"]] == [
        str(place.staff.id)
    ]

    # The first day comes: one message, and the document is theirs to confirm.
    await db_async.execute(
        update(ReadSignVersion).values(published_at=utc_now() - timedelta(days=2))
    )
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == person.id)
        .values(start_date=local_today())
    )
    await db_async.commit()
    await sweep(db_async)
    assert await told(db_async, person, NEWCOMER) == 1
    assert await told(db_async, person, "read_sign.requested") == 0
    assert (await open_file(async_client, person, version_id)).status_code == 307


@pytest.mark.parametrize(
    ("first", "last", "signed"),
    [("alex", "Smith", "alex Smith"), ("alex", "", "alex")],
)
async def test_the_signature_keeps_a_name_without_capitals(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    place: Place,
    first: str,
    last: str,
    signed: str,
) -> None:
    document = (await publish(async_client, place.hr, place.department)).json()
    await open_file(async_client, place.staff, document["version_id"])
    await db_async.execute(
        update(User)
        .where(User.id == place.staff.id)
        .values(first_name=first, last_name=last)
    )
    await db_async.commit()
    done = await confirm(async_client, place.staff, document["version_id"])
    assert done.status_code == 200, done.text
    assert done.json()["signer_name"] == signed
    proof = await confirmations(async_client, place.hr, document["id"])
    assert proof.json()["data"][0]["account_name"] == signed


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
            ("GET", ""),
            ("GET", "readers"),
            ("GET", "download"),
            ("POST", "withdraw"),
            ("POST", "reminders"),
        ):
            answer = await async_client.request(
                method,
                f"{DOCUMENTS}/{target}/{path}".rstrip("/"),
                headers=headers(outsider),
            )
            assert answer.status_code == 404, path
            assert answer.json()["detail"] == "Document not found"
    assert (
        await open_file(async_client, outsider, document["version_id"])
    ).status_code == 404
