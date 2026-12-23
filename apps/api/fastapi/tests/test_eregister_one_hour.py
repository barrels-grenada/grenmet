"""One hour of station 78958 from the form to the public page, then one correction.

An overcast morning at MBIA with a light shower: 30 March 2026, 12 UTC (08:00 in
Grenada). The values are invented but plausible, and every expected value was worked
out by hand from the reading, so an observer can check this table against the code
tables without reading the test.

READING             TYPED IN THE FORM     SYNOP        METAR           PUBLIC PAGE
day 30, 12 UTC      30, 12; iw 4 (knots)  30124        301200Z         12:00 UTC
rain, ww sent;      iR 1, ix 1, h 4       11460        9999            10 km, base
 base 450 m, 10 km  10 km (VV worked out)                               300 to 600 m
overcast, 080 deg   N 8, dd 08, ff 12     80812        08012G26KT      E, 12 kt, gust 26
 12 kt, gust 26     gust 26               91026 (S3)
air 25.4            0 254                 10254        25/             25.4
wet bulb 23.4       0 234                 not sent     not shown       not shown
dew point 22.6      worked out            20226        /23             22.6
humidity 84 %       worked out            not sent     not shown       85 % (note 1)
barometer 1014.6    1014.6                30146        not shown       not shown
sea level 1015.6    worked out (+1.0)     40156        not shown       1015.6
QNH 1015.7          worked out (+0.1)     not sent     Q1015 (down)    not shown
3 h pressure change left empty            left out     not shown       empty
2 mm in 6 hours     002, 1                60021        not shown       2 mm, 6 hours
light shower now,   80, 8 2               78082        not written     Light shower
 showers before                                         (note 2)
8 oktas Cu and Sc,  8, 8, / and /         888//        see layers      Overcast
 higher cloud hidden
highest 29.6        0 296                 10296 (S3)   not shown       29.6
lowest 24.1         0 241                 20241 (S3)   not shown       24.1
24 h change -0.9    9 009                 59009 (S3)   not shown       not shown
3.6 mm in 24 hours  0036                  70036 (S3)   not shown       3.6 mm
3 oktas Cu, 450 m   3, 8, 15              83815 (S3)   SCT015          see base
8 oktas Sc, 900 m   8, 6, 30              88630 (S3)   OVC030          not shown

BUFR (SI units): 101460 Pa, 101560 Pa, 298.55 K, 295.75 K, 84 %, 80 degrees, 6.2 m/s,
10000 m, 2 kg/m2, 100 % cloud, weather 80; 24-hour pressure change -90 Pa.

THE CORRECTION: the air temperature was misread, 26.4 and not 25.4. Only 0 254 becomes
0 264 (and the typed METAR, by hand). What follows from it:

                    FIRST       CORRECTED
SYNOP               10254 20226  10264 20222     every other group stays
METAR               25/23       26/22, with COR
BUFR                298.55 K    299.55 K
                    295.75 K    295.35 K
                    84 %        78 %
public page         25.4, 22.6  26.4, 22.2
                    85 %        78 %            only once the correction is approved

Dew point, by hand: e = ew(23.4) - 0.00066 * (1 + 0.00115 * 23.4) * 1014.6 * (air - 23.4),
with ew(23.4) = 28.72 hPa. Air 25.4 gives e = 27.35 hPa, dew point 22.59; air 26.4 gives
e = 26.66 hPa, dew point 22.17. Humidity = e / ew(air): 27.35 / 32.38 and 26.66 / 34.35.

Note 1: the public page works the humidity out again, from the rounded dew point
(22.6, not 22.59) and slightly different constants: 84.5 instead of 84.46.
Note 2: the register leaves the weather out of the METAR it proposes; the observer adds
-SHRA by hand.
Note 3: with sending off, approving queues nothing at all, and switching sending on later
does not send the hour by itself.
Note 4: the BUFR kept with the correction carries update sequence 0, like the first one.
It is the record of the values; the correction number is added when a report is sent.

WILL CHANGE with the open work on #3041:
* 24-hour pressure change (#4809): 78958 is no longer asked for the 3-hour change, so
  the advice ``missing_pressure_change`` goes away; the BUFR check compares the 24-hour
  change itself. A wind or temperature in the typed METAR that cannot be read becomes an
  error.
* First night (#4811): each always-reported value left empty gets a note, a slash is an
  answer. This hour leaves none of them empty. The sign box takes the sign digit alone.
"""

import base64
from contextlib import asynccontextmanager
from datetime import timedelta
from importlib import import_module
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.eregister import public
from src.eregister.dependencies import get_session
from src.eregister.encoders import bufr
from src.eregister.models import ERegisterSend
from src.eregister.schemas import PublicObservation, SynopWorkbook
from src.main import app
from src.notifications.models import OutboundEmail
from tests import test_eregister_send as send_tests

send_client = send_tests.send_client
incoming = send_tests.incoming
recipients = send_tests.recipients

OBSERVATIONS = "/api/v1/eregister/observations"
SENDING = "/api/v1/eregister/stations/78958/sending"

# The form sends every box, the empty ones as "".
TYPED = {
    **dict.fromkeys(SynopWorkbook.model_fields, ""),
    "report_type": "AAXX",
    "day": "30",
    "time_utc": "12",
    "wind_indicator": "4",
    "station_id": "78958",
    "precip_indicator": "1",
    "station_wx_indicator": "1",
    "cloud_base": "4",
    "visibility_km": "10",
    "total_cloud": "8",
    "wind_dir": "08",
    "wind_speed": "12",
    "wind_gust": "26",
    "air_temp": "0254",
    "wet_bulb": "0234",
    "barometer_reading": "1014.6",
    "precip_amount": "002",
    "precip_period": "1",
    "present_wx": "80",
    "past_wx_1": "8",
    "past_wx_2": "2",
    "low_cloud_amount": "8",
    "low_cloud_type": "8",
    "mid_cloud_type": "/",
    "high_cloud_type": "/",
    "s3_max_temp": "0296",
    "s3_min_temp": "0241",
    "s3_baro_change_24h": "9009",
    "s3_rainfall_24h": "0036",
    "s3_layer1_amount": "3",
    "s3_layer1_form": "8",
    "s3_layer1_height": "15",
    "s3_layer2_amount": "8",
    "s3_layer2_form": "6",
    "s3_layer2_height": "30",
    "metar_text": "METAR TGPY 301200Z 08012G26KT 9999 -SHRA SCT015 OVC030 25/23 Q1015=",
    "observer_initials": "AB",
}
SYNOP = (
    "AAXX 30124 78958 11460 80812 10254 20226 30146 40156 60021 78082 888// "
    "333 10296 20241 59009 70036 83815 88630 91026="
)
METAR = "METAR TGPY 301200Z 08012G26KT 9999 SCT015 OVC030 25/23 Q1015="
BUFR = {
    "nonCoordinatePressure": 101460,
    "pressureReducedToMeanSeaLevel": 101560,
    "airTemperature": 298.55,
    "dewpointTemperature": 295.75,
    "relativeHumidity": 84,
    "windDirection": 80,
    "windSpeed": 6.2,
    "horizontalVisibility": 10000,
    bufr.PRECIPITATION_KEY: 2,
    "cloudCoverTotal": 100,
    "presentWeather": 80,
}
PUBLIC = {
    "status": "accepted",
    "temperature_c": 25.4,
    "dew_point_c": 22.6,
    "relative_humidity": 85,
    "wind_calm": False,
    "wind_direction_deg": 80,
    "wind_direction": "E",
    "wind_speed_kt": 12,
    "wind_speed_mph": 14,
    "wind_gust_kt": 26,
    "wind_gust_mph": 30,
    "msl_pressure_hpa": 1015.6,
    "pressure_trend": None,
    "pressure_change_hpa": None,
    "rain_mm": 2.0,
    "rain_trace": False,
    "rain_period_hours": 6,
    "rain_24h_mm": 3.6,
    "weather": "Light shower",
    "cloud_oktas": 8,
    "cloud": "Overcast",
    "visibility_km": 10.0,
    "max_temperature_c": 29.6,
    "min_temperature_c": 24.1,
    "cloud_base_min_m": 300,
    "cloud_base_max_m": 600,
}

CORRECTED = {
    **TYPED,
    "air_temp": "0264",
    "metar_text": "METAR COR TGPY 301200Z 08012G26KT 9999 -SHRA SCT015 OVC030 26/22 Q1015=",
}
CORRECTED_SYNOP = SYNOP.replace("10254 20226", "10264 20222")
CORRECTED_METAR = METAR.replace("METAR", "METAR COR").replace("25/23", "26/22")
CORRECTED_BUFR = {
    **BUFR,
    "airTemperature": 299.55,
    "dewpointTemperature": 295.35,
    "relativeHumidity": 78,
}
CORRECTED_PUBLIC = {
    **PUBLIC,
    "temperature_c": 26.4,
    "dew_point_c": 22.2,
    "relative_humidity": 78,
}


async def check(
    client: httpx.AsyncClient, row: dict[str, str], *, correction: bool = False
) -> dict[str, Any]:
    response = await client.post(
        f"{OBSERVATIONS}/validate-synop",
        json={
            "workbook": row,
            "observed_at": send_tests.OBSERVED.isoformat(),
            "is_correction": correction,
        },
    )
    assert response.status_code == 200, response.text
    return response.json()


def notes(answer: dict[str, Any]) -> list[tuple[str, str, str]]:
    return [(i["field"], i["code"], i["severity"]) for i in answer["issues"]]


async def approve(client: httpx.AsyncClient, observation: str) -> dict[str, Any]:
    response = await client.post(send_tests.qc_url(observation, "accept"))
    assert response.status_code == 200, response.text
    assert response.json()["state"] == "accepted"
    return response.json()


async def correct(client: httpx.AsyncClient, first: str) -> str:
    saved = await client.post(
        send_tests.qc_url(first, "correct"),
        json={
            "body": {**CORRECTED, "source": "eregister-workbook"},
            "reason": "air temperature misread",
        },
    )
    assert saved.status_code == 201, saved.text
    assert saved.json()["supersedes_id"] == first
    return saved.json()["id"]


async def listed(client: httpx.AsyncClient, observation: str) -> dict[str, Any]:
    response = await client.get(
        OBSERVATIONS,
        params={
            "kind": "SYNOP",
            "station_id": "78958",
            "observed_at": send_tests.OBSERVED.isoformat(),
        },
    )
    assert response.status_code == 200, response.text
    [row] = [r for r in response.json()["observations"] if r["id"] == observation]
    return row


def pressure_change_24h(message: bytes) -> float:
    """``bufr.decode`` does not read this element, so read it with ecCodes."""
    ec = import_module("eccodes")
    handle = ec.codes_new_from_message(message)
    try:
        ec.codes_set(handle, "unpack", 1)
        return float(ec.codes_get(handle, "#1#24HourPressureChange"))
    finally:
        ec.codes_release(handle)


def read_back(record: dict[str, Any], expected: dict[str, float]) -> dict[str, Any]:
    """The stored BUFR, read back with ecCodes and compared with the hand values."""
    assert record["valid"] is True, record["errors"]
    message = base64.b64decode(record["base64"])
    found = bufr.decode(message)
    assert {key: found[key] for key in expected} == pytest.approx(expected, abs=0.01)
    assert [found[key] for key in bufr.TIME_KEYS] == [2026, 3, 30, 12, 0]
    assert str(found["wigosLocalIdentifierCharacter"]).strip() == "78958"
    assert pressure_change_24h(message) == pytest.approx(-90)
    return found


async def public_page() -> PublicObservation | None:
    """What the public answer holds one hour after the observation."""
    async with asynccontextmanager(app.dependency_overrides[get_session])() as session:
        return await public.latest(session, send_tests.OBSERVED + timedelta(hours=1))


async def assert_public(expected: dict[str, Any]) -> None:
    seen = await public_page()
    assert seen is not None
    assert seen.observed_at == send_tests.OBSERVED
    assert {key: getattr(seen, key) for key in expected} == expected


async def assert_nothing_goes_out(
    client: httpx.AsyncClient, session: AsyncSession, observation: str
) -> None:
    """Sending is off: approving queued nothing and both send buttons refuse."""
    for action in ("publish", "email"):
        refused = await client.post(send_tests.qc_url(observation, action))
        assert refused.status_code == 409, refused.text
        assert "switched off" in refused.text
    answer = await client.get(send_tests.qc_url(observation, "sends"))
    assert answer.json()["sends"] == []
    assert (await session.scalars(select(ERegisterSend))).all() == []
    assert (await session.scalars(select(OutboundEmail))).all() == []


@pytest.mark.usefixtures("incoming", "recipients")
async def test_one_hour_from_the_form_to_the_public_page_and_its_correction(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    off = await client.put(SENDING, json={"enabled": False})
    assert off.status_code == 200, off.text

    # 1. The checks: no error; the only advice is the 3-hour change 78958 never reports.
    checked = await check(client, TYPED)
    assert checked["valid"] is True
    assert notes(checked) == [
        ("pressure_tendency", "missing_pressure_change", "warning")
    ]
    worked_out = {
        "visibility": "60",
        "dew_point": "0226",
        "relative_humidity": "84",
        "station_pressure": "0146",
        "msl_pressure": "0156",
    }
    assert {key: checked["normalized"][key] for key in worked_out} == worked_out
    assert (checked["decoded"]["qfe_pa"], checked["decoded"]["qnh_pa"]) == (
        101490,
        101570,
    )
    assert checked["expected_metar"] == METAR

    # 2. Saved as a draft: coded, but not public and without a BUFR message.
    first = await send_tests.save(client, TYPED)
    draft = await listed(client, first)
    assert (draft["state"], draft["coded"], draft["bufr"]) == ("draft", SYNOP, None)
    assert await public_page() is None

    # 3. Approved: BUFR made and read back, nothing queued, shown to the public.
    approved = await approve(client, first)
    assert (await listed(client, first))["coded"] == SYNOP
    read_back(approved["bufr"], BUFR)
    await assert_nothing_goes_out(client, db_async, first)
    await assert_public(PUBLIC)

    # 4. The correction. The METAR typed first no longer agrees with the new reading.
    forgotten = await check(
        client, {**CORRECTED, "metar_text": TYPED["metar_text"]}, correction=True
    )
    assert forgotten["valid"] is True
    assert {(field, severity) for field, _, severity in notes(forgotten)} == {
        ("metar_text", "warning"),
        ("pressure_tendency", "warning"),
    }
    checked = await check(client, CORRECTED, correction=True)
    assert notes(checked) == [
        ("pressure_tendency", "missing_pressure_change", "warning")
    ]
    assert checked["expected_metar"] == CORRECTED_METAR
    second = await correct(client, first)

    # 5. Not approved yet: the first report is struck out, but still the public one.
    assert (await listed(client, first))["state"] == "superseded"
    draft = await listed(client, second)
    assert (draft["state"], draft["coded"]) == ("draft", CORRECTED_SYNOP)
    assert draft["bufr"] is None
    await assert_public(PUBLIC)

    # 6. Approved: the correction takes the hour over; the first report stays as it was.
    approved = await approve(client, second)
    corrected = read_back(approved["bufr"], CORRECTED_BUFR)
    assert corrected["update_sequence"] == 0
    await assert_nothing_goes_out(client, db_async, second)
    await assert_public(CORRECTED_PUBLIC)
    kept = await listed(client, first)
    assert (kept["state"], kept["coded"]) == ("superseded", SYNOP)
    assert read_back(kept["bufr"], BUFR)["update_sequence"] == 0

    # 7. Switching sending on later sends nothing of this hour by itself.
    on = await client.put(SENDING, json={"enabled": True})
    assert on.json()["sends_enabled"] is True
    assert (await db_async.scalars(select(ERegisterSend))).all() == []


# What the hour should give and does not give yet, each with the expected result. They are
# strict: the repair of one makes its test pass, which fails the run until its mark goes.


@pytest.mark.usefixtures("incoming", "recipients")
@pytest.mark.xfail(
    strict=True,
    raises=AssertionError,
    reason="the public page works the humidity out again from the rounded dew point",
)
async def test_the_public_humidity_is_the_one_of_the_register(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    await approve(client, await send_tests.save(client, TYPED))
    seen = await public_page()
    assert seen is not None
    assert seen.relative_humidity == 84


@pytest.mark.xfail(
    strict=True,
    raises=AssertionError,
    reason="the proposed METAR leaves the present weather out",
)
async def test_the_proposed_metar_has_the_weather_of_the_reading(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    checked = await check(client, TYPED)
    assert checked["expected_metar"] == METAR.replace("9999 ", "9999 -SHRA ")


@pytest.mark.xfail(
    strict=True,
    raises=AssertionError,
    reason="a correction with the old temperature in its METAR gets only a warning",
)
async def test_a_correction_is_refused_while_its_metar_has_the_old_temperature(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    forgotten = await check(
        client, {**CORRECTED, "metar_text": TYPED["metar_text"]}, correction=True
    )
    assert "metar_text" in {
        field for field, _, severity in notes(forgotten) if severity == "error"
    }


@pytest.mark.usefixtures("incoming", "recipients")
@pytest.mark.xfail(
    strict=True,
    raises=AssertionError,
    reason="the BUFR kept with a correction has the sequence number of a first report",
)
async def test_the_bufr_kept_with_a_correction_has_its_correction_number(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    first = await send_tests.save(client, TYPED)
    await approve(client, first)
    approved = await approve(client, await correct(client, first))
    assert read_back(approved["bufr"], CORRECTED_BUFR)["update_sequence"] == 1


async def test_a_wind_speed_that_could_not_be_read_is_two_slashes(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    """The direction is still reported: overcast, 080 degrees, speed not available."""
    client, _ = send_client
    row = {**TYPED, "wind_speed": "///", "wind_gust": "", "metar_text": ""}
    saved = await listed(client, await send_tests.save(client, row))
    assert saved["coded"] == SYNOP.replace("80812", "808//").replace(" 91026", "")
