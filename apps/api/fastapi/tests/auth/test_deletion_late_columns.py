"""#3509: deletion clears phone, authenticator and device columns written mid-delete.

``delete_user`` reads the account row without a row lock, so a value committed
after that read and before the lock is invisible to it; an ORM assignment of
None over a stale None emits no UPDATE. Those columns are cleared in the Core
statement instead.
"""

from datetime import timedelta

import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from src.auth import service, superuser_invitation, usernames
from src.auth.models import User
from src.utils.datetime import utc_now
from tests.factories import make_user


async def test_deletion_clears_phone_and_mfa_columns_written_after_the_read(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    user = await make_user(db_async)
    user_id = user.id
    real = superuser_invitation.guard_last_superuser

    async def late_write(session: AsyncSession, *, target: User) -> None:
        bind = session.bind
        assert isinstance(bind, AsyncEngine)
        async with bind.connect() as other:
            await other.execute(
                update(User)
                .where(User.id == user_id)
                .values(
                    phone_e164="+14735550142",
                    phone_verified_at=utc_now() - timedelta(days=1),
                    totp_secret="v1:test-secret-ciphertext-01",
                    totp_enabled=True,
                    totp_last_step=12345,
                    mfa_recovery_hashes=["hash-one", "hash-two"],
                    known_device_keys=["Firefox on Linux"],
                    contact_phone="+14735550143",
                )
            )
            await other.commit()
        await real(session, target=target)

    monkeypatch.setattr(superuser_invitation, "guard_last_superuser", late_write)

    await service.delete_user(session=db_async, user=user)

    db_async.expire_all()
    gone = await db_async.get(User, user_id)
    assert gone is not None
    assert gone.phone_e164 is None
    assert gone.phone_verified_at is None
    assert gone.totp_secret is None
    assert gone.totp_enabled is False
    assert gone.totp_last_step is None
    assert gone.mfa_recovery_hashes == []
    assert gone.known_device_keys == []
    assert gone.contact_phone is None


async def test_deletion_clears_access_flags_written_after_the_read(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#3629: a reactivation committed mid-delete must not leave the row active.

    The account is already deactivated, so the ORM assignment of False over a stale
    False emits no UPDATE; the flags are cleared in the Core statement instead.
    """
    user = await make_user(db_async)
    user.is_active = False
    await db_async.commit()
    user_id = user.id
    real = usernames.lock_for_deletion

    async def late_write(session: AsyncSession, target: User) -> None:
        bind = session.bind
        assert isinstance(bind, AsyncEngine)
        async with bind.connect() as other:
            await other.execute(
                update(User)
                .where(User.id == user_id)
                .values(is_active=True, is_superuser=True, cms_access="publisher")
            )
            await other.commit()
        await real(session, target)

    monkeypatch.setattr(usernames, "lock_for_deletion", late_write)

    await service.delete_user(session=db_async, user=user)

    db_async.expire_all()
    gone = await db_async.get(User, user_id)
    assert gone is not None
    assert gone.is_active is False
    assert gone.is_superuser is False
    assert gone.cms_access == "none"


async def test_deletion_uses_the_address_read_after_the_wait_for_the_lock(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An address change committed while the deletion waited for the row lock is the
    address the deletion cleans: the tokens sent to the new address go, not only the old."""
    import uuid

    from sqlalchemy import select

    from src.auth.modern_models import AuthChallenge

    user = await make_user(db_async)
    user_id = user.id
    new_address = f"late-{uuid.uuid4().hex[:10]}@example.com"
    token_hash = uuid.uuid4().hex.ljust(64, "0")
    db_async.add(
        AuthChallenge(
            token_hash=token_hash,
            purpose="link",
            user_id=None,
            expires_at=utc_now() + timedelta(hours=1),
            data={"email": new_address},
        )
    )
    await db_async.commit()
    real = usernames.lock_for_deletion

    async def late_write(session: AsyncSession, target: User) -> None:
        bind = session.bind
        assert isinstance(bind, AsyncEngine)
        async with bind.connect() as other:
            await other.execute(
                update(User).where(User.id == user_id).values(email=new_address)
            )
            await other.commit()
        await real(session, target)

    monkeypatch.setattr(usernames, "lock_for_deletion", late_write)

    await service.delete_user(session=db_async, user=user)

    db_async.expire_all()
    assert (
        await db_async.scalar(
            select(AuthChallenge.token_hash).where(
                AuthChallenge.token_hash == token_hash
            )
        )
        is None
    )
