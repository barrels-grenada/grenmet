import hashlib
import logging
import uuid
from collections.abc import Collection, Iterable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import String, any_, exists, func, literal, or_, select, update
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src import recipients as recipient_policy
from src.auth import policy as auth_policy
from src.auth.models import Role, RoleAssignmentScope, User, UserRoleAssignment
from src.exceptions import AppException, NotFoundError
from src.pagination import PaginatedResponse
from src.push import staff
from src.utils import email_hash as email_hash_util
from src.utils.datetime import utc_now
from src.utils.email_hash import hash_email

from . import events, usefulness
from .config import notification_settings
from .models import (
    DEDUPE_KEY_MAX_LENGTH,
    DeliveryStatus,
    EmailSuppression,
    Notification,
    NotificationDelivery,
    NotificationOccurrence,
    NotificationPreference,
    NotificationSetting,
    NotificationSnooze,
    OutboundEmail,
    OutboundEmailStatus,
    SuppressionReason,
)
from .schemas import (
    SNOOZE_URGENT,
    NotificationParams,
    NotificationPreferencePublic,
    NotificationPreferenceUpdate,
    NotificationPublic,
    NotificationSettingPublic,
    NotificationSettingsPublic,
    NotificationSettingUpdate,
    NotificationSnoozeCreate,
    NotificationSnoozePublic,
    SnoozeRefused,
    UnreachableRecipientPublic,
    UnreadCountPublic,
)

logger = logging.getLogger(__name__)

MANAGE_PERMISSION = "notifications.manage"

# Outbox topic that sends one ``OutboundEmail`` row by id.
EMAIL_DELIVER = "email.deliver"


@dataclass(frozen=True)
class EffectiveSetting:
    enabled: bool
    email_enabled: bool
    roles: tuple[str, ...]
    title: str
    body: str
    params: dict[str, Any]


def _effective(
    event: events.EventDef, row: NotificationSetting | None
) -> EffectiveSetting:
    if row is None:
        return EffectiveSetting(
            enabled=True,
            email_enabled=True,
            roles=event.default_roles,
            title=event.title,
            body=event.body,
            params=dict(event.default_params),
        )
    # An urgent event is always on and always reaches its default roles, whatever
    # was saved (#4207); the saved roles only add to them.
    roles = tuple(row.recipient_roles)
    if event.urgent:
        roles = tuple(dict.fromkeys((*event.default_roles, *roles)))
    return EffectiveSetting(
        enabled=row.enabled or event.urgent,
        # notify() emails urgent and email_mutable=False events whatever was saved (#4246).
        email_enabled=row.email_enabled or event.urgent or not event.email_mutable,
        roles=roles,
        title=event.title if event.fixed_text else row.title_template or event.title,
        body=event.body if event.fixed_text else row.body_template or event.body,
        params={**event.default_params, **(row.params or {})},
    )


async def effective_setting(
    session: AsyncSession, organisation_id: str | None, event_key: str
) -> EffectiveSetting:
    event = events.get(event_key)
    row = None
    if organisation_id:
        row = await session.scalar(
            select(NotificationSetting).where(
                NotificationSetting.organisation_id == organisation_id,
                NotificationSetting.event_key == event_key,
            )
        )
    return _effective(event, row)


async def users_with_roles(
    session: AsyncSession,
    role_names: Iterable[str],
    *,
    organisation_id: str | None,
    department_id: str | None = None,
    department_ids: Collection[str] = (),
) -> set[uuid.UUID]:
    """Active holders of any of ``role_names`` whose grant covers the department.

    An ALL-scope grant covers the whole organisation; a DEPARTMENT grant only its
    department (``department_id``, or any of ``department_ids`` for an audience
    spread over several departments). SELF grants never make someone a recipient
    for other people.
    """
    names = list(role_names)
    if not names or organisation_id is None:
        return set()
    now = utc_now()
    scope = UserRoleAssignment.scope == RoleAssignmentScope.ALL
    covered = {*department_ids, *([department_id] if department_id else [])}
    if covered:
        scope = scope | (
            (UserRoleAssignment.scope == RoleAssignmentScope.DEPARTMENT)
            & UserRoleAssignment.department_id.in_(covered)
        )
    result = await session.execute(
        select(UserRoleAssignment)
        .join(Role, Role.id == UserRoleAssignment.role_id)
        .join(User, User.id == UserRoleAssignment.user_id)
        .where(
            Role.name.in_(names),
            UserRoleAssignment.organisation_id == organisation_id,
            UserRoleAssignment.effective_from <= now,
            UserRoleAssignment.effective_to.is_(None)
            | (UserRoleAssignment.effective_to > now),
            scope,
            User.is_active.is_(True),
        )
    )
    grants = list(result.scalars().all())
    live_ids = {
        assignment.id
        for assignment in await auth_policy.active_assignments_of(
            session=session, user_ids=list({grant.user_id for grant in grants})
        )
    }
    return {grant.user_id for grant in grants if grant.id in live_ids}


async def is_snoozed(
    session: AsyncSession,
    organisation_id: str | None,
    event_key: str,
    entity_type: str | None,
    entity_id: str | None,
) -> bool:
    """True while a snooze covers this event for the organisation.

    A snooze with no entity covers the whole event; one with an entity covers
    only that entity. An urgent event is never snoozed: a snooze stored before
    #4207 is ignored.
    """
    if _is_urgent(event_key):
        return False
    statement = select(NotificationSnooze.id).where(
        NotificationSnooze.event_key == event_key,
        NotificationSnooze.until > utc_now(),
        # A snooze stored with a far-off `until` stops applying 7 days after it
        # was made (#4207).
        NotificationSnooze.created_at > utc_now() - MAX_SNOOZE,
        NotificationSnooze.organisation_id.is_(None)
        if organisation_id is None
        else (
            NotificationSnooze.organisation_id.is_(None)
            | (NotificationSnooze.organisation_id == organisation_id)
        ),
        (NotificationSnooze.entity_id.is_(None))
        | (
            (NotificationSnooze.entity_type == entity_type)
            & (NotificationSnooze.entity_id == entity_id)
        ),
    )
    return (await session.execute(statement.limit(1))).first() is not None


async def snoozed_entity_ids(
    session: AsyncSession,
    organisation_id: str | None,
    event_key: str,
    entity_type: str,
    entity_ids: Collection[object],
) -> set[str]:
    """Which of ``entity_ids`` ``is_snoozed`` would silence, in one query.

    Ids are compared as text, as the snooze stores them (a source may use uuids).

    For a sweep that must leave snoozed items out before it applies a limit.
    """
    if not entity_ids or _is_urgent(event_key):
        return set()
    rows = await session.execute(
        select(NotificationSnooze.entity_type, NotificationSnooze.entity_id).where(
            NotificationSnooze.event_key == event_key,
            NotificationSnooze.until > utc_now(),
            NotificationSnooze.created_at > utc_now() - MAX_SNOOZE,
            NotificationSnooze.organisation_id.is_(None)
            if organisation_id is None
            else (
                NotificationSnooze.organisation_id.is_(None)
                | (NotificationSnooze.organisation_id == organisation_id)
            ),
        )
    )
    snoozes = rows.all()
    wanted = {str(entity_id) for entity_id in entity_ids}
    if any(snoozed_id is None for _type, snoozed_id in snoozes):
        return wanted
    return {
        snoozed_id
        for snoozed_type, snoozed_id in snoozes
        if snoozed_type == entity_type and snoozed_id in wanted
    }


async def _active_targets(
    session: AsyncSession,
    *,
    roles: tuple[str, ...],
    organisation_id: str | None,
    recipients: Iterable[uuid.UUID],
    department_id: str | None,
    exclude: Iterable[uuid.UUID],
    among: Collection[uuid.UUID] | None = None,
) -> set[uuid.UUID]:
    """``recipients`` plus the configured roles, less ``exclude``, inactive accounts and
    everybody outside ``among`` when that is given."""
    targets = set(recipients) | await users_with_roles(
        session,
        roles,
        organisation_id=organisation_id,
        department_id=department_id,
    )
    targets -= set(exclude)
    if among is not None:
        targets &= set(among)
    if not targets:
        return set()
    return set(
        (
            await session.execute(
                select(User.id).where(User.id.in_(targets), User.is_active.is_(True))
            )
        )
        .scalars()
        .all()
    )


async def _choices(
    session: AsyncSession, user_ids: Collection[uuid.UUID], event_key: str
) -> dict[uuid.UUID, NotificationPreference]:
    rows = await session.execute(
        select(NotificationPreference).where(
            NotificationPreference.user_id.in_(user_ids),
            NotificationPreference.event_key == event_key,
        )
    )
    return {row.user_id: row for row in rows.scalars()}


def _channels(
    event: events.EventDef,
    setting: EffectiveSetting,
    choice: NotificationPreference | None,
) -> tuple[bool, bool]:
    """Whether one person gets the bell and the email."""
    wants_email = (
        choice.email_enabled if choice is not None else event.default_email
    ) or not event.email_mutable
    in_bell = event.urgent or (
        choice.bell_enabled if choice is not None else event.default_bell
    )
    # An urgent event, or one whose email cannot be muted, ignores the
    # organisation's email switch (the bell alert alone is not enough).
    email = (
        setting.email_enabled or event.urgent or not event.email_mutable
    ) and wants_email
    return in_bell, email


async def effective_recipients(
    session: AsyncSession,
    *,
    event_key: str,
    organisation_id: str | None,
    recipients: Iterable[uuid.UUID],
) -> set[uuid.UUID]:
    """Everyone ``notify`` would tell: ``recipients`` plus the configured roles."""
    setting = await effective_setting(session, organisation_id, event_key)
    return await _active_targets(
        session,
        roles=setting.roles,
        organisation_id=organisation_id,
        recipients=recipients,
        department_id=None,
        exclude=(),
    )


async def count_reachable(
    session: AsyncSession,
    *,
    event_key: str,
    setting: EffectiveSetting,
    organisation_id: str,
    recipients: Iterable[uuid.UUID],
    exclude: Iterable[uuid.UUID] = (),
) -> int:
    """How many people ``notify`` would tell now, without writing anything.

    For a one-off event only: no dedupe key, suppression window or department.
    The caller reads ``setting`` once and has already ruled out a disabled or
    snoozed event, which reaches nobody.
    """
    event = events.get(event_key)
    active = await _active_targets(
        session,
        roles=setting.roles,
        organisation_id=organisation_id,
        recipients=recipients,
        department_id=None,
        exclude=exclude,
    )
    if not active:
        return 0
    choices = await _choices(session, active, event_key)
    return sum(
        any(_channels(event, setting, choices.get(user_id))) for user_id in active
    )


# Room for the list inside the 1,000 character body, beside the template's words.
_BATCH_LIST_MAX = 800


@dataclass
class NotificationBatch:
    """One sweep of a grouped event. Collect only items new to each recipient."""

    variable: str
    created: dict[uuid.UUID, Notification] = field(default_factory=dict)
    values: dict[uuid.UUID, list[str]] = field(default_factory=dict)

    def add(self, user_id: uuid.UUID, value: str) -> str:
        values = self.values.setdefault(user_id, [])
        if value not in values:
            values.append(value)
        listed = ", ".join(values)
        if len(listed) <= _BATCH_LIST_MAX:
            return listed
        # Name whole items only and count the rest; never cut one in half.
        listed = listed[:_BATCH_LIST_MAX].rsplit(", ", 1)[0]
        return f"{listed} and {len(values) - listed.count(', ') - 1} more"


def _stored_dedupe_key(key: str) -> str:
    if len(key) <= DEDUPE_KEY_MAX_LENGTH:
        return key
    return f"sha256:{hashlib.sha256(key.encode()).hexdigest()}"


async def counted_keys(session: AsyncSession, keys: list[str]) -> set[str]:
    """Which of a grouped event's ``dedupe_key:user_id`` keys are already counted,
    in one query with one array parameter however many keys there are."""
    stored = {key: _stored_dedupe_key(key) for key in keys}
    rows = await session.scalars(
        select(NotificationOccurrence.dedupe_key).where(
            NotificationOccurrence.dedupe_key
            == any_(literal(list(stored.values()), ARRAY(String)))
        )
    )
    counted = set(rows)
    return {key for key, value in stored.items() if value in counted}


async def _deliveries(
    session: AsyncSession, notices: Sequence[Notification]
) -> list[NotificationDelivery]:
    """The email of each notice, for the worker. One that a test environment holds is
    final at once, so no worker finds it. Production holds nothing and reads nothing."""
    held: set[uuid.UUID] = set()
    if notices and recipient_policy.uses_test_list():
        people = {notice.recipient_user_id for notice in notices}
        rows = await session.execute(
            select(User.id, User.email).where(User.id.in_(people))
        )
        emails = dict(rows.tuples().all())
        for notice in notices:
            kind = await events.email_kind(
                session,
                notice.event_key,
                receiver=notice.recipient_user_id,
                entity_id=notice.entity_id,
            )
            if recipient_policy.held(kind, email=emails.get(notice.recipient_user_id)):
                held.add(notice.id)
    return [
        NotificationDelivery(
            notification_id=notice.id,
            status=(
                DeliveryStatus.SKIPPED if notice.id in held else DeliveryStatus.PENDING
            ).value,
            last_error=recipient_policy.HELD if notice.id in held else None,
        )
        for notice in notices
    ]


async def notify(
    session: AsyncSession,
    *,
    event_key: str,
    organisation_id: str | None,
    recipients: Iterable[uuid.UUID],
    context: dict[str, Any],
    link_path: str | None = None,
    entity_type: str | None = None,
    entity_id: str | None = None,
    department_id: str | None = None,
    dedupe_key: str | None = None,
    suppress_within: timedelta | None = None,
    exclude: Iterable[uuid.UUID] = (),
    group_key: str | None = None,
    batch: NotificationBatch | None = None,
    recipients_only: bool = False,
    among: Collection[uuid.UUID] | None = None,
) -> int:
    """Queue ``event_key`` for ``recipients`` plus the event's configured roles.

    For a reply to specific recipients, ``recipients_only`` skips the extra roles.
    ``among`` is an upper limit: nobody outside it is told, role or not, and an empty
    one tells nobody. The roles are still read here, so being in it grants nothing.
    Adds rows to the caller's transaction and never sends anything itself. The
    person who caused the event is normally in ``exclude``. With ``dedupe_key``
    each recipient is told at most once for that key. With ``suppress_within``
    a recipient already told about the same event and entity inside that window
    is skipped, and an active snooze for the event (or entity) silences it.
    A grouped event folds into the recipient's unread notification of the same
    ``group_key`` (count up, newest text, no second email). Each person's bell
    and email choice applies; an urgent event always reaches the bell.
    Pass a fresh batch per sweep to list the items together and fold email-only
    rows within that sweep, even though those rows can never be marked read.
    Returns how many people were notified.
    """
    event = events.get(event_key)
    setting = await effective_setting(session, organisation_id, event_key)
    if not setting.enabled:
        return 0
    if await is_snoozed(session, organisation_id, event_key, entity_type, entity_id):
        logger.info(
            "Notification snoozed",
            extra={"event_key": event_key, "entity_id": entity_id},
        )
        return 0
    active = await _active_targets(
        session,
        roles=() if recipients_only else setting.roles,
        among=among,
        organisation_id=organisation_id,
        recipients=recipients,
        department_id=department_id,
        exclude=exclude,
    )
    if not active:
        return 0
    keys = (
        {user_id: _stored_dedupe_key(f"{dedupe_key}:{user_id}") for user_id in active}
        if dedupe_key
        else {}
    )
    if keys:
        seen_column = (
            NotificationOccurrence.dedupe_key
            if event.grouped
            else Notification.dedupe_key
        )
        sent = set(
            (
                await session.execute(
                    select(seen_column).where(seen_column.in_(keys.values()))
                )
            )
            .scalars()
            .all()
        )
        active = {user_id for user_id in active if keys[user_id] not in sent}
    if suppress_within is not None and active:
        recent = select(Notification.recipient_user_id).where(
            Notification.recipient_user_id.in_(active),
            Notification.event_key == event_key,
            Notification.created_at >= utc_now() - suppress_within,
        )
        recent = recent.where(
            Notification.entity_type.is_(None)
            if entity_type is None
            else Notification.entity_type == entity_type,
            Notification.entity_id.is_(None)
            if entity_id is None
            else Notification.entity_id == entity_id,
        )
        active -= set((await session.execute(recent)).scalars().all())
    if not active:
        return 0
    choices = await _choices(session, active, event_key)
    title = events.render(setting.title, context)[:200]
    body = events.render(setting.body, context)[:1000]
    rendered: dict[str, tuple[str, str]] = {}
    folded: dict[uuid.UUID, Notification] = {}
    if event.grouped:
        open_rows = (
            await session.execute(
                select(Notification).where(
                    Notification.recipient_user_id.in_(active),
                    Notification.event_key == event_key,
                    Notification.read_at.is_(None),
                    # Never reuse a hidden row from an earlier sweep.
                    Notification.in_bell.is_(True),
                    Notification.group_key.is_(None)
                    if group_key is None
                    else Notification.group_key == group_key,
                )
            )
        ).scalars()
        for row in open_rows:
            folded.setdefault(row.recipient_user_id, row)
    refresh: list[Notification] = []
    devices = await staff.devices(
        session,
        active
        if event.urgent
        else {uid for uid, choice in choices.items() if choice.push_enabled},
    )
    pushes: list[NotificationDelivery] = []
    emailed: list[Notification] = []
    keyed_notices: list[dict[str, Any]] = []
    occurrences: list[tuple[str, uuid.UUID | None]] = []
    queued = 0
    now = utc_now()
    for user_id in sorted(active):
        in_bell, email = _channels(event, setting, choices.get(user_id))
        if not in_bell and not email and not devices.get(user_id):
            # All channels off: nothing to show or send, but remember the item so
            # turning a channel back on does not re-announce it.
            if event.grouped and keys.get(user_id):
                occurrences.append((keys[user_id], None))
            continue
        queued += 1
        existing = folded.get(user_id)
        if event.grouped and batch is not None:
            existing = batch.created.get(user_id, existing if in_bell else None)
            summary = batch.add(user_id, str(context[batch.variable]))
            if summary not in rendered:
                fields = {**context, batch.variable: summary}
                rendered[summary] = (
                    events.render(setting.title, fields)[:200],
                    events.render(setting.body, fields)[:1000],
                )
            title, body = rendered[summary]
        if existing is not None:
            # SQL expression: concurrent folds each add one instead of
            # overwriting each other's count.
            existing.repeat_count = Notification.repeat_count + 1
            refresh.append(existing)
            existing.title, existing.body = title, body
            existing.link_path = link_path
            existing.entity_type, existing.entity_id = entity_type, entity_id
            existing.created_at = now
            existing.in_bell = existing.in_bell or in_bell
            if keys.get(user_id):
                occurrences.append((keys[user_id], existing.id))
            continue
        fields = {
            "id": uuid.uuid4(),
            "recipient_user_id": user_id,
            "event_key": event_key,
            "organisation_id": organisation_id,
            "title": title,
            "body": body,
            "link_path": link_path,
            "entity_type": entity_type,
            "entity_id": entity_id,
            "dedupe_key": None if event.grouped else keys.get(user_id),
            "in_bell": in_bell,
            "group_key": group_key if event.grouped else None,
        }
        notification = Notification(**fields)
        if notification.dedupe_key is None:
            session.add(notification)
        else:
            keyed_notices.append(fields)
        if event.grouped and batch is not None:
            batch.created[user_id] = notification
        if event.grouped and keys.get(user_id):
            occurrences.append((keys[user_id], notification.id))
        if email:
            emailed.append(notification)
        for device_id in devices.get(user_id, []):
            delivery = NotificationDelivery(
                notification_id=notification.id, channel="push", device_id=device_id
            )
            if recipient_policy.held("push"):
                delivery.status = DeliveryStatus.SKIPPED.value
                delivery.last_error = recipient_policy.HELD
            pushes.append(delivery)
    # The unique key decides: a duplicate at the same moment makes no notice and no email.
    if keyed_notices:
        inserted = set(
            await session.scalars(
                pg_insert(Notification)
                .on_conflict_do_nothing(index_elements=[Notification.dedupe_key])
                .returning(Notification.id),
                keyed_notices,
            )
        )
        queued -= len(keyed_notices) - len(inserted)
        emailed = [
            row for row in emailed if row.dedupe_key is None or row.id in inserted
        ]
        skipped = {row["id"] for row in keyed_notices} - inserted
        pushes = [
            delivery for delivery in pushes if delivery.notification_id not in skipped
        ]
    # No ORM relationship orders the inserts, so land parents before the outbox.
    await session.flush()
    for row in refresh:
        await session.refresh(row, ["repeat_count"])
    session.add_all(pushes)
    session.add_all(await _deliveries(session, emailed))
    session.add_all(
        NotificationOccurrence(dedupe_key=key, notification_id=notification_id)
        for key, notification_id in occurrences
    )
    logger.info(
        "Notification queued",
        extra={"event_key": event_key, "recipients": queued},
    )
    return queued


# ── Inbox ─────────────────────────────────────────────────────────────────────


async def list_inbox(
    *,
    session: AsyncSession,
    user: User,
    unread_only: bool = False,
    page: int = 1,
    size: int = 20,
) -> PaginatedResponse[NotificationPublic]:
    statement = select(Notification).where(
        Notification.recipient_user_id == user.id, Notification.in_bell.is_(True)
    )
    if unread_only:
        statement = statement.where(Notification.read_at.is_(None))
    total = await session.scalar(select(func.count()).select_from(statement.subquery()))
    rows = (
        await session.execute(
            statement.order_by(Notification.created_at.desc(), Notification.id)
            .offset((page - 1) * size)
            .limit(size)
        )
    ).scalars()
    return PaginatedResponse(
        data=[_public(row) for row in rows],
        count=total or 0,
        page=page,
        size=size,
    )


def _public(row: Notification) -> NotificationPublic:
    try:
        urgent = events.get(row.event_key).urgent
    except KeyError:
        urgent = False
    return NotificationPublic.model_validate(row, from_attributes=True).model_copy(
        update={"urgent": urgent}
    )


async def unread_count(*, session: AsyncSession, user: User) -> UnreadCountPublic:
    count = await session.scalar(
        select(func.count()).where(
            Notification.recipient_user_id == user.id,
            Notification.in_bell.is_(True),
            Notification.read_at.is_(None),
        )
    )
    return UnreadCountPublic(count=count or 0)


async def mark_read(
    *, session: AsyncSession, user: User, notification_id: uuid.UUID
) -> Notification:
    notification = await session.get(Notification, notification_id)
    # Another person's notification is reported as missing, not forbidden.
    if notification is None or notification.recipient_user_id != user.id:
        raise NotFoundError("Notification not found")
    if notification.read_at is None:
        notification.read_at = utc_now()
        await session.commit()
        await session.refresh(notification)
    return notification


async def mark_all_read(*, session: AsyncSession, user: User) -> UnreadCountPublic:
    await session.execute(
        update(Notification)
        .where(
            Notification.recipient_user_id == user.id, Notification.read_at.is_(None)
        )
        .values(read_at=utc_now())
    )
    await session.commit()
    return UnreadCountPublic(count=0)


# ── Personal email preferences ────────────────────────────────────────────────


async def receivable_events(
    *, session: AsyncSession, user: User
) -> list[events.EventDef]:
    """The events this person can receive, by each event's ``receivers`` (#2362).

    The same facts the senders use: live employment (and its department), live
    roles and their permission keys, the event's default or organisation-chosen
    roles, and active organisation membership. An event the person already has a
    preference row for is always included. Superusers can receive every event.
    """
    catalogue = events.all_events()
    if user.is_superuser:
        return catalogue
    from src.auth.access import effective_roles, org_wide_permission_keys
    from src.organisations.models import Membership, MembershipStatus
    from src.staff.models import EmploymentRecord, live_employment_clause
    from src.utils.timezones import local_today

    departments = set(
        (
            await session.scalars(
                select(EmploymentRecord.department_id).where(
                    EmploymentRecord.user_id == user.id,
                    live_employment_clause(local_today()),
                )
            )
        ).all()
    )
    roles = await effective_roles(session, user)
    role_names = {role.name for role in roles}
    keys = await org_wide_permission_keys(session, user)
    member = (
        await session.scalar(
            select(Membership.id)
            .where(
                Membership.user_id == user.id,
                Membership.status == MembershipStatus.ACTIVE.value,
            )
            .limit(1)
        )
        is not None
    )

    # The roles an organisation chose for an event (or its default roles) also
    # make someone a recipient (``users_with_roles``), so their holders see it.
    # Only roles held in the organisation that configured them count, as in
    # ``users_with_roles`` (#2382).
    names_by_role = {role.id: role.name for role in roles}
    held: dict[str, set[str]] = {}
    for assignment in await auth_policy._active_assignments(
        session=session, user_id=user.id
    ):
        name = names_by_role.get(assignment.role_id)
        if name is not None:
            held.setdefault(assignment.organisation_id, set()).add(name)
    configured: dict[str, set[str]] = {}
    for event_key, organisation, chosen in (
        await session.execute(
            select(
                NotificationSetting.event_key,
                NotificationSetting.organisation_id,
                NotificationSetting.recipient_roles,
            )
        )
    ).all():
        configured.setdefault(event_key, set()).update(
            held.get(organisation, set()) & set(chosen or ())
        )
    # A notification the person already chose for stays listed, so a muted
    # choice can always be changed back.
    chosen_keys = set(
        (
            await session.scalars(
                select(NotificationPreference.event_key).where(
                    NotificationPreference.user_id == user.id
                )
            )
        ).all()
    )

    def receives(event: events.EventDef) -> bool:
        audience = event.receivers
        return (
            audience.everyone
            or (audience.employees and bool(departments))
            or bool(departments & audience.departments)
            or any(key.lower() in keys for key in audience.permissions)
            or bool(role_names.intersection(audience.roles))
            or bool(role_names.intersection(event.default_roles))
            or bool(role_names & configured.get(event.key, set()))
            or (audience.organisation_members and member)
            or event.key in chosen_keys
        )

    return [event for event in catalogue if receives(event)]


async def list_preferences(
    *, session: AsyncSession, user: User
) -> list[NotificationPreferencePublic]:
    """The person's choices, for the notifications they can receive only."""
    rows = (
        await session.execute(
            select(NotificationPreference).where(
                NotificationPreference.user_id == user.id
            )
        )
    ).scalars()
    chosen = {row.event_key: row for row in rows}
    return [
        _preference_public(event, chosen.get(event.key))
        for event in await receivable_events(session=session, user=user)
    ]


def _preference_public(
    event: events.EventDef, row: NotificationPreference | None
) -> NotificationPreferencePublic:
    email = row.email_enabled if row is not None else event.default_email
    bell = row.bell_enabled if row is not None else event.default_bell
    return NotificationPreferencePublic(
        event_key=event.key,
        label=event.label,
        description=event.description,
        email_mutable=event.email_mutable,
        email_enabled=email or not event.email_mutable,
        push_enabled=event.urgent or bool(row and row.push_enabled),
        bell_mutable=not event.urgent,
        bell_enabled=bell or event.urgent,
        urgent=event.urgent,
    )


async def update_preferences(
    *,
    session: AsyncSession,
    user: User,
    payload: list[NotificationPreferenceUpdate],
) -> list[NotificationPreferencePublic]:
    # A notification the person cannot receive is refused like an unknown one.
    receivable = {
        event.key: event
        for event in await receivable_events(session=session, user=user)
    }
    for item in payload:
        event = receivable.get(item.event_key)
        if event is None:
            raise AppException(f"Unknown notification '{item.event_key}'", 400)
        if item.email_enabled is False and not event.email_mutable:
            raise AppException(f"'{event.label}' emails cannot be turned off", 400)
        if item.bell_enabled is False and event.urgent:
            raise AppException(
                f"'{event.label}' is urgent and always appears in the bell", 400
            )
        row = await session.get(NotificationPreference, (user.id, item.event_key))
        if row is None:
            row = NotificationPreference(
                user_id=user.id,
                event_key=item.event_key,
                email_enabled=event.default_email,
                bell_enabled=event.default_bell,
            )
            session.add(row)
        if item.push_enabled is not None and not event.urgent:
            row.push_enabled = item.push_enabled
        if item.email_enabled is not None:
            row.email_enabled = item.email_enabled
        if item.bell_enabled is not None:
            row.bell_enabled = item.bell_enabled
        row.updated_at = utc_now()
    await session.commit()
    return await list_preferences(session=session, user=user)


# ── Organisation settings (HR Setup) ──────────────────────────────────────────


async def _require_manage(
    session: AsyncSession, actor: User, organisation_id: str | None
) -> str:
    from src.auth import organisation_scope

    organisation_id = await organisation_scope.resolve_organisation(
        session, actor, organisation_id
    )
    await organisation_scope.require_organisation_permission(
        session, actor, organisation_id, MANAGE_PERMISSION
    )
    return organisation_id


async def _unreachable(
    session: AsyncSession, organisation_id: str
) -> list[UnreachableRecipientPublic]:
    from src.staff.models import EmploymentRecord

    if not notification_settings.allowed_domains:
        return []
    rows = await session.execute(
        select(User)
        .join(EmploymentRecord, EmploymentRecord.user_id == User.id)
        .where(
            EmploymentRecord.organisation_id == organisation_id,
            User.is_active.is_(True),
        )
        .order_by(User.email)
    )
    return [
        UnreachableRecipientPublic(
            user_id=user.id, name=user.full_name, email=user.email
        )
        for user in rows.scalars()
        if not notification_settings.email_allowed(user.email)
    ]


async def read_settings(
    *, session: AsyncSession, actor: User, organisation_id: str | None
) -> NotificationSettingsPublic:
    organisation_id = await _require_manage(session, actor, organisation_id)
    rows = {
        row.event_key: row
        for row in (
            await session.execute(
                select(NotificationSetting).where(
                    NotificationSetting.organisation_id == organisation_id
                )
            )
        ).scalars()
    }
    return NotificationSettingsPublic(
        organisation_id=organisation_id,
        allowed_domains=sorted(notification_settings.allowed_domains),
        events=[
            _setting_public(event, rows.get(event.key)) for event in events.all_events()
        ],
        unreachable=await _unreachable(session, organisation_id),
    )


def _setting_public(
    event: events.EventDef, row: NotificationSetting | None
) -> NotificationSettingPublic:
    effective = _effective(event, row)
    return NotificationSettingPublic(
        event_key=event.key,
        label=event.label,
        description=event.description,
        audience=event.audience,
        variables=list(event.variables),
        email_mutable=event.email_mutable,
        fixed_text=event.fixed_text,
        enabled=effective.enabled,
        email_enabled=effective.email_enabled,
        recipient_roles=list(effective.roles),
        default_roles=list(event.default_roles),
        title_template=effective.title,
        body_template=effective.body,
        default_title_template=event.title,
        default_body_template=event.body,
        params=NotificationParams(**effective.params),
        customised=row is not None,
        snoozable=not event.urgent,
    )


async def update_setting(
    *,
    session: AsyncSession,
    actor: User,
    organisation_id: str | None,
    event_key: str,
    payload: NotificationSettingUpdate,
) -> NotificationSettingPublic:
    organisation_id = await _require_manage(session, actor, organisation_id)
    try:
        event = events.get(event_key)
    except KeyError:
        raise NotFoundError("Unknown notification") from None
    if event.urgent and not payload.enabled:
        raise SnoozeRefused(
            f"'{event.label}' is urgent and cannot be turned off", SNOOZE_URGENT
        )
    if event.fixed_text and (
        (payload.title_template or event.title) != event.title
        or (payload.body_template or event.body) != event.body
    ):
        raise AppException(f"The text of '{event.label}' cannot be changed", 400)
    for template in (payload.title_template, payload.body_template):
        if template:
            error = events.validate_template(template, event.variables)
            if error:
                raise AppException(error, 400)
    params = payload.params.model_dump(exclude_none=True)
    unknown = set(params) - set(event.default_params)
    if unknown:
        raise AppException(f"Unknown settings: {', '.join(sorted(unknown))}", 400)
    if any(not 1 <= day <= 365 for day in params.get("expiry_days_before", [])):
        raise AppException("Reminder days must be between 1 and 365", 400)
    known_roles = set(
        (
            await session.execute(
                select(Role.name).where(Role.name.in_(payload.recipient_roles))
            )
        )
        .scalars()
        .all()
    )
    missing = set(payload.recipient_roles) - known_roles
    if missing:
        raise AppException(f"Unknown roles: {', '.join(sorted(missing))}", 400)

    row = await session.scalar(
        select(NotificationSetting).where(
            NotificationSetting.organisation_id == organisation_id,
            NotificationSetting.event_key == event_key,
        )
    )
    if event.urgent and not payload.recipient_roles and _effective(event, row).roles:
        raise SnoozeRefused(
            f"'{event.label}' is urgent and must keep at least one recipient role",
            SNOOZE_URGENT,
        )
    if row is None:
        row = NotificationSetting(organisation_id=organisation_id, event_key=event_key)
        session.add(row)
    row.enabled = payload.enabled
    row.email_enabled = payload.email_enabled
    row.recipient_roles = sorted(set(payload.recipient_roles))
    # Saving the default text stores "no override", so later default changes apply.
    row.title_template = (
        payload.title_template if payload.title_template != event.title else None
    ) or None
    row.body_template = (
        payload.body_template if payload.body_template != event.body else None
    ) or None
    row.params = params
    row.updated_by_user_id = actor.id
    row.updated_at = utc_now()
    await session.commit()
    await session.refresh(row)
    logger.info(
        "Notification setting updated",
        extra={"event_key": event_key, "organisation_id": organisation_id},
    )
    return _setting_public(event, row)


async def count_stalled_deliveries(
    session: AsyncSession, *, older_than: timedelta
) -> int:
    """Emails that are due but still unsent: the outbox worker is not draining."""
    now = utc_now()
    return (
        await session.scalar(
            select(func.count())
            .select_from(NotificationDelivery)
            .where(
                NotificationDelivery.channel == "email",
                NotificationDelivery.status == DeliveryStatus.PENDING.value,
                NotificationDelivery.created_at < now - older_than,
                (NotificationDelivery.next_retry_at.is_(None))
                | (NotificationDelivery.next_retry_at <= now),
            )
        )
        or 0
    )


# ── Snoozes ───────────────────────────────────────────────────────────────────


#: The longest a snooze may last; the server shortens a longer one (#4207).
MAX_SNOOZE = timedelta(days=7)


async def create_snooze(
    *,
    session: AsyncSession,
    actor: User,
    organisation_id: str | None,
    payload: NotificationSnoozeCreate,
) -> NotificationSnoozePublic:
    organisation_id = await _require_manage(session, actor, organisation_id)
    try:
        event = events.get(payload.event_key)
    except KeyError:
        raise NotFoundError("Unknown notification") from None
    if (payload.entity_type is None) != (payload.entity_id is None):
        raise AppException("Give both entity type and entity id, or neither", 400)
    if event.urgent:
        raise SnoozeRefused(
            f"'{event.label}' is urgent and cannot be snoozed", SNOOZE_URGENT
        )
    now = utc_now()
    # Browsers send the zone; an end without one is UTC. Cap the end before
    # converting it, so a far-off year cannot overflow.
    end = payload.until
    if end.tzinfo is None:
        end = end.replace(tzinfo=UTC)
    if end <= now.replace(tzinfo=UTC):
        raise AppException("A snooze must end in the future", 400)
    end = min(end, (now + MAX_SNOOZE).replace(tzinfo=UTC))
    until = end.astimezone(UTC).replace(tzinfo=None)
    row = NotificationSnooze(
        organisation_id=organisation_id,
        event_key=payload.event_key,
        entity_type=payload.entity_type,
        entity_id=payload.entity_id,
        until=until,
        reason=payload.reason,
        created_by_user_id=actor.id,
    )
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return NotificationSnoozePublic.model_validate(row, from_attributes=True)


def _is_urgent(event_key: str) -> bool:
    try:
        return events.get(event_key).urgent
    except KeyError:
        return False


async def list_snoozes(
    *, session: AsyncSession, actor: User, organisation_id: str | None
) -> list[NotificationSnoozePublic]:
    """Active snoozes for the organisation, soonest to end first."""
    organisation_id = await _require_manage(session, actor, organisation_id)
    rows = (
        (
            await session.execute(
                select(NotificationSnooze)
                .where(
                    NotificationSnooze.organisation_id == organisation_id,
                    NotificationSnooze.until > utc_now(),
                )
                .order_by(NotificationSnooze.until)
            )
        )
        .scalars()
        .all()
    )
    # Snoozes stored on an urgent event are ignored when delivering, so they
    # are not listed as active (#4207).
    return [
        NotificationSnoozePublic.model_validate(row, from_attributes=True)
        for row in rows
        if not _is_urgent(row.event_key)
    ]


async def delete_snooze(
    *,
    session: AsyncSession,
    actor: User,
    organisation_id: str | None,
    snooze_id: uuid.UUID,
) -> None:
    organisation_id = await _require_manage(session, actor, organisation_id)
    row = await session.scalar(
        select(NotificationSnooze).where(
            NotificationSnooze.id == snooze_id,
            NotificationSnooze.organisation_id == organisation_id,
        )
    )
    if row is None:
        raise NotFoundError("Snooze not found")
    await session.delete(row)
    await session.commit()


# ── Suppression list and public-flow outbox ──────────────────────────────────


def normalise_email(email: str) -> str:
    return email_hash_util.normalise_email(email)


async def has_account(*, session: AsyncSession, email: str) -> bool:
    """True when an active user account holds this address (case-insensitive).

    Used by the jobs that mail addresses from configuration or from a stored
    webhook recipient list (issue 1629): an address with no account is never
    mailed. A deleted account keeps a placeholder address, so it matches nothing.
    """
    clean = normalise_email(email)
    found = await session.scalar(
        select(User.id)
        .where(func.lower(User.email) == clean, User.is_active.is_(True))
        .limit(1)
    )
    return found is not None


async def suppress_email(
    *,
    session: AsyncSession,
    email: str,
    reason: SuppressionReason,
    source_event_id: str | None,
) -> bool:
    """Add an address to the suppression list. Returns False if already listed.

    Only the keyed hash of the address is stored. Idempotent: the unique hash
    makes a replayed webhook a no-op. A legacy row that still holds the
    plaintext address gets its hash filled in. The caller commits.
    """
    clean = normalise_email(email)
    address_hash = hash_email(clean)
    legacy = await session.scalar(
        select(EmailSuppression).where(
            EmailSuppression.email == clean, EmailSuppression.email_hash.is_(None)
        )
    )
    if legacy is not None:
        legacy.email_hash = address_hash
        return False
    result = await session.execute(
        pg_insert(EmailSuppression)
        .values(
            id=uuid.uuid4(),
            email=None,
            email_hash=address_hash,
            reason=reason.value,
            source_event_id=source_event_id,
            created_at=utc_now(),
        )
        .on_conflict_do_nothing(index_elements=["email_hash"])
    )
    return bool(getattr(result, "rowcount", 0))


async def emails_queued(
    *, session: AsyncSession, organisation_id: str, subject: str, since: datetime
) -> int:
    """How often this email was queued for an organisation since then. One sending to
    several people counts once: the count is that of the person who got the most."""
    per_person = (
        select(func.count().label("sent"))
        .where(
            OutboundEmail.organisation_id == organisation_id,
            OutboundEmail.subject == subject[:300],
            OutboundEmail.created_at > since,
        )
        .group_by(OutboundEmail.to_email)
        .subquery()
    )
    return await session.scalar(select(func.max(per_person.c.sent))) or 0


async def is_suppressed(*, session: AsyncSession, email: str) -> bool:
    """True when the address is suppressed (hash match, or a legacy plaintext row)."""
    clean = normalise_email(email)
    found = await session.scalar(
        select(EmailSuppression.id).where(
            or_(
                EmailSuppression.email_hash == hash_email(clean),
                EmailSuppression.email == clean,
            )
        )
    )
    return found is not None


def suppressed_address(email_hash: Any, email: Any) -> Any:
    """SQL condition: the address in these columns is suppressed. For queries that
    filter another table's rows in SQL. New suppressions keep only the keyed hash;
    legacy rows the plaintext address, compared trimmed and lower-cased as
    ``normalise_email`` does."""
    return exists().where(
        or_(
            EmailSuppression.email_hash == email_hash,
            func.lower(func.trim(EmailSuppression.email))
            == func.lower(func.trim(email)),
        )
    )


def _queue_delivery(
    session: AsyncSession,
    email_id: uuid.UUID,
    *,
    kind: recipient_policy.EmailKind | None,
    template: str | None,
    run_at: datetime | None = None,
    useless_after: datetime | None = None,
) -> None:
    """Add the outbox row that sends ``email_id``; the payload holds no personal data.

    ``run_at`` paces a batch: the row is not due before that time."""
    now = utc_now()
    payload = {
        "outbound_email_id": str(email_id),
        **usefulness.in_payload(useless_after, template=template, run_at=run_at),
    }
    if kind is not None:
        payload["kind"] = kind
    session.add(
        outbox.Outbox(
            id=uuid.uuid4(),
            topic=EMAIL_DELIVER,
            payload=payload,
            dedupe_key=str(email_id),
            attempts=0,
            next_attempt_at=run_at or now,
            status=outbox.OutboxStatus.PENDING.value,
            created_at=now,
            updated_at=now,
        )
    )


def enqueue_email(
    *,
    session: AsyncSession,
    to_email: str,
    subject: str,
    transactional: bool,
    kind: recipient_policy.EmailKind | None = None,
    template: str | None = None,
    props: dict[str, Any] | None = None,
    html: str | None = None,
    organisation_id: str | None = None,
    run_at: datetime | None = None,
    useless_after: datetime | None = None,
) -> OutboundEmail:
    """Queue an email for the worker, inside the caller's transaction.

    The ``OutboundEmail`` row holds the content and is the delivery log; an
    ``email.deliver`` outbox row (same transaction) sends it and owns retry and
    backoff. Non-transactional mail is dropped at send time for suppressed
    addresses. Mail that a test environment holds is final at once: no content is
    kept and no worker finds it. ``run_at`` delays the send. ``useless_after`` is when
    the mail is no longer worth sending (``usefulness``; a day unless given).

    Pass ``organisation_id`` whenever the mail may go to an organisation's contact.
    Contact erasure matches mail on the address AND this organisation, so a row
    queued without it is one erasure will not reach: the person's address stays in
    the delivery log after they asked us to forget them, and erasure still reports
    success. Leave it out only for mail that belongs to no business (staff,
    superuser, account or public mail; see ``contacts/AGENTS.md``, erasure).
    """
    held = recipient_policy.held(kind, email=to_email)
    row = OutboundEmail(
        id=uuid.uuid4(),
        to_email=normalise_email(to_email),
        subject=subject[:300],
        template=template,
        props={} if held else props or {},
        html=None if held else html,
        transactional=transactional,
        organisation_id=organisation_id,
        status=(
            OutboundEmailStatus.SKIPPED if held else OutboundEmailStatus.PENDING
        ).value,
        last_error=recipient_policy.HELD if held else None,
    )
    session.add(row)
    if not held:
        _queue_delivery(
            session,
            row.id,
            kind=kind,
            template=template,
            run_at=run_at,
            useless_after=useless_after,
        )
    return row


async def enqueue_email_once(
    *,
    session: AsyncSession,
    to_email: str,
    subject: str,
    dedupe_key: str,
    template: str,
    props: dict[str, Any],
    run_at: datetime | None = None,
    useless_after: datetime | None = None,
    skip_reason: str | None = None,
    organisation_id: str | None = None,
) -> bool:
    """Queue a non-transactional email unless ``dedupe_key`` was already queued.

    With a skip reason, record a final delivery without queueing its content.
    Returns True when a new row was written. Suppressed addresses are skipped
    here and again at send time. ``run_at`` delays the send (batch pacing) and
    ``useless_after`` ends it (``usefulness``; a day unless given). The caller commits. The unique ``outbound_email.dedupe_key`` index decides, so rows
    queued before the outbox move (still draining through
    ``dispatch.process_outbound_emails``) count too.

    Pass ``organisation_id`` whenever the mail may go to an organisation's contact.
    Contact erasure matches mail on the address AND this organisation, so a row
    queued without it is one erasure will not reach: the person's address stays in
    the delivery log after they asked us to forget them, and erasure still reports
    success. Leave it out only for mail that belongs to no business (staff,
    superuser, account or public mail; see ``contacts/AGENTS.md``, erasure).
    """
    email = normalise_email(to_email)
    if await is_suppressed(session=session, email=email):
        return False
    if recipient_policy.held("broadcast", email=email):
        skip_reason = recipient_policy.HELD
    email_id = uuid.uuid4()
    result = await session.execute(
        pg_insert(OutboundEmail)
        .values(
            id=email_id,
            to_email=email,
            subject=subject[:300],
            template=template,
            props={} if skip_reason else props,
            transactional=False,
            dedupe_key=dedupe_key[:200],
            status=(
                OutboundEmailStatus.SKIPPED.value
                if skip_reason
                else OutboundEmailStatus.PENDING.value
            ),
            last_error=skip_reason,
            attempts=0,
            created_at=utc_now(),
            organisation_id=organisation_id,
        )
        .on_conflict_do_nothing(
            index_elements=["dedupe_key"],
            index_where=OutboundEmail.dedupe_key.is_not(None),
        )
    )
    if not getattr(result, "rowcount", 0):
        return False
    if not skip_reason:
        _queue_delivery(
            session,
            email_id,
            kind="broadcast",
            template=template,
            run_at=run_at,
            useless_after=useless_after,
        )
    return True
