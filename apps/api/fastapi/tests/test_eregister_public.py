"""Public current conditions: SYNOP decoding and the anonymous endpoint."""

import json
from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from alembic import command
from src.eregister import public, rules
from src.eregister.cl1_import import IMPORT_NOTE_PREFIX
from src.eregister.dependencies import get_public_session
from src.eregister.schemas import SynopWorkbook
from src.main import app

ROOT = Path(__file__).resolve().parents[1]
URL = "/api/v1/eregister/public/current"
WORKBOOK = {
    "wind_indicator": "4",
    "wind_dir": "070",
    "wind_speed": "14",
    "air_temp": "31.0",
    "dew_point": "24.0",
    "msl_pressure": "1014.2",
    "pressure_tendency": "2",
    "pressure_change": "008",
    "precip_amount": "990",
    "precip_period": "7",
    "present_wx": "80",
    "total_cloud": "6",
}


def row(**body):
    return {
        "station_id": "78958",
        "station_name": "MBIA",
        "observed_at": datetime(2026, 9, 29, 17, tzinfo=UTC),
        "state": "draft",
        "body": {**WORKBOOK, **body},
    }


def test_decode_workbook_into_public_units():
    result = public.decode(row())
    assert result.status == "provisional"
    assert (result.temperature_c, result.dew_point_c) == (31.0, 24.0)
    assert result.relative_humidity == 66
    assert (result.wind_direction, result.wind_speed_kt) == ("ENE", 14)
    assert result.wind_speed_mph == 16
    assert (result.msl_pressure_hpa, result.pressure_trend) == (1014.2, "rising")
    assert result.pressure_change_hpa == 0.8
    assert (result.rain_mm, result.rain_trace, result.rain_period_hours) == (
        0.0,
        True,
        3,
    )
    assert result.weather == "Light shower"
    assert result.cloud == "Mostly cloudy"
    assert "actor" not in result.model_dump_json()


@pytest.mark.parametrize(
    ("body", "field", "expected"),
    [
        ({"wind_dir": "07"}, "wind_direction_deg", 70),  # dd in tens of degrees
        ({"wind_dir": "00", "wind_speed": "00"}, "wind_calm", True),
        ({"wind_indicator": "1", "wind_speed": "5"}, "wind_speed_kt", 10),
        ({"msl_pressure": "0149"}, "msl_pressure_hpa", 1014.9),
        ({"msl_pressure": "9985"}, "msl_pressure_hpa", 998.5),
        ({"msl_pressure": "12"}, "msl_pressure_hpa", None),
        ({"air_temp": "254"}, "temperature_c", 25.4),  # coded TTT in tenths
        ({"air_temp": "1034"}, "temperature_c", -3.4),  # sn 1 is negative
        ({"air_temp": "2254"}, "temperature_c", None),  # sign digit must be 0 or 1
        ({"dew_point": "0243", "air_temp": "0280"}, "relative_humidity", 80),
        ({"relative_humidity": "0"}, "relative_humidity", 0),
        ({"relative_humidity": "100"}, "relative_humidity", 100),
        ({"relative_humidity": "101"}, "relative_humidity", 66),
        ({"relative_humidity": "70.5"}, "relative_humidity", 66),
        ({"relative_humidity": "0084"}, "relative_humidity", 66),
        ({"relative_humidity": 70}, "relative_humidity", 66),
        ({"s3_rainfall_24h": "0123"}, "rain_24h_mm", 12.3),  # tenths, not mm
        ({"s3_rainfall_24h": "9999"}, "rain_24h_mm", 0.0),  # trace
        ({"precip_amount": "993"}, "rain_mm", 0.3),
        ({"present_wx": "95"}, "weather", "Thunderstorm"),
        ({"pressure_tendency": "7"}, "pressure_trend", "falling"),
        # Item 8, typed in kilometres; the coded VV is read back only when absent.
        ({"visibility_km": "12.5"}, "visibility_km", 12.5),
        ({"visibility_km": "", "visibility": "62"}, "visibility_km", 12.0),
        ({"visibility_km": "", "visibility": "08"}, "visibility_km", 0.8),
        ({"visibility_km": "", "visibility": "83"}, "visibility_km", 45.0),
        ({"visibility_km": "", "visibility": "96"}, "visibility_km", None),
        ({"visibility_km": "abc"}, "visibility_km", None),
        # Item 11, the gust cell, in the register's wind unit (knots here).
        ({"wind_gust": "25"}, "wind_gust_kt", 25),
        ({"wind_gust": "25"}, "wind_gust_mph", 29),
        ({"wind_indicator": "1", "wind_gust": "10"}, "wind_gust_kt", 19),
        ({"wind_gust": ""}, "wind_gust_kt", None),
        # Section 3 extremes, coded like the air temperature.
        ({"s3_max_temp": "318"}, "max_temperature_c", 31.8),
        ({"s3_min_temp": "1022"}, "min_temperature_c", -2.2),
        ({"s3_max_temp": ""}, "max_temperature_c", None),
        # Item 7, the lowest cloud base band (Code table 1600).
        ({"cloud_base": "5"}, "cloud_base_min_m", 600),
        ({"cloud_base": "5"}, "cloud_base_max_m", 1000),
        ({"cloud_base": "9"}, "cloud_base_min_m", 2500),
        ({"cloud_base": "9"}, "cloud_base_max_m", None),
        ({"cloud_base": "5", "total_cloud": "0"}, "cloud_base_min_m", None),
        ({"cloud_base": "/"}, "cloud_base_min_m", None),
    ],
)
def test_decode_edge_codes(body, field, expected):
    assert getattr(public.decode(row(**body)), field) == expected


def test_decode_relative_humidity_in_group_2_gives_dew_point_and_humidity():
    # 2 9UUU: sign 9 means the group carries relative humidity, as in rules.py.
    result = public.decode(row(air_temp="0280", dew_point="9080"))
    assert result.relative_humidity == 80
    decoded = rules.validate_synop(
        SynopWorkbook.model_validate({"air_temp": "0280", "dew_point": "9080"})
    )[1]
    assert decoded.dew_point_k is not None
    assert result.dew_point_c == round(decoded.dew_point_k - 273.15, 1)
    assert 24.0 <= result.dew_point_c <= 25.0
    # Out of range humidity and a missing air temperature leave the dew point out.
    assert public.decode(row(air_temp="0280", dew_point="9101")).dew_point_c is None
    assert public.decode(row(air_temp="", dew_point="9080")).dew_point_c is None
    assert public.decode(row(air_temp="", dew_point="9080")).relative_humidity == 80


@pytest.mark.parametrize("odd", ["\u00b2\u00b2\u00b2\u00b2", "9\u00b280", "014\u00b2"])
@pytest.mark.parametrize(
    ("key", "fields"),
    [
        ("dew_point", ("dew_point_c", "relative_humidity")),
        ("msl_pressure", ("msl_pressure_hpa",)),
        ("s3_rainfall_24h", ("rain_24h_mm",)),
        ("s3_max_temp", ("max_temperature_c",)),
        ("wind_gust", ("wind_gust_kt",)),
    ],
)
def test_a_value_that_cannot_be_parsed_is_left_out(key, fields, odd):
    """The other values of the reading still show."""
    result = public.decode(row(**{key: odd}))
    assert [getattr(result, field) for field in fields] == [None] * len(fields)
    assert (result.temperature_c, result.wind_speed_kt) == (31.0, 14)


def test_decode_nested_workbook_and_accepted_state():
    nested = row()
    nested["body"] = {"workbook": {"air_temp": "28.5"}}
    nested["state"] = "accepted"
    result = public.decode(nested)
    assert (result.temperature_c, result.status) == (28.5, "accepted")
    assert result.wind_speed_kt is None


@pytest.fixture
async def register_db(fresh_weather_engine: Engine) -> AsyncGenerator[AsyncSession]:
    config = Config(str(ROOT / "src/eregister/alembic.ini"))
    config.attributes["expected_database"] = fresh_weather_engine.url.database
    with fresh_weather_engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
    engine = create_async_engine(
        fresh_weather_engine.url.set(drivername="postgresql+asyncpg"),
        poolclass=NullPool,
    )
    async with AsyncSession(engine, expire_on_commit=False) as session:
        yield session
    await engine.dispose()


async def insert(session, *, minutes_ago, state="draft", air_temp="30.0", **extra):
    identifier = uuid4()
    await session.execute(
        text(
            """
            INSERT INTO register_observations
              (id, station_id, kind, observed_at, body, state, actor_id, supersedes_id)
            VALUES (:id, :station, 'SYNOP', :at, CAST(:body AS jsonb),
                    CAST(:state AS register_state), 'PRIVATE-ACTOR', :supersedes)
            """
        ),
        {
            "id": identifier,
            "station": extra.get("station", "78958"),
            "at": datetime.now(UTC) - timedelta(minutes=minutes_ago),
            "body": f'{{"air_temp": "{air_temp}", "notes": "PRIVATE NOTE"}}',
            "state": state,
            "supersedes": extra.get("supersedes"),
        },
    )
    await session.commit()
    return identifier


async def test_public_endpoint_selects_latest_usable_reading(register_db):
    async def override():
        yield register_db

    app.dependency_overrides[get_public_session] = override
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            empty = await client.get(URL)
            assert empty.status_code == 200
            assert empty.json() == {"observation": None}

            old = await insert(
                register_db, minutes_ago=120, state="accepted", air_temp="27.0"
            )
            await insert(register_db, minutes_ago=60, state="rejected", air_temp="40.0")
            await insert(register_db, minutes_ago=30, station="78999", air_temp="41.0")
            await insert(
                register_db, minutes_ago=-120, state="accepted", air_temp="42.0"
            )  # future typo
            result = await client.get(URL)
            assert result.headers["cache-control"] == "no-store"
            body = result.json()["observation"]
            assert body["temperature_c"] == 27.0
            assert body["status"] == "accepted"
            assert "PRIVATE" not in result.text

            await insert(
                register_db,
                minutes_ago=90,
                state="accepted",
                air_temp="28.0",
                supersedes=old,
            )
            await insert(register_db, minutes_ago=100, state="superseded")
            body = (await client.get(URL)).json()["observation"]
            assert body["temperature_c"] == 28.0

        async def unavailable():
            yield None

        app.dependency_overrides[get_public_session] = unavailable
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            assert (await client.get(URL)).status_code == 503
    finally:
        app.dependency_overrides.pop(get_public_session, None)


SUMMARY_URL = "/api/v1/eregister/public/month-summary"
NOW = datetime(2026, 10, 18, 15, tzinfo=UTC)


async def put(session, at, *, state="accepted", station="78958", **fields):
    await session.execute(
        text(
            """
            INSERT INTO register_observations
              (id, station_id, station_name, kind, observed_at, body, state, actor_id)
            VALUES (:id, :station, 'MBIA', 'SYNOP', :at, CAST(:body AS jsonb),
                    CAST(:state AS register_state), 'PRIVATE-ACTOR')
            """
        ),
        {
            "id": uuid4(),
            "station": station,
            "at": at,
            "body": json.dumps(fields),
            "state": state,
        },
    )
    await session.commit()


def test_grenada_day_start_is_local_midnight():
    # 02:30 UTC on 11 Nov is 22:30 on 10 Nov in Grenada (UTC-4).
    assert public.grenada_day_start(datetime(2026, 11, 11, 2, 30, tzinfo=UTC)) == (
        datetime(2026, 11, 10, 4, tzinfo=UTC)
    )
    assert public.grenada_day_start(datetime(2026, 11, 10, 4, tzinfo=UTC)) == (
        datetime(2026, 11, 10, 4, tzinfo=UTC)
    )


async def test_latest_keeps_the_days_extremes_between_main_hours(register_db):
    s = register_db
    # 14:00 local: a main hour with Tx and Tn.
    await put(
        s,
        datetime(2026, 11, 10, 18, tzinfo=UTC),
        air_temp="31.0",
        s3_max_temp="313",
        s3_min_temp="254",
    )
    # 15:00 local but rejected: never a source.
    await put(
        s,
        datetime(2026, 11, 10, 19, tzinfo=UTC),
        state="rejected",
        air_temp="40.0",
        s3_max_temp="400",
        s3_min_temp="100",
    )
    # 18:00 local: an intermediate hour without them.
    await put(s, datetime(2026, 11, 10, 22, tzinfo=UTC), air_temp="30.0")
    observation = await public.latest(s, datetime(2026, 11, 10, 22, 30, tzinfo=UTC))
    assert observation is not None
    assert observation.temperature_c == 30.0
    assert (observation.max_temperature_c, observation.min_temperature_c) == (
        31.3,
        25.4,
    )

    # A reading's own value wins; the missing one is still filled.
    await put(
        s, datetime(2026, 11, 10, 23, tzinfo=UTC), air_temp="29.0", s3_max_temp="320"
    )
    observation = await public.latest(s, datetime(2026, 11, 10, 23, 30, tzinfo=UTC))
    assert observation is not None
    assert (observation.max_temperature_c, observation.min_temperature_c) == (
        32.0,
        25.4,
    )

    # A new Grenada day starts empty: yesterday's extremes never carry over.
    await put(s, datetime(2026, 11, 11, 5, tzinfo=UTC), air_temp="26.0")
    observation = await public.latest(s, datetime(2026, 11, 11, 5, 30, tzinfo=UTC))
    assert observation is not None
    assert (observation.max_temperature_c, observation.min_temperature_c) == (
        None,
        None,
    )


def test_month_bounds_handle_boundaries():
    assert public.month_bounds(None, NOW)[0] == "2026-10"
    assert public.month_bounds("2026-02", NOW) == (
        "2026-02",
        datetime(2026, 2, 1, tzinfo=UTC),
        datetime(2026, 3, 1, tzinfo=UTC),
    )
    assert public.month_bounds("2026-12", NOW)[2] == datetime(2027, 1, 1, tzinfo=UTC)


async def test_month_summary_aggregates_in_sql(register_db):
    s = register_db
    assert await public.month_summary(s, None, NOW) is None  # no data: not zeros

    # Out of month, other station, rejected: all ignored.
    await put(s, datetime(2026, 9, 30, 23, 59, tzinfo=UTC), s3_rainfall_24h="005")
    await put(
        s, datetime(2026, 10, 2, 12, tzinfo=UTC), station="78999", s3_rainfall_24h="400"
    )
    await put(
        s,
        datetime(2026, 10, 2, 12, tzinfo=UTC),
        state="rejected",
        s3_rainfall_24h="400",
        s3_max_temp="0450",
    )
    # Only an air temperature so far: rain stays null, not zero.
    await put(s, datetime(2026, 10, 1, 0, tzinfo=UTC), air_temp="24.1")
    partial = await public.month_summary(s, None, NOW)
    assert partial is not None
    assert partial.rainfall_mm is None
    assert partial.rain_days is None
    assert (partial.max_temperature_c, partial.min_temperature_c) == (24.1, 24.1)

    await put(
        s,
        datetime(2026, 10, 1, 12, tzinfo=UTC),
        s3_rainfall_24h="990",  # trace: counts as 0 mm, not a rain day
        s3_max_temp="0321",
        s3_min_temp="0239",
    )
    await put(s, datetime(2026, 10, 3, 12, tzinfo=UTC), s3_rainfall_24h="992")  # 0.2
    await put(s, datetime(2026, 10, 4, 12, tzinfo=UTC), s3_rainfall_24h="991")  # 0.1
    await put(
        s,
        datetime(2026, 10, 5, 12, tzinfo=UTC),
        state="accepted",
        s3_rainfall_24h="012",
        s3_max_temp="0326",
    )
    await put(
        s,
        datetime(2026, 10, 6, 12, tzinfo=UTC),
        s3_rainfall_24h="n/a",  # junk is ignored, never read as zero
        s3_min_temp="1015",  # sign digit 1: negative
    )
    await put(s, datetime(2026, 10, 18, 20, tzinfo=UTC), s3_rainfall_24h="999")
    # The register's own format: four digits in tenths of a millimetre, 9999 trace.
    await put(s, datetime(2026, 10, 7, 12, tzinfo=UTC), s3_rainfall_24h="0123")
    await put(s, datetime(2026, 10, 8, 12, tzinfo=UTC), s3_rainfall_24h="9999")
    # An imported draft is public and makes the month provisional.
    await put(
        s,
        datetime(2026, 10, 9, 12, tzinfo=UTC),
        state="draft",
        air_temp="25.0",
        notes=f"{IMPORT_NOTE_PREFIX}, row 9.",
    )

    result = await public.month_summary(s, None, NOW)
    assert result is not None
    assert result.rainfall_mm == 24.6  # 0 + 0.2 + 0.1 + 12 + 12.3 + trace
    assert (result.rain_report_days, result.rain_days) == (6, 3)
    assert result.rain_day_threshold_mm == 0.2
    assert result.max_temperature_c == 32.6
    assert result.max_temperature_at == datetime(2026, 10, 5, 12, tzinfo=UTC)
    assert result.min_temperature_c == -1.5
    assert result.observation_count == 9  # future-dated typo excluded
    assert result.days_elapsed == 18
    assert result.period_end == NOW
    assert result.provisional is True
    # Climpact figures from the same daily totals (owner, 1 Nov 2026).
    assert result.heavy_rain_days == 2  # 12 mm on the 5th, 12.3 mm on the 7th
    # Dry (< 1 mm): 1st, then 3rd-4th (the unreported 2nd breaks the run).
    assert result.longest_dry_spell_days == 2
    assert (result.longest_dry_spell_start, result.longest_dry_spell_end) == (
        date(2026, 10, 3),
        date(2026, 10, 4),
    )
    # The latest total (the 8th) is long before the 18th: the spell is unknown.
    assert result.current_dry_spell_days is None
    assert result.mean_wind_kt is None
    assert result.max_gust_kt is None

    # Past month: full period, nothing from October leaks in.
    sept = await public.month_summary(s, "2026-09", NOW)
    assert sept is not None
    assert sept.rainfall_mm == 5.0
    assert sept.period_end == datetime(2026, 10, 1, tzinfo=UTC)
    assert sept.days_elapsed == 30
    assert await public.month_summary(s, "2026-11", NOW) is None


@pytest.mark.parametrize(
    ("keyed", "celsius"),
    [("0324", 32.4), ("324", 32.4), ("1015", -1.5), ("32.4", 32.4), ("2324", None)],
)
async def test_month_extremes_read_the_air_temperature_as_the_hour_does(
    register_db, keyed, celsius
):
    await put(register_db, datetime(2026, 10, 1, 15, tzinfo=UTC), air_temp=keyed)
    month = await public.month_summary(register_db, None, NOW)
    assert month is not None
    assert (month.max_temperature_c, month.min_temperature_c) == (celsius, celsius)
    assert public.temperature(keyed) == celsius


@pytest.mark.parametrize(
    ("now", "days"),
    [
        (datetime(2026, 12, 1, 0, 5, tzinfo=UTC), 1),
        (datetime(2026, 12, 31, 23, 59, tzinfo=UTC), 31),
        (datetime(2027, 1, 1, tzinfo=UTC), 31),
        (datetime(2027, 1, 4, 9, tzinfo=UTC), 31),
    ],
)
async def test_a_month_never_counts_more_days_than_it_has(register_db, now, days):
    await put(register_db, datetime(2026, 12, 1, tzinfo=UTC), s3_rainfall_24h="005")
    month = await public.month_summary(register_db, "2026-12", now)
    assert month is not None
    assert month.days_elapsed == days


async def test_month_summary_endpoint(register_db):
    async def override():
        yield register_db

    app.dependency_overrides[get_public_session] = override
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            empty = await client.get(SUMMARY_URL)
            assert empty.status_code == 200
            assert empty.json() == {"summary": None}
            bad = await client.get(SUMMARY_URL, params={"month": "2026-13"})
            assert bad.status_code == 422

            observed = datetime.now(UTC) - timedelta(minutes=5)
            await put(
                register_db,
                observed,
                state="accepted",
                s3_rainfall_24h="995",
                air_temp="29.5",
                notes="PRIVATE NOTE",
            )
            # Name the reading's month: just after midnight on the 1st it is
            # not the current one.
            result = await client.get(
                SUMMARY_URL, params={"month": observed.strftime("%Y-%m")}
            )
            assert "max-age=300" in result.headers["cache-control"]
            body = result.json()["summary"]
            assert body["rainfall_mm"] == 0.5
            assert body["provisional"] is False
            assert body["rain_days"] == 1
            assert body["station_id"] == "78958"
            assert "PRIVATE" not in result.text

        async def unavailable():
            yield None

        app.dependency_overrides[get_public_session] = unavailable
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            down = await client.get(SUMMARY_URL)
            assert down.status_code == 503
            assert down.headers["cache-control"] == "no-store"
    finally:
        app.dependency_overrides.pop(get_public_session, None)


def test_dry_spells_count_reported_days_under_one_millimetre():
    d = date(2026, 10, 1)
    days = [
        (d, Decimal("0")),
        (d + timedelta(days=1), Decimal("0.9")),
        (d + timedelta(days=2), Decimal("4")),
        (d + timedelta(days=3), Decimal("0")),
        (d + timedelta(days=4), Decimal("0.2")),
        (d + timedelta(days=5), Decimal("0")),
        (d + timedelta(days=7), Decimal("0")),  # the 7th is missing: a new run
    ]
    longest, start, end, current = public.dry_spells(days)
    assert (longest, start, end, current) == (
        3,
        d + timedelta(days=3),
        d + timedelta(days=5),
        1,
    )
    assert public.dry_spells([]) == (None, None, None, None)
    # Through the 7th: the run is current. Through the 10th: unknown.
    assert public.dry_spells(days, d + timedelta(days=7))[3] == 1
    assert public.dry_spells(days, d + timedelta(days=10))[3] is None


def test_wind_month_means_speeds_and_finds_the_prevailing_point_and_top_gust():
    at = datetime(2026, 10, 2, 12, tzinfo=UTC)
    rows = [
        (at, {"wind_dir": "09", "wind_speed": "12", "wind_indicator": "4"}),
        (
            at + timedelta(hours=1),
            {
                "wind_dir": "10",
                "wind_speed": "16",
                "wind_indicator": "4",
                "wind_gust": "28",
            },
        ),
        (
            at + timedelta(hours=2),
            {"wind_dir": "00", "wind_speed": "00", "wind_indicator": "4"},
        ),  # calm
        (
            at + timedelta(hours=3),
            {
                "wind_dir": "18",
                "wind_speed": "08",
                "wind_indicator": "4",
                "wind_gust": "20",
            },
        ),
    ]
    mean, prevailing, gust_kt, gust_at = public.wind_month(rows)
    assert mean == 9.0  # (12 + 16 + 0 + 8) / 4
    assert prevailing == "E"
    assert (gust_kt, gust_at) == (28, at + timedelta(hours=1))
    assert public.wind_month([]) == (None, None, None, None)


# An hour is public once accepted (owner, 22 Dec 2026); an imported draft is the
# one exception; a correction changes nothing until it is accepted.
HOUR = datetime(2026, 11, 10, 18, tzinfo=UTC)
LATER = HOUR + timedelta(hours=1)
CHECKED_AT = LATER + timedelta(minutes=30)
IMPORTED = f"{IMPORT_NOTE_PREFIX}, row 4, 2026-11-10 14:00 local time."


async def keep(
    session,
    at,
    *,
    state,
    superseded_from=None,
    supersedes=None,
    created_minutes=0,
    decided=False,
    **fields,
):
    identifier = uuid4()
    await session.execute(
        text(
            """
            INSERT INTO register_observations
              (id, station_id, station_name, kind, observed_at, body, state,
               superseded_from, supersedes_id, actor_id, created_at, qc_at)
            VALUES (:id, '78958', 'MBIA', 'SYNOP', :at, CAST(:body AS jsonb),
                    CAST(:state AS register_state),
                    CAST(:was AS register_state), :supersedes, 'PRIVATE-ACTOR',
                    :created, CASE WHEN :decided THEN now() END)
            """
        ),
        {
            "id": identifier,
            "at": at,
            "body": json.dumps(fields),
            "state": state,
            "was": superseded_from,
            "supersedes": supersedes,
            "decided": decided,
            "created": datetime(2026, 11, 10, tzinfo=UTC)
            + timedelta(minutes=created_minutes),
        },
    )
    await session.commit()
    return identifier


async def shown(session, at=CHECKED_AT):
    return await public.latest(session, at)


async def set_state(session, identifier, state, *, decided=False):
    """Set a state; ``decided`` stamps ``qc_at``, as accept, reject and reopen do."""
    await session.execute(
        text(
            "UPDATE register_observations SET state = CAST(:s AS register_state),"
            " qc_at = CASE WHEN :decided THEN now() ELSE qc_at END WHERE id = :id"
        ),
        {"s": state, "id": identifier, "decided": decided},
    )
    await session.commit()


async def test_a_keyed_draft_is_not_public_until_it_is_accepted(register_db):
    s = register_db
    await keep(s, HOUR, state="accepted", air_temp="29.0")
    draft = await keep(s, LATER, state="draft", air_temp="35.0")
    seen = await shown(s)
    assert seen is not None
    assert (seen.temperature_c, seen.status) == (29.0, "accepted")
    # The last approved hour keeps its own time, never the draft's or the request's.
    assert seen.observed_at == HOUR
    await set_state(s, draft, "accepted")
    seen = await shown(s)
    assert seen is not None
    assert (seen.temperature_c, seen.observed_at) == (35.0, LATER)


async def test_a_keyed_hour_waiting_for_review_is_not_public(register_db):
    s = register_db
    await keep(s, LATER, state="qc_pending", air_temp="35.0")
    assert await shown(s) is None


async def test_an_imported_draft_stays_public_and_provisional(register_db):
    s = register_db
    await keep(s, HOUR, state="accepted", air_temp="29.0")
    await keep(s, LATER, state="draft", air_temp="30.0", notes=IMPORTED)
    seen = await shown(s)
    assert seen is not None
    assert (seen.temperature_c, seen.status) == (30.0, "provisional")
    # The mark must be at the start of the notes, not anywhere in them.
    await keep(
        s,
        LATER + timedelta(minutes=10),
        state="draft",
        air_temp="36.0",
        notes=f"typed by hand: {IMPORT_NOTE_PREFIX}",
    )
    seen = await shown(s)
    assert seen is not None
    assert seen.temperature_c == 30.0


async def test_a_draft_correction_leaves_the_approved_version_public(register_db):
    s = register_db
    original = await keep(
        s, HOUR, state="superseded", superseded_from="accepted", air_temp="29.0"
    )
    correction = await keep(
        s,
        HOUR,
        state="draft",
        supersedes=original,
        created_minutes=5,
        air_temp="33.0",
    )
    seen = await shown(s)
    assert seen is not None
    assert (seen.temperature_c, seen.status) == (29.0, "accepted")
    await set_state(s, correction, "accepted")
    seen = await shown(s)
    assert seen is not None
    assert (seen.temperature_c, seen.status) == (33.0, "accepted")


async def test_a_rejected_correction_changes_nothing(register_db):
    s = register_db
    # What a rejection leaves: the original is restored to accepted.
    original = await keep(s, HOUR, state="accepted", air_temp="29.0")
    await keep(
        s,
        HOUR,
        state="rejected",
        supersedes=original,
        created_minutes=5,
        air_temp="33.0",
    )
    seen = await shown(s)
    assert seen is not None
    assert seen.temperature_c == 29.0


async def test_a_correction_of_a_correction_never_shows_two_versions(register_db):
    s = register_db
    first = await keep(
        s, HOUR, state="superseded", superseded_from="accepted", air_temp="29.0"
    )
    second = await keep(
        s,
        HOUR,
        state="superseded",
        superseded_from="draft",
        supersedes=first,
        created_minutes=5,
        air_temp="31.0",
    )
    third = await keep(
        s,
        HOUR,
        state="draft",
        supersedes=second,
        created_minutes=10,
        air_temp="33.0",
    )
    seen = await shown(s)
    assert seen is not None
    assert seen.temperature_c == 29.0
    await set_state(s, third, "accepted")
    seen = await shown(s)
    assert seen is not None
    assert seen.temperature_c == 33.0


async def test_a_correction_of_an_imported_hour_keeps_the_imported_value(register_db):
    s = register_db
    original = await keep(
        s,
        HOUR,
        state="superseded",
        superseded_from="draft",
        air_temp="30.0",
        notes=IMPORTED,
    )
    await keep(
        s, HOUR, state="draft", supersedes=original, created_minutes=5, air_temp="34.0"
    )
    seen = await shown(s)
    assert seen is not None
    assert (seen.temperature_c, seen.status) == (30.0, "provisional")


async def test_a_reopened_hour_is_not_public_until_it_is_accepted_again(register_db):
    s = register_db
    await keep(s, HOUR, state="accepted", air_temp="29.0")
    reopened = await keep(s, LATER, state="accepted", air_temp="35.0")
    await set_state(s, reopened, "qc_pending")
    seen = await shown(s)
    assert seen is not None
    assert (seen.temperature_c, seen.observed_at) == (29.0, HOUR)
    await set_state(s, reopened, "accepted")
    seen = await shown(s)
    assert seen is not None
    assert seen.temperature_c == 35.0


async def test_a_reopened_correction_does_not_bring_back_the_replaced_value(
    register_db,
):
    s = register_db
    original = await keep(
        s, HOUR, state="superseded", superseded_from="accepted", air_temp="29.0"
    )
    correction = await keep(
        s,
        HOUR,
        state="accepted",
        supersedes=original,
        created_minutes=5,
        decided=True,
        air_temp="33.0",
    )
    await keep(s, HOUR - timedelta(hours=1), state="accepted", air_temp="28.0")
    seen = await shown(s)
    assert seen is not None
    assert seen.temperature_c == 33.0
    # Reopened: the 29.0 was officially replaced and stays off the page.
    await set_state(s, correction, "qc_pending", decided=True)
    seen = await shown(s)
    assert seen is not None
    assert (seen.temperature_c, seen.observed_at) == (28.0, HOUR - timedelta(hours=1))
    # A new save of the reopened row (draft, qc_at kept) changes nothing.
    await set_state(s, correction, "draft")
    seen = await shown(s)
    assert seen is not None
    assert seen.temperature_c == 28.0


async def test_a_new_correction_of_a_reopened_hour_shows_once_approved(register_db):
    s = register_db
    first = await keep(
        s, HOUR, state="superseded", superseded_from="accepted", air_temp="29.0"
    )
    second = await keep(
        s,
        HOUR,
        state="superseded",
        superseded_from="qc_pending",
        supersedes=first,
        created_minutes=5,
        decided=True,
        air_temp="33.0",
    )
    third = await keep(
        s,
        HOUR,
        state="draft",
        supersedes=second,
        created_minutes=10,
        air_temp="31.0",
    )
    assert await shown(s) is None
    await set_state(s, third, "accepted", decided=True)
    seen = await shown(s)
    assert seen is not None
    assert seen.temperature_c == 31.0


async def test_a_reopened_correction_that_is_then_rejected_returns_the_original(
    register_db,
):
    s = register_db
    # What reject leaves: the original is restored to accepted.
    original = await keep(s, HOUR, state="accepted", air_temp="29.0", decided=True)
    await keep(
        s,
        HOUR,
        state="rejected",
        supersedes=original,
        created_minutes=5,
        decided=True,
        air_temp="33.0",
    )
    seen = await shown(s)
    assert seen is not None
    assert seen.temperature_c == 29.0


async def test_a_correction_never_decided_hides_nothing(register_db):
    s = register_db
    original = await keep(
        s, HOUR, state="superseded", superseded_from="accepted", air_temp="29.0"
    )
    await keep(
        s,
        HOUR,
        state="qc_pending",
        supersedes=original,
        created_minutes=5,
        air_temp="33.0",
    )
    seen = await shown(s)
    assert seen is not None
    assert seen.temperature_c == 29.0


async def test_the_import_mark_does_not_count_on_a_correction(register_db):
    s = register_db
    original = await keep(
        s, HOUR, state="superseded", superseded_from="accepted", air_temp="29.0"
    )
    await keep(
        s,
        HOUR,
        state="draft",
        supersedes=original,
        created_minutes=5,
        air_temp="33.0",
        notes=IMPORTED,
    )
    seen = await shown(s)
    assert seen is not None
    assert (seen.temperature_c, seen.status) == (29.0, "accepted")


async def test_an_hour_older_than_seven_days_is_no_current_reading(register_db):
    s = register_db
    now = datetime(2026, 11, 20, 12, tzinfo=UTC)
    await keep(s, now - timedelta(days=8), state="accepted", air_temp="29.0")
    assert await public.latest(s, now) is None
    await keep(s, now - timedelta(days=6), state="accepted", air_temp="30.0")
    seen = await public.latest(s, now)
    assert seen is not None
    assert seen.temperature_c == 30.0


async def test_an_hour_exactly_seven_days_old_is_still_shown(register_db):
    s = register_db
    now = datetime(2026, 11, 20, 12, tzinfo=UTC)
    await keep(s, now - public.LATEST_LOOKBACK, state="accepted", air_temp="29.0")
    seen = await public.latest(s, now)
    assert seen is not None
    assert seen.temperature_c == 29.0
    # One second further back it is left out.
    assert await public.latest(s, now + timedelta(seconds=1)) is None


def _at(hour: int) -> datetime:
    """An hour of 10 November 2026 in Grenada; 24 and later is the next day."""
    return datetime(2026, 11, 10, 4, tzinfo=UTC) + timedelta(hours=hour)


async def _so_far(session, hour: int, **keyed: str):
    """(lowest, highest) on the page after the reading of ``hour`` is accepted."""
    await keep(session, _at(hour), state="accepted", **keyed)
    seen = await public.latest(session, _at(hour) + timedelta(minutes=30))
    assert seen is not None
    return seen.min_temperature_c, seen.max_temperature_c


async def test_yesterdays_highest_and_lowest_never_stand_under_today(register_db):
    """The groups of 02:00 and 08:00 repeat the maximum of the day before."""
    s = register_db

    async def side_figures(hour: int, **keyed: str):
        await keep(s, _at(hour), state="accepted", air_temp="29.0", **keyed)
        seen = await public.latest(s, _at(hour) + timedelta(minutes=30))
        assert seen is not None
        return (
            seen.min_temperature_c,
            seen.min_temperature_due_at,
            seen.max_temperature_c,
            seen.max_temperature_due_at,
        )

    yesterday = {"s3_max_temp": "321", "s3_min_temp": "262"}
    assert await side_figures(2, **yesterday) == (None, _at(8), None, _at(14))
    assert await side_figures(7) == (None, _at(8), None, _at(14))
    morning = {"s3_max_temp": "321", "s3_min_temp": "243"}
    assert await side_figures(8, **morning) == (24.3, None, None, _at(14))
    assert await side_figures(13) == (24.3, None, None, _at(14))
    # Lower than yesterday's: today's value replaces nothing, it is the first.
    afternoon = {"s3_max_temp": "315", "s3_min_temp": "243"}
    assert await side_figures(14, **afternoon) == (24.3, None, 31.5, None)
    assert await side_figures(17) == (24.3, None, 31.5, None)
    # Nobody keyed it at 14:00: no figure, and nothing left to wait for.
    assert await side_figures(24 + 2, **afternoon) == (
        None,
        _at(24 + 8),
        None,
        _at(24 + 14),
    )
    assert await side_figures(24 + 14) == (None, None, None, None)


async def test_a_main_hour_stored_a_few_minutes_early_counts(register_db):
    s = register_db
    early = _at(14) - timedelta(minutes=5)
    await keep(
        s,
        early,
        state="accepted",
        air_temp="30.0",
        s3_max_temp="315",
        s3_min_temp="243",
    )
    seen = await public.latest(s, early)
    assert seen is not None
    assert (seen.max_temperature_c, seen.max_temperature_due_at) == (31.5, None)


async def test_the_highest_never_falls_and_is_never_below_the_temperature(register_db):
    s = register_db
    assert await _so_far(s, 11, air_temp="31.7") == (None, None)
    assert await _so_far(s, 14, air_temp="30.5", s3_max_temp="316") == (None, 31.7)
    assert await _so_far(s, 15, air_temp="32.0") == (None, 32.0)
    assert await _so_far(s, 20, air_temp="28.0", s3_max_temp="314") == (None, 32.0)


async def test_the_lowest_follows_the_temperature_down(register_db):
    s = register_db
    assert await _so_far(s, 5, air_temp="27.1") == (None, None)
    assert await _so_far(s, 8, air_temp="27.9", s3_min_temp="272") == (27.1, None)
    # A shower in the afternoon.
    assert await _so_far(s, 16, air_temp="26.0") == (26.0, None)
    assert await _so_far(s, 20, air_temp="26.8", s3_min_temp="259") == (25.9, None)
    assert await _so_far(s, 23, air_temp="27.0") == (25.9, None)


async def test_a_correction_approved_during_the_read_is_not_mixed_in(
    register_db, monkeypatch
):
    """The temperature and the highest beside it come from one version of the hour."""
    s = register_db
    first = await keep(
        s,
        _at(15),
        state="superseded",
        superseded_from="accepted",
        air_temp="0310",
        s3_max_temp="0315",
    )
    correction = await keep(
        s,
        _at(15),
        state="draft",
        supersedes=first,
        created_minutes=1,
        air_temp="0280",
        s3_max_temp="0290",
    )
    execute = s.execute

    async def approved_in_between(*args, **kwargs):
        result = await execute(*args, **kwargs)
        monkeypatch.setattr(s, "execute", execute)
        await set_state(s, correction, "accepted", decided=True)
        return result

    monkeypatch.setattr(s, "execute", approved_in_between)
    seen = await public.latest(s, _at(16))
    assert (seen.temperature_c, seen.max_temperature_c) == (31.0, 31.5)
    seen = await public.latest(s, _at(16))
    assert (seen.temperature_c, seen.max_temperature_c) == (28.0, 29.0)


async def test_a_month_counts_the_air_temperatures_as_the_form_stores_them(register_db):
    """The form stores 29.4 as 0294, the old register as 294, an old client as 29.4."""
    s = register_db
    first = datetime(2026, 12, 1, tzinfo=UTC)

    async def so_far(hour, **keyed):
        await put(s, first + timedelta(hours=hour), **keyed)
        month = await public.month_summary(
            s, "2026-12", datetime(2026, 12, 2, tzinfo=UTC)
        )
        return month.min_temperature_c, month.max_temperature_c

    # The first morning: the only maximum so far is the one of 30 November.
    assert await so_far(6, air_temp="0261", s3_max_temp="0330") == (26.1, 26.1)
    assert await so_far(12, air_temp="294") == (26.1, 29.4)
    assert await so_far(13, air_temp="30.2") == (26.1, 30.2)
    # Not a temperature: no sign 2, and nothing colder or hotter than possible.
    for hour, odd in ((14, "2294"), (15, "999"), (16, "1900")):
        assert await so_far(hour, air_temp=odd) == (26.1, 30.2)


async def test_the_mark_belongs_to_the_hour_that_has_the_extreme(register_db):
    s = register_db

    async def marks():
        seen = await public.latest(s, _at(17) + timedelta(minutes=30))
        assert seen is not None
        return (
            (seen.max_temperature_c, seen.max_temperature_provisional),
            (seen.min_temperature_c, seen.min_temperature_provisional),
        )

    await keep(
        s,
        _at(14),
        state="accepted",
        air_temp="30.0",
        s3_max_temp="313",
        s3_min_temp="254",
    )
    await keep(s, _at(17), state="accepted", air_temp="29.0")
    warmest = await keep(
        s, _at(15), state="draft", air_temp="31.9", s3_min_temp="254", notes=IMPORTED
    )
    # The lowest is in an accepted hour too, so it is not provisional.
    assert await marks() == ((31.9, True), (25.4, False))
    await set_state(s, warmest, "accepted")
    assert await marks() == ((31.9, False), (25.4, False))


async def test_a_month_leaves_out_the_extremes_of_the_day_before_it(register_db):
    """The reports of 20:00, 02:00 and 08:00 local still give those of 30 November."""
    s = register_db
    first = datetime(2026, 12, 1, tzinfo=UTC)
    for hour, air, highest, lowest in (
        (0, "28.0", "0330", "0221"),
        (6, "26.0", "0330", "0221"),
        (12, "27.0", "0330", "0243"),
        (18, "30.0", "0315", "0243"),
    ):
        await put(
            s,
            first + timedelta(hours=hour),
            air_temp=air,
            s3_max_temp=highest,
            s3_min_temp=lowest,
        )
    month = await public.month_summary(s, "2026-12", datetime(2026, 12, 2, tzinfo=UTC))
    assert month is not None
    assert (month.max_temperature_c, month.max_temperature_at) == (
        31.5,
        first + timedelta(hours=18),
    )
    assert (month.min_temperature_c, month.min_temperature_at) == (
        24.3,
        first + timedelta(hours=12),
    )


async def test_a_highest_that_is_yesterdays_is_not_provisional_either(register_db):
    await keep(
        register_db,
        _at(8),
        state="draft",
        air_temp="29.0",
        s3_max_temp="321",
        s3_min_temp="243",
        notes=IMPORTED,
    )
    seen = await public.latest(register_db, _at(9))
    assert seen is not None
    assert (seen.max_temperature_provisional, seen.min_temperature_provisional) == (
        False,
        True,
    )


async def test_day_extremes_leave_out_a_keyed_draft_and_keep_imported_hours(
    register_db,
):
    s = register_db
    await keep(
        s, HOUR, state="accepted", air_temp="31.0", s3_max_temp="313", s3_min_temp="254"
    )
    await keep(
        s,
        HOUR + timedelta(minutes=20),
        state="draft",
        air_temp="31.0",
        s3_max_temp="400",
        s3_min_temp="100",
    )
    await keep(s, LATER, state="accepted", air_temp="30.0")
    seen = await shown(s)
    assert seen is not None
    assert (seen.max_temperature_c, seen.min_temperature_c) == (31.3, 25.4)
    await keep(
        s,
        HOUR + timedelta(minutes=30),
        state="draft",
        air_temp="31.0",
        s3_max_temp="322",
        notes=IMPORTED,
    )
    seen = await shown(s)
    assert seen is not None
    assert seen.max_temperature_c == 32.2


async def test_a_carried_highest_or_lowest_says_when_it_is_provisional(register_db):
    """The newest hour is accepted; the hour that has the extremes may not be."""
    s = register_db

    async def marks() -> tuple[str, bool, bool]:
        seen = await shown(s)
        assert seen is not None
        assert (seen.max_temperature_c, seen.min_temperature_c) == (31.3, 25.4)
        return (
            seen.status,
            seen.max_temperature_provisional,
            seen.min_temperature_provisional,
        )

    await keep(s, HOUR, state="accepted", air_temp="31.0", s3_min_temp="254")
    imported = await keep(
        s,
        HOUR + timedelta(minutes=30),
        state="draft",
        air_temp="31.0",
        s3_max_temp="313",
        notes=IMPORTED,
    )
    await keep(s, LATER, state="accepted", air_temp="30.0")
    assert await marks() == ("accepted", True, False)
    await set_state(s, imported, "accepted")
    assert await marks() == ("accepted", False, False)


async def test_the_extremes_of_a_provisional_hour_are_provisional(register_db):
    s = register_db
    await keep(s, HOUR, state="accepted", air_temp="31.0", s3_min_temp="254")
    await keep(
        s, LATER, state="draft", air_temp="30.0", s3_max_temp="313", notes=IMPORTED
    )
    seen = await shown(s)
    assert seen is not None
    assert seen.status == "provisional"
    assert (seen.max_temperature_provisional, seen.min_temperature_provisional) == (
        True,
        False,
    )


async def test_month_summary_leaves_out_keyed_drafts_and_keeps_imported(register_db):
    s = register_db
    now = datetime(2026, 11, 20, tzinfo=UTC)
    await keep(
        s,
        HOUR,
        state="accepted",
        air_temp="29.0",
        s3_rainfall_24h="012",
        wind_dir="09",
        wind_speed="10",
        wind_indicator="4",
    )
    await keep(
        s,
        HOUR + timedelta(days=1),
        state="draft",
        air_temp="40.0",
        s3_rainfall_24h="080",
        wind_dir="18",
        wind_speed="50",
        wind_indicator="4",
    )
    summary = await public.month_summary(s, "2026-11", now)
    assert summary is not None
    assert summary.observation_count == 1
    assert summary.rainfall_mm == 12.0
    assert summary.max_temperature_c == 29.0
    assert summary.mean_wind_kt == 10.0
    assert summary.provisional is False
    await keep(
        s,
        HOUR + timedelta(days=2),
        state="draft",
        air_temp="27.0",
        notes=IMPORTED,
    )
    summary = await public.month_summary(s, "2026-11", now)
    assert summary is not None
    assert summary.observation_count == 2
    assert summary.provisional is True


async def test_month_summary_counts_the_approved_version_while_a_correction_waits(
    register_db,
):
    s = register_db
    now = datetime(2026, 11, 20, tzinfo=UTC)
    original = await keep(
        s,
        HOUR,
        state="superseded",
        superseded_from="accepted",
        air_temp="29.0",
        s3_rainfall_24h="012",
    )
    correction = await keep(
        s,
        HOUR,
        state="draft",
        supersedes=original,
        created_minutes=5,
        air_temp="33.0",
        s3_rainfall_24h="050",
    )
    summary = await public.month_summary(s, "2026-11", now)
    assert summary is not None
    assert (summary.observation_count, summary.rainfall_mm) == (1, 12.0)
    assert summary.provisional is False
    await set_state(s, correction, "accepted")
    summary = await public.month_summary(s, "2026-11", now)
    assert summary is not None
    assert (summary.observation_count, summary.rainfall_mm) == (1, 50.0)
