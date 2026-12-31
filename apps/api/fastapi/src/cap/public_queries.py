"""Read-only queries behind the public CAP feeds and warnings."""

import re
from datetime import UTC, datetime, timedelta

import sqlalchemy as sa
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.common import _as_naive
from src.cap.exceptions import (
    CapAlertNotFoundError,
    CapSnapshotNotFoundError,
)
from src.cap.leading import (
    SEVERITY_ORDER,
    has_ended,
    has_started,
    is_all_clear,
    part_in_effect,
    part_to_tell,
)
from src.cap.levels import read_level
from src.cap.mapping import (
    _alert_selectinload_options,
    _to_public,
    _to_public_from_loaded,
)
from src.cap.models import (
    CapAlert,
    CapInfo,
    CapLifecycleState,
    CapMessageType,
    CapReference,
    CapScope,
    CapSnapshot,
    CapStatus,
)
from src.cap.schemas import (
    CapAlertListPublic,
    CapAlertPublic,
    CapInfoPublic,
    PublicWarning,
    PublicWarningGroup,
    PublicWarningLater,
    PublicWarnings,
)
from src.cap.transitions import ENDED_STATES, EVER_PUBLISHED_STATES
from src.utils.datetime import utc_now

#: The newest warnings in force the public lists give.
ACTIVE_LIMIT = 100

#: The database's own clock when it reads, as ``sent`` is stored: naive UTC.
AT_THE_READ = sa.func.timezone("UTC", sa.func.statement_timestamp())


async def public_latest_active(
    *,
    session: AsyncSession,
    now: datetime | None = None,
    limit: int = ACTIVE_LIMIT,
    sent_by: sa.ColumnElement[datetime] | None = None,
) -> CapAlertListPublic:
    """The warnings that are not over at ``now`` and were sent by then.

    ``sent_by`` judges the sending by the later of ``now`` and another clock. A caller
    whose ``now`` is older than the read gives :data:`AT_THE_READ`: a message replaced
    in between has ended already, so its replacement must count.
    """
    now = now or utc_now()
    active_info = (
        select(CapInfo.id)
        .where(
            CapInfo.alert_id == CapAlert.id,
            sa.or_(CapInfo.expires.is_(None), CapInfo.expires > now),
        )
        .exists()
    )
    result = await session.execute(
        select(CapAlert)
        .where(
            CapAlert.lifecycle_state == CapLifecycleState.PUBLISHED,
            CapAlert.scope == CapScope.PUBLIC,
            CapAlert.status == CapStatus.ACTUAL,
            CapAlert.msg_type.in_({CapMessageType.ALERT, CapMessageType.UPDATE}),
            CapAlert.sent
            <= (now if sent_by is None else sa.func.greatest(sa.literal(now), sent_by)),
            active_info,
        )
        .order_by(CapAlert.sent.desc())
        .limit(limit)
        .options(*_alert_selectinload_options())
    )
    active = [
        _to_public_from_loaded(alert, redact_internal=True)
        for alert in result.scalars()
    ]
    await _attach_public_replacements(session=session, alerts=active)
    return CapAlertListPublic(data=active, count=len(active))


async def public_recent_cancels(*, session: AsyncSession) -> list[CapAlertPublic]:
    """Public, actual Cancel messages retained for RSS polling for 24 hours."""
    now = utc_now()
    result = await session.execute(
        select(CapAlert)
        .where(
            CapAlert.lifecycle_state == CapLifecycleState.PUBLISHED,
            CapAlert.scope == CapScope.PUBLIC,
            CapAlert.status == CapStatus.ACTUAL,
            CapAlert.msg_type == CapMessageType.CANCEL,
            CapAlert.sent <= now,
            CapAlert.published_at >= now - timedelta(hours=24),
        )
        .order_by(CapAlert.published_at.desc())
        .limit(100)
        .options(*_alert_selectinload_options())
    )
    return [
        _to_public_from_loaded(alert, redact_internal=True)
        for alert in result.scalars()
    ]


async def public_past_alerts(*, session: AsyncSession) -> CapAlertListPublic:
    now = utc_now()
    any_info = select(CapInfo.id).where(CapInfo.alert_id == CapAlert.id).exists()
    unexpired_info = (
        select(CapInfo.id)
        .where(
            CapInfo.alert_id == CapAlert.id,
            sa.or_(CapInfo.expires.is_(None), CapInfo.expires > now),
        )
        .exists()
    )
    result = await session.execute(
        select(CapAlert)
        .where(
            CapAlert.scope == CapScope.PUBLIC,
            CapAlert.status == CapStatus.ACTUAL,
            sa.or_(
                CapAlert.lifecycle_state.in_(ENDED_STATES),
                sa.and_(
                    CapAlert.lifecycle_state == CapLifecycleState.PUBLISHED,
                    CapAlert.msg_type.in_(
                        {CapMessageType.ALERT, CapMessageType.UPDATE}
                    ),
                    any_info,
                    ~unexpired_info,
                ),
            ),
        )
        .order_by(CapAlert.sent.desc())
        .limit(100)
        .options(*_alert_selectinload_options())
    )
    past = [
        _to_public_from_loaded(alert, redact_internal=True)
        for alert in result.scalars()
    ]
    await _attach_public_replacements(session=session, alerts=past)
    return CapAlertListPublic(data=past, count=len(past))


async def public_all_alerts(*, session: AsyncSession) -> CapAlertListPublic:
    alerts = await _public_alerts_by_state(
        session=session,
        states=EVER_PUBLISHED_STATES,
    )
    return CapAlertListPublic(data=alerts, count=len(alerts))


async def public_alert_by_identifier(
    *, session: AsyncSession, identifier: str
) -> CapAlertPublic:
    result = await session.execute(
        select(CapAlert)
        .where(CapAlert.identifier == identifier)
        .where(CapAlert.lifecycle_state.in_(EVER_PUBLISHED_STATES))
        # Public-scope only — Restricted/Private alerts are not anonymously readable.
        .where(CapAlert.scope == CapScope.PUBLIC)
        # Test, Exercise and System messages are not public warnings (#4299).
        .where(CapAlert.status == CapStatus.ACTUAL)
    )
    alert = result.scalars().first()
    if not alert:
        raise CapAlertNotFoundError()
    public = await _to_public(session=session, alert=alert, redact_internal=True)
    await _attach_public_replacements(session=session, alerts=[public])
    return public


async def latest_snapshot_for_identifier(
    *, session: AsyncSession, identifier: str
) -> CapSnapshot:
    result = await session.execute(
        select(CapSnapshot)
        # Gate the raw signed-XML snapshot on the parent alert's scope so
        # Restricted/Private alerts are not served on the anonymous endpoint.
        .join(CapAlert, CapSnapshot.alert_id == CapAlert.id)
        .where(CapSnapshot.identifier == identifier)
        .where(CapAlert.scope == CapScope.PUBLIC)
        .where(CapAlert.status == CapStatus.ACTUAL)
        .order_by(CapSnapshot.generated_at.desc())
    )
    snapshot = result.scalars().first()
    if not snapshot:
        raise CapSnapshotNotFoundError()
    return snapshot


async def _public_alerts_by_state(
    *, session: AsyncSession, states: frozenset[CapLifecycleState]
) -> list[CapAlertPublic]:
    stmt = (
        select(CapAlert)
        .where(CapAlert.lifecycle_state.in_(states))
        # Only Public-scope alerts are distributable on the anonymous feeds.
        # Restricted/Private alerts must never surface here (they carry
        # restriction/addresses targeting fields).
        .where(CapAlert.scope == CapScope.PUBLIC)
        .where(CapAlert.status == CapStatus.ACTUAL)
        .order_by(CapAlert.sent.desc())
        .limit(100)
        .options(*_alert_selectinload_options())
    )
    result = await session.execute(stmt)
    alerts = [
        _to_public_from_loaded(alert, redact_internal=True)
        for alert in result.scalars()
    ]
    await _attach_public_replacements(session=session, alerts=alerts)
    return alerts


async def _attach_public_replacements(
    *, session: AsyncSession, alerts: list[CapAlertPublic]
) -> None:
    if not alerts:
        return
    result = await session.execute(
        select(
            CapReference.sender,
            CapReference.identifier,
            CapReference.sent,
            CapAlert.identifier,
            CapAlert.msg_type,
            CapAlert.note,
        )
        .join(CapAlert, CapReference.alert_id == CapAlert.id)
        .where(
            CapReference.identifier.in_([alert.identifier for alert in alerts]),
            CapAlert.msg_type.in_({CapMessageType.UPDATE, CapMessageType.CANCEL}),
            CapAlert.lifecycle_state.in_(EVER_PUBLISHED_STATES),
            CapAlert.scope == CapScope.PUBLIC,
            CapAlert.status == CapStatus.ACTUAL,
        )
        # Oldest first: a later Update may name this one among several earlier
        # messages, and the first one after it is the message that replaced it.
        # ``sent`` holds whole seconds: the publish time decides within one.
        .order_by(CapAlert.sent, CapAlert.published_at)
    )
    replacements: dict[tuple[str, str, datetime], str] = {}
    cancellations: dict[tuple[str, str, datetime], str] = {}
    for sender, identifier, sent, successor_identifier, msg_type, note in result.all():
        key = (sender, identifier, sent)
        if msg_type == CapMessageType.UPDATE:
            replacements.setdefault(key, successor_identifier)
        elif note:
            cancellations.setdefault(key, note)
    for alert in alerts:
        key = (alert.sender, alert.identifier, _as_naive(alert.sent))
        alert.replaced_by_identifier = replacements.get(key)
        alert.cancellation_reason = cancellations.get(key)


# Existing public-site display groups, not authoritative CAP event codes. An event
# is typed freely, so the first group whose words it holds is taken; a hyphen counts
# as a space. Short words match whole: "Surface Water Flood" is no surf and "Heatwave"
# no wave at sea. A test names the group of every event of the GMS catalogue.
PUBLIC_HAZARD_GROUPS = (
    # First, because its warnings also speak of waves, the sea, the coast and floods.
    ("Tsunami", r"tsunami|seismic sea wave"),
    ("Tropical Cyclone", r"cyclone|hurricane|tropical storm|depression"),
    (
        "Marine / Small Craft",
        r"\bmarin(?:e|ers?)\b|small craft|\bsea(?:s|water)?\b|swells?\b"
        r"|\bsurf(?:ing)?\b|(?<!heat )(?<!tropical )\bwaves?\b|^storm warning\b",
    ),
    ("Flood / Heavy Rain", r"flood|\brain|\bflash"),
    ("Thunderstorm", r"thunder|lightning|storm(?! surge)"),
    ("Wind", r"wind(?!ow|ing|ward)|\bgales?\b|\bgust"),
    ("Heat", r"\bheat|high temperature"),
    ("Dust / Haze", r"\bdust|\bhaz[ey]\b|saharan|smoke"),
    ("Coastal Hazard", r"coastal|storm surge|rip current|inundation"),
)


OTHER_GROUP = "Other warnings"

# The warnings feed shows labelled Test and Exercise messages by contract;
# Draft and System messages never appear on any public feed.
WARNINGS_FEED_STATUSES = frozenset(
    {CapStatus.ACTUAL, CapStatus.TEST, CapStatus.EXERCISE}
)


def _display(alert: CapAlertPublic, info: CapInfoPublic) -> tuple[str, PublicWarning]:
    """What the lists show of one part, and the name of its hazard group."""
    product, colour = read_level(info.parameters)
    warning = PublicWarning(
        identifier=alert.identifier,
        event=info.event,
        headline=info.headline,
        areas=[area.area_desc for area in info.areas],
        expires=info.expires,
        severity=info.severity,
        status=alert.status,
        product=product.value if product else None,
        colour=colour.value if colour else None,
    )
    words = re.sub(r"[\s\u2010-\u2013-]+", " ", info.event.strip())
    group = next(
        (
            name
            for name, pattern in PUBLIC_HAZARD_GROUPS
            if re.search(pattern, words, re.IGNORECASE)
        ),
        OTHER_GROUP,
    )
    return group, warning


def select_public_warnings(
    alerts: list[CapAlertPublic], now: datetime
) -> PublicWarnings:
    if now.tzinfo is None:
        raise ValueError("An aware selection clock is required")
    instant = _as_naive(now)
    groups = {
        name: PublicWarningGroup(name=name, alerts=[])
        for name in (*(name for name, _ in PUBLIC_HAZARD_GROUPS), OTHER_GROUP)
    }
    later: list[PublicWarningLater] = []
    for alert in alerts:
        if (
            alert.scope != CapScope.PUBLIC
            or alert.status not in WARNINGS_FEED_STATUSES
            or alert.lifecycle_state != CapLifecycleState.PUBLISHED
            or alert.msg_type not in {CapMessageType.ALERT, CapMessageType.UPDATE}
            or _as_naive(alert.sent) > instant
        ):
            continue
        current = part_in_effect(alert.info, instant)
        to_come = [
            (_as_naive(info.effective), info)
            for info in alert.info
            if info.effective
            and not has_started(info, instant)
            and not has_ended(info, instant)
            and not is_all_clear(info)
        ]
        # An All Clear comes last, so then there is no part that warns.
        if current and not is_all_clear(current):
            name, warning = _display(alert, current)
            groups[name].alerts.append(warning)
        # The first to start, the most severe only between equal starts: a reader who
        # hears of tonight only is not ready for the part that starts in an hour.
        first = min((start for start, _ in to_come), default=None)
        coming = part_to_tell([i for start, i in to_come if start == first], instant)
        if coming and coming.effective:
            name, warning = _display(alert, coming)
            later.append(
                PublicWarningLater(
                    **warning.model_dump(), group=name, starts=coming.effective
                )
            )
    shown = [
        group for name, group in groups.items() if name != OTHER_GROUP or group.alerts
    ]
    for group in shown:
        group.alerts.sort(
            key=lambda item: (SEVERITY_ORDER[item.severity], item.identifier)
        )
    later.sort(
        key=lambda item: (item.starts, SEVERITY_ORDER[item.severity], item.identifier)
    )
    return PublicWarnings(
        as_of=now,
        groups=shown,
        activeCount=sum(
            alert.status == CapStatus.ACTUAL
            for group in shown
            for alert in group.alerts
        ),
        later=later,
    )


async def public_warnings(*, session: AsyncSession) -> PublicWarnings:
    # One clock for the SQL filter and the Python selection, so they agree.
    clock = datetime.now(UTC)
    now = clock.replace(tzinfo=None)
    # Published alerts are never moved to EXPIRED by time, so every alert ever
    # published stays PUBLISHED. Filter to those with an information block that
    # is not over in SQL; loading the rest (with their areas) made this slow.
    # select_public_warnings still applies the same rules and is the authority.
    not_over = (
        select(CapInfo.id)
        .where(
            CapInfo.alert_id == CapAlert.id,
            sa.or_(CapInfo.expires.is_(None), CapInfo.expires > now),
        )
        .exists()
    )
    statement = (
        select(CapAlert)
        .where(
            CapAlert.lifecycle_state == CapLifecycleState.PUBLISHED,
            CapAlert.scope == CapScope.PUBLIC,
            CapAlert.status.in_(WARNINGS_FEED_STATUSES),
            CapAlert.msg_type.in_({CapMessageType.ALERT, CapMessageType.UPDATE}),
            CapAlert.sent <= now,
            not_over,
        )
        .options(*_alert_selectinload_options())
    )
    rows = (await session.execute(statement)).scalars().all()
    return select_public_warnings(
        [_to_public_from_loaded(row, redact_internal=True) for row in rows],
        clock,
    )
