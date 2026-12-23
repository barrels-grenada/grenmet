"""The type of every value in an observation is checked on save, and reads stay safe.

A workbook field holds text only. Any other type is refused with the field's name on
every way in, and a stored one is left out of the public readings. Readings are made up.
"""

import json
from datetime import UTC, date, datetime, timedelta
from typing import Any

import httpx
import pytest
from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.eregister import climate_public, entries, public, value_types
from src.eregister.schemas import RegisterObservationCreate, SynopWorkbook
from tests import test_eregister_observation_date as date_tests
from tests import test_eregister_public as public_tests
from tests import test_eregister_send as send_tests

send_client = send_tests.send_client
incoming = send_tests.incoming
recipients = send_tests.recipients
register_db = public_tests.register_db
Client = tuple[httpx.AsyncClient, User]

FIELDS = tuple(SynopWorkbook.model_fields)
WRONG: list[tuple[object, str]] = [
    (15, "a number"),
    (1.5, "a number"),
    (0, "a number"),
    (True, "true or false"),
    (False, "true or false"),
    (["15"], "a list"),
    ([], "a list"),
    ({"value": "15"}, "an object"),
    ({}, "an object"),
]


def _wrong(body: dict[str, Any]) -> list[tuple[str, str]]:
    return [(issue.field, issue.message) for issue in value_types.check(body)]


# --- the rule -------------------------------------------------------------------


@pytest.mark.parametrize(("value", "name"), WRONG)
def test_every_field_is_checked_in_the_same_way(value: object, name: str) -> None:
    for field in FIELDS:
        expected = [(field, f"must be text, not {name}")]
        assert _wrong({field: value}) == expected
        assert _wrong({"workbook": {field: value}}) == expected
        assert _wrong({"workbook": {}, field: value}) == expected


def test_text_and_nothing_pass_and_each_wrong_field_is_named_once() -> None:
    assert _wrong({}) == []
    assert _wrong(dict.fromkeys(FIELDS)) == []
    assert _wrong({"workbook": None, **send_tests.FULL_ROW}) == []
    assert _wrong({"workbook": send_tests.FULL_ROW, "source": 5}) == []
    body = {"air_temp": 280, "workbook": {"air_temp": 280, "wind_dir": 7}}
    assert [field for field, _ in _wrong(body)] == ["air_temp", "wind_dir"]


@pytest.mark.parametrize("value", ["text", 5, ["15"], True])
def test_the_workbook_itself_must_be_an_object(value: object) -> None:
    [(field, message)] = _wrong({"workbook": value, **send_tests.FULL_ROW})
    assert field == "workbook"
    assert message.startswith("must be an object, not ")


# --- every way in -----------------------------------------------------------------


def _refused(response: httpx.Response, field: str) -> None:
    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert field in detail["message"]
    assert [(i["field"], i["code"], i["severity"]) for i in detail["issues"]] == [
        (field, value_types.CODE, "error")
    ]


@pytest.mark.parametrize("kind", ["SYNOP", "METAR", "SPECI"])
@pytest.mark.parametrize("nested", [False, True])
@pytest.mark.parametrize(
    ("field", "value"),
    [("wind_speed", 15), ("visibility_km", 5), ("total_cloud", True), ("notes", [])],
)
async def test_a_save_refuses_another_type_and_names_the_field(
    send_client: Client, kind: str, nested: bool, field: str, value: object
) -> None:
    client, _ = send_client
    row = {**send_tests.FULL_ROW, field: value}
    response = await client.post(
        send_tests.OBS_URL,
        json=send_tests.record(kind=kind, body={"workbook": row} if nested else row),
    )
    _refused(response, field)
    assert await date_tests._saved_count() == 0


async def test_a_save_takes_nothing_as_not_recorded(send_client: Client) -> None:
    client, _ = send_client
    response = await client.post(
        send_tests.OBS_URL,
        json=send_tests.record(body={**send_tests.FULL_ROW, "wind_gust": None}),
    )
    assert response.status_code == 201, response.text


async def test_a_correction_refuses_another_type_and_keeps_the_original(
    send_client: Client,
) -> None:
    client, _ = send_client
    observation = await send_tests.save(client)
    response = await client.post(
        send_tests.qc_url(observation, "correct"),
        json={"body": {**send_tests.FULL_ROW, "wind_speed": 15}, "reason": "typo"},
    )
    _refused(response, "wind_speed")
    [row] = await send_tests.register_rows(
        "SELECT state::text AS state FROM register_observations"
    )
    assert row["state"] == "draft"


async def test_approval_refuses_a_stored_draft_with_another_type(
    send_client: Client,
) -> None:
    client, _ = send_client
    observation = await send_tests.save(client)
    await send_tests.set_body(observation, {**send_tests.FULL_ROW, "wind_speed": 15})
    _refused(await client.post(send_tests.qc_url(observation, "accept")), "wind_speed")
    [row] = await send_tests.register_rows(
        "SELECT state::text AS state FROM register_observations"
    )
    assert row["state"] == "draft"
    # The list names it too, so the observer can find it and key it again.
    listed = await client.get(send_tests.OBS_URL)
    assert listed.status_code == 200, listed.text
    [item] = listed.json()["observations"]
    # The made-up hour is of March, so the row was also entered late.
    assert [(issue["field"], issue["code"]) for issue in item["issues"]] == [
        ("wind_speed", "wrong_type"),
        ("day", "long_past"),
    ]


@pytest.mark.usefixtures("incoming", "recipients")
@pytest.mark.parametrize("route", ["publish", "email"])
async def test_an_approved_row_with_another_type_is_not_sent(
    send_client: Client, route: str
) -> None:
    client, _ = send_client
    observation = await send_tests.save(client)
    await send_tests.set_body(observation, {**send_tests.FULL_ROW, "wind_speed": 15})
    await send_tests.set_state(observation, "accepted")
    response = await client.post(send_tests.qc_url(observation, route))
    assert response.status_code == 422, response.text
    assert "wind_speed: must be text, not a number" in response.text


@pytest.mark.parametrize("state", ["draft", "historical"])
async def test_the_import_scripts_are_refused_too(
    send_client: Client, db_async: AsyncSession, state: Any
) -> None:
    """Both scripts save through ``entries.create``, archive loads as historical."""
    _client, user = send_client
    data = RegisterObservationCreate(
        station_id="78958",
        kind="SYNOP",
        observed_at=send_tests.OBSERVED,
        body={**send_tests.FULL_ROW, "s3_rainfall_24h": 12.4},
    )
    async with date_tests._register() as register:
        with pytest.raises(HTTPException) as refused:
            await entries.create(
                register=register,
                app_session=db_async,
                data=data,
                user=user,
                state=state,
            )
    assert "s3_rainfall_24h: must be text, not a number" in str(refused.value.detail)
    assert await date_tests._saved_count() == 0


# --- reading what is already stored -----------------------------------------------


ODD: list[object] = [
    15,
    -5,
    500,
    1.5,
    10**400,
    True,
    ["15"],
    {"value": "15"},
    "9" * 400,
    "9" * 5000,
    "-" + "9" * 400,
    "1e300",
    "\u0661\u0662\u0663\u0664",
    "nan",
    "inf",
    "\u00b2\u00b2\u00b2",
]


@pytest.mark.parametrize("odd", ODD, ids=[str(i) for i in range(len(ODD))])
def test_one_odd_stored_value_leaves_the_rest_of_the_reading(odd: object) -> None:
    ordinary = public.decode(public_tests.row())
    for field in FIELDS:
        found = public.decode(public_tests.row(**{field: odd}))
        json.loads(found.model_dump_json())
        if field != "air_temp":
            assert found.temperature_c == ordinary.temperature_c
        if field not in ("wind_dir", "wind_speed", "wind_indicator"):
            assert found.wind_speed_kt == ordinary.wind_speed_kt


@pytest.mark.parametrize("odd", ODD, ids=[str(i) for i in range(len(ODD))])
def test_an_odd_stored_value_is_left_out(odd: object) -> None:
    changes = {
        "air_temp": ("temperature_c", "dew_point_c"),
        "msl_pressure": ("msl_pressure_hpa",),
        "wind_gust": ("wind_gust_kt", "wind_gust_mph"),
        "wind_speed": ("wind_speed_kt", "wind_speed_mph"),
        "precip_amount": ("rain_mm",),
        "s3_rainfall_24h": ("rain_24h_mm",),
        "pressure_change": ("pressure_change_hpa",),
        "s3_max_temp": ("max_temperature_c",),
        "visibility_km": ("visibility_km",),
    }
    for field, shown in changes.items():
        found = public.decode(public_tests.row(**{field: odd}))
        if field == "air_temp":
            assert found.temperature_c is None
            continue
        assert [getattr(found, name) for name in shown] == [None] * len(shown), field


def test_rainfall_outside_the_possible_range_is_left_out() -> None:
    for odd in ("-5", "1000.1", "12345", "1e300"):
        assert public.rain(odd) == (None, False)
    assert public.rain_24h_mm("-0.1") is None
    assert public.rain("0.4") == (0.4, False)
    assert public.rain_24h_mm("12.4") == 12.4


def test_wind_and_pressure_change_outside_the_possible_range_are_left_out() -> None:
    def wind(speed: object, direction: str = "09", unit: str = "4") -> object:
        found = public.decode(
            public_tests.row(
                wind_dir=direction,
                wind_speed=speed,
                wind_gust=speed,
                wind_indicator=unit,
            )
        )
        assert found.wind_gust_kt == found.wind_speed_kt
        return found.wind_calm, found.wind_speed_kt

    assert wind("250") == (False, 250)
    assert wind("251") == wind("999") == wind("12345") == (False, None)
    # Metres per second are limited after the conversion.
    assert wind("128", unit="1") == (False, 249)
    assert wind("129", unit="1") == (False, None)
    # A speed that was keyed but left out does not make a calm.
    assert wind("999", direction="00") == wind(15, direction="00") == (False, None)
    calm = public.decode(public_tests.row(wind_dir="00", wind_speed=""))
    assert (calm.wind_calm, calm.wind_speed_kt) == (True, 0)

    assert public.decode(public_tests.row(pressure_change="1000")) == public.decode(
        public_tests.row(pressure_change="")
    )
    assert public.decode(
        public_tests.row(pressure_change="021")
    ).pressure_change_hpa == pytest.approx(2.1)


@pytest.mark.parametrize("unit", [1, 4, 0, True, ["1"], {"value": "1"}])
def test_a_wind_in_a_unit_that_is_not_known_is_left_out(unit: object) -> None:
    """Metres per second read as knots would be half the wind."""
    keyed = {"wind_dir": "09", "wind_speed": "10", "wind_gust": "20"}
    found = public.decode(public_tests.row(**keyed, wind_indicator=unit))
    assert (found.wind_speed_kt, found.wind_gust_kt) == (None, None)
    assert found.wind_direction_deg == 90
    at = datetime(2026, 10, 18, 12, tzinfo=UTC)
    month = public.wind_month([(at, {**keyed, "wind_indicator": unit})])
    assert (month[0], month[2]) == (None, None)
    # No wind is no wind in every unit.
    calm = public.decode(
        public_tests.row(wind_dir="00", wind_speed="00", wind_indicator=unit)
    )
    assert (calm.wind_calm, calm.wind_speed_kt) == (True, 0)
    # An empty unit still means knots, as before.
    empty = public.decode(public_tests.row(**keyed, wind_indicator=None))
    assert (empty.wind_speed_kt, empty.wind_gust_kt) == (10, 20)


def test_three_digits_of_24_hour_rain_read_the_same_everywhere() -> None:
    for raw, expected in (("990", 0.0), ("995", 0.5), ("012", 12.0), ("0125", 12.5)):
        assert public.rain_24h_mm(raw) == expected
        assert climate_public.rain_total_mm(raw) == expected


@pytest.mark.parametrize("odd", ["1e1", "1_0", "0x1F", "1.2.3", "--5", "."])
def test_only_plain_digits_are_a_number(odd: str) -> None:
    assert public.temperature(odd) is None
    assert public.rain(odd) == (None, False)
    assert public.rain_24h_mm(odd) is None


@pytest.mark.parametrize("body", [None, [], ["15"], "15", 15, True, {}])
def test_a_body_that_is_not_an_object_gives_an_empty_reading(body: object) -> None:
    found = public.decode({**public_tests.row(), "body": body})
    assert (found.station_id, found.temperature_c) == ("78958", None)
    assert (found.wind_calm, found.wind_speed_kt, found.rain_mm) == (False, None, None)


async def test_the_public_pages_read_past_a_body_that_is_not_an_object(
    register_db: AsyncSession,
) -> None:
    now = datetime(2026, 10, 18, 22, 30, tzinfo=UTC)
    for hour, fields in (
        (12, {"air_temp": "29.0", "s3_max_temp": "0310", "s3_min_temp": "0240"}),
        (13, {"notes": "to change"}),
        (14, {"air_temp": "28.0"}),
    ):
        at = datetime(2026, 10, 18, hour, tzinfo=UTC)
        await public_tests.put(register_db, at, **fields)
    await register_db.execute(
        text(
            "UPDATE register_observations SET body = CAST('[\"15\"]' AS jsonb)"
            " WHERE body ->> 'notes' = 'to change'"
        )
    )
    await register_db.commit()
    current = await public.latest(register_db, now)
    assert current is not None
    assert (current.temperature_c, current.max_temperature_c) == (28.0, 31.0)
    month = await public.month_summary(register_db, None, now)
    assert month is not None
    assert (month.max_temperature_c, month.observation_count) == (31.0, 3)


async def test_the_month_leaves_out_an_impossible_maximum_and_minimum(
    register_db: AsyncSession,
) -> None:
    now = datetime(2026, 10, 18, 22, 30, tzinfo=UTC)
    at = datetime(2026, 10, 18, 12, tzinfo=UTC)
    await public_tests.put(register_db, at, s3_max_temp="0310", s3_min_temp="0240")
    for hour, high, low in ((13, "999", "1900"), (14, "501", "1101")):
        await public_tests.put(
            register_db, at.replace(hour=hour), s3_max_temp=high, s3_min_temp=low
        )
    # A plain temperature with more decimals still counts.
    await public_tests.put(register_db, at.replace(hour=15), air_temp="32.40000")
    month = await public.month_summary(register_db, None, now)
    assert month is not None
    assert (month.max_temperature_c, month.min_temperature_c) == (32.4, 24.0)


async def test_the_current_reading_and_the_month_leave_odd_values_out(
    register_db: AsyncSession,
) -> None:
    now = datetime(2026, 10, 18, 22, 30, tzinfo=UTC)
    await public_tests.put(
        register_db,
        datetime(2026, 10, 17, 12, tzinfo=UTC),
        air_temp="29.0",
        wind_indicator="4",
        wind_dir="09",
        wind_speed="10",
        s3_max_temp="0310",
        s3_min_temp="0240",
        s3_rainfall_24h="0123",
    )
    await public_tests.put(
        register_db,
        datetime(2026, 10, 18, 12, tzinfo=UTC),
        air_temp=45.5,
        wind_indicator="4",
        wind_dir="09",
        wind_speed=10**400,
        wind_gust=500,
        s3_max_temp=450,
        s3_min_temp=100,
        s3_rainfall_24h=999,
    )
    await public_tests.put(
        register_db,
        datetime(2026, 10, 18, 13, tzinfo=UTC),
        air_temp="28.0",
        s3_rainfall_24h="1." + "2" * 20000,
    )
    current = await public.latest(register_db, now)
    assert current is not None
    assert (current.temperature_c, current.max_temperature_c) == (28.0, None)
    month = await public.month_summary(register_db, None, now)
    assert month is not None
    assert (month.max_temperature_c, month.min_temperature_c) == (31.0, 24.0)
    assert (month.rainfall_mm, month.rain_report_days) == (12.3, 1)
    assert (month.mean_wind_kt, month.max_gust_kt) == (10.0, None)
    assert month.observation_count == 3


async def test_the_climate_values_leave_odd_values_out(
    register_db: AsyncSession,
) -> None:
    at = datetime(2026, 3, 5, 12, tzinfo=UTC)
    await public_tests.put(
        register_db, at, state="accepted", s3_max_temp="318", s3_min_temp="231"
    )
    await public_tests.put(
        register_db,
        at + timedelta(hours=1),
        state="accepted",
        s3_max_temp=450,
        s3_min_temp=100,
        s3_rainfall_24h=999,
    )
    rows = await climate_public._rows(
        register_db, at - timedelta(days=1), at + timedelta(days=1)
    )
    assert len(rows) == 1
    [day] = climate_public._daily(rows)
    assert (day.day, day.tx, day.tn, day.rain_mm) == (
        date(2026, 3, 5),
        31.8,
        23.1,
        None,
    )
