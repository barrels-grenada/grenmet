"""A write that arrives after the account was deleted is refused, not saved.

Account deletion takes the account lock first and deletes the saved signature and the
leaderboard opt-ins. A signature upload or an opt-in that waited for that lock sees the
deleted account and refuses.
"""

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service
from src.exceptions import AppException
from src.hr.signatures import service as signatures
from src.hr.signatures.models import SavedSignature
from src.rewards_social import service as social
from src.rewards_social.models import LeaderboardOptIn
from src.rewards_social.schemas import RewardsLeaderboardOptInCreate
from tests.factories import make_user
from tests.hr.test_signatures import signature_data


async def test_a_signature_upload_after_the_deletion_is_refused(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    user_id = user.id
    await service.delete_user(session=db_async, user=user)

    with pytest.raises(AppException) as refused:
        await signatures.save_signature(db_async, user, signature_data())

    assert refused.value.status_code == 409
    await db_async.rollback()
    assert await db_async.get(SavedSignature, user_id) is None


async def test_a_leaderboard_opt_in_after_the_deletion_is_refused(
    db_async: AsyncSession,
) -> None:
    from src.rewards_social.models import ScopeKind

    user = await make_user(db_async)
    user_id = user.id
    await service.delete_user(session=db_async, user=user)

    with pytest.raises(AppException) as refused:
        await social.opt_in(
            db_async,
            user=user,
            kind=ScopeKind.ORGANISATION,
            scope_id="org_x",
            payload=RewardsLeaderboardOptInCreate(display_alias="Nutmeg"),
        )

    assert refused.value.status_code == 409
    await db_async.rollback()
    rows = await db_async.scalars(
        select(LeaderboardOptIn).where(LeaderboardOptIn.user_id == user_id)
    )
    assert list(rows) == []


async def test_a_sign_up_code_of_an_account_is_not_taken_by_its_address_key(
    db_async: AsyncSession,
) -> None:
    """Only sign-up codes with no account are deleted by key: a code that belongs to
    another account stays, even if its key was made from this address."""
    import uuid
    from datetime import timedelta

    from src.auth import app_service
    from src.auth.apps import all_apps
    from src.auth.modern_models import AuthChallenge
    from src.utils.datetime import utc_now

    user = await make_user(db_async)
    other = await make_user(db_async)
    key = app_service._challenge_key(f"code:{all_apps()[0].key}", user.email)
    db_async.add(
        AuthChallenge(
            token_hash=key,
            purpose=f"code:{all_apps()[0].key}",
            user_id=other.id,
            expires_at=utc_now() + timedelta(minutes=5),
            data={"code": uuid.uuid4().hex},
        )
    )
    await db_async.commit()

    await service.delete_user(session=db_async, user=user)
    db_async.expire_all()

    assert (
        await db_async.scalar(
            select(AuthChallenge.token_hash).where(AuthChallenge.token_hash == key)
        )
        == key
    )


async def test_a_message_that_waited_for_the_deletion_is_refused(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The person has a profile and is in the conversation. The account is deleted after
    the sender was let in and before the words are stored. The profile is taken as read
    before that, so nothing but the sender's own wait for the account can refuse."""
    from src.auth.models import User
    from src.database import async_session_factory
    from src.events import schemas
    from src.events.models import Message, Thread, ThreadParticipant
    from src.events.service import messaging, people

    user = await make_user(db_async)
    user_id = user.id
    await people.get_or_create_profile(db_async, user)
    thread = Thread(kind="group")
    db_async.add(thread)
    await db_async.flush()
    thread_id = thread.id
    db_async.add(ThreadParticipant(thread_id=thread_id, user_id=user_id))
    await db_async.commit()

    async def deleted_meanwhile(*_args: object) -> bool:
        async with async_session_factory() as other:
            gone = await other.get_one(User, user_id)
            await service.delete_user(session=other, user=gone)
        return True

    async def read_before(*_args: object) -> None:
        return None

    monkeypatch.setattr(messaging, "_can_send", deleted_meanwhile)
    monkeypatch.setattr(messaging, "get_or_create_profile", read_before)
    with pytest.raises(AppException) as refused:
        await messaging.send_message(
            db_async, user, thread_id, schemas.MessageCreate(body="Too late")
        )

    assert refused.value.status_code == 409
    await db_async.rollback()
    assert await db_async.scalar(select(Message.id)) is None


async def test_an_events_profile_made_after_the_deletion_is_refused(
    db_async: AsyncSession,
) -> None:
    from src.events.models import MemberProfile
    from src.events.service import people

    user = await make_user(db_async)
    user_id = user.id
    await service.delete_user(session=db_async, user=user)

    with pytest.raises(AppException) as refused:
        await people.get_or_create_profile(db_async, user)

    assert refused.value.status_code == 409
    await db_async.rollback()
    assert await db_async.get(MemberProfile, user_id) is None
