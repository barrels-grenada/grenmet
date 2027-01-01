from collections.abc import AsyncGenerator, Awaitable, Callable
from typing import Annotated

import asyncpg
from fastapi import Depends, Header
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.browser import BrowserUser
from src.auth.models import User
from src.auth.policy import has_permission, require_permission
from src.baseline.organisation_root import GAA_ORGANISATION_ID
from src.baseline.product_author import AuthorDep
from src.eregister.exceptions import RegisterDatabaseUnavailableError
from src.exceptions import AuthorizationError, NotFoundError
from src.organisations.dependencies import ORGANISATION_HEADER
from src.organisations.push_agents_router import UploadAgent, UploadDevice

from . import database


async def get_session() -> AsyncGenerator[AsyncSession]:
    try:
        session = database.create_session()
        if session is None:
            raise RegisterDatabaseUnavailableError()
        async with session:
            yield session
    except (
        SQLAlchemyError,
        asyncpg.PostgresError,
        asyncpg.InterfaceError,
        OSError,
    ) as exc:
        raise RegisterDatabaseUnavailableError() from exc


RegisterSession = Annotated[AsyncSession, Depends(get_session)]


async def station_device(binding_id: str, device: UploadAgent) -> UploadDevice:
    if device.purpose != "station_readings":
        raise AuthorizationError()
    if device.binding_id != binding_id:
        raise NotFoundError("Not found")
    return device


StationDevice = Annotated[UploadDevice, Depends(station_device)]


def key_holder(permission_key: str) -> Callable[[User], Awaitable[User]]:
    """The signed-in caller, refused (403) without ``permission_key``.

    Declared before ``RegisterSession`` on a route, the key is checked before the
    register is opened and before the request is validated, so a caller without the
    key sees 403, never 503 or 422 (#4346)."""

    async def holder(user: BrowserUser) -> User:
        require_permission(current_user=user, permission_key=permission_key)
        return user

    return holder


QmsReader = Annotated[User, Depends(key_holder("eregister.qms.read"))]
MissingHoursReader = Annotated[
    User, Depends(key_holder("eregister.missing_hours.read"))
]
MissingHoursRecoverer = Annotated[
    User, Depends(key_holder("eregister.missing_hours.recover"))
]
QcLimitsReader = Annotated[User, Depends(key_holder("eregister.qc_limits.read"))]
QcLimitsSetter = Annotated[User, Depends(key_holder("eregister.qc_limits.set"))]


async def get_public_session() -> AsyncGenerator[AsyncSession | None]:
    """Anonymous reads report an outage in their own shape, so no 503 here."""
    session = database.create_session()
    if session is None:
        yield None
    else:
        async with session:
            yield session


PublicRegisterSession = Annotated[AsyncSession | None, Depends(get_public_session)]


# A saved reading shows on the public weather site once accepted, and an imported
# one at once (``public.py``), so only register staff may record or read them. QC and
# senders already work the register, and their roles predate ``eregister.observe``, so
# they keep access.
REGISTER_ACCESS_KEYS = ("eregister.observe", "eregister.qc", "eregister.send")


def require_register_access(user: User) -> None:
    if not any(
        has_permission(current_user=user, permission_key=key)
        for key in REGISTER_ACCESS_KEYS
    ):
        # None held: logs the denial and raises the standard 403.
        require_permission(current_user=user, permission_key="eregister.observe")


async def _register_staff(user: BrowserUser) -> User:
    require_register_access(user)
    return user


# Checked before the register is opened, like ``key_holder``.
RegisterStaff = Annotated[User, Depends(_register_staff)]
ObservationAccepter = Annotated[
    User, Depends(key_holder("eregister.observations.accept"))
]
ObservationCorrecter = Annotated[
    User, Depends(key_holder("eregister.observations.correct"))
]
ObservationRejecter = Annotated[
    User, Depends(key_holder("eregister.observations.reject"))
]


async def require_climate_bulletin_author(
    author: AuthorDep,
    organisation: Annotated[str | None, Header(alias=ORGANISATION_HEADER)] = None,
) -> User:
    author.require_key("wxproducts.products.draft")
    author.require_kind("climate-bulletin")
    if organisation is not None and organisation.strip() != GAA_ORGANISATION_ID:
        raise NotFoundError("Not found")
    return author.user


ClimateBulletinAuthor = Annotated[User, Depends(require_climate_bulletin_author)]
