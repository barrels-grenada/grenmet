"""Optional date of birth and the kid-safe defaults (#3425, ADR-0085 section 5)."""

from datetime import date, timedelta

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import dob, service
from src.auth.models import User, UserRoleLink
from src.auth.permissions import ALL_PERMISSION_KEYS
from src.auth.schemas import AccountProfileUpdate
from tests.factories import make_role_with_permission, make_user
from tests.organisations.support import headers_for

ME = "/api/v1/auth/users/me/profile"
READ = "user.date_of_birth.read"
OVERRIDE = "user.date_of_birth.override"


def _years_ago(years: int, extra_days: int = 0) -> date:
    today = dob.today_in_grenada()
    return today.replace(year=today.year - years) - timedelta(days=extra_days)


async def _put(client: httpx.AsyncClient, user: User, value: str | None):
    return await client.patch(
        ME, headers=headers_for(user), json={"date_of_birth": value}
    )


async def _staff(db: AsyncSession, *keys: str) -> User:
    agent = await make_user(db)
    role, _ = await make_role_with_permission(db, *keys)
    db.add(UserRoleLink(user_id=agent.id, role_id=role.id))
    await db.commit()
    return await make_user_reload(db, agent)


async def make_user_reload(db: AsyncSession, user: User) -> User:
    from tests.factories import _load_user_with_roles

    return await _load_user_with_roles(db, user.id)


def _admin(user: User) -> str:
    return f"/api/v1/auth/admin/people/{user.id}/date-of-birth"


async def _audit_rows(db: AsyncSession, user: User) -> list[AuditEntry]:
    result = await db.scalars(
        select(AuditEntry).where(
            AuditEntry.record_type == "date_of_birth",
            AuditEntry.entity_id == str(user.id),
        )
    )
    return list(result)


# Defaults ---------------------------------------------------------------------


def test_the_staff_keys_are_declared_global_and_privileged() -> None:
    from src.auth.permissions import DECLARED_PERMISSIONS

    for key in (READ, OVERRIDE):
        assert key in ALL_PERMISSION_KEYS
    risk = {p.key: p.risk for p in DECLARED_PERMISSIONS}
    assert risk[READ] == risk[OVERRIDE] == "privileged"


async def test_no_date_means_the_kid_safe_defaults(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    body = (await async_client.get(ME, headers=headers_for(user))).json()
    assert body["date_of_birth"] is None
    assert body["kid_safe_defaults"] is True
    assert body["date_of_birth_ever_set"] is False


async def test_under_13_keeps_the_defaults_and_13_ends_them() -> None:
    today = date(2026, 12, 10)
    user = User(date_of_birth=date(2013, 12, 10))
    assert dob.kid_safe_defaults(user, today=today) is False  # 13 today
    user.date_of_birth = date(2013, 12, 11)
    assert dob.kid_safe_defaults(user, today=today) is True  # 13 tomorrow
    user.date_of_birth = date(2000, 1, 1)
    assert dob.kid_safe_defaults(user, today=today) is False


async def test_age_uses_grenada_time_not_utc() -> None:
    from datetime import UTC, datetime

    # 02:00 UTC on 11 Dec is still 10 Dec at 22:00 in Grenada (UTC-4).
    moment = datetime(2026, 12, 11, 2, 0, tzinfo=UTC)
    assert dob.today_in_grenada(moment) == date(2026, 12, 10)


async def test_the_flag_follows_the_date_through_the_profile(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    adult = await _put(async_client, user, _years_ago(30).isoformat())
    assert adult.status_code == 200, adult.text
    assert adult.json()["kid_safe_defaults"] is False
    assert adult.json()["date_of_birth_ever_set"] is True
    child = await make_user(db_async)
    kid = await _put(async_client, child, _years_ago(8).isoformat())
    assert kid.json()["kid_safe_defaults"] is True


async def test_sign_up_never_asks_for_it(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    assert user.date_of_birth is None
    assert user.date_of_birth_ever_set is False


# Own changes -------------------------------------------------------------------


async def test_a_future_or_ancient_date_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    future = (dob.today_in_grenada() + timedelta(days=1)).isoformat()
    assert (await _put(async_client, user, future)).status_code == 422
    assert (await _put(async_client, user, "1899-12-31")).status_code == 422


async def test_a_later_date_is_allowed_and_an_earlier_one_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    first = _years_ago(20)
    assert (await _put(async_client, user, first.isoformat())).status_code == 200
    later = await _put(async_client, user, (first + timedelta(days=30)).isoformat())
    assert later.status_code == 200, later.text
    earlier = await _put(async_client, user, first.isoformat())
    assert earlier.status_code == 403
    assert "later" in earlier.json()["detail"]
    assert earlier.json()["code"] == dob.LATER_ONLY_CODE
    await db_async.refresh(user)
    assert user.date_of_birth == first + timedelta(days=30)


async def test_an_earlier_date_is_refused_even_when_still_under_13(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    start = _years_ago(8)
    assert (await _put(async_client, user, start.isoformat())).status_code == 200
    refused = await _put(async_client, user, (start - timedelta(days=1)).isoformat())
    assert refused.status_code == 403


async def test_a_refusal_saves_nothing_else_from_the_request(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    start = _years_ago(20)
    await _put(async_client, user, start.isoformat())
    refused = await async_client.patch(
        ME,
        headers=headers_for(user),
        json={"first_name": "Renamed", "date_of_birth": _years_ago(25).isoformat()},
    )
    assert refused.status_code == 403
    await db_async.refresh(user)
    assert user.first_name == "Test"


async def test_removal_is_allowed_and_returns_the_defaults(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    await _put(async_client, user, _years_ago(30).isoformat())
    removed = await _put(async_client, user, None)
    assert removed.status_code == 200, removed.text
    assert removed.json()["date_of_birth"] is None
    assert removed.json()["kid_safe_defaults"] is True
    assert removed.json()["date_of_birth_ever_set"] is True


async def test_a_re_add_after_removal_is_refused_and_the_marker_stays(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    await _put(async_client, user, _years_ago(30).isoformat())
    await _put(async_client, user, None)
    again = await _put(async_client, user, _years_ago(5).isoformat())
    assert again.status_code == 403
    assert "removed" in again.json()["detail"]
    await db_async.refresh(user)
    assert user.date_of_birth is None
    assert user.date_of_birth_ever_set is True


async def test_the_person_cannot_clear_the_marker(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    await _put(async_client, user, _years_ago(30).isoformat())
    await _put(async_client, user, None)
    forced = await async_client.patch(
        ME, headers=headers_for(user), json={"date_of_birth_ever_set": False}
    )
    assert forced.status_code == 422
    await db_async.refresh(user)
    assert user.date_of_birth_ever_set is True


async def test_own_changes_are_audited_without_the_date(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    first = _years_ago(20)
    await _put(async_client, user, first.isoformat())
    await _put(async_client, user, (first + timedelta(days=1)).isoformat())
    await _put(async_client, user, None)
    rows = await _audit_rows(db_async, user)
    assert sorted(r.action for r in rows) == ["added", "moved_later", "removed"]
    for row in rows:
        assert str(first.year) not in str(row.changes)
        assert first.isoformat() not in str(row.changes)


# Staff -------------------------------------------------------------------------


async def test_staff_override_sets_an_earlier_date_and_a_re_add(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    target = await make_user(db_async)
    agent = await _staff(db_async, OVERRIDE)
    await _put(async_client, target, _years_ago(10).isoformat())
    earlier = _years_ago(30)
    body = {"date_of_birth": earlier.isoformat(), "reason": "Birth certificate seen"}

    done = await async_client.put(_admin(target), headers=headers_for(agent), json=body)
    assert done.status_code == 200, done.text
    await db_async.refresh(target)
    assert target.date_of_birth == earlier

    await _put(async_client, target, None)
    readded = await async_client.put(
        _admin(target), headers=headers_for(agent), json=body
    )
    assert readded.status_code == 200, readded.text
    rows = await _audit_rows(db_async, target)
    assert {"staff_set", "staff_readded"} <= {r.action for r in rows}
    for row in rows:
        assert earlier.isoformat() not in str(row.changes)
        assert row.actor_user_id in {agent.id, target.id}


async def test_a_staff_first_add_is_audited_as_an_add(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    target = await make_user(db_async)
    agent = await _staff(db_async, OVERRIDE)
    done = await async_client.put(
        _admin(target),
        headers=headers_for(agent),
        json={"date_of_birth": "1990-01-01", "reason": "Birth certificate seen"},
    )
    assert done.status_code == 200, done.text
    rows = await _audit_rows(db_async, target)
    assert [r.action for r in rows] == ["staff_added"]


async def test_staff_cannot_reach_an_erased_account_or_a_superuser_without_being_one(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    reader = await _staff(db_async, READ, OVERRIDE)
    erased = await make_user(db_async)
    await service.delete_user(session=db_async, user=erased)
    body = {"date_of_birth": "1990-01-01", "reason": "Checked"}
    assert (
        await async_client.get(_admin(erased), headers=headers_for(reader))
    ).status_code == 404
    assert (
        await async_client.put(_admin(erased), headers=headers_for(reader), json=body)
    ).status_code == 404
    await db_async.refresh(erased)
    assert erased.date_of_birth is None

    boss = await make_user(db_async)
    boss.is_superuser = True
    await db_async.commit()
    assert (
        await async_client.get(_admin(boss), headers=headers_for(reader))
    ).status_code == 403
    assert (
        await async_client.put(_admin(boss), headers=headers_for(reader), json=body)
    ).status_code == 403


@pytest.mark.real_step_up
async def test_the_staff_view_needs_a_fresh_step_up(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    target = await make_user(db_async)
    reader = await _staff(db_async, READ)
    refused = await async_client.get(_admin(target), headers=headers_for(reader))
    assert refused.status_code == 403, refused.text
    assert not [r for r in await _audit_rows(db_async, target) if r.action == "viewed"]


async def test_staff_without_the_override_key_are_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    target = await make_user(db_async)
    reader = await _staff(db_async, READ)
    body = {"date_of_birth": "1990-01-01", "reason": "Checked"}
    denied = await async_client.put(
        _admin(target), headers=headers_for(reader), json=body
    )
    assert denied.status_code == 403
    nobody = await make_user(db_async)
    assert (
        await async_client.put(_admin(target), headers=headers_for(nobody), json=body)
    ).status_code == 403


async def test_staff_override_needs_a_reason_and_cannot_target_self(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    target = await make_user(db_async)
    agent = await _staff(db_async, OVERRIDE)
    no_reason = await async_client.put(
        _admin(target),
        headers=headers_for(agent),
        json={"date_of_birth": "1990-01-01", "reason": " "},
    )
    assert no_reason.status_code == 422
    own = await async_client.put(
        _admin(agent),
        headers=headers_for(agent),
        json={"date_of_birth": "1990-01-01", "reason": "Checked"},
    )
    assert own.status_code == 403


async def test_viewing_needs_the_read_key_and_is_audited_without_the_date(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    target = await make_user(db_async)
    born = _years_ago(40)
    await _put(async_client, target, born.isoformat())
    reader = await _staff(db_async, READ)
    overrider = await _staff(db_async, OVERRIDE)

    assert (
        await async_client.get(_admin(target), headers=headers_for(overrider))
    ).status_code == 403
    seen = await async_client.get(_admin(target), headers=headers_for(reader))
    assert seen.status_code == 200, seen.text
    assert seen.json()["date_of_birth"] == born.isoformat()
    rows = [r for r in await _audit_rows(db_async, target) if r.action == "viewed"]
    assert len(rows) == 1
    assert rows[0].actor_user_id == reader.id
    assert born.isoformat() not in str(rows[0].changes)


async def test_the_date_is_not_in_other_responses(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    target = await make_user(db_async)
    born = _years_ago(40)
    await _put(async_client, target, born.isoformat())
    me = await async_client.get("/api/v1/auth/users/me", headers=headers_for(target))
    assert born.isoformat() not in me.text
    assert "date_of_birth" not in me.text


# Deletion ----------------------------------------------------------------------


async def test_account_deletion_removes_the_date_and_keeps_only_the_marker(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    user.date_of_birth = _years_ago(30)
    user.date_of_birth_ever_set = True
    await db_async.commit()
    user_id = user.id

    await service.delete_user(session=db_async, user=user)

    gone = await db_async.get(User, user_id)
    assert gone is not None
    assert gone.date_of_birth is None
    assert gone.date_of_birth_ever_set is True


@pytest.mark.real_step_up
async def test_the_staff_override_needs_a_fresh_step_up(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    target = await make_user(db_async)
    agent = await _staff(db_async, OVERRIDE)
    refused = await async_client.put(
        _admin(target),
        headers=headers_for(agent),
        json={"date_of_birth": "1990-01-01", "reason": "Checked"},
    )
    assert refused.status_code == 403, refused.text
    await db_async.refresh(target)
    assert target.date_of_birth is None


async def test_the_staff_limit_counts_each_account_not_the_address(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.rate_limit import limiter

    monkeypatch.setattr(limiter, "enabled", True)
    first = await _staff(db_async, READ)
    second = await _staff(db_async, READ)
    target = await make_user(db_async)
    same_address = {"X-Forwarded-For": "203.0.113.7"}

    async def view(agent: User) -> int:
        response = await async_client.get(
            _admin(target), headers={**headers_for(agent), **same_address}
        )
        return response.status_code

    results = [await view(first) for _ in range(21)]
    assert results[:20] == [200] * 20
    assert results[20] == 429
    assert await view(second) == 200


async def test_a_self_edit_rereads_the_date_a_staff_correction_set_while_it_waited(
    db_async: AsyncSession,
) -> None:
    """The date read before the lock is stale: the lock re-reads it (#3443)."""
    user = await make_user(db_async)
    await db_async.execute(
        update(User).where(User.id == user.id).values(date_of_birth=_years_ago(20))
    )
    await db_async.commit()
    await db_async.refresh(user)
    # The staff correction lands after the person's request loaded the account.
    corrected = _years_ago(18)
    await db_async.execute(
        update(User)
        .where(User.id == user.id)
        .values(date_of_birth=corrected, date_of_birth_ever_set=True)
        .execution_options(synchronize_session=False)
    )
    # The loaded account still holds the stale date, as in the racing request.
    assert user.date_of_birth == _years_ago(20)
    with pytest.raises(dob.LaterOnlyError):
        await service.update_account_profile(
            session=db_async,
            user=user,
            profile_in=AccountProfileUpdate(date_of_birth=_years_ago(19)),
        )


async def test_a_deletion_between_the_read_and_the_write_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The target is read, then deleted by another session before the write. The write
    must see the deletion under the lock, answer 404 and leave no date (#3485)."""
    from src.database import async_session_factory

    target = await make_user(db_async)
    agent = await _staff(db_async, OVERRIDE)
    target_id = target.id
    real_get = AsyncSession.get
    deleted = False

    async def get_then_delete(self, entity, ident, *args, **kwargs):
        nonlocal deleted
        row = await real_get(self, entity, ident, *args, **kwargs)
        if entity is User and ident == target_id and not deleted:
            deleted = True
            async with async_session_factory() as other:
                gone = await other.get(User, target_id)
                assert gone is not None
                await service.delete_user(session=other, user=gone)
        return row

    monkeypatch.setattr(AsyncSession, "get", get_then_delete)
    response = await async_client.put(
        _admin(target),
        headers=headers_for(agent),
        json={"date_of_birth": "1990-01-01", "reason": "Checked"},
    )

    assert deleted
    assert response.status_code == 404, response.text
    await db_async.refresh(target)
    assert target.date_of_birth is None
    assert not target.date_of_birth_ever_set
    assert await _audit_rows(db_async, target) == []


async def test_the_staff_write_locks_the_account_before_it_writes(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    target = await make_user(db_async)
    agent = await _staff(db_async, OVERRIDE)
    events: list[str] = []
    real_refresh = AsyncSession.refresh
    real_staff_set = dob.staff_set

    async def spy_refresh(self, instance, *args, **kwargs):
        if isinstance(instance, User) and instance.id == target.id:
            events.append("lock" if kwargs.get("with_for_update") else "refresh")
        return await real_refresh(self, instance, *args, **kwargs)

    async def spy_staff_set(**kwargs):
        events.append("write")
        return await real_staff_set(**kwargs)

    monkeypatch.setattr(AsyncSession, "refresh", spy_refresh)
    monkeypatch.setattr(dob, "staff_set", spy_staff_set)
    done = await async_client.put(
        _admin(target),
        headers=headers_for(agent),
        json={"date_of_birth": "1990-01-01", "reason": "Checked"},
    )

    assert done.status_code == 200, done.text
    assert events.index("lock") < events.index("write")


async def test_the_staff_write_locks_superusers_before_the_account(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Global lock order (#3443): active superusers, then the account row."""
    from src.auth import superuser_invitation

    target = await make_user(db_async)
    agent = await _staff(db_async, OVERRIDE)
    events: list[str] = []
    real_refresh = AsyncSession.refresh
    real_lock = superuser_invitation.lock_active_superusers

    async def spy_refresh(self, instance, *args, **kwargs):
        if (
            isinstance(instance, User)
            and instance.id == target.id
            and kwargs.get("with_for_update")
        ):
            events.append("account")
        return await real_refresh(self, instance, *args, **kwargs)

    async def spy_lock(session):
        events.append("superusers")
        return await real_lock(session)

    monkeypatch.setattr(AsyncSession, "refresh", spy_refresh)
    monkeypatch.setattr(superuser_invitation, "lock_active_superusers", spy_lock)
    done = await async_client.put(
        _admin(target),
        headers=headers_for(agent),
        json={"date_of_birth": "1990-01-01", "reason": "Checked"},
    )

    assert done.status_code == 200, done.text
    assert events == ["superusers", "account"]
