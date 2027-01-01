"""GMS staff notifications: the eight owner-approved events and who hears them.

Decisions of 2026-10-23: forecast overdue, review requested, warning issued,
updated or cancelled, warning expiring, hourly observation missing, send failed,
query on your record and a new National Hurricane Center product. Each goes to
the bell and by email; every person chooses per event (``notification_preference``).
Urgent events (forecast overdue, warning changed, send failed) always reach the bell.

Recipients are never hard-coded. The Met duty roster (published or closed
``hr.roster_period`` of a GMS department, read by HR's ``src/hr/roster/duty.py``
through ``set_duty_roster``) says who is on shift now; when it names nobody who
qualifies, holders of the relevant permission hear instead.
Domain code (CAP) calls the helpers here inside its own transaction; the
time-based events are swept by ``gms_sweeps`` from an ARQ cron.
"""

import logging
import uuid
from collections.abc import Awaitable, Callable, Collection
from datetime import UTC, datetime
from urllib.parse import quote

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import Permission, Role, RolePermissionLink, User
from src.staff.departments import GMS_DEPARTMENT_IDS
from src.staff.models import EmploymentRecord, live_employment_clause
from src.utils.timezones import local_today

from . import events
from . import service as notification_service
from .config import notification_settings
from .events import Audience, EventDef

logger = logging.getLogger(__name__)
_warned_kinds: set[str] = set()

FORECAST_OVERDUE = "gms.forecast_overdue"
REVIEW_REQUESTED = "gms.review_requested"
WARNING_CHANGED = "gms.warning_changed"
WARNING_EXPIRING = "gms.warning_expiring"
OBSERVATION_MISSING = "gms.observation_missing"
OBSERVATION_NOT_ON_NETWORK = "gms.observation_not_on_network"
SEND_FAILED = "gms.send_failed"
RECORD_QUERY = "gms.record_query"
NHC_PRODUCT = "gms.nhc_product"
CAP_FORMAT_PROBLEM = "gms.cap_format_problem"

# Permissions that make someone a recipient (on duty first, else every holder).
REGISTER_REVIEW_PERMISSIONS = ("eregister.qc", "eregister.send")
OBSERVER_PERMISSIONS = ("eregister.observe",)
# `cap.integrations.manage` stays here on purpose (#3424): no route checks it any
# more, but its holders are still who hears that a send failed. Do not swap it for
# the split keys without changing who is notified.
SENDER_PERMISSIONS = ("eregister.send", "cap.alert.publish", "cap.integrations.manage")
CAP_DUTY_PERMISSIONS = ("cap.alert.publish", "cap.alert.publish_emergency")
# Who can receive any GMS event (#2362): GMS staff, and the permission holders the
# senders fall back to (they are found within the GMS departments).
GMS_RECEIVERS = Audience(
    departments=GMS_DEPARTMENT_IDS,
    permissions=(
        *REGISTER_REVIEW_PERMISSIONS,
        *OBSERVER_PERMISSIONS,
        *SENDER_PERMISSIONS,
        *CAP_DUTY_PERMISSIONS,
        "cap.alert.approve",
    ),
)

_AUDIENCE = "{} by default; each person chooses the bell and email in their profile"


def register() -> None:
    for event in (
        EventDef(
            key=FORECAST_OVERDUE,
            label="Forecast overdue",
            description="A scheduled forecast was not issued 15 minutes after its issue time.",
            audience=_AUDIENCE.format("The forecasters on duty"),
            title="{{ product }} forecast is overdue",
            body="The {{ product }} forecast was due at {{ due }} and has not been issued.",
            variables=("product", "due"),
            receivers=GMS_RECEIVERS,
            urgent=True,
        ),
        EventDef(
            key=REVIEW_REQUESTED,
            label="Review requested",
            description="A warning was submitted for review, or a register record awaits an optional review.",
            audience=(
                "Reviewers (warning approvers and register staff) are told by default, "
                "and people in added roles are told about a warning only if they can "
                "read and approve that warning (each person chooses the bell and "
                "email in their profile)"
            ),
            title="Review requested: {{ subject }}",
            body="{{ detail }}",
            variables=("subject", "detail"),
            receivers=GMS_RECEIVERS,
            grouped=True,
        ),
        EventDef(
            key=WARNING_CHANGED,
            label="Warning issued, updated or cancelled",
            description="A weather warning was published, replaced by an update, or cancelled.",
            audience=_AUDIENCE.format("All GMS staff"),
            title="Warning {{ action }}: {{ headline }}",
            body="{{ identifier }} was {{ action }}.{{ more }}",
            variables=("action", "headline", "identifier", "more"),
            receivers=GMS_RECEIVERS,
            urgent=True,
        ),
        EventDef(
            key=CAP_FORMAT_PROBLEM,
            label="Warning published with a CAP format problem",
            description=(
                "A warning went out, by emergency publish or cancellation, even though its "
                "XML does not fully follow the CAP 1.2 schema."
            ),
            audience=_AUDIENCE.format(
                "The duty supervisor on shift, else every holder"
            ),
            title="CAP format problem: {{ headline }}",
            body="{{ identifier }} was {{ action }} with a CAP format problem: {{ problem }}",
            variables=("action", "headline", "identifier", "problem"),
            receivers=GMS_RECEIVERS,
            urgent=True,
        ),
        EventDef(
            key=WARNING_EXPIRING,
            label="Warning expiring",
            description="A published warning expires within an hour and has not been updated.",
            audience=_AUDIENCE.format("The staff on duty and the warning's author"),
            title="Warning expires soon: {{ headline }}",
            body="{{ identifier }} expires at {{ expires }} and has not been updated or replaced.",
            variables=("headline", "identifier", "expires"),
            receivers=GMS_RECEIVERS,
        ),
        EventDef(
            key=OBSERVATION_MISSING,
            label="Hourly observation missing",
            description="No observation was recorded in the register 15 minutes after the hour.",
            audience=_AUDIENCE.format(
                "The observer on duty; with no roster or nobody on shift, all register staff who record observations"
            ),
            title="Observation missing for {{ hour }}",
            body="No observation for station {{ station }} at {{ hour }} has been recorded.",
            variables=("station", "hour"),
            receivers=GMS_RECEIVERS,
            grouped=True,
        ),
        EventDef(
            key=OBSERVATION_NOT_ON_NETWORK,
            label="Observation not seen on WMO's network",
            description=(
                "An hourly report or a correction was not approved or not found on WMO's "
                "network in time, has arrived after all, or the network could not be read."
            ),
            audience=_AUDIENCE.format(
                "The observer on duty; with no roster or nobody on shift, all register staff who record observations"
            ),
            title="{{ subject }}",
            body="{{ detail }}",
            variables=("subject", "detail"),
            receivers=GMS_RECEIVERS,
            urgent=True,
        ),
        EventDef(
            key=SEND_FAILED,
            label="Send failed",
            description="A WIS2 publication, an email or a warning delivery failed, or an email is still not sent after about 15 minutes.",
            audience=_AUDIENCE.format(
                "The staff on duty who can send, and administrators"
            ),
            title="Send failed: {{ what }}",
            body="{{ detail }}{% if can_retry | default(true) %} Check the sending history and retry.{% endif %}",
            variables=("what", "detail", "can_retry"),
            receivers=GMS_RECEIVERS,
            urgent=True,
            grouped=True,
        ),
        EventDef(
            key=RECORD_QUERY,
            label="Query on your record",
            description="A reviewer asked a question about an observation you recorded.",
            audience=_AUDIENCE.format("The observer who recorded the observation"),
            title="A reviewer has a query on your observation",
            body="Station {{ station }}, {{ hour }}. Open the register to read it and respond.",
            variables=("station", "hour"),
            receivers=GMS_RECEIVERS,
        ),
        EventDef(
            key=NHC_PRODUCT,
            label="New National Hurricane Center product",
            description="A new National Hurricane Center product was collected into the archive.",
            audience=_AUDIENCE.format("All GMS staff"),
            title="National Hurricane Center update",
            body="{{ product }} {{ 'were' if ', ' in product else 'was' }} collected.",
            variables=("product",),
            receivers=GMS_RECEIVERS,
            grouped=True,
        ),
    ):
        events.register(event)


# ── Recipients ───────────────────────────────────────────────────────────────


def organisation_id() -> str:
    """The organisation whose settings and roles choose GMS recipients."""
    return notification_settings.NOTIFICATIONS_GMS_ORGANISATION_ID


async def gms_staff(session: AsyncSession) -> set[uuid.UUID]:
    """Staff of a GMS department in live employment (ACTIVE, end date not passed)."""
    rows = await session.execute(
        select(EmploymentRecord.user_id)
        .join(User, User.id == EmploymentRecord.user_id)
        .where(
            live_employment_clause(local_today()),
            EmploymentRecord.department_id.in_(GMS_DEPARTMENT_IDS),
            User.is_active.is_(True),
        )
    )
    return set(rows.scalars().all())


async def permission_holders(
    session: AsyncSession, permission_keys: Collection[str]
) -> set[uuid.UUID]:
    """Active holders (in the GMS organisation) of a role that grants any of the keys."""
    names = (
        (
            await session.execute(
                select(Role.name)
                .join(RolePermissionLink, RolePermissionLink.role_id == Role.id)
                .join(Permission, Permission.id == RolePermissionLink.permission_id)
                .where(Permission.key.in_(list(permission_keys)))
            )
        )
        .scalars()
        .all()
    )
    return await notification_service.users_with_roles(
        session,
        set(names),
        organisation_id=organisation_id(),
        department_ids=GMS_DEPARTMENT_IDS,
    )


def alert_link(identifier: str, alert_id: uuid.UUID, *, public: bool) -> str:
    """Where a warning notice opens.

    The public page (``/cap/alerts/{identifier}``) only finds published,
    public-scope alerts, so every other notice goes to the staff page
    (``/cap/admin/{id}``). Identifiers may hold reserved URL characters.
    """
    if public:
        return f"/cap/alerts/{quote(identifier, safe='')}"
    return f"/cap/admin/{alert_id}"


# The duty roster is HR's (``src/hr/roster/duty.py`` registers it at startup,
# #2873): notifications imports no product. It answers who is on shift now and
# whether a published roster covers today.
DutyRoster = Callable[[AsyncSession, datetime], Awaitable[tuple[set[uuid.UUID], bool]]]
_duty_rosters: list[DutyRoster] = []


def set_duty_roster(provider: DutyRoster) -> None:
    """Install the module that knows who is on shift (one at a time)."""
    _duty_rosters[:] = [provider]


async def duty_roster(
    session: AsyncSession, now: datetime | None = None
) -> tuple[set[uuid.UUID], bool]:
    """Who the published GMS roster has on shift now, and whether it covers today.

    The second value is False when no published roster row exists for today, so
    callers can tell "nobody is on shift" from "no roster was entered". With no
    roster installed (HR switched off) nobody is on shift and nothing is covered,
    so every qualified holder hears (owner decision 2026-10-24).
    """
    if not _duty_rosters:
        return set(), False
    return await _duty_rosters[0](session, now or datetime.now(UTC))


async def duty_or_holders(
    session: AsyncSession,
    permission_keys: Collection[str],
    *,
    now: datetime | None = None,
    exclude: Collection[uuid.UUID] = (),
) -> set[uuid.UUID]:
    """The eligible people on shift now, else every eligible holder.

    Owner decision 2026-10-24: when no roster covers today, or it names nobody
    eligible on shift, every eligible holder hears. Exclusions apply to both.
    """
    holders = await permission_holders(session, permission_keys)
    holders.difference_update(exclude)
    on_duty, _covered = await duty_roster(session, now)
    return (holders & on_duty) or holders


async def duty_forecasters(
    session: AsyncSession, kind: str, *, now: datetime | None = None
) -> set[uuid.UUID]:
    """Forecasters who may author ``kind`` and publish it, on shift if the roster says.

    Publishing needs the grade policy and ``wxproducts.products.publish``, so a
    person who could not publish the overdue product is not told. The key is
    counted as the publish route counts it: organisation-wide, or an old role link;
    a superuser passes ``require_permission`` without a role.
    """
    from src.auth import access
    from src.baseline import product_access
    from src.baseline.product_author import PRODUCT_ACTION_KEYS

    staff = await gms_staff(session)
    authors = await product_access.users_who_may_author(session, kind, staff)
    publishers = await access.users_holding_org_wide_key(
        session, authors, PRODUCT_ACTION_KEYS["publish"]
    )
    superusers = set(
        (
            await session.execute(
                select(User.id).where(
                    User.id.in_(list(authors)), User.is_superuser.is_(True)
                )
            )
        )
        .scalars()
        .all()
    )
    allowed = authors & (publishers | superusers)
    # Nobody may author this kind: do not page every GMS employee. Ask the
    # people who already hear other GMS events (senior forecasters, approvers).
    candidates = allowed or await permission_holders(
        session, (*REGISTER_REVIEW_PERMISSIONS, "cap.alert.approve")
    )
    if not candidates and kind not in _warned_kinds:
        # Once per kind and process: the sweep runs every 5 minutes.
        _warned_kinds.add(kind)
        logger.warning(
            "Nobody can publish a forecast and nobody holds the fallback permissions",
            # The log filter keeps only code names: no hyphen.
            extra={"area": f"gms.forecast_overdue.{kind.replace('-', '_')}"},
        )
    on_duty, _covered = await duty_roster(session, now)
    return (candidates & on_duty) or candidates


# ── Delivery ─────────────────────────────────────────────────────────────────


async def tell(
    session: AsyncSession,
    event_key: str,
    recipients: Collection[uuid.UUID],
    context: dict[str, object],
    *,
    link_path: str | None,
    entity_type: str | None = None,
    entity_id: str | None = None,
    dedupe_key: str | None = None,
    exclude: Collection[uuid.UUID] = (),
    group_key: str | None = None,
    batch: notification_service.NotificationBatch | None = None,
    recipients_only: bool = False,
) -> int:
    """Queue a GMS event in the caller's transaction (the caller commits)."""
    return await notification_service.notify(
        session,
        event_key=event_key,
        organisation_id=organisation_id(),
        recipients=recipients,
        context=context,
        link_path=link_path,
        entity_type=entity_type,
        entity_id=entity_id,
        dedupe_key=dedupe_key,
        exclude=exclude,
        group_key=group_key,
        batch=batch,
        recipients_only=recipients_only,
    )
