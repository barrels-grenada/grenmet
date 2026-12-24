"""GMS time-based notifications: sweeps are correct, scoped and idempotent.

The weather products, eRegister and NHC archive databases are separate in
production. These tests create just the columns each sweep reads as plain tables
in the test database, so the sweeps' SQL runs against a real PostgreSQL.
"""

import copy
import json
import uuid
from collections.abc import AsyncGenerator, Collection
from datetime import UTC, date, datetime, timedelta
from typing import cast

import pytest
from sqlalchemy import delete, event, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src import telemetry
from src.auth.models import RoleAssignmentScope, User
from src.baseline import product_access
from src.baseline.models import ApprovalPolicy
from src.cap import gms_sweeps as cap_sweeps
from src.cap.models import CapAlert, CapJobEvent, CapJobStatus, CapLifecycleState
from src.cap.schemas import CapAlertCreate, CapPublishAction
from src.cap.service import approve_alert, create_alert, publish_alert, submit_alert
from src.eregister import gms_sweeps as eregister_sweeps
from src.eregister.models import ERegisterSend
from src.feature_flags import service as flag_service
from src.feature_flags.models import FeatureFlag
from src.hr.roster.models import (
    RosterAssignment,
    RosterPeriod,
    RosterPeriodStatus,
    ShiftCatalog,
    ShiftCategory,
)
from src.notifications import gms, gms_sweeps
from src.notifications.models import (
    Notification,
    NotificationDelivery,
    NotificationPreference,
    NotificationSetting,
)
from src.utils.datetime import utc_now
from src.worker.config import worker_settings
from src.wxproducts import gms_sweeps as wxproducts_sweeps
from src.wxwatch import gms_sweeps as wxwatch_sweeps
from tests.cap.test_cap_state_machine import _VALID_PAYLOAD_DICT
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

PUBLISH_KEY = "wxproducts.products.publish"

# 11:20 UTC is 07:20 in Grenada (UTC-4): the morning forecast is 20 minutes late.
LATE_MORNING = datetime(2026, 10, 23, 11, 20, tzinfo=UTC)

TABLES = [
    "CREATE TABLE authored_products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"
    " kind text NOT NULL, published jsonb)",
    "CREATE TABLE register_observations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"
    " station_id text NOT NULL, kind text NOT NULL DEFAULT 'SYNOP',"
    " observed_at timestamptz NOT NULL, state text NOT NULL DEFAULT 'draft',"
    " actor_id text NOT NULL, review_outcome text, reviewed_at timestamptz)",
    "CREATE SCHEMA observations",
    "CREATE TABLE observations.stations (station_id text PRIMARY KEY,"
    " schedule text NOT NULL DEFAULT 'manual',"
    " manual_hours_utc smallint[] NOT NULL DEFAULT '{}',"
    " active boolean NOT NULL DEFAULT true)",
    "CREATE TABLE archive_nhc_events (id text PRIMARY KEY, product_key text NOT NULL,"
    " outcome text NOT NULL, retrieved_at timestamptz)",
]
DROP = [
    "DROP TABLE IF EXISTS authored_products",
    "DROP TABLE IF EXISTS register_observations",
    "DROP SCHEMA IF EXISTS observations CASCADE",
    "DROP TABLE IF EXISTS archive_nhc_events",
]


@pytest.fixture
async def sources(db_async: AsyncSession) -> AsyncGenerator[AsyncSession]:
    """The main test session also stands in for the three other databases."""
    for statement in [*DROP, *TABLES]:
        await db_async.execute(text(statement))
    await db_async.commit()
    try:
        yield db_async
    finally:
        await db_async.rollback()
        for statement in DROP:
            await db_async.execute(text(statement))
        await db_async.commit()


async def _staff(db: AsyncSession, *, can_publish: bool = True) -> User:
    """A GMS employee; by default one who may publish products (the key the overdue notice needs)."""
    user = await make_user(db)
    await make_department(db, "gms")
    await make_employee(db, user=user, department_id="gms")
    if can_publish:
        role, _ = await make_role_with_permission(db, PUBLISH_KEY)
        await assign_role(db, user=user, role=role, scope=RoleAssignmentScope.ALL)
    return user


_REAL_AUTHOR_CHECK = product_access.users_who_may_author


@pytest.fixture(autouse=True)
async def _observation_alerts_on(sources: AsyncSession) -> AsyncGenerator[None]:
    """The hourly missing-observation alert is behind a flag (#3027); on here."""
    sources.add(
        FeatureFlag(
            key=eregister_sweeps.OBSERVATION_ALERTS_FLAG,
            enabled=True,
            audience={"everyone": True},
        )
    )
    await sources.commit()
    flag_service.clear_cache()
    yield
    flag_service.clear_cache()


@pytest.fixture(autouse=True)
async def _marine_issued_for_the_land_tests(sources: AsyncSession) -> None:
    """Today's 05:00 Marine Forecast is out, so the land-forecast tests see only land."""
    await _publish(sources, "marine-forecast", "2026-10-23T05:00")


@pytest.fixture(autouse=True)
def _staff_may_author(monkeypatch: pytest.MonkeyPatch) -> None:
    """Grades are tested in baseline; here every GMS employee may author a kind."""

    async def everyone(
        _session: object, _kind: str, user_ids: Collection[uuid.UUID]
    ) -> set[uuid.UUID]:
        return set(user_ids)

    monkeypatch.setattr(product_access, "users_who_may_author", everyone)


async def _publish(db: AsyncSession, kind: str, issued_at: str) -> None:
    await db.execute(
        text(
            "INSERT INTO authored_products (kind, published) VALUES (:kind, CAST(:p AS jsonb))"
        ),
        {"kind": kind, "p": json.dumps({"values": {"issuedAt": issued_at}})},
    )
    await db.commit()


async def _holder(db: AsyncSession, *permissions: str) -> User:
    role, _ = await make_role_with_permission(db, *permissions)
    user = await make_user(db)
    await assign_role(db, user=user, role=role, scope=RoleAssignmentScope.ALL)
    return user


async def _on_roster(
    db: AsyncSession, user: User, day: date, start: str, end: str
) -> None:
    """Put ``user`` on a published GMS roster with a work shift from start to end."""
    await make_department(db, "gms")
    code = f"T{uuid.uuid4().hex[:6]}".upper()
    db.add(
        ShiftCatalog(
            code=code,
            label="Test shift",
            category=ShiftCategory.WORK,
            start_time=start,
            end_time=end,
        )
    )
    period = RosterPeriod(
        department_id="gms",
        period_start=day,
        period_end=day,
        status=RosterPeriodStatus.PUBLISHED,
        created_by_user_id=user.id,
    )
    db.add(period)
    await db.flush()
    db.add(
        RosterAssignment(
            roster_period_id=period.id,
            user_id=user.id,
            assignment_date=day,
            shift_code=code,
        )
    )
    await db.commit()


async def _told(db: AsyncSession, user: User, key: str) -> list[Notification]:
    return list(
        (
            await db.execute(
                select(Notification).where(
                    Notification.recipient_user_id == user.id,
                    Notification.event_key == key,
                )
            )
        ).scalars()
    )


# ── Forecast overdue ─────────────────────────────────────────────────────────


async def test_overdue_forecast_goes_to_the_forecaster_on_duty_once(
    sources: AsyncSession,
) -> None:
    on_duty = await _staff(sources)
    off_duty = await _staff(sources)
    await _on_roster(sources, on_duty, date(2026, 10, 23), "06:00", "18:00")

    assert await wxproducts_sweeps.forecast_overdue(sources, sources, LATE_MORNING) == 1
    await sources.commit()
    assert await wxproducts_sweeps.forecast_overdue(sources, sources, LATE_MORNING) == 0

    (told,) = await _told(sources, on_duty, gms.FORECAST_OVERDUE)
    assert told.title == "Morning forecast is overdue"
    assert told.in_bell
    assert await _told(sources, off_duty, gms.FORECAST_OVERDUE) == []


async def test_forecast_is_not_overdue_before_fifteen_minutes(
    sources: AsyncSession,
) -> None:
    staff = await _staff(sources)

    early = LATE_MORNING.replace(minute=10)
    assert await wxproducts_sweeps.forecast_overdue(sources, sources, early) == 0
    assert await _told(sources, staff, gms.FORECAST_OVERDUE) == []


async def test_an_issued_forecast_is_not_overdue(sources: AsyncSession) -> None:
    staff = await _staff(sources)
    await sources.execute(
        text(
            "INSERT INTO authored_products (kind, published) VALUES ('morning', CAST(:p AS jsonb))"
        ),
        {"p": json.dumps({"values": {"issuedAt": "2026-10-23T07:00"}})},
    )
    await sources.commit()

    assert await wxproducts_sweeps.forecast_overdue(sources, sources, LATE_MORNING) == 0
    assert await _told(sources, staff, gms.FORECAST_OVERDUE) == []


async def test_without_a_roster_every_forecaster_is_told(
    sources: AsyncSession,
) -> None:
    first, second = await _staff(sources), await _staff(sources)

    assert await wxproducts_sweeps.forecast_overdue(sources, sources, LATE_MORNING) == 2
    assert len(await _told(sources, first, gms.FORECAST_OVERDUE)) == 1
    assert len(await _told(sources, second, gms.FORECAST_OVERDUE)) == 1


# ── Marine Forecast overdue ──────────────────────────────────────────────────

# 09:20 UTC on the 24th is 05:20 in Grenada: the 05:00 Marine Forecast is 20 minutes late.
MARINE_LATE = datetime(2026, 10, 24, 9, 20, tzinfo=UTC)


async def test_marine_forecast_is_overdue_after_the_grace_time_and_told_once(
    sources: AsyncSession,
) -> None:
    staff = await _staff(sources)

    assert await wxproducts_sweeps.forecast_overdue(sources, sources, MARINE_LATE) == 1
    await sources.commit()
    # The next sweep, and a restart, do not tell anyone twice.
    assert await wxproducts_sweeps.forecast_overdue(sources, sources, MARINE_LATE) == 0
    later = MARINE_LATE + timedelta(minutes=5)
    assert await wxproducts_sweeps.forecast_overdue(sources, sources, later) == 0

    (told,) = await _told(sources, staff, gms.FORECAST_OVERDUE)
    assert told.title == "Marine forecast is overdue"
    assert told.body == "The Marine forecast was due at 05:00 and has not been issued."
    assert told.in_bell


async def test_marine_forecast_is_not_overdue_inside_the_grace_time(
    sources: AsyncSession,
) -> None:
    staff = await _staff(sources)
    early = MARINE_LATE.replace(minute=10)  # 05:10
    assert await wxproducts_sweeps.forecast_overdue(sources, sources, early) == 0
    assert await _told(sources, staff, gms.FORECAST_OVERDUE) == []


async def test_an_issued_marine_forecast_is_not_overdue(sources: AsyncSession) -> None:
    staff = await _staff(sources)
    await _publish(sources, "marine-forecast", "2026-10-24T05:00")

    assert await wxproducts_sweeps.forecast_overdue(sources, sources, MARINE_LATE) == 0
    assert await _told(sources, staff, gms.FORECAST_OVERDUE) == []


async def test_marine_forecast_is_not_overdue_after_it_has_been_given_up_on(
    sources: AsyncSession,
) -> None:
    await _staff(sources)
    await _publish(sources, "morning", "2026-10-24T07:00")  # keep land out of it
    # 11:20 Grenada: six hours after the issue time.
    assert (
        await wxproducts_sweeps.forecast_overdue(
            sources, sources, datetime(2026, 10, 24, 15, 20, tzinfo=UTC)
        )
        == 0
    )


async def test_a_land_forecast_does_not_clear_the_marine_forecast(
    sources: AsyncSession,
) -> None:
    await _staff(sources)
    await _publish(sources, "morning", "2026-10-24T07:00")
    assert await wxproducts_sweeps.forecast_overdue(sources, sources, MARINE_LATE) == 1


async def test_only_people_allowed_to_author_marine_are_paged_for_it(
    sources: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    morning_only = await _staff(sources)
    marine_author = await _staff(sources)
    asked: list[str] = []

    async def kind_sensitive(
        _session: object, kind: str, user_ids: Collection[uuid.UUID]
    ) -> set[uuid.UUID]:
        asked.append(kind)
        allowed = {marine_author.id} if kind == "marine-forecast" else set(user_ids)
        return allowed & set(user_ids)

    monkeypatch.setattr(product_access, "users_who_may_author", kind_sensitive)

    assert await wxproducts_sweeps.forecast_overdue(sources, sources, MARINE_LATE) == 1

    assert "marine-forecast" in asked  # duty_forecasters asked about the marine kind
    assert await _told(sources, morning_only, gms.FORECAST_OVERDUE) == []
    assert len(await _told(sources, marine_author, gms.FORECAST_OVERDUE)) == 1


async def test_the_overdue_notice_goes_to_people_who_can_publish_it(
    sources: AsyncSession,
) -> None:
    # Everyone may author (autouse fixture); only the key decides here.
    on_duty_without_key = await _staff(sources, can_publish=False)
    off_duty_with_key = await _staff(sources)
    superuser = await _staff(sources, can_publish=False)
    superuser.is_superuser = True
    sources.add(superuser)
    await sources.commit()
    await _on_roster(
        sources, on_duty_without_key, LATE_MORNING.date(), "06:00", "14:00"
    )

    told = await gms.duty_forecasters(sources, "morning", now=LATE_MORNING)

    assert off_duty_with_key.id in told
    assert superuser.id in told  # a superuser passes require_permission
    assert on_duty_without_key.id not in told


async def test_the_overdue_notice_falls_back_when_nobody_can_publish(
    sources: AsyncSession,
) -> None:
    nobody_publishes = await _staff(sources, can_publish=False)
    reviewer = await _holder(sources, "eregister.qc")

    told = await gms.duty_forecasters(sources, "morning", now=LATE_MORNING)

    assert told == {reviewer.id}
    assert nobody_publishes.id not in told


@pytest.mark.parametrize(
    ("kind", "area"),
    [
        ("morning", "gms.forecast_overdue.morning"),
        ("marine-forecast", "gms.forecast_overdue.marine_forecast"),
    ],
)
async def test_a_department_only_publish_grant_is_not_told_and_nobody_logs_once(
    sources: AsyncSession, caplog: pytest.LogCaptureFixture, kind: str, area: str
) -> None:
    gms._warned_kinds.clear()
    staff = await _staff(sources, can_publish=False)
    role, _ = await make_role_with_permission(sources, PUBLISH_KEY)
    await assign_role(
        sources,
        user=staff,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id="gms",
    )

    with caplog.at_level("WARNING", logger="src.notifications.gms"):
        told = await gms.duty_forecasters(sources, kind, now=LATE_MORNING)
        await gms.duty_forecasters(sources, kind, now=LATE_MORNING)

    assert told == set()  # the route would refuse a department-only key
    warnings = [r for r in caplog.records if "Nobody can publish" in r.message]
    assert len(warnings) == 1  # not repeated by the next sweep
    assert warnings[0].area == area
    assert telemetry._log_field_allowed("area", area)  # it reaches Sentry
    assert str(staff.id) not in warnings[0].getMessage()


async def test_duty_forecasters_is_asked_about_the_marine_kind(
    sources: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _staff(sources)
    kinds: list[str] = []
    real = gms.duty_forecasters

    async def spy(
        session: AsyncSession, kind: str, *, now: datetime | None = None
    ) -> set[uuid.UUID]:
        kinds.append(kind)
        return await real(session, kind, now=now)

    monkeypatch.setattr(gms, "duty_forecasters", spy)
    await wxproducts_sweeps.forecast_overdue(sources, sources, MARINE_LATE)
    assert kinds == ["marine-forecast"]


async def test_land_forecasts_are_overdue_exactly_as_before(
    sources: AsyncSession,
) -> None:
    staff = await _staff(sources)
    # 07:20 on the 23rd: only the morning forecast is late (marine is already out).
    assert await wxproducts_sweeps.forecast_overdue(sources, sources, LATE_MORNING) == 1
    await sources.commit()
    # 12:20: midday is late too; morning is not told again.
    midday = datetime(2026, 10, 23, 16, 20, tzinfo=UTC)
    assert await wxproducts_sweeps.forecast_overdue(sources, sources, midday) == 1
    titles = sorted(n.title for n in await _told(sources, staff, gms.FORECAST_OVERDUE))
    assert titles == ["Midday forecast is overdue", "Morning forecast is overdue"]


# ── Warning expiring ─────────────────────────────────────────────────────────


async def _published_warning(db: AsyncSession, author: User, expires: datetime):
    if await db.get(ApprovalPolicy, "cap") is None:
        db.add(ApprovalPolicy(key="cap", allow_self_approval=True))
        await db.commit()
    payload = copy.deepcopy(_VALID_PAYLOAD_DICT)
    payload["info"][0]["expires"] = expires.isoformat()
    alert = await create_alert(
        session=db, current_user=author, payload=CapAlertCreate(**payload)
    )
    for step in (submit_alert, approve_alert, publish_alert):
        await step(
            session=db,
            current_user=author,
            alert_id=alert.id,
            payload=CapPublishAction(),
        )
    return alert


async def test_warning_expiring_in_an_hour_tells_the_author_and_duty_staff_once(
    sources: AsyncSession,
) -> None:
    author = await make_user(sources, superuser=True)
    publisher = await _holder(sources, "cap.alert.publish")
    bystander = await _staff(sources)
    expires = datetime.now(UTC) + timedelta(hours=3)
    alert = await _published_warning(sources, author, expires)
    half_hour_before = expires - timedelta(minutes=30)

    assert await cap_sweeps.warning_expiring(sources, half_hour_before) == 2
    await sources.commit()
    assert await cap_sweeps.warning_expiring(sources, half_hour_before) == 0

    (told,) = await _told(sources, author, gms.WARNING_EXPIRING)
    # An expiring warning is a staff matter: open the workflow page, not the public one.
    assert told.link_path == f"/cap/admin/{alert.id}"
    assert len(await _told(sources, publisher, gms.WARNING_EXPIRING)) == 1
    assert await _told(sources, bystander, gms.WARNING_EXPIRING) == []


async def test_warning_more_than_an_hour_from_expiry_is_left_alone(
    sources: AsyncSession,
) -> None:
    author = await make_user(sources, superuser=True)
    expires = datetime.now(UTC) + timedelta(hours=3)
    await _published_warning(sources, author, expires)

    two_hours_before = expires - timedelta(hours=2)
    assert await cap_sweeps.warning_expiring(sources, two_hours_before) == 0


async def test_a_replaced_warning_does_not_expire_unannounced(
    sources: AsyncSession,
) -> None:

    author = await make_user(sources, superuser=True)
    expires = datetime.now(UTC) + timedelta(hours=3)
    alert = await _published_warning(sources, author, expires)
    row = await sources.get(CapAlert, alert.id)
    assert row is not None
    row.lifecycle_state = CapLifecycleState.EXPIRED
    await sources.commit()

    assert (
        await cap_sweeps.warning_expiring(sources, expires - timedelta(minutes=30)) == 0
    )


# ── Observation missing ──────────────────────────────────────────────────────

FIFTEEN_PAST = datetime(2026, 10, 23, 12, 15, tzinfo=UTC)
NOON = datetime(2026, 10, 23, 12, 0, tzinfo=UTC)


async def _add_observation(
    db: AsyncSession,
    *,
    observer: User,
    observed_at: datetime = NOON,
    state: str = "draft",
    review_outcome: str | None = None,
    reviewed_at: datetime | None = None,
) -> uuid.UUID:
    found = await db.scalar(
        text(
            "INSERT INTO register_observations (station_id, observed_at, state,"
            " actor_id, review_outcome, reviewed_at)"
            " VALUES ('78958', :at, :state, :actor, :outcome, :reviewed) RETURNING id"
        ),
        {
            "at": observed_at,
            "state": state,
            "actor": str(observer.id),
            "outcome": review_outcome,
            "reviewed": reviewed_at,
        },
    )
    await db.commit()
    assert found is not None
    return found


async def test_missing_hourly_observation_tells_the_observer_once(
    sources: AsyncSession,
) -> None:
    observer = await _holder(sources, "eregister.observe")
    await sources.execute(text("INSERT INTO observations.stations VALUES ('78958')"))
    await sources.commit()

    assert (
        await eregister_sweeps.observation_missing(sources, sources, FIFTEEN_PAST) == 1
    )
    await sources.commit()
    # The next five-minute run, still inside the same hour.
    later = FIFTEEN_PAST + timedelta(minutes=5)
    assert await eregister_sweeps.observation_missing(sources, sources, later) == 0

    (told,) = await _told(sources, observer, gms.OBSERVATION_MISSING)
    assert "12:00 UTC" in told.title


async def test_no_missing_observation_alert_while_the_flag_is_off(
    sources: AsyncSession,
) -> None:
    observer = await _holder(sources, "eregister.observe")
    await sources.execute(text("INSERT INTO observations.stations VALUES ('78958')"))
    await sources.execute(
        text("UPDATE flags.feature_flag SET enabled = false WHERE key = :key"),
        {"key": eregister_sweeps.OBSERVATION_ALERTS_FLAG},
    )
    await sources.commit()
    flag_service.clear_cache()

    assert (
        await eregister_sweeps.observation_missing(sources, sources, FIFTEEN_PAST) == 0
    )
    assert await _told(sources, observer, gms.OBSERVATION_MISSING) == []


async def test_a_recorded_observation_is_not_missing(sources: AsyncSession) -> None:
    observer = await _holder(sources, "eregister.observe")
    await sources.execute(text("INSERT INTO observations.stations VALUES ('78958')"))
    await _add_observation(sources, observer=observer)

    assert (
        await eregister_sweeps.observation_missing(sources, sources, FIFTEEN_PAST) == 0
    )


async def test_a_rejected_observation_still_counts_as_missing(
    sources: AsyncSession,
) -> None:
    observer = await _holder(sources, "eregister.observe")
    await sources.execute(text("INSERT INTO observations.stations VALUES ('78958')"))
    await _add_observation(sources, observer=observer, state="rejected")

    assert (
        await eregister_sweeps.observation_missing(sources, sources, FIFTEEN_PAST) == 1
    )


async def test_observer_on_duty_gets_it_and_nobody_on_shift_tells_all_observers(
    sources: AsyncSession,
) -> None:
    on_duty = await _holder(sources, "eregister.observe")
    other = await _holder(sources, "eregister.observe")
    await sources.execute(text("INSERT INTO observations.stations VALUES ('78958')"))
    await sources.commit()
    # 12:15 UTC is 08:15 in Grenada: only the day shift is on duty.
    await _on_roster(sources, on_duty, date(2026, 10, 23), "06:00", "18:00")

    assert (
        await eregister_sweeps.observation_missing(sources, sources, FIFTEEN_PAST) == 1
    )
    assert len(await _told(sources, on_duty, gms.OBSERVATION_MISSING)) == 1
    assert await _told(sources, other, gms.OBSERVATION_MISSING) == []

    # 02:15 in Grenada: the roster covers today but nobody is on shift, so
    # every holder of the permission to record observations is told.
    night = datetime(2026, 10, 23, 6, 15, tzinfo=UTC)
    assert await eregister_sweeps.observation_missing(sources, sources, night) == 2
    assert len(await _told(sources, other, gms.OBSERVATION_MISSING)) == 1


def test_hr_installs_the_duty_roster() -> None:
    from src.hr.roster import duty

    assert gms._duty_rosters == [duty.gms_duty_roster]


async def test_without_a_duty_roster_every_holder_hears(
    sources: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    on_duty = await _holder(sources, "eregister.observe")
    other = await _holder(sources, "eregister.observe")
    await _on_roster(sources, on_duty, date(2026, 10, 23), "06:00", "18:00")
    # HR switched off: notifications has no roster to ask.
    monkeypatch.setattr(gms, "_duty_rosters", [])

    assert await gms.duty_roster(sources, FIFTEEN_PAST) == (set(), False)
    told = await gms.duty_or_holders(
        sources, gms.OBSERVER_PERMISSIONS, now=FIFTEEN_PAST
    )
    assert {on_duty.id, other.id} <= told


# ── Register review requested and query ──────────────────────────────────────


async def test_accepted_unreviewed_record_asks_register_staff_other_than_the_observer(
    sources: AsyncSession,
) -> None:
    observer = await _holder(sources, "eregister.observe", "eregister.qc")
    reviewer = await _holder(sources, "eregister.qc")
    await _add_observation(sources, observer=observer, state="accepted")
    await _add_observation(
        sources, observer=observer, state="accepted", observed_at=NOON.replace(hour=11)
    )

    assert (
        await eregister_sweeps.register_review_requested(sources, sources, FIFTEEN_PAST)
        == 2
    )
    await sources.commit()
    assert (
        await eregister_sweeps.register_review_requested(sources, sources, FIFTEEN_PAST)
        == 0
    )

    # Two records fold into one notification with a count.
    (grouped,) = await _told(sources, reviewer, gms.REVIEW_REQUESTED)
    assert grouped.repeat_count == 2
    assert await _told(sources, observer, gms.REVIEW_REQUESTED) == []


async def test_a_reviewed_record_is_not_offered_for_review(
    sources: AsyncSession,
) -> None:
    observer = await _holder(sources, "eregister.observe")
    await _holder(sources, "eregister.qc")
    await _add_observation(
        sources,
        observer=observer,
        state="accepted",
        review_outcome="reviewed",
        reviewed_at=NOON,
    )

    assert (
        await eregister_sweeps.register_review_requested(sources, sources, FIFTEEN_PAST)
        == 0
    )


async def test_a_query_tells_the_observer_once_and_a_new_query_tells_again(
    sources: AsyncSession,
) -> None:
    observer = await _holder(sources, "eregister.observe")
    bystander = await _holder(sources, "eregister.qc")
    record = await _add_observation(
        sources,
        observer=observer,
        state="accepted",
        review_outcome="query",
        reviewed_at=NOON + timedelta(minutes=5),
    )

    assert await eregister_sweeps.record_query(sources, sources, FIFTEEN_PAST) == 1
    await sources.commit()
    assert await eregister_sweeps.record_query(sources, sources, FIFTEEN_PAST) == 0
    assert await _told(sources, bystander, gms.RECORD_QUERY) == []

    # The reviewer replaces the review with a fresh query: the observer is told again.
    await sources.execute(
        text("UPDATE register_observations SET reviewed_at = :at WHERE id = :id"),
        {"at": NOON + timedelta(minutes=10), "id": record},
    )
    await sources.commit()
    assert await eregister_sweeps.record_query(sources, sources, FIFTEEN_PAST) == 1
    assert len(await _told(sources, observer, gms.RECORD_QUERY)) == 2


# ── Send failed ──────────────────────────────────────────────────────────────


async def test_a_failed_wis2_publication_tells_senders_once_and_reaches_the_bell(
    sources: AsyncSession,
) -> None:
    sender = await _holder(sources, "eregister.send")
    sources.add(
        ERegisterSend(
            observation_id=uuid.uuid4(),
            station_id="78958",
            observed_at=utc_now() - timedelta(hours=1),
            target="wis2",
            status="failed",
            attempts=5,
        )
    )
    await sources.commit()

    assert await eregister_sweeps.send_failed(sources) == 1
    await sources.commit()
    assert await eregister_sweeps.send_failed(sources) == 0

    (told,) = await _told(sources, sender, gms.SEND_FAILED)
    assert told.title == "Send failed: WIS2 publication"
    assert told.in_bell


async def test_a_send_refused_by_design_is_not_reported_as_failed(
    sources: AsyncSession,
) -> None:
    """An hour owned by the automatic source is not a fault: the refusal stays in
    the history and duty is not told. A missing configuration still is (#2789)."""
    sender = await _holder(sources, "eregister.send")
    for target, policy in (("wis2", True), ("email", True), ("email", False)):
        sources.add(
            ERegisterSend(
                observation_id=uuid.uuid4(),
                station_id="78958",
                observed_at=utc_now() - timedelta(hours=1),
                target=target,
                status="failed",
                attempts=0,
                last_error="refused",
                detail={"refused": True, "policy": policy},
                refused_by_policy=policy,
            )
        )
    await sources.commit()

    assert await eregister_sweeps.send_failed(sources) == 1
    (told,) = await _told(sources, sender, gms.SEND_FAILED)
    assert told.title == "Send failed: observation email"


async def test_a_send_that_is_still_retrying_is_not_reported(
    sources: AsyncSession,
) -> None:
    sender = await _holder(sources, "eregister.send")
    sources.add(
        ERegisterSend(
            observation_id=uuid.uuid4(),
            station_id="78958",
            observed_at=utc_now(),
            target="email",
            status="queued",
            attempts=2,
        )
    )
    await sources.commit()

    assert await eregister_sweeps.send_failed(sources) == 0
    assert await _told(sources, sender, gms.SEND_FAILED) == []


async def test_a_failed_warning_delivery_tells_senders_once(
    sources: AsyncSession,
) -> None:
    sender = await _holder(sources, "cap.integrations.manage")
    job = CapJobEvent(
        kind="publish.webhooks",
        payload={},
        status=CapJobStatus.FAILED,
        attempts=worker_settings.CAP_JOB_MAX_ATTEMPTS,
    )
    sources.add(job)
    await sources.commit()

    assert await cap_sweeps.delivery_failed(sources) >= 1
    await sources.commit()
    # The dedupe key holds: the second sweep tells nobody (a lost key would
    # bump the grouped notification's repeat count instead of adding a row).
    assert await cap_sweeps.delivery_failed(sources) == 0
    await sources.commit()

    told = [
        n
        for n in await _told(sources, sender, gms.SEND_FAILED)
        if n.entity_id == str(job.id)
    ]
    assert len(told) == 1
    assert told[0].entity_type == "cap_job"
    assert told[0].title == "Send failed: warning delivery"


# ── National Hurricane Center product ────────────────────────────────────────


async def test_new_nhc_product_tells_gms_staff_once(sources: AsyncSession) -> None:
    staff = await _staff(sources)
    now = datetime.now(UTC)
    await sources.execute(
        text(
            "INSERT INTO archive_nhc_events VALUES"
            " ('e1', 'tropical-outlook', 'downloaded', :now),"
            " ('e2', 'tropical-outlook', 'checked_unchanged', :now)"
        ),
        {"now": now},
    )
    await sources.commit()

    assert await wxwatch_sweeps.nhc_products(sources, sources, now) == 1
    await sources.commit()
    assert await wxwatch_sweeps.nhc_products(sources, sources, now) == 0
    (told,) = await _told(sources, staff, gms.NHC_PRODUCT)
    assert told.body == "tropical-outlook was collected."


async def test_nhc_products_send_one_email_per_sweep_with_bell_off(
    sources: AsyncSession,
) -> None:
    staff = await _staff(sources)
    sources.add(
        NotificationPreference(
            user_id=staff.id,
            event_key=gms.NHC_PRODUCT,
            bell_enabled=False,
            email_enabled=True,
        )
    )
    now = datetime.now(UTC)
    download = text(
        "INSERT INTO archive_nhc_events VALUES (:id, :product, 'downloaded', :now)"
    )
    products = ["outlook", "discussion", "advisory", "track", "wind"]
    await sources.execute(
        download,
        [
            {"id": str(index), "product": product, "now": now}
            for index, product in enumerate(products)
        ],
    )
    await sources.commit()
    emails = (
        select(Notification)
        .join(NotificationDelivery)
        .where(
            Notification.recipient_user_id == staff.id,
            Notification.event_key == gms.NHC_PRODUCT,
        )
    )

    await wxwatch_sweeps.nhc_products(sources, sources, now)
    await sources.commit()
    notice = (await sources.scalars(emails)).one()
    assert not notice.in_bell
    assert notice.repeat_count == 5
    assert all(product in notice.body for product in products)
    assert notice.link_path == "/wxproducts/nhc"
    assert await wxwatch_sweeps.nhc_products(sources, sources, now) == 0

    later = now + timedelta(minutes=5)
    await sources.execute(download, {"id": "5", "product": "rainfall", "now": later})
    await wxwatch_sweeps.nhc_products(sources, sources, later)
    await sources.commit()
    later_emails = emails.where(Notification.id != notice.id)
    next_notice = (await sources.scalars(later_emails)).one()
    assert next_notice.body == "rainfall was collected."


async def test_a_long_nhc_list_counts_what_it_cannot_name(
    sources: AsyncSession,
) -> None:
    staff = await _staff(sources)
    now = datetime.now(UTC)
    products = [f"al012026-forecastGraphics-product-{n:02}" for n in range(50)]
    await sources.execute(
        text(
            "INSERT INTO archive_nhc_events"
            " VALUES (:product, :product, 'downloaded', :now)"
        ),
        [{"product": product, "now": now} for product in products],
    )
    await sources.commit()

    await wxwatch_sweeps.nhc_products(sources, sources, now)
    await sources.commit()

    (told,) = await _told(sources, staff, gms.NHC_PRODUCT)
    named = [product for product in products if product in told.body]
    assert told.body.endswith(f" and {50 - len(named)} more were collected.")
    assert told.repeat_count == 50


async def test_announced_nhc_products_do_not_hide_later_ones(
    sources: AsyncSession,
) -> None:
    await _staff(sources)
    now = datetime.now(UTC)
    download = text(
        "INSERT INTO archive_nhc_events VALUES (:id, :id, 'downloaded', :at)"
    )
    earlier = now - timedelta(minutes=10)
    await sources.execute(
        download, [{"id": f"fixed-{n:02}", "at": earlier} for n in range(50)]
    )
    await sources.commit()
    await wxwatch_sweeps.nhc_products(sources, sources, now)
    await sources.commit()

    await sources.execute(download, {"id": "storm-track", "at": now})
    await sources.commit()

    assert await wxwatch_sweeps.nhc_products(sources, sources, now) == 1


async def _nhc_until_quiet(sources: AsyncSession, now: datetime) -> int:
    """Run the NHC sweep as the job would, every 5 minutes, until it tells nothing."""
    total = 0
    for run in range(100):
        # The clock moves five minutes per run, as the cron does.
        told = await wxwatch_sweeps.nhc_products(
            sources, sources, now + timedelta(minutes=5 * run)
        )
        await sources.commit()
        if not told:
            return total
        total += told
    raise AssertionError("the NHC sweep never settled")


async def test_a_backlog_of_nhc_products_is_told_in_small_runs_exactly_once(
    sources: AsyncSession,
) -> None:
    staff = await _staff(sources)
    now = datetime.now(UTC)
    count = wxwatch_sweeps.NHC_MAX_ROWS * 2 + 7
    await sources.execute(
        text("INSERT INTO archive_nhc_events VALUES (:id, :id, 'downloaded', :at)"),
        [{"id": f"p-{n:03}", "at": now - timedelta(minutes=n)} for n in range(count)],
    )
    await sources.commit()

    assert await wxwatch_sweeps.nhc_products(sources, sources, now) == (
        wxwatch_sweeps.NHC_MAX_ROWS
    )  # one run never takes more than the cap
    await sources.commit()
    assert await _nhc_until_quiet(sources, now) == count - wxwatch_sweeps.NHC_MAX_ROWS

    # Products of one kind group into one notice; its repeat count is how many.
    told = await _told(sources, staff, gms.NHC_PRODUCT)
    assert sum(notice.repeat_count for notice in told) == count
    assert await _nhc_until_quiet(sources, now) == 0


async def test_snoozed_nhc_products_do_not_take_up_the_places(
    sources: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.notifications.models import NotificationSnooze

    await _staff(sources)
    monkeypatch.setattr(wxwatch_sweeps, "NHC_MAX_ROWS", 2)
    # The real archive keys its products by uuid; the snooze stores text.
    await sources.execute(
        text("ALTER TABLE archive_nhc_events ALTER COLUMN id TYPE uuid USING id::uuid")
    )
    now = datetime.now(UTC)
    snoozed = [str(uuid.uuid4()) for _ in range(2)]
    opened = [str(uuid.uuid4()) for _ in range(2)]
    await sources.execute(
        text(
            "INSERT INTO archive_nhc_events VALUES"
            " (cast(:id as uuid), :id, 'downloaded', :at)"
        ),
        [
            {"id": snoozed[0], "at": now - timedelta(minutes=30)},
            {"id": snoozed[1], "at": now - timedelta(minutes=29)},
            {"id": opened[0], "at": now - timedelta(minutes=2)},
            {"id": opened[1], "at": now - timedelta(minutes=1)},
        ],
    )
    for entity in snoozed:
        sources.add(
            NotificationSnooze(
                organisation_id=gms.organisation_id(),
                event_key=gms.NHC_PRODUCT,
                entity_type="nhc_event",
                entity_id=entity,
                until=utc_now() + timedelta(hours=1),
            )
        )
    await sources.commit()

    assert await wxwatch_sweeps.nhc_products(sources, sources, now) == 2
    await sources.commit()
    assert await wxwatch_sweeps.nhc_products(sources, sources, now) == 0


async def test_announced_nhc_products_cost_one_query_not_one_each(
    sources: AsyncSession,
) -> None:
    await _staff(sources)
    now = datetime.now(UTC)
    download = text(
        "INSERT INTO archive_nhc_events VALUES (:id, :id, 'downloaded', :at)"
    )
    earlier = now - timedelta(hours=2)
    await sources.execute(
        download, [{"id": f"old-{n:03}", "at": earlier} for n in range(490)]
    )
    await sources.commit()
    assert await _nhc_until_quiet(sources, now) == 490
    await sources.execute(download, [{"id": f"new-{n}", "at": now} for n in range(10)])
    await sources.commit()

    statements: list[str] = []

    def record(*args: object) -> None:
        statements.append(str(args[2]))

    engine = (await sources.connection()).sync_engine
    event.listen(engine, "before_cursor_execute", record)
    try:
        assert await wxwatch_sweeps.nhc_products(sources, sources, now) == 10
        await sources.commit()
    finally:
        event.remove(engine, "before_cursor_execute", record)

    # A few for each of the ten new products; 490 old ones would add thousands.
    assert len(statements) < 150


async def test_the_nhc_sweep_runs_after_the_others(sources: AsyncSession) -> None:
    ran: list[str] = []

    def sweep(module: str) -> gms_sweeps.Sweep:
        async def run(_session: AsyncSession, _now: datetime | None) -> int:
            ran.append(module)
            return 0

        run.__module__ = module
        return run

    modules = ["src.wxwatch.gms_sweeps", "src.cap.gms_sweeps", "src.wxproducts.x"]
    await gms_sweeps.run(sources, [sweep(module) for module in modules])

    assert ran == [modules[1], modules[2], modules[0]]


@pytest.fixture
async def nhc_role_holder(db_async: AsyncSession) -> AsyncGenerator[tuple[User, str]]:
    """Someone who hears of NHC products by role alone, and that role's name."""
    role, _ = await make_role_with_permission(db_async)
    person = await make_user(db_async)
    await assign_role(db_async, user=person, role=role, scope=RoleAssignmentScope.ALL)
    setting = NotificationSetting(
        organisation_id=gms.organisation_id(),
        event_key=gms.NHC_PRODUCT,
        recipient_roles=[role.name],
    )
    db_async.add(setting)
    await db_async.commit()
    try:
        yield person, role.name
    finally:
        await db_async.rollback()
        await db_async.execute(
            delete(NotificationSetting).where(
                NotificationSetting.event_key == gms.NHC_PRODUCT
            )
        )
        await db_async.commit()


@pytest.mark.usefixtures("nhc_role_holder")
async def test_an_nhc_product_is_announced_once_everyone_was_told(
    sources: AsyncSession,
) -> None:
    await _staff(sources)
    now = datetime.now(UTC)
    await sources.execute(
        text(
            "INSERT INTO archive_nhc_events VALUES ('e1', 'outlook', 'downloaded', :now)"
        ),
        {"now": now},
    )
    await sources.commit()
    assert await wxwatch_sweeps.nhc_products(sources, sources, now) == 2
    await sources.commit()
    assert await wxwatch_sweeps.nhc_products(sources, sources, now) == 0

    newcomer = await _staff(sources)
    assert await wxwatch_sweeps.nhc_products(sources, sources, now) == 1
    await sources.commit()

    (told,) = await _told(sources, newcomer, gms.NHC_PRODUCT)
    assert told.entity_id == "e1"


async def test_an_audience_named_by_role_does_not_crowd_out_later_products(
    sources: AsyncSession,
    nhc_role_holder: tuple[User, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    person, _ = nhc_role_holder
    monkeypatch.setattr(wxwatch_sweeps, "NHC_MAX_ROWS", 1)
    now = datetime.now(UTC)
    await sources.execute(
        text("INSERT INTO archive_nhc_events VALUES (:id, :id, 'downloaded', :at)"),
        [
            {"id": "first", "at": now - timedelta(minutes=10)},
            {"id": "second", "at": now},
        ],
    )
    await sources.commit()

    assert await wxwatch_sweeps.nhc_products(sources, sources, now) == 1
    await sources.commit()
    assert await wxwatch_sweeps.nhc_products(sources, sources, now) == 1
    await sources.commit()

    told = await _told(sources, person, gms.NHC_PRODUCT)
    assert {notice.entity_id for notice in told} >= {"second"}


# ── Runner ───────────────────────────────────────────────────────────────────


async def test_first_weather_sweep_only_notifies_for_today_and_three_hours(
    sources: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.database import async_session_factory

    staff = await _staff(sources)
    # Already tomorrow in UTC, still 21:00 on the 23rd in Grenada.
    now = datetime(2026, 10, 24, 1, tzinfo=UTC)
    await _publish(sources, "evening", "2026-10-22T18:00")
    since = now - timedelta(hours=3)
    await sources.execute(
        text(
            "INSERT INTO archive_nhc_events VALUES"
            " ('old', 'outlook', 'downloaded', :old),"
            " ('recent', 'outlook', 'downloaded', :since),"
            " ('future', 'outlook', 'downloaded', :future)"
        ),
        {
            "old": since - timedelta(seconds=1),
            "since": since,
            "future": now + timedelta(seconds=1),
        },
    )
    await sources.commit()
    for module in ("wxproducts", "wxwatch"):
        monkeypatch.setattr(
            f"src.{module}.database.create_session", async_session_factory
        )
    sweeps = [wxproducts_sweeps.run, wxwatch_sweeps.run]
    assert await gms_sweeps.run(sources, sweeps, now) == 2
    (forecast,) = await _told(sources, staff, gms.FORECAST_OVERDUE)
    assert forecast.entity_id == "evening:2026-10-23"
    (product,) = await _told(sources, staff, gms.NHC_PRODUCT)
    assert product.entity_id == "recent"
    assert product.repeat_count == 1
    assert await gms_sweeps.run(sources, sweeps, now) == 0


class _Broken:
    async def execute(self, *_args: object, **_kwargs: object) -> None:
        raise RuntimeError("source down")

    scalar = execute


async def test_one_failing_source_does_not_stop_the_others(
    sources: AsyncSession,
) -> None:
    staff = await _staff(sources)
    now = datetime.now(UTC)
    await sources.execute(
        text(
            "INSERT INTO archive_nhc_events VALUES ('e1', 'outlook', 'downloaded', :now)"
        ),
        {"now": now},
    )
    await sources.commit()
    broken = cast(AsyncSession, _Broken())

    total = await gms_sweeps.run_steps(
        sources,
        {
            "forecast_overdue": lambda: wxproducts_sweeps.forecast_overdue(
                sources, broken, now
            ),
            "observation_missing": lambda: eregister_sweeps.observation_missing(
                sources, broken, now
            ),
            "nhc_products": lambda: wxwatch_sweeps.nhc_products(sources, sources, now),
        },
        sources=(sources,),
    )
    # The failed steps rolled the session back, which expires every loaded row.
    await sources.refresh(staff)

    assert total == 1
    assert len(await _told(sources, staff, gms.NHC_PRODUCT)) == 1


async def test_one_failing_module_does_not_stop_the_next(
    sources: AsyncSession,
) -> None:
    staff = await _staff(sources)
    now = datetime.now(UTC)
    await sources.execute(
        text(
            "INSERT INTO archive_nhc_events VALUES ('e1', 'outlook', 'downloaded', :now)"
        ),
        {"now": now},
    )
    await sources.commit()

    async def broken(_session: AsyncSession, _now: datetime | None) -> int:
        raise KeyError("surprise")

    async def nhc(session: AsyncSession, at: datetime | None) -> int:
        told = await wxwatch_sweeps.nhc_products(session, sources, at)
        await session.commit()
        return told

    total = await gms_sweeps.run(sources, [broken, nhc, broken], now)

    assert total == 1
    assert len(await _told(sources, staff, gms.NHC_PRODUCT)) == 1


async def _failed_wis2_send(db: AsyncSession) -> User:
    sender = await _holder(db, "eregister.send")
    db.add(
        ERegisterSend(
            observation_id=uuid.uuid4(),
            station_id="78958",
            observed_at=utc_now() - timedelta(hours=1),
            target="wis2",
            status="failed",
            attempts=5,
        )
    )
    await db.commit()
    return sender


async def test_failed_sends_are_told_without_an_eregister_database(
    sources: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.eregister import database as register_database

    sender = await _failed_wis2_send(sources)
    monkeypatch.setattr(register_database, "create_session", lambda: None)

    assert await eregister_sweeps.run(sources) == 1
    assert len(await _told(sources, sender, gms.SEND_FAILED)) == 1


async def test_missing_deployed_register_fails_after_sending_failure_alerts(
    sources: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.config import settings

    sender = await _failed_wis2_send(sources)
    monkeypatch.setattr(settings, "ENVIRONMENT", "staging")
    monkeypatch.setattr("src.eregister.database.create_session", lambda: None)
    with pytest.raises(RuntimeError, match="EREGISTER_DATABASE_URL"):
        await gms_sweeps.run(sources, [eregister_sweeps.run])
    assert len(await _told(sources, sender, gms.SEND_FAILED)) == 1


async def test_a_broken_eregister_setting_cannot_hold_back_failed_send_alerts(
    sources: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.eregister import database as register_database

    sender = await _failed_wis2_send(sources)

    def broken() -> AsyncSession:
        raise ValueError("not a PostgreSQL URL")

    monkeypatch.setattr(register_database, "create_session", broken)

    await gms_sweeps.run(sources, [eregister_sweeps.run])
    assert len(await _told(sources, sender, gms.SEND_FAILED)) == 1


async def test_modules_without_their_database_skip_their_sweeps(
    sources: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.wxproducts import database as weather_database
    from src.wxwatch import database as archive_database

    monkeypatch.setattr(weather_database, "create_session", lambda: None)
    monkeypatch.setattr(archive_database, "create_session", lambda: None)

    assert await wxproducts_sweeps.run(sources, LATE_MORNING) == 0
    assert await wxwatch_sweeps.run(sources, LATE_MORNING) == 0


async def _nothing(*_args: object) -> set[uuid.UUID]:
    return set()


async def test_nobody_allowed_to_author_falls_back_to_senior_holders_not_all_staff(
    sources: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    ordinary = await _staff(sources)  # active GMS employee, no authoring grade
    senior = await _holder(sources, "eregister.qc")
    monkeypatch.setattr(product_access, "users_who_may_author", _nothing)

    assert await wxproducts_sweeps.forecast_overdue(sources, sources, LATE_MORNING) == 1

    assert await _told(sources, ordinary, gms.FORECAST_OVERDUE) == []
    assert len(await _told(sources, senior, gms.FORECAST_OVERDUE)) == 1


# ── Follow-ups from the review of part 9 ─────────────────────────────────────


async def test_an_automatic_station_never_raises_a_missing_observation(
    sources: AsyncSession,
) -> None:
    await _holder(sources, "eregister.observe")
    await sources.execute(
        text("INSERT INTO observations.stations VALUES ('AWS01', 'automatic', '{}')")
    )
    await sources.commit()

    assert (
        await eregister_sweeps.observation_missing(sources, sources, FIFTEEN_PAST) == 0
    )


async def test_an_inactive_station_never_raises_a_missing_observation(
    sources: AsyncSession,
) -> None:
    await _holder(sources, "eregister.observe")
    await sources.execute(
        text(
            "INSERT INTO observations.stations (station_id, active)"
            " VALUES ('OLD01', false)"
        )
    )
    await sources.commit()

    assert (
        await eregister_sweeps.observation_missing(sources, sources, FIFTEEN_PAST) == 0
    )


async def test_a_hybrid_station_is_only_missing_in_its_manual_hours(
    sources: AsyncSession,
) -> None:
    await _holder(sources, "eregister.observe")
    await sources.execute(
        text("INSERT INTO observations.stations VALUES ('MIX01', 'hybrid', '{12}')")
    )
    await sources.commit()

    # 12:00 UTC is a manual hour; 13:00 UTC is the automatic station's.
    assert (
        await eregister_sweeps.observation_missing(sources, sources, FIFTEEN_PAST) == 1
    )
    await sources.commit()
    later = FIFTEEN_PAST + timedelta(hours=1)
    assert await eregister_sweeps.observation_missing(sources, sources, later) == 0


async def test_a_department_scoped_observer_hears_about_a_missing_observation(
    sources: AsyncSession,
) -> None:
    await make_department(sources, "gms")
    role, _ = await make_role_with_permission(sources, "eregister.observe")
    observer = await make_user(sources)
    await assign_role(
        sources,
        user=observer,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id="gms",
    )
    await sources.execute(text("INSERT INTO observations.stations VALUES ('78958')"))
    await sources.commit()

    assert (
        await eregister_sweeps.observation_missing(sources, sources, FIFTEEN_PAST) == 1
    )

    assert len(await _told(sources, observer, gms.OBSERVATION_MISSING)) == 1


async def test_a_grant_scoped_to_another_department_hears_nothing(
    sources: AsyncSession,
) -> None:
    await make_department(sources, "gms")
    await make_department(sources, "other")
    role, _ = await make_role_with_permission(sources, "eregister.observe")
    outsider = await make_user(sources)
    await assign_role(
        sources,
        user=outsider,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id="other",
    )
    await sources.execute(text("INSERT INTO observations.stations VALUES ('78958')"))
    await sources.commit()

    assert (
        await eregister_sweeps.observation_missing(sources, sources, FIFTEEN_PAST) == 0
    )


async def test_finding_the_duty_forecasters_does_not_query_per_staff_member(
    sources: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(product_access, "users_who_may_author", _REAL_AUTHOR_CHECK)

    async def count_statements() -> int:
        statements: list[str] = []

        def capture(_conn: object, _cursor: object, statement: str, *_rest: object):
            statements.append(statement)

        engine = sources.sync_session.get_bind()
        event.listen(engine, "before_cursor_execute", capture)
        try:
            await gms.duty_forecasters(sources, "morning", now=LATE_MORNING)
        finally:
            event.remove(engine, "before_cursor_execute", capture)
        return len(statements)

    await _staff(sources)
    few = await count_statements()
    for _ in range(5):
        await _staff(sources)
    assert await count_statements() == few
