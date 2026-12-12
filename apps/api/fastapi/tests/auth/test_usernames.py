"""People choose their own username, and it is hard to change (#2680)."""

import uuid
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import usernames
from src.auth.models import HeldUsername, User, UserRoleLink
from src.auth.permissions import ALL_PERMISSION_KEYS
from src.exceptions import AppException
from src.utils.datetime import utc_now
from tests.factories import make_role_with_permission, make_user
from tests.organisations.support import headers_for

ME = "/api/v1/auth/users/me/username"
KEY = "user.username.change"


def _admin_url(user: User) -> str:
    return f"/api/v1/auth/admin/people/{user.id}/username"


async def _choose(client: httpx.AsyncClient, user: User, name: str) -> httpx.Response:
    return await client.put(ME, headers=headers_for(user), json={"username": name})


async def _support_agent(db: AsyncSession) -> User:
    agent = await make_user(db)
    role, _ = await make_role_with_permission(db, KEY)
    db.add(UserRoleLink(user_id=agent.id, role_id=role.id))
    await db.commit()
    return agent


# Rules ------------------------------------------------------------------------


def test_the_permission_key_is_in_the_catalogue() -> None:
    assert KEY in ALL_PERMISSION_KEYS


@pytest.mark.parametrize(
    "name",
    ["abc", "ada.lovelace", "ada_l", "a1b2c3", "k" * 30, "a.b.c", "a__b", "a._b"],
)
def test_good_names_pass(name: str) -> None:
    usernames.check_rules(name)


@pytest.mark.parametrize(
    "name",
    [
        "ab",
        "k" * 31,
        "1abc",
        ".abc",
        "_abc",
        "a..b",
        "has space",
        "dash-name",
        "Upper",
        "ünï",
        "emoji😀name",
        "name@host",
        "deleted-0123456789abcdef",
    ],
)
def test_bad_names_are_refused(name: str) -> None:
    with pytest.raises(AppException) as refused:
        usernames.check_rules(name)
    assert refused.value.status_code == 422


@pytest.mark.parametrize(
    "name", ["admin", "support", "barrels", "weather", "root", "system", "ad.min"]
)
def test_reserved_words_are_refused(name: str) -> None:
    with pytest.raises(AppException) as refused:
        usernames.check_rules(name)
    assert refused.value.status_code == 422


# Choosing ---------------------------------------------------------------------


async def test_an_existing_account_has_one_free_choice_and_suggestions(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    user.first_name, user.last_name = "Ada", "Lovelace"
    await db_async.commit()

    status = await async_client.get(ME, headers=headers_for(user))

    assert status.status_code == 200, status.text
    body = status.json()
    assert body["state"] == "first"
    assert body["can_change"] is True
    assert body["username"] == user.username
    assert body["suggestions"][0] == "ada.lovelace"
    assert 0 < len(body["suggestions"]) <= 5
    for name in body["suggestions"]:
        usernames.check_rules(name)


async def test_suggestions_skip_names_that_are_taken_or_held(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    other = await make_user(db_async)
    other.username = "Ada.Lovelace"
    user = await make_user(db_async)
    user.first_name, user.last_name = "Ada", "Lovelace"
    db_async.add(
        HeldUsername(
            username_lower="adalovelace",
            user_id=other.id,
            held_until=utc_now() + timedelta(days=5),
        )
    )
    await db_async.commit()

    body = (await async_client.get(ME, headers=headers_for(user))).json()

    assert "ada.lovelace" not in body["suggestions"]
    assert "adalovelace" not in body["suggestions"]
    assert body["suggestions"]


async def test_the_first_choice_is_saved_normalised_and_audited(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    old = user.username
    user_id = user.id

    saved = await _choose(async_client, user, "  Ada.Lovelace ")

    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert body["username"] == "ada.lovelace"
    assert body["state"] == "fix"
    assert body["can_change"] is True
    assert body["change_allowed_until"] is not None
    assert body["suggestions"] == []
    entry = await db_async.scalar(
        select(AuditEntry).where(
            AuditEntry.record_type == "username",
            AuditEntry.entity_id == str(user_id),
        )
    )
    assert entry is not None
    assert entry.action == "username_chosen"
    assert entry.actor_user_id == user_id
    change = next(c for c in entry.changes if c["field"] == "username")
    assert (change["old"], change["new"]) == (old, "ada.lovelace")


@pytest.mark.parametrize(
    ("name", "code"),
    [
        ("ab", 422),
        ("1ada", 422),
        ("ada..l", 422),
        ("ada-l", 422),
        ("k" * 31, 422),
        ("admin", 422),
        ("Support", 422),
        ("deleted-abc", 422),
    ],
)
async def test_a_bad_choice_is_refused_and_changes_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession, name: str, code: int
) -> None:
    user = await make_user(db_async)
    old = user.username

    refused = await _choose(async_client, user, name)

    assert refused.status_code == code, refused.text
    await db_async.refresh(user)
    assert user.username == old
    assert user.username_chosen_at is None


async def test_a_name_that_differs_only_in_case_is_taken(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    other = await make_user(db_async)
    other.username = "Kezia.M"
    await db_async.commit()
    user = await make_user(db_async)

    clash = await _choose(async_client, user, "kezia.m")

    assert clash.status_code == 409, clash.text


async def test_the_database_refuses_two_names_that_differ_only_in_case(
    db_async: AsyncSession,
) -> None:
    first = await make_user(db_async)
    second = await make_user(db_async)
    first.username = "Same.Name"
    await db_async.commit()
    second.username = "same.name"
    with pytest.raises(IntegrityError):
        await db_async.commit()
    await db_async.rollback()


async def test_keeping_the_current_name_confirms_the_first_choice(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    user.username = "keeper"
    await db_async.commit()

    saved = await _choose(async_client, user, "keeper")

    assert saved.status_code == 200, saved.text
    assert saved.json()["state"] == "fix"
    held = await db_async.scalar(select(HeldUsername))
    assert held is None


# Changing ---------------------------------------------------------------------


async def test_one_fix_is_allowed_inside_the_window_then_the_name_is_locked(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)

    assert (await _choose(async_client, user, "ada.l")).status_code == 200
    fixed = await _choose(async_client, user, "ada.lovelace")
    assert fixed.status_code == 200, fixed.text
    assert fixed.json()["state"] == "locked"
    assert fixed.json()["can_change"] is False

    third = await _choose(async_client, user, "ada.love")
    assert third.status_code == 403, third.text
    await db_async.refresh(user)
    assert user.username == "ada.lovelace"
    assert user.username_change_count == 1
    status = await async_client.get(ME, headers=headers_for(user))
    assert status.json()["state"] == "locked"
    assert status.json()["suggestions"] == []


async def test_the_window_closes_after_14_days(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    assert (await _choose(async_client, user, "ada.l")).status_code == 200
    await db_async.refresh(user)
    user.username_chosen_at = utc_now() - timedelta(days=14, minutes=1)
    await db_async.commit()

    late = await _choose(async_client, user, "ada.lovelace")

    assert late.status_code == 403, late.text
    status = await async_client.get(ME, headers=headers_for(user))
    assert status.json()["state"] == "locked"


async def test_the_window_is_still_open_on_day_13(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    assert (await _choose(async_client, user, "ada.l")).status_code == 200
    await db_async.refresh(user)
    user.username_chosen_at = utc_now() - timedelta(days=13)
    await db_async.commit()

    assert (await _choose(async_client, user, "ada.lovelace")).status_code == 200


async def test_an_old_name_is_held_for_90_days(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    owner = await make_user(db_async)
    other = await make_user(db_async)
    owner.username = old = "old.handle"
    await db_async.commit()
    assert (await _choose(async_client, owner, "ada.l")).status_code == 200

    held = await db_async.scalar(
        select(HeldUsername).where(HeldUsername.username_lower == old.lower())
    )
    assert held is not None
    assert timedelta(days=89) < held.held_until - utc_now() <= timedelta(days=90)
    other_id = other.id
    other.username = "someone.else"
    await db_async.commit()
    other = await db_async.get(User, other_id)
    assert other is not None

    squatter = await _choose(async_client, other, old)
    assert squatter.status_code == 409, squatter.text

    held.held_until = utc_now() - timedelta(seconds=1)
    await db_async.commit()
    released = await _choose(async_client, other, old)
    assert released.status_code == 200, released.text


async def test_a_person_can_go_back_to_their_own_held_name(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    user.username = "first.pick"
    await db_async.commit()
    assert (await _choose(async_client, user, "second.pick")).status_code == 200

    back = await _choose(async_client, user, "first.pick")

    assert back.status_code == 200, back.text
    assert back.json()["state"] == "locked"


async def test_the_legacy_profile_route_never_changes_a_username(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    user.username = "kezia.m"
    await db_async.commit()
    me = "/api/v1/auth/users/me"

    other = await async_client.patch(
        me, headers=headers_for(user), json={"username": "legacy.route"}
    )
    assert other.status_code == 400, other.text
    assert "PUT /auth/users/me/username" in other.json()["detail"]

    # A save that echoes the current name changes nothing and spends nothing.
    echo = await async_client.patch(
        me,
        headers=headers_for(user),
        json={"username": "Kezia.M", "first_name": "Kezia"},
    )
    assert echo.status_code == 200, echo.text
    await db_async.refresh(user)
    assert user.username == "kezia.m"
    assert user.username_chosen_at is None
    assert user.first_name == "Kezia"

    # And it never trips the lock of a person whose name is locked.
    assert (await _choose(async_client, user, "kezia.mi")).status_code == 200
    assert (await _choose(async_client, user, "kezia.mit")).status_code == 200
    assert (await _choose(async_client, user, "kezia.mitc")).status_code == 403
    locked_echo = await async_client.patch(
        me, headers=headers_for(user), json={"username": "kezia.mit"}
    )
    assert locked_echo.status_code == 200, locked_echo.text


# Support (admin) --------------------------------------------------------------


async def test_support_changes_a_locked_name_with_a_reason_and_an_audit_entry(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    agent = await _support_agent(db_async)
    target = await make_user(db_async)
    assert (await _choose(async_client, target, "ada.l")).status_code == 200
    assert (await _choose(async_client, target, "ada.lo")).status_code == 200
    assert (await _choose(async_client, target, "ada.lov")).status_code == 403
    agent_id, target_id = agent.id, target.id

    changed = await async_client.patch(
        _admin_url(target),
        headers=headers_for(agent),
        json={"username": "Ada.Lovelace", "reason": "Asked in the help desk"},
    )

    assert changed.status_code == 200, changed.text
    assert changed.json()["username"] == "ada.lovelace"
    assert changed.json()["previous_username"] == "ada.lo"
    await db_async.refresh(target)
    assert target.username == "ada.lovelace"
    assert target.username_change_count == 2
    held = await db_async.scalar(
        select(HeldUsername).where(HeldUsername.username_lower == "ada.lo")
    )
    assert held is not None
    entry = await db_async.scalar(
        select(AuditEntry).where(
            AuditEntry.action == "username_admin",
            AuditEntry.entity_id == str(target_id),
        )
    )
    assert entry is not None
    assert entry.actor_user_id == agent_id
    fields = {change["field"]: change for change in entry.changes}
    assert fields["username"]["old"] == "ada.lo"
    assert fields["username"]["new"] == "ada.lovelace"
    assert fields["reason"]["sensitive"] is True
    # The person stays locked: support's change is not a free choice.
    status = await async_client.get(ME, headers=headers_for(target))
    assert status.json()["state"] == "locked"


async def test_support_change_needs_the_permission(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    ordinary = await make_user(db_async)
    target = await make_user(db_async)
    old = target.username

    refused = await async_client.patch(
        _admin_url(target),
        headers=headers_for(ordinary),
        json={"username": "taken.over", "reason": "No right to do this"},
    )

    assert refused.status_code == 403, refused.text
    await db_async.refresh(target)
    assert target.username == old


async def test_support_change_validates_name_and_reason_and_clashes(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    agent = await _support_agent(db_async)
    target = await make_user(db_async)
    other = await make_user(db_async)
    other.username = "Held.Elsewhere"
    await db_async.commit()
    url = _admin_url(target)
    headers = headers_for(agent)

    for body, code in (
        ({"username": "admin", "reason": "Because I can"}, 422),
        ({"username": "bad name", "reason": "Because I can"}, 422),
        ({"username": "fine.name", "reason": "x"}, 422),
        ({"username": "held.elsewhere", "reason": "Case clash"}, 409),
    ):
        response = await async_client.patch(url, headers=headers, json=body)
        assert response.status_code == code, (body, response.text)
    missing = await async_client.patch(
        f"/api/v1/auth/admin/people/{uuid.UUID(int=0)}/username",
        headers=headers,
        json={"username": "fine.name", "reason": "No such person"},
    )
    assert missing.status_code == 404


async def test_a_superuser_holds_the_key_too(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    admin = await make_user(db_async, superuser=True)
    target = await make_user(db_async)

    changed = await async_client.patch(
        _admin_url(target),
        headers=headers_for(admin),
        json={"username": "by.boss.ada", "reason": "Support request"},
    )

    assert changed.status_code == 200, changed.text


@pytest.mark.real_step_up
async def test_support_change_needs_a_fresh_step_up(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    agent = await _support_agent(db_async)
    target = await make_user(db_async)
    old = target.username

    refused = await async_client.patch(
        _admin_url(target),
        headers=headers_for(agent),
        json={"username": "no.step.up", "reason": "Without stepping up"},
    )

    assert refused.status_code == 403, refused.text
    await db_async.refresh(target)
    assert target.username == old


async def test_the_legacy_admin_update_cannot_rename_a_person(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    admin = await make_user(db_async, superuser=True)
    target = await make_user(db_async)
    old = target.username

    refused = await async_client.patch(
        f"/api/v1/auth/users/{target.id}",
        headers=headers_for(admin),
        json={"username": "sneaky.rename"},
    )

    assert refused.status_code == 400, refused.text
    await db_async.refresh(target)
    assert target.username == old


# Cross-user access ------------------------------------------------------------


async def test_nobody_can_change_or_read_another_persons_username(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    mallory = await make_user(db_async)
    victim = await make_user(db_async)
    victim_name = victim.username
    victim_id = victim.id

    by_admin_route = await async_client.patch(
        _admin_url(victim),
        headers=headers_for(mallory),
        json={"username": "mallory.owns", "reason": "Trying it on"},
    )
    by_users_route = await async_client.patch(
        f"/api/v1/auth/users/{victim_id}",
        headers=headers_for(mallory),
        json={"username": "mallory.owns"},
    )
    own = await _choose(async_client, mallory, "mallory.x")
    anonymous = await async_client.put(ME, json={"username": "no.token"})

    assert by_admin_route.status_code == 403
    assert by_users_route.status_code == 403
    assert own.status_code == 200
    assert own.json()["username"] == "mallory.x"
    assert anonymous.status_code == 401
    victim = await db_async.get(User, victim_id)
    assert victim is not None
    await db_async.refresh(victim)
    assert victim.username == victim_name
    assert victim.username_chosen_at is None
    assert (await async_client.get(ME, headers=headers_for(victim))).json()[
        "username"
    ] == victim_name


async def test_new_sign_ups_get_a_name_that_follows_the_rules(
    db_async: AsyncSession,
) -> None:
    from src.auth import app_service

    for email in ("Kezia.M@example.com", "1234@example.com", "admin@example.com"):
        name = await app_service._unique_username(db_async, email)
        usernames.check_rules(name)


# Look-alikes and impersonation ------------------------------------------------


@pytest.mark.parametrize(
    "name",
    [
        "admin1",
        "adm1n",
        "supp0rt",
        "support.team",
        "barrels_support",
        "gms.admin",
        "sysadmin",
        "paYroll",
        "gms1",
        "gaa2",
        "cms2",
        "root1",
        "info1",
        "help2",
        "weather1",
        "ad.min",
        "a.d.m.i.n",
        "admln",
        "sysadmln",
        "securlty",
        "gaa.ops",
        "gms.forecast",
        "weather.gd",
        "gmsdesk",
        "gmssupport",
        "supportdesk",
        "babydoll.beauty",
        "ticketingsupport",
        "mel.gaa",
        "wipay.help",
        "cms",
        "staff",
        "official.ada",
        "5upport",
        "adrnin",
    ],
)
def test_impersonating_names_are_refused(name: str) -> None:
    with pytest.raises(AppException) as refused:
        usernames.check_rules(usernames.normalise(name))
    assert refused.value.status_code == 422


@pytest.mark.parametrize(
    "name",
    [
        "ada.lovelace",
        "teamwork",
        "kezia_m",
        "melissa",
        "rhonda.s",
        "mum",
        "mallory.me",
        "tom_help",
        "sam.info",
        "ann.hr",
        "joe.mail",
        "kim.owner",
        "carl.root",
        "mark.auth",
        "rose.grenada",
        "stefan.user",
        "billingsley",
        "supporter",
        "tomsecurity",
        "bookings_team",
    ],
)
def test_ordinary_names_still_pass(name: str) -> None:
    usernames.check_rules(name)


# Every write goes through the rules --------------------------------------------


async def test_the_staff_create_route_applies_the_rules(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    admin = await make_user(db_async, superuser=True)
    other = await make_user(db_async)
    other.username = "Taken.Name"
    db_async.add(
        HeldUsername(
            username_lower="held.name",
            user_id=other.id,
            held_until=utc_now() + timedelta(days=3),
        )
    )
    await db_async.commit()
    base = {
        "password": "a-long-enough-pass-1",
        "first_name": "New",
        "last_name": "Person",
    }

    async def create(username: str, email: str) -> httpx.Response:
        return await async_client.post(
            "/api/v1/auth/users",
            headers=headers_for(admin),
            json={**base, "username": username, "email": email},
        )

    assert (await create("support1", "a1@example.com")).status_code == 422
    assert (await create("bad name", "a2@example.com")).status_code == 422
    assert (await create("taken.name", "a3@example.com")).status_code == 409
    assert (await create("held.name", "a4@example.com")).status_code == 409
    ok = await create("New.Person", "a5@example.com")
    assert ok.status_code == 201, ok.text
    assert ok.json()["username"] == "new.person"
    again = await create("NEW.person", "a6@example.com")
    assert again.status_code == 409


async def test_a_unique_index_violation_on_create_is_a_409_not_a_500(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.auth import service
    from src.auth.schemas import UserCreate

    existing = await make_user(db_async)
    existing.username = "race.name"
    await db_async.commit()

    async def skip_check(*_args: object, **_kwargs: object) -> str:
        return "Race.Name".lower()

    monkeypatch.setattr(usernames, "require_creatable", skip_check)
    with pytest.raises(AppException) as clash:
        await service.create_user(
            session=db_async,
            user_create=UserCreate(
                email="race@example.com",
                username="race.name",
                password="a-long-enough-pass-1",
                first_name="R",
                last_name="N",
            ),
        )
    assert clash.value.status_code == 409


async def test_activation_create_applies_the_rules(db_async: AsyncSession) -> None:
    from src.auth import onboarding
    from src.auth.onboarding_schemas import ActivationAccountCreate

    admin = await make_user(db_async, superuser=True)
    for name, code in (("support.desk", 422), ("Fine.Name", None)):
        body = ActivationAccountCreate(
            email=f"{name}@example.com", username=name, first_name="A", last_name="B"
        )
        if code:
            with pytest.raises(AppException) as refused:
                await onboarding.create_account(db_async, admin, body)
            assert refused.value.status_code == code
        else:
            created = await onboarding.create_account(db_async, admin, body)
            assert created.username == "fine.name"
    clash = ActivationAccountCreate(
        email="other@example.com", username="FINE.name", first_name="A", last_name="B"
    )
    with pytest.raises(AppException) as taken:
        await onboarding.create_account(db_async, admin, clash)
    assert taken.value.status_code == 409


async def test_account_deletion_removes_the_rows_that_name_the_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    # The names stay unavailable without them: tests/auth/test_deleted_username_hold.py.
    from src.auth import service

    user = await make_user(db_async)
    user_id = user.id
    user.username = "old.handle"
    await db_async.commit()
    assert (await _choose(async_client, user, "new.handle")).status_code == 200
    mine = select(HeldUsername).where(HeldUsername.user_id == user_id)
    assert await db_async.scalar(mine) is not None

    await service.delete_user(session=db_async, user=user)

    assert await db_async.scalar(mine) is None


async def test_account_deletion_removes_the_migration_log_of_an_old_name(
    db_async: AsyncSession,
) -> None:
    # The migrations (#2680, #2693) keep the original name of an account they renamed.
    from src.auth import service
    from src.auth.models import UsernameRename

    user, other = await make_user(db_async), await make_user(db_async)
    user_id, other_id = user.id, other.id
    for account_id in (user_id, other_id):
        db_async.add(
            UsernameRename(
                user_id=account_id, original_username="Old.Name", renamed_to="old.name"
            )
        )
    await db_async.commit()

    await service.delete_user(session=db_async, user=user)

    left = set(await db_async.scalars(select(UsernameRename.user_id)))
    assert left == {other_id}


# Support route limits --------------------------------------------------------


async def test_support_cannot_rename_a_superuser_or_itself(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    agent = await _support_agent(db_async)
    boss = await make_user(db_async, superuser=True)
    boss_name = boss.username

    on_boss = await async_client.patch(
        _admin_url(boss),
        headers=headers_for(agent),
        json={"username": "boss.renamed", "reason": "Not allowed to"},
    )
    on_self = await async_client.patch(
        _admin_url(agent),
        headers=headers_for(agent),
        json={"username": "agent.renamed", "reason": "Not allowed to"},
    )
    by_boss = await async_client.patch(
        _admin_url(agent),
        headers=headers_for(boss),
        json={"username": "agent.by.boss", "reason": "A superuser may"},
    )

    assert on_boss.status_code == 403, on_boss.text
    assert on_self.status_code == 403, on_self.text
    assert by_boss.status_code == 200, by_boss.text
    await db_async.refresh(boss)
    assert boss.username == boss_name


async def test_audit_rows_mark_the_names_sensitive(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    assert (await _choose(async_client, user, "ada.l")).status_code == 200
    entry = await db_async.scalar(
        select(AuditEntry).where(AuditEntry.record_type == "username")
    )
    assert entry is not None
    assert all(c["sensitive"] for c in entry.changes if c["field"] == "username")


# Concurrency -------------------------------------------------------------------


async def test_concurrent_choices_are_decided_one_at_a_time(
    db_async: AsyncSession,
) -> None:
    import asyncio

    from src.database import async_session_factory

    user = await make_user(db_async)
    user_id = user.id

    async def attempt(name: str) -> str:
        async with async_session_factory() as session:
            person = await session.get(User, user_id)
            assert person is not None
            try:
                await usernames.choose_own(session=session, user=person, raw=name)
            except AppException as refused:
                return str(refused.status_code)
            return "ok"

    results = await asyncio.gather(*(attempt(f"racer.{n}") for n in range(4)))

    # The free choice and the one fix: two succeed, the rest are locked out.
    assert sorted(results) == ["403", "403", "ok", "ok"]
    await db_async.refresh(user)
    assert user.username_change_count == 1


async def test_concurrent_requests_for_one_name_give_one_winner(
    db_async: AsyncSession,
) -> None:
    import asyncio

    from src.database import async_session_factory

    first, second = await make_user(db_async), await make_user(db_async)
    ids = [first.id, second.id]

    async def attempt(user_id: uuid.UUID) -> str:
        async with async_session_factory() as session:
            person = await session.get(User, user_id)
            assert person is not None
            try:
                await usernames.choose_own(
                    session=session, user=person, raw="contested.name"
                )
            except AppException as refused:
                return str(refused.status_code)
            return "ok"

    results = await asyncio.gather(*(attempt(i) for i in ids))

    assert sorted(results) == ["409", "ok"]


async def test_a_case_only_change_does_not_touch_the_held_table(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    user.username = "Mixed.Case"
    await db_async.commit()

    saved = await _choose(async_client, user, "mixed.case")

    assert saved.status_code == 200, saved.text
    assert await db_async.scalar(select(HeldUsername)) is None


# Migration ---------------------------------------------------------------------


async def test_the_migration_records_and_restores_renamed_clashes(
    db_async: AsyncSession,
) -> None:
    import importlib.util
    from pathlib import Path

    from sqlalchemy import text

    path = Path(__file__).parents[2] / "alembic/versions/2026-12-04_username_choice.py"
    spec = importlib.util.spec_from_file_location("username_choice_migration", path)
    assert spec is not None
    assert spec.loader is not None
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)

    early, late = await make_user(db_async), await make_user(db_async)
    late_id = late.id
    early.created_at = utc_now() - timedelta(days=2)
    late.created_at = utc_now() - timedelta(days=1)
    early.username = "Clash.Name"
    await db_async.commit()
    # DDL is transactional in PostgreSQL: the rollback at the end puts the index back.
    await db_async.execute(text("DROP INDEX uq_user_username_lower"))
    await db_async.execute(
        text('UPDATE "user" SET username = :n WHERE id = :i'),
        {"n": "clash.name", "i": late_id},
    )

    await db_async.execute(text(migration.RECORD_SQL))
    await db_async.execute(text(migration.DEDUPE_SQL))

    renamed = await db_async.scalar(
        text('SELECT username FROM "user" WHERE id = :i'), {"i": late_id}
    )
    original = await db_async.scalar(
        text("SELECT original_username FROM username_rename WHERE user_id = :i"),
        {"i": late_id},
    )
    assert renamed == f"clash.name_{str(late_id).replace('-', '')[:8]}"
    assert original == "clash.name"

    await db_async.execute(text(migration.RESTORE_SQL))
    restored = await db_async.scalar(
        text('SELECT username FROM "user" WHERE id = :i'), {"i": late_id}
    )
    assert restored == "clash.name"
    await db_async.rollback()


async def test_sign_up_names_skip_held_names(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.auth import app_service

    holder = await make_user(db_async)
    db_async.add(
        HeldUsername(
            username_lower="kezia_aaaaaa",
            user_id=holder.id,
            held_until=utc_now() + timedelta(days=5),
        )
    )
    await db_async.commit()
    suffixes = iter(["aaaaaa", "bbbbbb"])
    monkeypatch.setattr(app_service.secrets, "token_hex", lambda _n: next(suffixes))

    name = await app_service._unique_username(db_async, "kezia@example.com")

    assert name == "kezia_bbbbbb"


# No outer whitespace (#2693) -----------------------------------------------------
# The migration itself: tests/auth/test_trim_usernames_migration.py.

NO_BREAK_SPACE = chr(0xA0)


async def test_a_name_equal_after_trim_and_case_fold_is_refused_everywhere(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    owner = await make_user(db_async)
    owner.username = "Alice.M"
    db_async.add(
        HeldUsername(
            username_lower="held.name",
            user_id=owner.id,
            held_until=utc_now() + timedelta(days=3),
        )
    )
    await db_async.commit()
    asker, agent = await make_user(db_async), await _support_agent(db_async)
    asker_id, agent_id, asker_name = asker.id, agent.id, asker.username
    attempts = ("  ALICE.m\t", f"alice.m{NO_BREAK_SPACE}", "\n Held.Name ")

    for attempt in attempts:
        chosen = await _choose(async_client, asker, attempt)
        assert chosen.status_code == 409, chosen.text
        assert chosen.json()["detail"] == usernames.UNAVAILABLE_MESSAGE
    for attempt in attempts:
        with pytest.raises(AppException) as created:
            await usernames.require_creatable(db_async, attempt)
        person = await db_async.get(User, asker_id)
        actor = await db_async.get(User, agent_id)
        assert person is not None
        assert actor is not None
        with pytest.raises(AppException) as changed:
            await usernames.admin_change(
                session=db_async,
                actor=actor,
                user=person,
                raw=attempt,
                reason="asked for it",
            )
        # Lets go of the account row lock the refused change took.
        await db_async.rollback()
        for refusal in (created, changed):
            assert refusal.value.status_code == 409
            assert refusal.value.message == usernames.UNAVAILABLE_MESSAGE
    unchanged = await db_async.get(User, asker_id)
    assert unchanged is not None
    assert unchanged.username == asker_name


@pytest.mark.parametrize(
    "name", ["alice ", " alice", "alice\t", f"alice{NO_BREAK_SPACE}", "\nalice"]
)
async def test_the_database_refuses_a_name_with_outer_whitespace(
    db_async: AsyncSession, name: str
) -> None:
    user = await make_user(db_async)
    user_id = user.id
    user.username = name
    with pytest.raises(IntegrityError, match="username_trimmed"):
        await db_async.commit()
    await db_async.rollback()
    db_async.add(
        HeldUsername(
            username_lower=name,
            user_id=user_id,
            held_until=utc_now() + timedelta(days=3),
        )
    )
    with pytest.raises(IntegrityError, match="held_username_trimmed"):
        await db_async.commit()
    await db_async.rollback()


async def test_every_choice_is_stored_trimmed(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user, target = await make_user(db_async), await make_user(db_async)
    agent = await _support_agent(db_async)

    own = await _choose(async_client, user, f"  Mine.Now{NO_BREAK_SPACE}")
    await usernames.admin_change(
        session=db_async,
        actor=agent,
        user=target,
        raw="\tTheirs.Now ",
        reason="asked for it",
    )
    created = await usernames.require_creatable(db_async, " New.One\n")

    assert own.status_code == 200, own.text
    assert own.json()["username"] == "mine.now"
    await db_async.refresh(target)
    assert target.username == "theirs.now"
    assert created == "new.one"


async def test_a_held_name_is_stored_trimmed(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    user_id = user.id

    # ``old`` is whatever the account row holds; the held row gets the stored form.
    await usernames._hold_old_name(
        db_async, user_id=user_id, old=" Old.Name\t", new=" new.name ", now=utc_now()
    )
    await db_async.commit()

    held = set(
        await db_async.scalars(
            select(HeldUsername.username_lower).where(HeldUsername.user_id == user_id)
        )
    )
    assert held == {"old.name"}


async def test_a_rename_replaces_another_accounts_leftover_hold_on_the_old_name(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    # After the #2693 trim an older account can have the name a newer account still
    # holds (the newer one took the look-alike and renamed away). The hold is written
    # by name, so when the owner moves on, its hold replaces the leftover row.
    owner, squatter = await make_user(db_async), await make_user(db_async)
    owner_id, squatter_id = owner.id, squatter.id
    owner.username = "alice"
    leftover_until = utc_now() + timedelta(days=10)
    db_async.add(
        HeldUsername(
            username_lower="alice", user_id=squatter_id, held_until=leftover_until
        )
    )
    await db_async.commit()

    # While the owner has the name, the holder cannot take it back.
    refused = await _choose(async_client, squatter, "alice")
    moved = await _choose(async_client, owner, "alice.again")

    assert refused.status_code == 409, refused.text
    assert moved.status_code == 200, moved.text
    rows = (
        await db_async.execute(
            select(HeldUsername.user_id, HeldUsername.held_until).where(
                HeldUsername.username_lower == "alice"
            )
        )
    ).all()
    assert len(rows) == 1
    assert rows[0].user_id == owner_id
    assert rows[0].held_until > leftover_until + timedelta(days=70)
    # The name is the owner's to take back, and nobody else's.
    assert (await _choose(async_client, squatter, "alice")).status_code == 409


async def test_the_sync_create_path_stores_the_trimmed_name(
    db_async: AsyncSession,
) -> None:
    from fastapi.concurrency import run_in_threadpool
    from sqlalchemy.orm import Session

    from src.auth import service
    from src.auth.schemas import UserCreate
    from src.database import engine

    def create() -> str:
        with Session(engine) as session:
            created = service.create_user_sync(
                session=session,
                user_create=UserCreate(
                    email="sync.seed@example.com",
                    username=f"  Sync.Seed{NO_BREAK_SPACE}",
                    password="a-long-enough-pass-1",
                    first_name="Sync",
                    last_name="Seed",
                ),
            )
            return created.username

    assert await run_in_threadpool(create) == "sync.seed"
    stored = await db_async.scalar(
        select(User.username).where(User.email == "sync.seed@example.com")
    )
    assert stored == "sync.seed"
