"""Browser consent is valid only during a live sign-in on this browser."""

import uuid
from collections.abc import Collection

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_deletion import AccountDeletion
from src.auth.models import Session, User
from src.auth.session_policy import can_unlock, end_reason
from src.exceptions import AppException

from .config import push_settings
from .models import StaffDevice
from .schemas import DeviceSubscription
from .service import PushDisabledError, PushTarget

MAX_DEVICES = 10


async def on_account_deleted(session: AsyncSession, deletion: AccountDeletion) -> None:
    await session.execute(
        delete(StaffDevice).where(StaffDevice.user_id == deletion.user_id)
    )


async def _signed_in(
    session: AsyncSession,
    people: Collection[uuid.UUID],
    device_id: uuid.UUID | None = None,
) -> list[StaffDevice]:
    """A locked staff sign-in still receives alerts until its absolute end."""
    query = (
        select(StaffDevice, Session)
        .join(
            Session,
            (Session.browser_id == StaffDevice.browser_id)
            & (Session.user_id == StaffDevice.user_id),
        )
        .where(StaffDevice.user_id.in_(people), Session.revoked_at.is_(None))
        .execution_options(populate_existing=True)
    )
    if device_id is not None:
        query = query.where(StaffDevice.id == device_id)
    active = set[StaffDevice]()
    for device, login in await session.execute(query):
        reason = end_reason(login)
        if reason is None or (reason == "idle" and can_unlock(login)):
            active.add(device)
    return list(active)


async def subscribe(
    session: AsyncSession,
    user_id: uuid.UUID,
    browser_id: uuid.UUID,
    body: DeviceSubscription,
) -> None:
    if not push_settings.enabled:
        raise PushDisabledError()
    if not await session.scalar(
        select(User.is_active).where(User.id == user_id).with_for_update()
    ):
        raise AppException("Sign in again.", 401)
    others = (
        await session.scalars(
            select(StaffDevice.id)
            .where(
                StaffDevice.user_id == user_id, StaffDevice.endpoint != body.endpoint
            )
            .order_by(StaffDevice.created_at, StaffDevice.id)
            .with_for_update()
        )
    ).all()
    if len(others) >= MAX_DEVICES:
        live = {d.id for d in await _signed_in(session, [user_id])}
        oldest = next((key for key in others if key not in live), None)
        if oldest is None:
            raise AppException("Turn off alerts on another device first.", 409)
        await session.execute(delete(StaffDevice).where(StaffDevice.id == oldest))
    statement = insert(StaffDevice).values(
        user_id=user_id,
        browser_id=browser_id,
        endpoint=body.endpoint,
        p256dh=body.keys.p256dh,
        auth=body.keys.auth,
    )
    await session.execute(
        statement.on_conflict_do_update(
            index_elements=[StaffDevice.endpoint], set_=dict(statement.excluded)
        )
    )
    await session.commit()


async def devices(
    session: AsyncSession, people: Collection[uuid.UUID]
) -> dict[uuid.UUID, list[uuid.UUID]]:
    result: dict[uuid.UUID, list[uuid.UUID]] = {}
    if people and push_settings.enabled:
        for device in await _signed_in(session, people):
            result.setdefault(device.user_id, []).append(device.id)
    return result


async def target(
    session: AsyncSession, user_id: uuid.UUID, device_id: uuid.UUID | None
) -> PushTarget | None:
    if not push_settings.enabled or device_id is None:
        return None
    for device in await _signed_in(session, [user_id], device_id):
        return PushTarget(
            id=device.id,
            endpoint=device.endpoint,
            p256dh=device.p256dh,
            auth=device.auth,
        )
    return None
