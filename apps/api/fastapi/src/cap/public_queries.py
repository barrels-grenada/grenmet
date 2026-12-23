"""Read-only queries behind the public CAP feeds and warnings."""

from collections.abc import Collection
from datetime import UTC, datetime, timedelta
from uuid import UUID

import sqlalchemy as sa
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.cap.common import _as_naive
from src.cap.exceptions import (
    CapAlertNotFoundError,
    CapSnapshotNotFoundError,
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
    PublicWarnings,
)
from src.cap.transitions import ENDED_STATES, EVER_PUBLISHED_STATES
from src.utils.datetime import utc_now


async def public_latest_active(*, session: AsyncSession) -> CapAlertListPublic:
    now = utc_now()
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
            CapAlert.sent <= now,
            active_info,
        )
        .order_by(CapAlert.sent.desc())
        .limit(100)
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
        .order_by(CapAlert.sent.desc())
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


# The warnings feed shows labelled Test and Exercise messages by contract;
# Draft and System messages never appear on any public feed.
WARNINGS_FEED_STATUSES = frozenset(
    {CapStatus.ACTUAL, CapStatus.TEST, CapStatus.EXERCISE}
)


def _has_started(info: CapInfo | CapInfoPublic, instant: datetime) -> bool:
    return info.effective is None or _as_naive(info.effective) <= instant


def _has_ended(info: CapInfo | CapInfoPublic, instant: datetime) -> bool:
    return info.expires is not None and _as_naive(info.expires) <= instant


async def _updates_taking_over(
    *, session: AsyncSession, update_ids: Collection[UUID]
) -> frozenset[UUID]:
    """The Updates that replaced a warning while it was shown as in effect.

    Publishing an Update ends the warning it replaces at once. If that warning was in
    effect, the Update must show at once too, or there is a time without any warning.
    An Update of a warning that had not started takes nothing away, so it waits for its
    own start. The replaced warning can itself be an Update that showed early, so the
    walk goes back until a warning that had started, or had ended, when it was replaced.
    """
    taking_over: set[UUID] = set()
    steps = {(update_id, update_id) for update_id in update_ids}
    seen = set(steps)
    while steps:
        rows = await session.execute(
            select(CapReference.alert_id, CapAlert)
            .join(
                CapAlert,
                sa.and_(
                    CapAlert.identifier == CapReference.identifier,
                    CapAlert.sender == CapReference.sender,
                    CapAlert.sent == CapReference.sent,
                ),
            )
            .where(CapReference.alert_id.in_({message for _, message in steps}))
            .options(selectinload(CapAlert.info_blocks))
        )
        replaced: dict[UUID, list[CapAlert]] = {}
        for message, earlier in rows.all():
            replaced.setdefault(message, []).append(earlier)
        further: set[tuple[UUID, UUID]] = set()
        for update_id, message in steps:
            for earlier in replaced.get(message, []):
                if earlier.expired_at is None:
                    continue
                at = _as_naive(earlier.expired_at)
                blocks = [b for b in earlier.info_blocks if not _has_ended(b, at)]
                if any(_has_started(block, at) for block in blocks):
                    taking_over.add(update_id)
                elif blocks and earlier.msg_type == CapMessageType.UPDATE:
                    further.add((update_id, earlier.id))
        steps = {step for step in further - seen if step[0] not in taking_over}
        seen |= steps
    return frozenset(taking_over)


def select_public_warnings(
    alerts: list[CapAlertPublic],
    now: datetime,
    *,
    taking_over: Collection[UUID] = frozenset(),
) -> PublicWarnings:
    """The warnings in effect at ``now``, by hazard.

    ``taking_over`` names the Updates that show before their own start
    (:func:`_updates_taking_over`).
    """
    import re

    from src.cap.schemas import PublicWarning, PublicWarningGroup

    if now.tzinfo is None:
        raise ValueError("An aware selection clock is required")
    instant = _as_naive(now)
    groups = [
        PublicWarningGroup(name=name, alerts=[]) for name, _ in PUBLIC_HAZARD_GROUPS
    ]
    other = PublicWarningGroup(name="Other warnings", alerts=[])
    order = {"Extreme": 0, "Severe": 1, "Moderate": 2, "Minor": 3, "Unknown": 4}
    for alert in alerts:
        if (
            alert.scope != CapScope.PUBLIC
            or alert.status not in WARNINGS_FEED_STATUSES
            or alert.lifecycle_state != CapLifecycleState.PUBLISHED
            or alert.msg_type not in {CapMessageType.ALERT, CapMessageType.UPDATE}
            or _as_naive(alert.sent) > instant
        ):
            continue
        candidates = [
            info
            for info in alert.info
            if (alert.id in taking_over or _has_started(info, instant))
            and not _has_ended(info, instant)
        ]
        if not candidates:
            continue
        info = min(
            candidates,
            key=lambda item: (
                not _has_started(item, instant),
                not item.language.lower().startswith("en"),
                item.sequence,
                str(item.id),
            ),
        )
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
                groups[index]
                for index, (_, pattern) in enumerate(PUBLIC_HAZARD_GROUPS)
                if re.search(pattern, words, re.IGNORECASE)
            ),
            other,
        )
        group.alerts.append(warning)
    if other.alerts:
        groups.append(other)
    for group in groups:
        group.alerts.sort(
            key=lambda item: (order[item.severity.value], item.identifier)
        )
    return PublicWarnings(
        as_of=now,
        groups=groups,
        activeCount=sum(
            alert.status == CapStatus.ACTUAL
            for group in groups
            for alert in group.alerts
        ),
    )


async def public_warnings(*, session: AsyncSession) -> PublicWarnings:
    # One clock for the SQL filter and the Python selection, so they agree.
    clock = datetime.now(UTC)
    now = clock.replace(tzinfo=None)
    # Published alerts are never moved to EXPIRED by time, so every alert ever
    # published stays PUBLISHED. Filter to those with an information block in
    # effect now in SQL; loading the rest (with their areas) made this slow.
    # An Update that starts later is loaded too: it can show before its start.
    # select_public_warnings applies the rules and is the authority.
    in_effect = (
        select(CapInfo.id)
        .where(
            CapInfo.alert_id == CapAlert.id,
            sa.or_(
                CapAlert.msg_type == CapMessageType.UPDATE,
                CapInfo.effective.is_(None),
                CapInfo.effective <= now,
            ),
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
            in_effect,
        )
        .options(*_alert_selectinload_options())
    )
    rows = (await session.execute(statement)).scalars().all()
    alerts = [_to_public_from_loaded(row, redact_internal=True) for row in rows]
    waiting = [
        alert.id
        for alert in alerts
        if alert.msg_type == CapMessageType.UPDATE
        and not any(
            _has_started(info, now) and not _has_ended(info, now) for info in alert.info
        )
    ]
    return select_public_warnings(
        alerts,
        clock,
        taking_over=await _updates_taking_over(session=session, update_ids=waiting),
    )
