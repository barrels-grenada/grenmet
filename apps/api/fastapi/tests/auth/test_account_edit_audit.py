"""Name, title and email edits leave one audit row each (#2906 slice 2).

The row sits under the account (``entity_type`` ``account``), names the actor, and
marks every value sensitive so a reader without ``audit.view_sensitive`` sees it
masked. An edit that changes nothing writes nothing.
"""

from datetime import timedelta

import pytest
from sqlalchemy import select, update

from src.audit import service as audit_service
from src.audit.models import AuditEntry
from src.auth import service, usernames
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.schemas import AccountProfileUpdate, UserUpdate, UserUpdateMe
from src.auth.service import update_account_profile, update_user_me
from src.auth.utils import create_access_token
from src.exceptions import AppException
from src.utils.datetime import utc_now
from tests.email_change_proof import code_for
from tests.factories import make_user
from tests.utils.utils import random_email


async def _rows(db, user, record_type):
    return list(
        (
            await db.scalars(
                select(AuditEntry).where(
                    AuditEntry.entity_type == "account",
                    AuditEntry.entity_id == str(user.id),
                    AuditEntry.record_type == record_type,
                )
            )
        ).all()
    )


async def test_profile_name_edit_is_audited_and_sensitive(db_async):
    user = await make_user(db_async)
    old_first = user.first_name
    await update_account_profile(
        session=db_async,
        user=user,
        profile_in=AccountProfileUpdate(first_name="Ada", middle_name="Jane"),
    )
    rows = await _rows(db_async, user, "account_profile")
    assert len(rows) == 1
    assert rows[0].actor_user_id == user.id
    by_field = {c["field"]: c for c in rows[0].changes}
    assert set(by_field) == {"first_name", "middle_name"}
    assert by_field["first_name"]["old"] == old_first
    assert by_field["first_name"]["new"] == "Ada"
    assert all(c["sensitive"] for c in rows[0].changes)


async def test_profile_save_that_changes_nothing_writes_no_row(db_async):
    user = await make_user(db_async)
    await update_account_profile(
        session=db_async,
        user=user,
        profile_in=AccountProfileUpdate(first_name=user.first_name),
    )
    assert await _rows(db_async, user, "account_profile") == []


async def test_phone_is_not_copied_into_the_profile_row(db_async):
    user = await make_user(db_async)
    await update_account_profile(
        session=db_async,
        user=user,
        profile_in=AccountProfileUpdate(phone="+14735550123"),
    )
    assert await _rows(db_async, user, "account_profile") == []


async def test_email_change_is_audited_and_sensitive(db_async):
    user = await make_user(db_async)
    old = user.email
    new = random_email()
    await update_user_me(
        session=db_async,
        current_user=user,
        user_in=UserUpdateMe(
            email=new, email_code=await code_for(db_async, user.id, new)
        ),
    )
    rows = await _rows(db_async, user, "account_email")
    assert len(rows) == 1
    (change,) = rows[0].changes
    assert change["field"] == "email"
    assert (change["old"], change["new"]) == (old, new)
    assert change["sensitive"] is True


async def test_me_update_of_name_is_audited_without_email_row(db_async):
    user = await make_user(db_async)
    await update_user_me(
        session=db_async,
        current_user=user,
        user_in=UserUpdateMe(first_name="Grace"),
    )
    assert len(await _rows(db_async, user, "account_profile")) == 1
    assert await _rows(db_async, user, "account_email") == []


async def _all_rows(db, user_id):
    db.expire_all()
    return list(
        (
            await db.scalars(
                select(AuditEntry).where(
                    AuditEntry.entity_type == "account",
                    AuditEntry.entity_id == str(user_id),
                    AuditEntry.record_type.in_(["account_profile", "account_email"]),
                )
            )
        ).all()
    )


async def test_title_edit_is_audited(db_async):
    user = await make_user(db_async)
    await update_account_profile(
        session=db_async, user=user, profile_in=AccountProfileUpdate(title="DR")
    )
    (row,) = await _all_rows(db_async, user.id)
    (change,) = row.changes
    assert change["field"] == "title"
    assert change["new"] == "DR"
    assert change["sensitive"] is True


async def test_email_and_name_edit_writes_one_row_for_each(db_async):
    user = await make_user(db_async)
    new = random_email()
    await update_user_me(
        session=db_async,
        current_user=user,
        user_in=UserUpdateMe(
            email=new,
            first_name="Grace",
            email_code=await code_for(db_async, user.id, new),
        ),
    )
    kinds = sorted(r.record_type for r in await _all_rows(db_async, user.id))
    assert kinds == ["account_email", "account_profile"]


async def test_a_reader_without_view_sensitive_sees_the_values_masked(db_async):
    user = await make_user(db_async)
    await update_account_profile(
        session=db_async,
        user=user,
        profile_in=AccountProfileUpdate(first_name="Ada"),
    )
    reader = await make_user(db_async)
    page = await audit_service.list_admin_entries(
        session=db_async, actor=reader, entity_type="account"
    )
    mine = [e for e in page.data if e.entity_id == str(user.id)]
    assert mine
    changes = [c for e in mine for c in e.changes]
    assert changes
    assert all(c.masked for c in changes)
    assert all(c.old is None and c.new is None for c in changes)
    admin = await make_user(db_async, superuser=True)
    seen = await audit_service.list_admin_entries(
        session=db_async, actor=admin, entity_type="account"
    )
    values = [
        c.new for e in seen.data if e.entity_id == str(user.id) for c in e.changes
    ]
    assert "Ada" in values


async def test_a_failed_commit_keeps_neither_the_edit_nor_its_audit_row(
    db_async, monkeypatch
):
    user = await make_user(db_async)
    user_id, first = user.id, user.first_name

    async def broken():
        raise RuntimeError("commit failed")

    monkeypatch.setattr(db_async, "commit", broken)
    with pytest.raises(RuntimeError):
        await update_account_profile(
            session=db_async,
            user=user,
            profile_in=AccountProfileUpdate(first_name="Lost"),
        )
    monkeypatch.undo()
    await db_async.rollback()
    assert await _all_rows(db_async, user_id) == []
    reloaded = await db_async.get(User, user_id)
    assert reloaded.first_name == first


async def test_deleting_the_account_redacts_the_edit_rows(db_async):
    user = await make_user(db_async)
    user_id = user.id
    new = random_email()
    await update_user_me(
        session=db_async,
        current_user=user,
        user_in=UserUpdateMe(
            email=new,
            first_name="Grace",
            email_code=await code_for(db_async, user.id, new),
        ),
    )
    await service.delete_user(session=db_async, user=user)
    rows = await _all_rows(db_async, user_id)
    assert len(rows) == 2
    for row in rows:
        for change in row.changes:
            assert change["old"] == usernames.REDACTED
            assert change["new"] == usernames.REDACTED
    # Fields, actors and times stay.
    assert {c["field"] for r in rows for c in r.changes} == {"email", "first_name"}
    assert all(r.actor_user_id == user_id for r in rows)


async def test_an_admin_edit_is_audited_under_the_admin(db_async):
    target = await make_user(db_async)
    admin = await make_user(db_async, superuser=True)
    target_id, admin_id = target.id, admin.id
    audit_service.set_actor(db_async, admin_id)
    await service.update_user(
        session=db_async,
        db_user=target,
        user_in=UserUpdate(first_name="Edited", last_name="Person"),
    )
    (row,) = await _all_rows(db_async, target_id)
    assert row.actor_user_id == admin_id
    assert {c["field"] for c in row.changes} == {"first_name", "last_name"}
    assert all(c["sensitive"] for c in row.changes)


async def test_patch_me_route_audits_the_edit(async_client, db_async):
    user = await make_user(db_async)
    user_id = user.id
    token = create_access_token(
        user_id,
        expires_delta=timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    response = await async_client.patch(
        "/api/v1/auth/users/me",
        json={"first_name": "Routed"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    (row,) = await _all_rows(db_async, user_id)
    assert row.actor_user_id == user_id
    assert row.changes[0]["new"] == "Routed"


async def test_hr_profile_patch_audits_a_name_and_title_edit(async_client, db_async):
    user = await make_user(db_async)
    user_id = user.id
    token = create_access_token(
        user_id,
        expires_delta=timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    response = await async_client.patch(
        "/api/v1/hr/profile/me",
        json={"profile": {"first_name": "Hrnamed", "title": "DR"}},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    (row,) = await _all_rows(db_async, user_id)
    assert row.record_type == "account_profile"
    assert row.actor_user_id == user_id
    assert {c["field"] for c in row.changes} == {"first_name", "title"}
    assert all(c["sensitive"] for c in row.changes)


async def test_an_edit_of_an_anonymised_account_is_refused(db_async):
    user = await make_user(db_async)
    await service.delete_user(session=db_async, user=user)
    with pytest.raises(AppException) as raised:
        await update_account_profile(
            session=db_async,
            user=user,
            profile_in=AccountProfileUpdate(first_name="Late"),
        )
    assert raised.value.status_code == 409
    with pytest.raises(AppException):
        await update_user_me(
            session=db_async,
            current_user=user,
            user_in=UserUpdateMe(first_name="Late"),
        )
    await db_async.refresh(user)
    assert user.first_name != "Late"


async def test_update_user_refuses_an_anonymised_account(db_async):
    user = await make_user(db_async)
    await service.delete_user(session=db_async, user=user)
    with pytest.raises(AppException) as raised:
        await service.update_user(
            session=db_async, db_user=user, user_in=UserUpdate(first_name="Late")
        )
    assert raised.value.status_code == 409
    await db_async.refresh(user)
    assert user.first_name != "Late"


async def test_hr_profile_save_without_a_name_refuses_an_anonymised_account(db_async):
    # No name or title key: the save used to skip the lock and the refusal (#3457).
    from src.hr import service as hr_service

    user = await make_user(db_async)
    await service.delete_user(session=db_async, user=user)
    with pytest.raises(AppException) as raised:
        await hr_service.update_profile_for_current_user(
            session=db_async,
            current_user=user,
            payload={"profile": {"phone": "+14735550123"}},
        )
    assert raised.value.status_code == 409


async def test_hr_profile_save_without_a_name_takes_the_account_lock(
    db_async, monkeypatch
):
    from src.hr import service as hr_service

    locked: list[object] = []
    real = service._lock_for_edit

    async def spy(session, user):
        locked.append(user.id)
        await real(session, user)

    monkeypatch.setattr(service, "_lock_for_edit", spy)
    user = await make_user(db_async)
    await hr_service.update_profile_for_current_user(
        session=db_async,
        current_user=user,
        payload={"profile": {"phone": "+14735550123"}},
    )
    assert locked == [user.id]


async def test_hr_save_for_a_new_user_holds_the_lock_to_the_final_commit(
    db_async, monkeypatch
):
    # A brand-new user has no profile, address or roster row; creating them used to
    # commit and release the account lock before the save finished (#3457).
    from src.hr import service as hr_service

    user = await make_user(db_async)
    events: list[str] = []
    real_lock = service._lock_for_edit
    real_commit = db_async.commit

    async def lock_spy(session, target):
        events.append("lock")
        await real_lock(session, target)

    async def commit_spy():
        events.append("commit")
        await real_commit()

    monkeypatch.setattr(service, "_lock_for_edit", lock_spy)
    real_read = hr_service.read_profile_for_user

    async def read_spy(**kwargs):
        events.append("read")
        return await real_read(**kwargs)

    monkeypatch.setattr(db_async, "commit", commit_spy)
    monkeypatch.setattr(hr_service, "read_profile_for_user", read_spy)
    await hr_service.update_profile_for_current_user(
        session=db_async,
        current_user=user,
        payload={
            "profile": {"phone": "+14735550123"},
            "address": {"city": "St George's"},
            "roster_preferences": {},
        },
    )
    assert events.count("lock") == 1
    assert events[events.index("lock") : events.index("read")] == ["lock", "commit"]


def test_edit_routes_declare_the_deleted_account_409():
    from src.main import app

    spec = app.openapi()
    for path, method in (
        ("/api/v1/auth/users/me", "patch"),
        ("/api/v1/auth/users/me/profile", "patch"),
        ("/api/v1/auth/users/{user_id}", "patch"),
        ("/api/v1/hr/profile/me", "patch"),
    ):
        responses = spec["paths"][path][method]["responses"]
        assert "409" in responses, path
        assert "deleted" in responses["409"]["description"], path


async def test_an_edit_reads_the_confirmation_together_with_the_address(
    db_async,
):
    """A new address starts unconfirmed, whatever the row said when it was first read."""
    user = await make_user(db_async, verified=False)
    user.email_verification_required = True
    await db_async.commit()
    await db_async.refresh(user)
    assert user.email_verified_at is None
    # Written to the row only; the loaded object keeps its earlier values.
    await db_async.execute(
        update(User)
        .where(User.id == user.id)
        .values(email_verified_at=utc_now(), email_verification_required=False)
        .execution_options(synchronize_session=False)
    )

    await service.update_user(
        session=db_async,
        db_user=user,
        user_in=UserUpdate(email=random_email()),
    )

    stored = (
        await db_async.execute(
            select(User.email_verified_at, User.email_verification_required).where(
                User.id == user.id
            )
        )
    ).one()
    assert tuple(stored) == (None, True)
