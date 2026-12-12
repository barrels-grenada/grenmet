"""Visit and problem events, and the supervisor notice for a new problem (#2892)."""

from collections.abc import AsyncGenerator, Callable
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events, outbox
from src.dependencies import get_db
from src.janitorial import events as janitorial_events
from src.main import app
from src.notifications.models import Notification
from tests.events.roles import user_with_role

from .test_cleaner_api import WORK, _area_code, _roster
from .test_portal_api import BASE, MANAGER, Accounts
from .test_problems_api import REPORT, _public_body

pytestmark = pytest.mark.usefixtures("clock")

TOPIC = "event:notifications:janitorial.problem_reported"


@pytest.fixture(autouse=True)
async def main_database(
    api: Callable[..., httpx.AsyncClient], db_async: AsyncSession
) -> AsyncGenerator[None]:
    """The janitorial `api` fixture has no main database; events need one (set after it)."""
    del api

    async def main() -> AsyncGenerator[AsyncSession]:
        yield db_async

    app.dependency_overrides[get_db] = main
    integration_events.install()
    yield
    app.dependency_overrides.pop(get_db, None)


async def _supervisor(
    db: AsyncSession, accounts: Accounts, email: str, role: str | None
) -> UUID:
    user = await user_with_role(db, role)
    accounts.by_email[email] = user
    return user.id


async def _grant(
    api: Callable[..., httpx.AsyncClient], email: str, buildings: list[int]
) -> None:
    async with api(*MANAGER) as client:
        sent = await client.post(
            f"{BASE}/grants", json={"email": email, "buildingIds": buildings}
        )
    assert sent.status_code == 201, sent.text


async def _notified(db: AsyncSession) -> list[UUID]:
    rows = await db.scalars(
        select(Notification.recipient_user_id).where(
            Notification.event_key == "janitorial.problem_reported"
        )
    )
    return list(rows)


async def test_a_problem_report_notifies_only_supervisors_of_its_building(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts, db_async: AsyncSession
) -> None:
    ids = await _roster(api, accounts)
    terminal = await _supervisor(
        db_async, accounts, "t@gaa.example.com", "janitorial-supervisor"
    )
    tower = await _supervisor(
        db_async, accounts, "w@gaa.example.com", "janitorial-supervisor"
    )
    viewer = await _supervisor(
        db_async, accounts, "v@gaa.example.com", "janitorial-viewer"
    )
    await db_async.commit()
    await _grant(api, "t@gaa.example.com", [1])
    await _grant(api, "w@gaa.example.com", [2])
    await _grant(api, "v@gaa.example.com", [1])  # a grant, but no shifts.manage

    async with api(*WORK, user_id=ids["maria"]) as client:
        made = await client.post(f"{BASE}/me/problems", json=REPORT)
    assert made.status_code == 201, made.text
    assert await outbox.drain(db_async, only_topics={TOPIC}) == 1

    assert await _notified(db_async) == [terminal]  # not the tower's, not the viewer
    assert tower not in await _notified(db_async)
    assert viewer not in await _notified(db_async)
    notice = await db_async.scalar(select(Notification))
    assert notice is not None
    assert "Restrooms" in notice.title
    assert "Water on the floor" not in notice.body  # the words stay in the problem list


async def test_a_repeated_event_does_not_notify_twice(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts, db_async: AsyncSession
) -> None:
    ids = await _roster(api, accounts)
    sup = await _supervisor(
        db_async, accounts, "t@gaa.example.com", "janitorial-supervisor"
    )
    await db_async.commit()
    await _grant(api, "t@gaa.example.com", [1])
    async with api(*WORK, user_id=ids["maria"]) as client:
        made = await client.post(f"{BASE}/me/problems", json=REPORT)
    problem_id = UUID(made.json()["id"])
    await outbox.drain(db_async, only_topics={TOPIC})
    row = await db_async.scalar(
        select(outbox.Outbox).where(outbox.Outbox.topic == TOPIC)
    )
    assert row is not None
    # The same event arriving again on a new row tells nobody twice.
    await outbox.enqueue(
        db_async,
        topic=TOPIC,
        payload=dict(row.payload),
        dedupe_key=f"{problem_id}:again",
    )
    await db_async.commit()
    await outbox.drain(db_async, only_topics={TOPIC})
    assert await _notified(db_async) == [sup]


async def test_a_public_report_notifies_too(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.janitorial.work import problems_router

    async def allow(*_a: Any, **_k: Any) -> None:
        return None

    monkeypatch.setattr(problems_router, "require_turnstile", allow)
    await _roster(api, accounts)
    sup = await _supervisor(
        db_async, accounts, "t@gaa.example.com", "janitorial-supervisor"
    )
    await db_async.commit()
    await _grant(api, "t@gaa.example.com", [1])
    from .test_problems_api import _public

    sent = await _public(_public_body())
    assert sent.status_code in (200, 201, 202), sent.text
    await outbox.drain(db_async, only_topics={TOPIC})
    assert await _notified(db_async) == [sup]


async def test_event_payloads_hold_ids_and_labels_only(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ids = await _roster(api, accounts)
    token = await _area_code(api, 10)
    seen: list[tuple[str, dict[str, Any], str]] = []

    async def capture(
        _session: Any, *, event: str, data: Any, key: str, **_k: Any
    ) -> None:
        seen.append((event, data.model_dump(), key))

    monkeypatch.setattr(integration_events, "publish", capture)
    async with api(*WORK, user_id=ids["maria"]) as client:
        visit = (await client.post(f"{BASE}/me/visits", json={"qrToken": token})).json()
        problem = (await client.post(f"{BASE}/me/problems", json=REPORT)).json()
    by_event = {name: (data, key) for name, data, key in seen}
    visit_data, visit_key = by_event[janitorial_events.VISIT_RECORDED]
    assert visit_key == visit["id"]
    assert set(visit_data) == {
        "visit_id",
        "area_id",
        "area_code",
        "building_id",
        "shift_assignment_id",
        "started_at",
    }
    problem_data, problem_key = by_event[janitorial_events.PROBLEM_REPORTED]
    assert problem_key == problem["id"]
    assert problem_data["category"] == "spill"
    assert problem_data["building_id"] == 1
    assert "description" not in problem_data
    assert "Water" not in str(problem_data)


async def test_a_failed_publish_never_fails_the_cleaner(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ids = await _roster(api, accounts)

    async def broken(*_a: Any, **_k: Any) -> None:
        raise RuntimeError("outbox down")

    monkeypatch.setattr(integration_events, "publish", broken)
    async with api(*WORK, user_id=ids["maria"]) as client:
        made = await client.post(f"{BASE}/me/problems", json=REPORT)
        listed = (await client.get(f"{BASE}/me/problems")).json()
    assert made.status_code == 201
    assert [row["id"] for row in listed] == [made.json()["id"]]


async def test_a_deactivated_supervisor_is_not_notified(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts, db_async: AsyncSession
) -> None:
    from src.auth.models import User

    ids = await _roster(api, accounts)
    active = await _supervisor(
        db_async, accounts, "a@gaa.example.com", "janitorial-supervisor"
    )
    gone = await _supervisor(
        db_async, accounts, "g@gaa.example.com", "janitorial-supervisor"
    )
    user = await db_async.get(User, gone)
    assert user is not None
    user.is_active = False
    await db_async.commit()
    await _grant(api, "a@gaa.example.com", [1])
    await _grant(api, "g@gaa.example.com", [1])

    async with api(*WORK, user_id=ids["maria"]) as client:
        made = await client.post(f"{BASE}/me/problems", json=REPORT)
    assert made.status_code == 201, made.text
    assert await outbox.drain(db_async, only_topics={TOPIC}) == 1
    assert await _notified(db_async) == [active]


async def test_every_supervisor_of_the_building_is_told_exactly_once(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts, db_async: AsyncSession
) -> None:
    ids = await _roster(api, accounts)
    first = await _supervisor(
        db_async, accounts, "f@gaa.example.com", "janitorial-supervisor"
    )
    second = await _supervisor(
        db_async, accounts, "s@gaa.example.com", "janitorial-supervisor"
    )
    await db_async.commit()
    await _grant(api, "f@gaa.example.com", [1])
    await _grant(api, "s@gaa.example.com", [1])

    async with api(*WORK, user_id=ids["maria"]) as client:
        made = await client.post(f"{BASE}/me/problems", json=REPORT)
    assert made.status_code == 201, made.text
    await outbox.drain(db_async, only_topics={TOPIC})
    assert sorted(await _notified(db_async), key=str) == sorted(
        [first, second], key=str
    )


async def test_a_building_without_supervisors_gets_no_notice_and_no_error(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts, db_async: AsyncSession
) -> None:
    ids = await _roster(api, accounts)
    async with api(*WORK, user_id=ids["maria"]) as client:
        made = await client.post(f"{BASE}/me/problems", json=REPORT)
    assert made.status_code == 201, made.text
    assert await outbox.drain(db_async, only_topics={TOPIC}) == 1
    assert await _notified(db_async) == []


async def test_a_visit_tells_no_one(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts, db_async: AsyncSession
) -> None:
    ids = await _roster(api, accounts)
    await _supervisor(db_async, accounts, "t@gaa.example.com", "janitorial-supervisor")
    await db_async.commit()
    await _grant(api, "t@gaa.example.com", [1])
    token = await _area_code(api, 10)
    async with api(*WORK, user_id=ids["maria"]) as client:
        visit = await client.post(f"{BASE}/me/visits", json={"qrToken": token})
    assert visit.status_code in (200, 201), visit.text
    await outbox.drain(db_async)
    assert await db_async.scalar(select(Notification.id).limit(1)) is None


async def test_the_notice_holds_no_description_photo_link_or_contact(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts, db_async: AsyncSession
) -> None:
    ids = await _roster(api, accounts)
    await _supervisor(db_async, accounts, "t@gaa.example.com", "janitorial-supervisor")
    await db_async.commit()
    await _grant(api, "t@gaa.example.com", [1])
    async with api(*WORK, user_id=ids["maria"]) as client:
        made = await client.post(f"{BASE}/me/problems", json=REPORT)
    assert made.status_code == 201, made.text
    await outbox.drain(db_async, only_topics={TOPIC})
    notice = await db_async.scalar(select(Notification))
    assert notice is not None
    text = f"{notice.title} {notice.body}".lower()
    assert "water" not in text  # the description stays in the problem list
    assert "http" not in text
    assert "photo" not in text
    assert "@" not in text  # no reporter or supervisor email
