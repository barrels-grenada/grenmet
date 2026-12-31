from datetime import UTC, datetime, timedelta
from uuid import uuid4

import httpx
import pytest
from fakeredis import FakeAsyncRedis
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap import cache, public_queries, service
from src.cap.catalogue import HAZARD_GROUPS
from src.cap.mapping import _alert_selectinload_options, _to_public_from_loaded
from src.cap.models import (
    CapAlert,
    CapCertainty,
    CapInfo,
    CapLifecycleState,
    CapMessageType,
    CapScope,
    CapStatus,
    CapUrgency,
)
from src.cap.schemas import CapAlertPublic, CapInfoPublic
from src.hazard_library.cap_codes import CapCategory, CapSeverity
from src.utils.datetime import utc_now
from tests.cap.parts import add_part, message, now_and_later, refer
from tests.factories import make_user

NOW = datetime(2026, 9, 17, 12, tzinfo=UTC)


def info(**changes):
    values = {
        "id": uuid4(),
        "sequence": 0,
        "language": "en",
        "event": "Gale Warning",
        "headline": "Gale winds",
        "description": "Warning",
        "expires": NOW + timedelta(hours=1),
    }
    return CapInfoPublic.model_validate({**values, **changes})


def alert(**changes):
    values = {
        "id": uuid4(),
        "identifier": str(uuid4()),
        "sender": "GMS",
        "sent": NOW,
        "status": "Actual",
        "scope": "Public",
        "msg_type": "Alert",
        "lifecycle_state": "PUBLISHED",
        "created_by_user_id": uuid4(),
        "created_at": NOW,
        "updated_at": NOW,
        "info": [info()],
    }
    return CapAlertPublic.model_validate({**values, **changes})


def test_groups_sort_and_preserve_unknown_events():
    result = service.select_public_warnings(
        [
            alert(identifier="minor", info=[info(severity="Minor")]),
            alert(identifier="extreme", info=[info(severity="Extreme")]),
            alert(identifier="ash", info=[info(event="Volcanic ash")]),
        ],
        NOW,
    )
    assert result.activeCount == 3
    assert [
        item.identifier
        for item in next(g for g in result.groups if g.name == "Wind").alerts
    ] == ["extreme", "minor"]
    assert result.groups[-1].name == "Other warnings"
    assert result.groups[-1].alerts[0].identifier == "ash"
    assert service.select_public_warnings([], NOW).activeCount == 0


OTHER = "Other warnings"

# Where the public pages show each event of the GMS catalogue. An event that is not
# named here stands under Other warnings.
GROUP_OF_EVENT = {
    "Tropical Depression": "Tropical Cyclone",
    "Tropical Cyclone Watch": "Tropical Cyclone",
    "Tropical Cyclone Warning": "Tropical Cyclone",
    "Tropical Storm Watch": "Tropical Cyclone",
    "Tropical Storm Warning": "Tropical Cyclone",
    "Hurricane Watch": "Tropical Cyclone",
    "Hurricane Warning": "Tropical Cyclone",
    "Heavy Rainfall Advisory": "Flood / Heavy Rain",
    "Heavy Rainfall Watch": "Flood / Heavy Rain",
    "Heavy Rainfall Warning": "Flood / Heavy Rain",
    "Flash Flood": "Flood / Heavy Rain",
    "Flash Flood Watch": "Flood / Heavy Rain",
    "Flash Flood Warning": "Flood / Heavy Rain",
    "River Flood": "Flood / Heavy Rain",
    "Urban Flood": "Flood / Heavy Rain",
    "Surface Water Flood": "Flood / Heavy Rain",
    "Coastal Flood": "Flood / Heavy Rain",
    "Thunderstorm": "Thunderstorm",
    "Lightning": "Thunderstorm",
    "Severe Thunderstorm Watch": "Thunderstorm",
    "Severe Thunderstorm Warning": "Thunderstorm",
    "High Wind Advisory": "Wind",
    "High Wind Warning": "Wind",
    "Gale Warning": "Wind",
    "Rough Seas": "Marine / Small Craft",
    "Hazardous Swell": "Marine / Small Craft",
    "High Surf Advisory": "Marine / Small Craft",
    "High Swell Advisory": "Marine / Small Craft",
    "Storm Warning": "Marine / Small Craft",
    "Wave Overtopping": "Marine / Small Craft",
    "Marine Chemical Discharge": "Marine / Small Craft",
    "Marine Sewage Contamination": "Marine / Small Craft",
    "Rip Current Statement": "Coastal Hazard",
    "Dangerous Coastal Currents": "Coastal Hazard",
    "Storm Surge": "Coastal Hazard",
    "Coastal Inundation Advisory": "Coastal Hazard",
    "Acute Coastal Erosion": "Coastal Hazard",
    "Heat Advisory": "Heat",
    "Excessive Heat Warning": "Heat",
    "Heatwave": "Heat",
    "Saharan Dust Advisory": "Dust / Haze",
    "Saharan Dust Warning": "Dust / Haze",
    "Smoke": "Dust / Haze",
    "Haze": "Dust / Haze",
    "Tsunami Information Statement": "Tsunami",
    "Tsunami Watch": "Tsunami",
    "Tsunami Advisory": "Tsunami",
    "Tsunami Warning": "Tsunami",
    "Tsunami Currents": "Tsunami",
}
# Weather events of the catalogue that belong to no page of one hazard.
WEATHER_WITHOUT_A_PAGE = {
    "Reservoir Release",
    "Squall",
    "Downburst",
    "Tornado",
    "Waterspout",
    "Hail",
    "Drought",
    "Prolonged Dry Spell",
    "Fire Weather",
    "Dense Fog",
    "Hazardous Air Pollution",
    "Extreme Ultraviolet Exposure",
}


def _group_of(event: str) -> str:
    result = service.select_public_warnings([alert(info=[info(event=event)])], NOW)
    (name,) = [group.name for group in result.groups if group.alerts]
    return name


def test_every_catalogue_event_stands_on_the_page_of_its_hazard():
    events = [event for group in HAZARD_GROUPS for event in group.events]
    assert set(GROUP_OF_EVENT) <= set(events)
    assert {event: _group_of(event) for event in events} == {
        event: GROUP_OF_EVENT.get(event, OTHER) for event in events
    }


def test_a_new_weather_event_needs_a_page_or_a_decision():
    weather = {
        event
        for group in HAZARD_GROUPS
        if CapCategory.MET in group.categories
        for event in group.events
    }
    assert weather - set(GROUP_OF_EVENT) == WEATHER_WITHOUT_A_PAGE


@pytest.mark.parametrize(
    ("event", "group"),
    [
        ("Heat wave", "Heat"),
        ("Marine hazard", "Marine / Small Craft"),
        ("Large waves", "Marine / Small Craft"),
        ("Dust haze", "Dust / Haze"),
        ("Strong winds", "Wind"),
        ("Rain and strong winds", "Flood / Heavy Rain"),
        ("Seismic sea wave", "Tsunami"),
        ("Tsunami wave", "Tsunami"),
        ("Tsunami: stay off the sea", "Tsunami"),
        ("Coastal flooding after a tsunami", "Tsunami"),
        ("Small-Craft Advisory", "Marine / Small Craft"),
        ("Small\u2011craft advisory", "Marine / Small Craft"),
        ("Storm Warning for mariners", "Marine / Small Craft"),
        ("Surfing conditions", "Marine / Small Craft"),
        ("Seawater temperature", "Marine / Small Craft"),
        ("Groundswell", "Marine / Small Craft"),
        ("Rip-current risk", "Coastal Hazard"),
        ("Storm-surge", "Coastal Hazard"),
        ("Heat-wave", "Heat"),
        ("Crosswinds", "Wind"),
        ("Ash over the Windward Islands", OTHER),
        ("Tropical wave", OTHER),
        ("Disease outbreak", OTHER),
        ("Window of calm in August", OTHER),
    ],
)
def test_a_typed_event_finds_the_page_of_its_hazard(event: str, group: str):
    assert _group_of(event) == group


def test_public_warnings_carry_the_gms_product_and_colour():
    result = service.select_public_warnings(
        [
            alert(
                identifier="orange",
                info=[
                    info(
                        severity="Severe",
                        parameters=[
                            {"value_name": "GMS:product", "value": "Watch"},
                            {
                                "value_name": "awareness_level",
                                "value": "3; orange; Severe",
                            },
                        ],
                    )
                ],
            ),
            alert(
                identifier="outlook",
                info=[
                    info(parameters=[{"value_name": "GMS:product", "value": "Outlook"}])
                ],
            ),
            alert(identifier="legacy"),
        ],
        NOW,
    )
    wind = {
        w.identifier: w
        for w in next(g for g in result.groups if g.name == "Wind").alerts
    }
    assert (wind["orange"].product, wind["orange"].colour) == ("Watch", "orange")
    assert (wind["outlook"].product, wind["outlook"].colour) == ("Outlook", None)
    assert (wind["legacy"].product, wind["legacy"].colour) == (None, None)


@pytest.mark.parametrize(
    "changes",
    [
        {"scope": "Private"},
        {"scope": "Restricted"},
        {"lifecycle_state": "DRAFT"},
        {"lifecycle_state": "CANCELLED"},
        {"msg_type": "Cancel"},
        {"msg_type": "Ack"},
        {"sent": NOW + timedelta(seconds=1)},
        {"info": [info(expires=NOW)]},
        {"info": [info(effective=NOW + timedelta(seconds=1))]},
    ],
)
def test_ineligible_alerts_are_excluded(changes):
    assert service.select_public_warnings([alert(**changes)], NOW).activeCount == 0


def test_active_language_selection_does_not_use_expired_first_info():
    bulletin = alert(
        info=[
            info(language="fr", sequence=0, expires=NOW),
            info(
                sequence=1,
                headline="Current English",
                onset=NOW + timedelta(hours=1),
                expires=NOW + timedelta(hours=2),
            ),
        ]
    )
    result = service.select_public_warnings([bulletin], NOW)
    assert result.activeCount == 1
    assert (
        next(g for g in result.groups if g.alerts).alerts[0].headline
        == "Current English"
    )


def test_the_most_severe_block_in_effect_is_the_one_shown():
    weaker = info(sequence=0, severity="Moderate", expires=NOW + timedelta(hours=1))
    stronger = info(sequence=1, severity="Extreme", expires=NOW + timedelta(hours=2))
    ended = info(sequence=2, severity="Extreme", headline="Over", expires=NOW)
    french = info(sequence=3, language="fr", severity="Extreme", headline="Vent")
    clear = info(severity="Extreme", headline="Over here", response_types=["AllClear"])

    def shown(*blocks):
        result = service.select_public_warnings([alert(info=list(blocks))], NOW)
        ((shown_alert,),) = [group.alerts for group in result.groups if group.alerts]
        return shown_alert.severity, shown_alert.headline

    assert shown(weaker, stronger, ended, french) == ("Extreme", "Gale winds")
    assert shown(weaker, ended, french) == ("Moderate", "Gale winds")
    assert shown(clear, weaker) == ("Moderate", "Gale winds")


def test_an_update_shows_the_block_that_has_started_before_a_later_one():
    later = info(
        sequence=0,
        headline="From this evening",
        effective=NOW + timedelta(hours=6),
        expires=NOW + timedelta(hours=9),
    )
    now = info(sequence=1, headline="Now", effective=NOW - timedelta(hours=1))

    def shown(*blocks):
        update = alert(msg_type="Update", info=list(blocks))
        result = service.select_public_warnings([update], NOW)
        return [a.headline for group in result.groups for a in group.alerts]

    assert shown(later, now) == ["Now"]
    assert shown(later) == []


def test_what_starts_later_is_named_apart_with_its_start_and_never_counted():
    def starting(hours, **changes):
        status = changes.pop("status", "Actual")
        start = NOW + timedelta(hours=hours)
        block = info(effective=start, expires=start + timedelta(hours=3), **changes)
        return alert(msg_type="Update", status=status, info=[block])

    tonight = starting(6, severity="Extreme", event="Flash flood")
    noon = starting(2, severity="Moderate")
    drill = starting(6, severity="Severe", status="Exercise")
    running = alert()

    result = service.select_public_warnings([tonight, drill, noon, running], NOW)

    assert result.activeCount == 1
    assert [a.identifier for g in result.groups for a in g.alerts] == [
        running.identifier
    ]
    assert [(item.group, item.starts) for item in result.later] == [
        ("Wind", NOW + timedelta(hours=2)),
        ("Flood / Heavy Rain", NOW + timedelta(hours=6)),
        ("Wind", NOW + timedelta(hours=6)),
    ]


@pytest.mark.parametrize(
    "changes",
    [
        {"scope": "Restricted"},
        {"status": "Draft"},
        {"status": "System"},
        {"lifecycle_state": "DRAFT"},
        {"lifecycle_state": "CANCELLED"},
        {"lifecycle_state": "EXPIRED"},
        {"msg_type": "Cancel"},
        {"sent": NOW + timedelta(minutes=1)},
    ],
)
def test_what_is_not_for_the_public_is_not_named_as_coming_either(changes):
    start = NOW + timedelta(hours=2)
    coming = [info(effective=start, expires=start + timedelta(hours=1))]
    assert service.select_public_warnings([alert(info=coming)], NOW).later
    result = service.select_public_warnings([alert(info=coming, **changes)], NOW)
    assert result.later == []


def test_a_warning_between_two_periods_is_coming_and_one_that_is_over_is_not():
    morning = info(effective=NOW - timedelta(hours=6), expires=NOW - timedelta(hours=2))
    evening = info(
        sequence=1,
        effective=NOW + timedelta(hours=6),
        expires=NOW + timedelta(hours=9),
    )

    def later(*blocks):
        result = service.select_public_warnings([alert(info=list(blocks))], NOW)
        return [item.starts for item in result.later]

    assert later(morning, evening) == [evening.effective]
    assert later(morning) == []


@pytest.mark.parametrize("turned", [False, True])
def test_of_several_parts_to_come_the_first_to_start_is_named(turned):
    def block(starts, severity, **changes):
        start = NOW + timedelta(hours=starts)
        end = start + timedelta(hours=9)
        return info(severity=severity, effective=start, expires=end, **changes)

    def named(*blocks):
        blocks = [*reversed(blocks)] if turned else [*blocks]
        for sequence, part in enumerate(blocks):
            part.sequence = sequence
        [item] = service.select_public_warnings([alert(info=blocks)], NOW).later
        return item.severity, item.starts

    soon, tonight = NOW + timedelta(hours=1), NOW + timedelta(hours=6)
    clear = block(0.5, "Extreme", response_types=["AllClear"])
    moderate, extreme = block(1, "Moderate"), block(6, "Extreme")
    assert named(moderate, extreme) == ("Moderate", soon)
    assert named(clear, moderate, extreme) == ("Moderate", soon)
    assert named(block(6, "Moderate"), extreme) == ("Extreme", tonight)


def test_an_all_clear_is_neither_in_effect_nor_to_come():
    def block(starts, headline, **changes):
        start = NOW + timedelta(hours=starts)
        end = start + timedelta(hours=9)
        return info(headline=headline, effective=start, expires=end, **changes)

    clear = {"severity": "Extreme", "response_types": ["AllClear"]}

    def shown(*blocks):
        result = service.select_public_warnings([alert(info=list(blocks))], NOW)
        listed = [a.headline for group in result.groups for a in group.alerts]
        assert result.activeCount == len(listed)
        return listed, [item.headline for item in result.later]

    safe_now, safe_later = block(-1, "Safe", **clear), block(4, "Safe", **clear)
    wind_now, wind_later = block(-1, "Wind"), block(4, "Wind")
    assert shown(safe_now, wind_later) == ([], ["Wind"])
    assert shown(wind_now, safe_later) == (["Wind"], [])
    assert shown(safe_later) == ([], [])


@pytest.mark.parametrize("status", ["Actual", "Exercise", "Test"])
def test_status_is_preserved(status):
    result = service.select_public_warnings([alert(status=status)], NOW)
    assert next(g for g in result.groups if g.alerts).alerts[0].status == status


@pytest.mark.parametrize("status", ["System", "Draft"])
def test_draft_and_system_are_never_selected(status):
    result = service.select_public_warnings([alert(status=status)], NOW)
    assert not any(g.alerts for g in result.groups)


def test_unknown_status_is_not_actual():
    with pytest.raises(ValidationError):
        alert(status="invalid")


@pytest.mark.no_db_reset
async def test_endpoint_and_failure(async_client: httpx.AsyncClient, monkeypatch):
    async def selection(**_kwargs):
        return service.select_public_warnings([alert(status="Exercise")], NOW)

    monkeypatch.setattr(service, "public_warnings", selection)
    response = await async_client.get("/api/cap/warnings")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["activeCount"] == 0

    async def unavailable(**_kwargs):
        raise OSError("database unavailable")

    monkeypatch.setattr(service, "public_warnings", unavailable)
    response = await async_client.get("/api/cap/warnings")
    assert response.status_code == 503
    assert "groups" not in response.json()


async def test_warning_query_excludes_restricted_records(
    async_client,
    db_async,
    superuser_token_headers_async,
    second_superuser_headers_async: dict[str, str],
):
    from src.baseline.models import ApprovalPolicy
    from tests.cap.test_cap_public_scope import _publish_alert

    db_async.add(ApprovalPolicy(key="cap", allow_self_approval=True))
    await db_async.commit()
    public = await _publish_alert(
        async_client,
        superuser_token_headers_async,
        second_superuser_headers_async,
        scope="Public",
    )
    private = await _publish_alert(
        async_client,
        superuser_token_headers_async,
        second_superuser_headers_async,
        scope="Restricted",
        restriction="Staff",
    )
    response = await async_client.get("/api/cap/warnings")
    assert response.status_code == 200, response.text
    identifiers = [
        item["identifier"]
        for group in response.json()["groups"]
        for item in group["alerts"]
    ]
    assert public in identifiers
    assert private not in identifiers


async def _seed_published(
    db: AsyncSession,
    *,
    creator_id,
    identifier: str,
    effective: datetime,
    expires: datetime,
) -> None:
    alert = CapAlert(
        identifier=identifier,
        sender="cap@example.com",
        status=CapStatus.ACTUAL,
        msg_type=CapMessageType.ALERT,
        scope=CapScope.PUBLIC,
        lifecycle_state=CapLifecycleState.PUBLISHED,
        created_by_user_id=creator_id,
    )
    db.add(alert)
    await db.flush()
    db.add(
        CapInfo(
            alert_id=alert.id,
            sequence=0,
            event="Gale Warning",
            urgency=CapUrgency.EXPECTED,
            severity=CapSeverity.SEVERE,
            certainty=CapCertainty.LIKELY,
            headline="Gale winds",
            description="Warning",
            effective=effective,
            expires=expires,
            parameters=[],
        )
    )
    await db.commit()


async def test_warning_query_loads_only_alerts_that_are_not_over(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Published alerts never move to EXPIRED by themselves, so the query must
    # filter by time in SQL; otherwise every alert ever published is loaded.
    creator = await make_user(db_async)
    now = utc_now()
    active = f"active-{uuid4()}"
    expired = f"expired-{uuid4()}"
    not_yet = f"not-yet-{uuid4()}"
    await _seed_published(
        db_async,
        creator_id=creator.id,
        identifier=active,
        effective=now - timedelta(hours=1),
        expires=now + timedelta(hours=1),
    )
    await _seed_published(
        db_async,
        creator_id=creator.id,
        identifier=expired,
        effective=now - timedelta(days=2),
        expires=now - timedelta(days=1),
    )
    await _seed_published(
        db_async,
        creator_id=creator.id,
        identifier=not_yet,
        effective=now + timedelta(hours=1),
        expires=now + timedelta(hours=2),
    )

    loaded: list[str] = []
    original = public_queries._to_public_from_loaded

    def record(alert, **kwargs):
        loaded.append(alert.identifier)
        return original(alert, **kwargs)

    monkeypatch.setattr(public_queries, "_to_public_from_loaded", record)
    result = await service.public_warnings(session=db_async)

    assert active in loaded
    assert expired not in loaded
    shown = [item.identifier for group in result.groups for item in group.alerts]
    assert active in shown
    assert expired not in shown
    assert not_yet not in shown
    # It is loaded only to be named apart, with its start.
    assert [item.identifier for item in result.later] == [not_yet]


@pytest.mark.no_db_reset
async def test_public_warnings_response_is_cached_briefly(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr(cache, "_get_client", lambda: fake)
    calls = 0

    async def selection(**_kwargs):
        nonlocal calls
        calls += 1
        return service.select_public_warnings([alert(status="Exercise")], NOW)

    monkeypatch.setattr(service, "public_warnings", selection)
    first = await async_client.get("/api/cap/warnings")
    second = await async_client.get("/api/cap/warnings")
    assert first.status_code == second.status_code == 200
    assert second.json()["activeCount"] == 0
    assert second.headers["cache-control"] == "no-store"
    assert calls == 1


async def _seed_alert(
    db: AsyncSession,
    *,
    creator_id,
    identifier: str,
    infos: list[tuple[datetime | None, datetime | None]],
    msg_type: CapMessageType = CapMessageType.ALERT,
    status: CapStatus = CapStatus.ACTUAL,
) -> None:
    """A published public alert with one information block per (effective, expires)."""
    alert = CapAlert(
        identifier=identifier,
        sender="cap@example.com",
        status=status,
        msg_type=msg_type,
        scope=CapScope.PUBLIC,
        lifecycle_state=CapLifecycleState.PUBLISHED,
        created_by_user_id=creator_id,
    )
    db.add(alert)
    await db.flush()
    for sequence, (effective, expires) in enumerate(infos):
        db.add(
            CapInfo(
                alert_id=alert.id,
                sequence=sequence,
                event="Gale Warning",
                urgency=CapUrgency.EXPECTED,
                severity=CapSeverity.SEVERE,
                certainty=CapCertainty.LIKELY,
                headline=f"Headline {sequence}",
                description="Warning",
                effective=effective,
                expires=expires,
                parameters=[],
            )
        )
    await db.commit()


async def _unfiltered_public_warnings(db: AsyncSession, clock: datetime):
    """The reference result: every published public alert, selected in Python only."""
    rows = (
        (
            await db.execute(
                select(CapAlert)
                .where(
                    CapAlert.lifecycle_state == CapLifecycleState.PUBLISHED,
                    CapAlert.scope == CapScope.PUBLIC,
                )
                .options(*_alert_selectinload_options())
            )
        )
        .scalars()
        .all()
    )
    return public_queries.select_public_warnings(
        [_to_public_from_loaded(row, redact_internal=True) for row in rows], clock
    )


def _shown(result) -> list[tuple[str, str, str]]:
    """Group, identifier and headline of every shown warning, in order."""
    return [
        (group.name, alert.identifier, alert.headline)
        for group in result.groups
        for alert in group.alerts
    ]


NOW_NAIVE = datetime.now(UTC).replace(tzinfo=None)


@pytest.mark.parametrize(
    ("infos", "msg_type", "shown"),
    [
        # expires is null: no end, so in effect once effective has passed.
        ([(NOW_NAIVE - timedelta(hours=1), None)], CapMessageType.ALERT, True),
        # effective is null: in effect from the start until expires.
        ([(None, NOW_NAIVE + timedelta(hours=1))], CapMessageType.ALERT, True),
        # both null: no bounds at all.
        ([(None, None)], CapMessageType.ALERT, True),
        # both null on an Update.
        ([(None, None)], CapMessageType.UPDATE, True),
        # a cancellation is never shown, even when its block is in effect.
        (
            [(NOW_NAIVE - timedelta(hours=1), NOW_NAIVE + timedelta(hours=1))],
            CapMessageType.CANCEL,
            False,
        ),
        # one block expired, one in effect: the alert shows with the active block.
        (
            [
                (NOW_NAIVE - timedelta(days=2), NOW_NAIVE - timedelta(days=1)),
                (NOW_NAIVE - timedelta(hours=1), NOW_NAIVE + timedelta(hours=1)),
            ],
            CapMessageType.ALERT,
            True,
        ),
        # one block in effect, one not yet started: still shown.
        (
            [
                (NOW_NAIVE - timedelta(hours=1), NOW_NAIVE + timedelta(hours=1)),
                (NOW_NAIVE + timedelta(days=1), NOW_NAIVE + timedelta(days=2)),
            ],
            CapMessageType.ALERT,
            True,
        ),
        # every block expired: not shown.
        (
            [(NOW_NAIVE - timedelta(days=2), NOW_NAIVE - timedelta(days=1))],
            CapMessageType.ALERT,
            False,
        ),
        # every block not yet started: not shown.
        (
            [(NOW_NAIVE + timedelta(hours=1), NOW_NAIVE + timedelta(hours=2))],
            CapMessageType.ALERT,
            False,
        ),
        # an Update that starts later: not shown.
        (
            [(NOW_NAIVE + timedelta(hours=1), NOW_NAIVE + timedelta(hours=2))],
            CapMessageType.UPDATE,
            False,
        ),
        # an expired Update: not shown.
        (
            [(NOW_NAIVE - timedelta(days=2), NOW_NAIVE - timedelta(days=1))],
            CapMessageType.UPDATE,
            False,
        ),
    ],
)
@pytest.mark.parametrize(
    "status",
    [
        CapStatus.ACTUAL,
        CapStatus.TEST,
        CapStatus.EXERCISE,
        CapStatus.DRAFT,
        CapStatus.SYSTEM,
    ],
)
async def test_sql_filter_matches_python_selection(
    db_async: AsyncSession, infos, msg_type, shown: bool, status: CapStatus
) -> None:
    # Test and Exercise stay on /api/cap/warnings by contract (labelled as
    # practice; WARNINGS_FEED_STATUSES in src/cap/public_queries.py and
    # src/cap/AGENTS.md). The SQL filter and the Python reference share that
    # constant, so the hard-coded expectation below is the independent check
    # that Draft and System are never public, whatever their time window.
    shown = shown and status not in (CapStatus.DRAFT, CapStatus.SYSTEM)
    creator = await make_user(db_async)
    identifier = f"edge-{uuid4()}"
    await _seed_alert(
        db_async,
        creator_id=creator.id,
        identifier=identifier,
        infos=infos,
        msg_type=msg_type,
        status=status,
    )
    result = await service.public_warnings(session=db_async)
    reference = await _unfiltered_public_warnings(db_async, datetime.now(UTC))

    shown_identifiers = [item[1] for item in _shown(result)]
    assert (identifier in shown_identifiers) is shown
    # Same answer as selecting in Python from every published alert.
    assert [item[:2] for item in _shown(result)] == [
        item[:2] for item in _shown(reference)
    ]
    assert [item[2] for item in _shown(result) if item[1] == identifier] == [
        item[2] for item in _shown(reference) if item[1] == identifier
    ]
    assert result.later == reference.later


async def _served_from(fake: FakeAsyncRedis, key: str) -> str:
    """Where the next reader looks: publish and cancel start a new generation."""
    generation = await fake.get(cache._generation_key(key)) or "0"
    return cache._kept_key(key, generation)


async def _kept(fake: FakeAsyncRedis, key: str) -> str | None:
    answer: str | None = await fake.get(await _served_from(fake, key))
    return answer


async def test_cancel_and_publish_invalidate_the_cached_warnings(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
    second_superuser_headers_async: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The real publish and cancel routes must drop the cached warnings;
    # a stale answer here would show a withdrawn warning until the TTL ends.
    from src.baseline.models import ApprovalPolicy
    from tests.cap.test_cap_public_scope import _publish_alert

    fake = FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr(cache, "_get_client", lambda: fake)
    db_async.add(ApprovalPolicy(key="cap", allow_self_approval=True))
    await db_async.commit()

    await fake.set(await _served_from(fake, cache.PUBLIC_WARNINGS), '{"stale": true}')
    identifier = await _publish_alert(
        async_client,
        superuser_token_headers_async,
        second_superuser_headers_async,
        scope="Public",
    )
    assert await _kept(fake, cache.PUBLIC_WARNINGS) is None, "publish left the cache"

    await fake.set(await _served_from(fake, cache.PUBLIC_WARNINGS), '{"stale": true}')
    alert_id = (
        await db_async.execute(
            select(CapAlert.id).where(CapAlert.identifier == identifier)
        )
    ).scalar_one()
    response = await async_client.post(
        f"/api/v1/cap/alerts/{alert_id}/cancel",
        headers=superuser_token_headers_async,
        json={"note": "Withdrawn in error"},
    )
    assert response.status_code == 200, response.text
    assert await _kept(fake, cache.PUBLIC_WARNINGS) is None, "cancel left the cache"


async def test_cached_public_feeds_serve_a_hit_like_a_miss_and_cancel_clears_them(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
    second_superuser_headers_async: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.baseline.models import ApprovalPolicy
    from tests.cap.test_cap_lineage import cancel_message_for
    from tests.cap.test_cap_public_scope import _publish_alert

    fake = FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr(cache, "_get_client", lambda: fake)
    db_async.add(ApprovalPolicy(key="cap", allow_self_approval=True))
    await db_async.commit()
    identifier = await _publish_alert(
        async_client,
        superuser_token_headers_async,
        second_superuser_headers_async,
        scope="Public",
    )
    routes = {
        "/api/cap/latest-active": cache.PUBLIC_LATEST_ACTIVE,
        "/api/cap/alerts": cache.PUBLIC_ALERTS,
        f"/api/cap/alerts/{identifier}": cache.public_alert_key(identifier),
        "/api/cap/alerts.geojson": cache.PUBLIC_GEOJSON,
        "/api/cap/active-map": cache.PUBLIC_GEOJSON,
        "/api/cap/rss.xml": cache.PUBLIC_RSS,
        f"/api/cap/{identifier}.xml": cache.public_xml_key(identifier),
    }

    for url, key in routes.items():
        miss = await async_client.get(url)
        assert miss.status_code == 200, url
        assert identifier in miss.text, url
        assert await _kept(fake, key) is not None, f"{url} did not fill {key}"
        hit = await async_client.get(url)
        assert hit.status_code == miss.status_code, url
        assert hit.headers["content-type"] == miss.headers["content-type"], url
        assert hit.text == miss.text, url
    # Not in the list of past warnings yet; the cancel below must drop that answer.
    before = await async_client.get("/api/cap/past")
    assert identifier not in before.text
    assert await _kept(fake, cache.PUBLIC_PAST) is not None

    alert_id = (
        await db_async.execute(
            select(CapAlert.id).where(CapAlert.identifier == identifier)
        )
    ).scalar_one()
    cancelled = await async_client.post(
        f"/api/v1/cap/alerts/{alert_id}/cancel",
        headers=superuser_token_headers_async,
        json={"note": "Withdrawn in error"},
    )
    assert cancelled.status_code == 200, cancelled.text
    for key in (*cache.PUBLIC_FEED_KEYS, *cache.one_warning_keys(identifier)):
        assert await _kept(fake, key) is None, f"cancel left {key} in the cache"

    # As the practice-never-public tests assert for a cancelled warning.
    for url in (
        "/api/cap/latest-active",
        "/api/cap/alerts.geojson",
        "/api/cap/active-map",
    ):
        response = await async_client.get(url)
        assert response.status_code == 200, url
        assert identifier not in response.text, url
    assert identifier in (await async_client.get("/api/cap/past")).text
    # The RSS feed keeps the Actual Cancel message for 24 hours.
    cancel_message = await cancel_message_for(db_async, identifier)
    rss = await async_client.get("/api/cap/rss.xml")
    assert rss.status_code == 200
    assert cancel_message.identifier in rss.text


async def _map(client: httpx.AsyncClient) -> dict[str, str]:
    """The level of every area that the public map colours."""
    answer = await client.get("/api/cap/alerts.geojson")
    assert answer.status_code == 200
    return {
        item["properties"]["areaDesc"]: item["properties"]["severity"]
        for item in answer.json()["features"]
    }


async def _listed(client: httpx.AsyncClient) -> list[tuple[str, list[str]]]:
    answer = await client.get("/api/cap/warnings")
    assert answer.status_code == 200
    return [
        (warning["headline"], warning["areas"])
        for group in answer.json()["groups"]
        for warning in group["alerts"]
    ]


@pytest.fixture
def no_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = FakeAsyncRedis(decode_responses=True)

    async def forget(*_args: object, **_kwargs: object) -> None:
        return None

    monkeypatch.setattr(fake, "get", forget)
    monkeypatch.setattr(cache, "_get_client", lambda: fake)


@pytest.mark.usefixtures("no_cache")
async def test_a_later_part_is_not_on_the_list_or_the_map_yet(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await now_and_later(db_async)

    assert await _listed(async_client) == [("Moderate rain in the North", ["North"])]
    answer = (await async_client.get("/api/cap/warnings")).json()
    assert [item["headline"] for item in answer["later"]] == [
        "Extreme rain in the South"
    ]
    assert await _map(async_client) == {"North": "Moderate"}


@pytest.mark.usefixtures("no_cache")
async def test_an_all_clear_is_no_warning_in_effect_and_colours_no_area(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    warning = await message(db_async)
    await add_part(
        db_async, warning, "North", CapSeverity.EXTREME, -1, 6, all_clear=True
    )

    assert await _listed(async_client) == []
    assert await _map(async_client) == {}

    await add_part(db_async, warning, "South", CapSeverity.MODERATE, -1, 6)

    assert await _listed(async_client) == [("Moderate rain in the South", ["South"])]
    assert await _map(async_client) == {"South": "Moderate"}


@pytest.mark.usefixtures("no_cache")
async def test_an_update_counts_and_colours_the_map_only_from_its_start(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """Whatever it replaced. Until then the list names it apart, with its start."""
    warning = await message(db_async)
    await add_part(db_async, warning, "North, South", CapSeverity.SEVERE, -4, 6)
    update = await message(db_async, CapMessageType.UPDATE)
    await add_part(db_async, update, "South", CapSeverity.EXTREME, 4, 9)
    await refer(db_async, update, warning, hours_ago=1)

    answer = (await async_client.get("/api/cap/warnings")).json()
    assert answer["activeCount"] == 0
    assert [
        (item["headline"], item["areas"], item["starts"] > answer["as_of"])
        for item in answer["later"]
    ] == [("Extreme rain in the South", ["South"], True)]
    assert await _listed(async_client) == []
    assert await _map(async_client) == {}

    await add_part(db_async, update, "North", CapSeverity.MODERATE, -1, 6)

    assert await _listed(async_client) == [("Moderate rain in the North", ["North"])]
    assert await _map(async_client) == {"North": "Moderate"}
