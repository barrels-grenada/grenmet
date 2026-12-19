"""What an app reads about a person, asked once on first use (ADR-0072 decision 2, #2541).

A self-service app (``scope="app"`` with ``self_signup``, except the account app,
which is the person's own account) receives the person's id, name and email and
never ``is_superuser``. Any other field it declares in
``AppDefinition.profile_fields`` reaches it only once the person granted it on
the consent screen at auth.barrels.gd.

The consent is stored on the open ``AppConnection``: ``consent_fields`` is the list
the screen showed, as its version (the app's ``profile_fields_revision``, which
only moves forward, and the list), and ``consented_at`` when. Each
ticked field gets an ``AppFieldGrant`` row. The person is asked again when the
app's declared list changes and after Leave (a new connection starts empty). Only
the person's own account session can give consent: the handoff carries the
answer and the redeem records it for the code's own account.
"""

import logging
import uuid
from collections.abc import Iterable, Sequence
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.app_connections import open_connection
from src.auth.apps import PROFILE_FIELD_MENU, AppDefinition, ProfileField, find_app
from src.auth.models import AppConnection, AppFieldGrant, User, UserImage
from src.auth.schemas import SessionUserPublic
from src.exceptions import AppException
from src.utils.datetime import utc_now

logger = logging.getLogger(__name__)

#: Shared with every self-service app without asking (ADR-0072 decision 2; email
#: stays a default until the API may stop sending it, see docs/api/auth-decisions.md).
DEFAULT_FIELDS: tuple[str, ...] = ("name", "email")
#: Stable ``code`` in the 409 body: show the consent screen, then hand off again.
CONSENT_REQUIRED_CODE = "app_consent_required"
#: The one app that is the person's own account and reads everything about them.
OWN_ACCOUNT_APP = "account"


def applies(app: AppDefinition) -> bool:
    """Whether this app gets the limited projection (and may ask for fields)."""
    return app.scope == "app" and app.self_signup and app.key != OWN_ACCOUNT_APP


def asks(app: AppDefinition) -> bool:
    """Whether a person must agree before this app's first use."""
    return applies(app) and bool(app.profile_fields)


def shown_fields(app: AppDefinition) -> list[str]:
    """The consent screen's list, from the registry: defaults, then declared fields."""
    if not applies(app):
        return []
    return [
        *DEFAULT_FIELDS,
        *(f for f in PROFILE_FIELD_MENU if f in app.profile_fields),
    ]


def version(app: AppDefinition) -> str | None:
    """The registry revision and the list the screen shows, as stored on the
    connection (``"2:name,email,photo"``). None: nothing asked.

    The revision only moves forward, so a list that returns to an earlier shape
    is still a new version and asks again."""
    if not asks(app):
        return None
    return f"{app.profile_fields_revision}:{','.join(shown_fields(app))}"


def consent_required_error(app: AppDefinition) -> AppException:
    """409 whose stable ``code`` sends auth.barrels.gd to the consent screen."""
    error = AppException(f"Check what {app.label} can see, then continue.", 409)
    error.extra = {"code": CONSENT_REQUIRED_CODE}
    return error


def check_answer(
    app: AppDefinition, fields: Sequence[str], shown_version: str
) -> list[ProfileField]:
    """Validate a consent screen's answer against the registry, before any code.

    A version other than the current one means the screen showed an old list, so the
    person is asked again (409). A field the app does not declare is refused (400).
    """
    if shown_version != version(app):
        raise consent_required_error(app)
    declared = set(app.profile_fields)
    if not set(fields) <= declared:
        raise AppException(f"{app.label} does not ask for that.", 400)
    return [f for f in PROFILE_FIELD_MENU if f in fields]


async def _open_connection(
    session: AsyncSession, user_id: uuid.UUID, app_key: str, *, lock: bool = False
) -> AppConnection | None:
    query = select(AppConnection).where(
        AppConnection.user_id == user_id,
        AppConnection.app_key == app_key,
        AppConnection.removed_at.is_(None),
    )
    if lock:
        query = query.with_for_update()
    return (await session.scalars(query)).first()


async def _granted(
    session: AsyncSession, connection_id: uuid.UUID
) -> list[AppFieldGrant]:
    return list(
        (
            await session.scalars(
                select(AppFieldGrant).where(
                    AppFieldGrant.connection_id == connection_id,
                    AppFieldGrant.withdrawn_at.is_(None),
                )
            )
        ).all()
    )


async def consent_required(
    session: AsyncSession, user: User, app: AppDefinition
) -> bool:
    """True while the person has not agreed to the app's current list."""
    if not asks(app):
        return False
    connection = await _open_connection(session, user.id, app.key)
    return connection is None or connection.consent_fields != version(app)


async def record(
    session: AsyncSession,
    *,
    user: User,
    app: AppDefinition,
    fields: Iterable[str],
    shown_version: str,
    source: str,
) -> None:
    """Store the person's answer on their open connection; the caller commits.

    Accepting consent connects the app (ADR-0072 decision 1), so a person whose
    access comes from an organisation gets a connection here too. Fields left
    unticked are withdrawn; ticked ones are granted once."""
    granted = check_answer(app, list(fields), shown_version)
    await open_connection(session, user_id=user.id, app_key=app.key, source=source)
    connection = await _open_connection(session, user.id, app.key, lock=True)
    if connection is None:  # opened just above, in this transaction
        raise AppException("Sign in again", 409)
    now = utc_now()
    previous = connection.consent_fields
    connection.consent_fields = shown_version
    connection.consented_at = now
    open_grants = await _granted(session, connection.id)
    before = sorted(grant.field for grant in open_grants)
    for grant in open_grants:
        if grant.field not in granted:
            grant.withdrawn_at = now
    for field_name in granted:
        if field_name not in before:
            # A concurrent answer may have granted it already: the partial unique
            # index keeps one open row, and the second insert does nothing.
            await session.execute(
                pg_insert(AppFieldGrant)
                .values(
                    id=uuid.uuid4(),
                    connection_id=connection.id,
                    field=field_name,
                    granted_at=now,
                    withdrawn_at=None,
                )
                .on_conflict_do_nothing(
                    index_elements=[AppFieldGrant.connection_id, AppFieldGrant.field],
                    index_where=AppFieldGrant.withdrawn_at.is_(None),
                )
            )
    await _audit(session, user, app, connection.id, previous, before, granted)
    logger.info(
        "App consent recorded", extra={"user_id": str(user.id), "area": app.key}
    )


async def _audit(
    session: AsyncSession,
    user: User,
    app: AppDefinition,
    connection_id: uuid.UUID,
    previous: str | None,
    before: list[str],
    granted: list[ProfileField],
) -> None:
    """One ``app_consent`` row per answer: field names and versions, no values."""
    from src.audit import service as audit

    audit.set_actor(session, user.id)
    await audit.record_change(
        session,
        entity_type="account",
        entity_id=str(user.id),
        record_type="app_consent",
        record_id=str(connection_id),
        action="app_consent",
        changes={
            "app": (None, app.key),
            "shown": (previous, version(app)),
            "granted": (",".join(before), ",".join(granted)),
        },
    )


async def granted_fields(
    session: AsyncSession, user_id: uuid.UUID, app: AppDefinition
) -> tuple[list[ProfileField], datetime | None, bool]:
    """Declared fields granted on the open connection, when consent was given, and
    whether the person must be asked (again)."""
    connection = await _open_connection(session, user_id, app.key)
    if connection is None:
        return [], None, asks(app)
    if asks(app) and connection.consent_fields != version(app):
        # Grants count only under the exact version the person answered: after
        # any change to the declared list the app reads nothing extra until the
        # person answers again (a removed and re-added field never comes back).
        return [], connection.consented_at, True
    rows = await _granted(session, connection.id)
    fields = {row.field for row in rows} & set(app.profile_fields)
    return (
        [f for f in PROFILE_FIELD_MENU if f in fields],
        connection.consented_at,
        False,
    )


async def session_user(
    session: AsyncSession, user: User, app_key: str | None
) -> SessionUserPublic:
    """The user projection a session of this app receives.

    Unchanged for staff apps, the account and unscoped sessions. A self-service app
    gets ``is_superuser`` false and only the declared fields the person granted."""
    projected = SessionUserPublic.model_validate(user, from_attributes=True)
    app = find_app(app_key)
    if app is None or not applies(app):
        return projected
    projected.is_superuser = False
    if not app.profile_fields:
        return projected
    fields, _, _ = await granted_fields(session, user.id, app)
    if "phone" in fields and user.phone_verified_at is not None:
        projected.phone = user.phone_e164
    if "photo" in fields:
        projected.has_photo = (
            await session.scalar(
                select(UserImage.id).where(UserImage.user_id == user.id)
            )
        ) is not None
    return projected
