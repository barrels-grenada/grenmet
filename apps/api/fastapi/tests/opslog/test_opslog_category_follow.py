"""Follow a category in an operations log (#1875)."""

from datetime import timedelta
from types import SimpleNamespace

import httpx
import pytest
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.auth import apps
from src.auth import service as auth_service
from src.auth.config import auth_settings
from src.auth.models import RoleAssignmentScope, User
from src.exceptions import AppException
from src.notifications import service as notification_service
from src.notifications.models import (
    Notification,
    NotificationDelivery,
    NotificationPreference,
    NotificationSetting,
)
from src.opslog import category_follow, outbox_handlers
from src.opslog.messages import CATEGORY_ENTRY_TOPIC
from src.opslog.models import OpsLogCategoryFollower, OpsLogEntry
from src.organisations.models import (
    MembershipGrant,
    OrganisationStatus,
    PlatformOrganisation,
)
from src.staff.models import Organisation
from tests.factories import assign_role, make_role_with_permission
from tests.opslog.test_opslog_outbox import _send
from tests.opslog.test_opslog_routes import API, World, _entry, _grant, _log, _world

pytestmark = pytest.mark.asyncio

assert outbox_handlers.category_entry is not None


async def _category(
    client: httpx.AsyncClient,
    world: World,
    log_id: str,
    name: str,
    parent: str | None = None,
) -> str:
    made = await client.post(
        f"{API}/logs/{log_id}/categories",
        headers=world.h(world.owner),
        json={"name": name, "parent_id": parent},
    )
    assert made.status_code == 201, made.text
    return str(made.json()["id"])


def _path(category_id: str) -> str:
    return f"{API}/categories/{category_id}/follow"


async def _follow(
    client: httpx.AsyncClient,
    world: World,
    category_id: str,
    following: bool = True,
    *,
    user: User | None = None,
) -> None:
    choice = {"following": following}
    response = await client.put(
        _path(category_id), headers=world.h(user or world.writer), json=choice
    )
    assert response.status_code == 200, response.text
    assert response.json() == choice


async def _setup(
    client: httpx.AsyncClient, db: AsyncSession, *, follow: bool = True
) -> tuple[World, str, str]:
    world = await _world(db)
    log_id = str((await _log(client, world))["id"])
    category = await _category(client, world, log_id, "Airside")
    if follow:
        await _follow(client, world, category)
    return world, log_id, category


async def _write(
    client: httpx.AsyncClient,
    world: World,
    log_id: str,
    category: str,
    *,
    private: bool = False,
    author: User | None = None,
) -> str:
    made = await _entry(
        client,
        world,
        log_id,
        author or world.owner,
        category_id=category,
        private=private,
        text="Inspection details",
    )
    assert made.status_code == 201, made.text
    return str(made.json()["id"])


async def _drain(db: AsyncSession, expected: int = 1) -> None:
    assert await outbox.drain(db, only_topics=[CATEGORY_ENTRY_TOPIC]) == expected


async def _notes(db: AsyncSession, world: World) -> list[Notification]:
    rows = await db.scalars(
        select(Notification).where(
            Notification.organisation_id == world.org_id,
            Notification.event_key == "opslog.category_entry",
        )
    )
    return list(rows)


async def _emails(db: AsyncSession, note: Notification) -> int:
    return (
        await db.scalar(
            select(func.count())
            .select_from(NotificationDelivery)
            .where(NotificationDelivery.notification_id == note.id)
        )
        or 0
    )


async def test_the_category_list_names_the_ones_i_follow(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, log_id, category = await _setup(async_client, db_async)
    child = await _category(async_client, world, log_id, "Runway", category)

    async def following(user: User) -> list[str]:
        response = await async_client.get(
            f"{API}/logs/{log_id}/categories", headers=world.h(user)
        )
        assert response.status_code == 200, response.text
        body = response.json()
        assert {row["id"] for row in body["data"]} == {category, child}
        return list(body["following"])

    # Only the direct choice, and only the caller's own.
    assert await following(world.writer) == [category]
    assert await following(world.owner) == []
    await _follow(async_client, world, category, following=False)
    assert await following(world.writer) == []


async def test_a_follower_is_told_of_a_new_entry(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, log_id, category = await _setup(async_client, db_async)
    await _write(async_client, world, log_id, category)
    assert await _notes(db_async, world) == []
    await _drain(db_async)
    [note] = await _notes(db_async, world)
    assert note.recipient_user_id == world.writer.id
    assert note.in_bell
    assert note.read_at is None
    assert await _emails(db_async, note) == 1
    org = await db_async.get(PlatformOrganisation, world.org_id)
    assert org is not None
    assert note.link_path == f"{apps.get_app('ops').url}/{org.slug}/log?log={log_id}"
    assert "Inspection details" not in note.title + note.body
    assert str(world.owner.id) not in note.title + note.body


async def test_following_a_parent_covers_subcategories(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, log_id, category = await _setup(async_client, db_async)
    child = await _category(async_client, world, log_id, "Runway", category)
    leaf = await _category(async_client, world, log_id, "Lights", child)
    other = await _category(async_client, world, log_id, "Terminal")
    for target in (child, leaf, other):
        await _write(async_client, world, log_id, target)
    await _drain(db_async, 3)
    notes = await _notes(db_async, world)
    assert {n.group_key for n in notes} == {child, leaf}
    assert all(n.recipient_user_id == world.writer.id for n in notes)


async def test_a_private_entry_tells_no_follower(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, log_id, category = await _setup(async_client, db_async)
    await _grant(db_async, world.org_id, world.writer, "opslog-supervisor")
    await _write(async_client, world, log_id, category, private=True)
    await _drain(db_async, 0)
    assert await _notes(db_async, world) == []


async def test_the_author_is_not_told(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, log_id, category = await _setup(async_client, db_async)
    await _write(async_client, world, log_id, category, author=world.writer)
    await _drain(db_async)
    assert await _notes(db_async, world) == []


async def test_a_role_of_the_settings_tells_nobody_who_does_not_follow(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, log_id, category = await _setup(async_client, db_async)
    await _follow(async_client, world, category, user=world.owner)
    db_async.add(Organisation(id=world.org_id, code=world.org_id, name="Airport"))
    await db_async.flush()
    role, _ = await make_role_with_permission(db_async)
    for user in (world.owner, world.plain):
        await assign_role(
            db_async,
            user=user,
            role=role,
            scope=RoleAssignmentScope.ALL,
            organisation_id=world.org_id,
        )
    db_async.add(
        NotificationSetting(
            organisation_id=world.org_id,
            event_key=CATEGORY_ENTRY_TOPIC,
            recipient_roles=[role.name],
        )
    )
    await db_async.commit()
    await _write(async_client, world, log_id, category, author=world.owner)
    await _drain(db_async)
    # The plain member holds the role but neither follows nor holds the read key.
    told = {note.recipient_user_id for note in await _notes(db_async, world)}
    assert told == {world.writer.id}


async def test_a_follower_without_the_read_key_is_not_told(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, log_id, category = await _setup(async_client, db_async)
    await _write(async_client, world, log_id, category)
    await db_async.execute(
        delete(MembershipGrant).where(MembershipGrant.organisation_id == world.org_id)
    )
    await db_async.commit()
    await _drain(db_async)
    assert await _notes(db_async, world) == []
    headers = world.h(world.writer)
    assert (await async_client.get(_path(category), headers=headers)).status_code == 403
    denied = await async_client.put(
        _path(category), headers=headers, json={"following": True}
    )
    assert denied.status_code == 403


async def test_a_follower_deleted_before_sending_is_not_told(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, log_id, category = await _setup(async_client, db_async)
    await _write(async_client, world, log_id, category)
    await auth_service.delete_user(session=db_async, user=world.writer)
    await db_async.commit()
    await _drain(db_async)
    assert await _notes(db_async, world) == []
    assert (
        await db_async.scalar(
            select(func.count())
            .select_from(OpsLogCategoryFollower)
            .where(OpsLogCategoryFollower.user_id == world.writer.id)
        )
        == 0
    )


async def test_a_deleted_account_cannot_follow(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, _, category = await _setup(async_client, db_async, follow=False)
    await auth_service.delete_user(session=db_async, user=world.writer)
    await db_async.commit()
    with pytest.raises(AppException) as refused:
        await category_follow.set_following(
            db_async,
            organisation_id=world.org_id,
            category_id=category,
            user_id=world.writer.id,
            following=True,
        )
    assert refused.value.status_code == 409
    await db_async.rollback()
    assert (
        await db_async.scalar(select(func.count(OpsLogCategoryFollower.user_id))) == 0
    )


async def test_repeats_fold_into_one_unread_notification(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, log_id, category = await _setup(async_client, db_async)
    child = await _category(async_client, world, log_id, "Runway", category)
    await _follow(async_client, world, child)
    for _ in range(2):
        await _write(async_client, world, log_id, child)
    await _drain(db_async, 2)
    [note] = await _notes(db_async, world)
    assert note.repeat_count == 2
    assert note.read_at is None
    assert note.group_key == child
    assert await _emails(db_async, note) == 1


async def test_another_organisations_category_is_404(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    _, _, category = await _setup(async_client, db_async)
    other = await _world(db_async)
    headers = other.h(other.owner)
    for path in (_path(category), _path("olc_missing")):
        assert (await async_client.get(path, headers=headers)).status_code == 404
        response = await async_client.put(
            path, headers=headers, json={"following": True}
        )
        assert response.status_code == 404


async def test_unfollow_stops_notifications(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, log_id, category = await _setup(async_client, db_async)
    await _write(async_client, world, log_id, category)
    await _follow(async_client, world, category, False)
    await _write(async_client, world, log_id, category)
    await _drain(db_async, 2)
    assert await _notes(db_async, world) == []


async def test_put_twice_changes_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, _, category = await _setup(async_client, db_async, follow=False)
    path = _path(category)
    headers = world.h(world.writer)
    assert (await async_client.get(path, headers=headers)).json() == {
        "following": False
    }
    created = select(OpsLogCategoryFollower.created_at).where(
        OpsLogCategoryFollower.category_id == category
    )
    await _follow(async_client, world, category)
    first = (await db_async.scalars(created)).one()
    await _follow(async_client, world, category)
    assert (await db_async.scalars(created)).one() == first
    assert (await async_client.get(path, headers=headers)).json() == {"following": True}
    assert (await async_client.get(path, headers=world.h(world.owner))).json() == {
        "following": False
    }
    for _ in range(2):
        await _follow(async_client, world, category, False)
    assert (await async_client.get(path, headers=headers)).json() == {
        "following": False
    }


async def test_a_fault_while_sending_does_not_lose_the_entry(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world, log_id, category = await _setup(async_client, db_async)

    async def fail(*_args: object, **_kwargs: object) -> int:
        raise RuntimeError("Delivery failed")

    with monkeypatch.context() as patch:
        patch.setattr(notification_service, "notify", fail)
        entry_id = await _write(async_client, world, log_id, category)
        await _drain(db_async, 0)
    entry = await db_async.get(OpsLogEntry, entry_id)
    assert entry is not None
    assert entry.text == "Inspection details"
    pending = (
        await db_async.scalars(
            select(outbox.Outbox).where(
                outbox.Outbox.topic == CATEGORY_ENTRY_TOPIC,
                outbox.Outbox.dedupe_key == entry_id,
            )
        )
    ).one()
    assert pending.status == "pending"
    assert pending.attempts == 1
    assert (
        await outbox.drain(
            db_async,
            only_topics=[CATEGORY_ENTRY_TOPIC],
            now=pending.next_attempt_at + timedelta(seconds=1),
        )
        == 1
    )
    [note] = await _notes(db_async, world)
    assert note.repeat_count == 1


async def test_automatic_entries_use_each_followers_channels(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, log_id, category = await _setup(async_client, db_async)
    await _follow(async_client, world, category, user=world.owner)
    for user, bell in ((world.owner, True), (world.writer, False)):
        db_async.add(
            NotificationPreference(
                user_id=user.id,
                event_key=CATEGORY_ENTRY_TOPIC,
                bell_enabled=bell,
                email_enabled=not bell,
            )
        )
    await db_async.commit()
    await _send(
        db_async,
        world.org_id,
        {"log_id": log_id, "category_id": category, "text": "Inspection"},
    )
    await _drain(db_async)
    notes = {n.recipient_user_id: n for n in await _notes(db_async, world)}
    assert notes[world.owner.id].in_bell
    assert await _emails(db_async, notes[world.owner.id]) == 0
    assert not notes[world.writer.id].in_bell
    assert await _emails(db_async, notes[world.writer.id]) == 1


async def test_moving_an_entry_sends_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, log_id, category = await _setup(async_client, db_async)
    other = await _category(async_client, world, log_id, "Terminal")
    await _follow(async_client, world, other)
    entry_id = await _write(async_client, world, log_id, category)
    changed = await async_client.patch(
        f"{API}/entries/{entry_id}",
        headers=world.h(world.owner),
        json={"category_id": other},
    )
    assert changed.status_code == 200, changed.text
    await _drain(db_async)
    assert await _notes(db_async, world) == []


async def test_a_late_follow_does_not_include_older_entries(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, log_id, category = await _setup(async_client, db_async, follow=False)
    await _write(async_client, world, log_id, category)
    await _follow(async_client, world, category)
    await _drain(db_async)
    assert await _notes(db_async, world) == []


async def test_suspending_the_organisation_stops_pending_notices(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world, log_id, category = await _setup(async_client, db_async)
    await _write(async_client, world, log_id, category)
    org = await db_async.get(PlatformOrganisation, world.org_id)
    assert org is not None
    org.status = OrganisationStatus.SUSPENDED.value
    await db_async.commit()
    await _drain(db_async)
    assert await _notes(db_async, world) == []


@pytest.mark.parametrize(
    ("environment", "url", "expected"),
    [
        ("local", "http://localhost:3044", "http://localhost:3044/airport/log?log=l1"),
        ("staging", "http://localhost:3044", None),
        ("staging", "https://ops.test", "https://ops.test/airport/log?log=l1"),
        ("staging", "", None),
    ],
)
async def test_a_local_address_never_goes_into_a_message(
    monkeypatch: pytest.MonkeyPatch, environment: str, url: str, expected: str | None
) -> None:
    monkeypatch.setattr(auth_settings, "ENVIRONMENT", environment)
    monkeypatch.setattr(apps, "get_app", lambda _key: SimpleNamespace(url=url))
    assert category_follow._log_link("airport", "l1") == expected
