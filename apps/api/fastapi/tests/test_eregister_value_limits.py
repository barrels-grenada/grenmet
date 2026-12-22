"""One table of possible values for saving, importing and reading (#3041)."""

import httpx
import pytest
from sqlalchemy import text

from src.auth.models import User
from src.eregister import public, value_limits
from src.eregister.dependencies import get_session
from src.main import app
from tests import test_eregister_cl1_import as cl1_tests
from tests import test_eregister_daily_import as daily_tests
from tests import test_eregister_public as public_tests
from tests import test_eregister_send as send_tests
from tests import test_eregister_validation as rules_tests

send_client = send_tests.send_client

LIMIT_C = "the limit is -10 to 50 °C."
LIMIT_KT = "the limit is 250 kt."

# The change to a good report, the field, and the sentence that is shown next to it.
IMPOSSIBLE = [
    (
        {"visibility_km": "300.1"},
        "visibility_km",
        "Visibility 300.1 km is not possible: the limit is 300 km.",
    ),
    (
        {"air_temp": "0501"},
        "air_temp",
        f"Air temperature 50.1 °C is not possible: {LIMIT_C}",
    ),
    (
        {"dew_point": "1101"},
        "dew_point",
        f"Dew point -10.1 °C is not possible: {LIMIT_C}",
    ),
    ({"wet_bulb": "1101"}, "wet_bulb", f"Wet bulb -10.1 °C is not possible: {LIMIT_C}"),
    (
        {"s3_max_temp": "0600"},
        "s3_max_temp",
        f"Maximum temperature 60.0 °C is not possible: {LIMIT_C}",
    ),
    (
        {"s3_min_temp": "1900"},
        "s3_min_temp",
        f"Minimum temperature -90.0 °C is not possible: {LIMIT_C}",
    ),
    (
        {"wind_speed": "251"},
        "wind_speed",
        f"Wind speed 251 kt is not possible: {LIMIT_KT}",
    ),
    (
        {"wind_gust": "999"},
        "wind_gust",
        f"Wind gust 999 kt is not possible: {LIMIT_KT}",
    ),
    (
        {"wind_speed": "129", "wind_indicator": "1"},
        "wind_speed",
        f"Wind speed 129 m/s (251 kt) is not possible: {LIMIT_KT}",
    ),
    (
        {"dew_point": "9001"},
        "dew_point",
        "Relative humidity 1 per cent is too low for this air temperature. Dew point -",
    ),
    (
        {"s3_special_phenomena": "91099 00251"},
        "s3_special_phenomena",
        f"91099 00251: 251 kt is not possible: {LIMIT_KT}",
    ),
    (
        {"metar_text": "070251KT 9999 FEW013 28/21 Q1013"},
        "metar_text",
        f"METAR wind 251 kt is not possible: {LIMIT_KT}",
    ),
    (
        {"metar_text": "07015G999KT 9999 FEW013 28/21 Q1013"},
        "metar_text",
        f"METAR gust 999 kt is not possible: {LIMIT_KT}",
    ),
    (
        {"metar_text": "07015KT 9999 FEW013 51/21 Q1013"},
        "metar_text",
        f"METAR temperature 51.0 °C is not possible: {LIMIT_C}",
    ),
    (
        {"metar_text": "07015KT 9999 FEW013 28/M11 Q1013"},
        "metar_text",
        f"METAR dew point -11.0 °C is not possible: {LIMIT_C}",
    ),
    (
        {"metar_text": "VRB251KT 9999 FEW013 M10/M10 Q1013"},
        "metar_text",
        f"METAR wind 251 kt is not possible: {LIMIT_KT}",
    ),
    (
        {"metar_text": "07015KT 9999 FEW013 M11/M10 Q1013"},
        "metar_text",
        f"METAR temperature -11.0 °C is not possible: {LIMIT_C}",
    ),
    (
        {"air_temp": "0300", "wet_bulb": "0120", "station_pressure": "0100"},
        "dew_point",
        f"Dew point (from the dry and wet bulb) -15.5 °C is not possible: {LIMIT_C}",
    ),
]

# The most each group can hold inside the limits.
POSSIBLE = [
    {"visibility_km": "300"},
    {"air_temp": "0500"},
    {"dew_point": "1100"},
    {"s3_max_temp": "0500", "s3_min_temp": "1100"},
    {"wind_speed": "250", "wind_gust": "250"},
    {"wind_speed": "128", "wind_indicator": "1"},
    {"s3_special_phenomena": "91099 00250"},
    {"pressure_tendency": "2", "pressure_change": "999"},
    {"metar_text": "070250G250KT 9999 FEW013 50/M10 Q1013"},
    {"metar_text": "VRB02KT 9999 FEW013 M10/M10 Q1013"},
    {"metar_text": "07015KT 9999 FEW013 28/// Q1013"},
]


def messages(**changes: str) -> dict[str, str]:
    workbook = rules_tests.SynopWorkbook.model_validate(
        {**rules_tests.PAPER_ROW, **changes}
    )
    issues, _ = rules_tests.rules.validate_synop(workbook)
    return {i.field: i.message for i in issues if i.code == "out_of_range"}


@pytest.mark.parametrize(("changes", "field", "sentence"), IMPOSSIBLE)
def test_an_impossible_value_is_an_error_that_names_the_value_and_the_limit(
    changes: dict[str, str], field: str, sentence: str
) -> None:
    found = messages(**changes)
    assert list(found) == [field]
    assert found[field].startswith(sentence)
    assert "the limit is " in found[field]


def test_the_metar_of_a_report_without_values_is_checked_too() -> None:
    typed = "TGPY 191200Z 070251G999KT 9999 FEW013 51/M11 Q1013"
    only_metar = rules_tests.SynopWorkbook(day="19", time_utc="12", metar_text=typed)
    issues, decoded = rules_tests.rules.validate_synop(only_metar)
    assert decoded.is_nil_report
    assert [i.code for i in issues if i.field == "metar_text"] == ["out_of_range"] * 4


@pytest.mark.parametrize(
    ("group", "sentence"),
    [
        ("090300KTS", f"METAR wind (090300KTS) 300 kt is not possible: {LIMIT_KT}"),
        ("090300 KT", f"METAR wind 300 kt is not possible: {LIMIT_KT}"),
        ("0903000KT", f"METAR wind (0903000KT) 3000 kt is not possible: {LIMIT_KT}"),
        ("300KT", f"METAR wind (300KT) 300 kt is not possible: {LIMIT_KT}"),
        ("090P300KT", f"METAR wind (090P300KT) 300 kt is not possible: {LIMIT_KT}"),
        (
            "09015GP300KT",
            f"METAR gust (09015GP300KT) 300 kt is not possible: {LIMIT_KT}",
        ),
        (
            "090200MPS",
            f"METAR wind (090200MPS) 200 m/s (389 kt) is not possible: {LIMIT_KT}",
        ),
        ("280/21", f"METAR temperature (280/21) 280.0 °C is not possible: {LIMIT_C}"),
        ("28/213", f"METAR dew point (28/213) 213.0 °C is not possible: {LIMIT_C}"),
        ("-15/21", f"METAR temperature (-15/21) -15.0 °C is not possible: {LIMIT_C}"),
    ],
)
@pytest.mark.parametrize("day_only", [False, True])
def test_an_impossible_number_is_refused_in_any_form_of_the_group(
    group: str, sentence: str, day_only: bool
) -> None:
    """Also in a report without values, where nothing else would name it."""
    row = {"day": "19", "time_utc": "12"} if day_only else rules_tests.PAPER_ROW
    workbook = rules_tests.SynopWorkbook.model_validate({**row, "metar_text": group})
    issues, _ = rules_tests.rules.validate_synop(workbook)
    assert [i.message for i in issues if i.code == "out_of_range"] == [sentence]


@pytest.mark.parametrize(
    "group",
    [
        "09015KTS",
        "09015 KT",
        "15KT",
        "0905KT",
        "9015KT",
        "2510G20KT",
        "0510 KT",
        "140P99KT",
        "09012MPS",
        "8/1",
        "1/2",
        "9" * 390,
    ],
)
def test_a_possible_number_in_another_form_is_not_refused(group: str) -> None:
    workbook = rules_tests.SynopWorkbook.model_validate(
        {**rules_tests.PAPER_ROW, "metar_text": group}
    )
    issues, _ = rules_tests.rules.validate_synop(workbook)
    assert [i.code for i in issues if i.severity == "error"] == []


def test_a_repeated_metar_group_is_named_once() -> None:
    typed = "070251KT 070251KT 9999 FEW013 28/21 Q1013"
    workbook = rules_tests.SynopWorkbook.model_validate(
        {**rules_tests.PAPER_ROW, "metar_text": typed}
    )
    issues, _ = rules_tests.rules.validate_synop(workbook)
    assert [i.code for i in issues].count("out_of_range") == 1


@pytest.mark.parametrize("changes", POSSIBLE)
def test_a_value_on_the_limit_is_accepted(changes: dict[str, str]) -> None:
    assert messages(**changes) == {}


@pytest.mark.parametrize("changes", [c for c, _, _ in IMPOSSIBLE])
async def test_every_way_of_saving_refuses_it(
    send_client: tuple[httpx.AsyncClient, User], changes: dict[str, str]
) -> None:
    client, _ = send_client
    good = await send_tests.save(client)
    base = {**send_tests.FULL_ROW, "source": "eregister-workbook"}
    bad = {**base, **changes}
    new = {
        "station_id": "78958",
        "kind": "SYNOP",
        "observed_at": send_tests.OBSERVED.isoformat(),
        "body": bad,
    }
    root = "/api/v1/eregister/observations"
    created = await client.post(root, json=new)
    corrected = await client.post(
        f"{root}/{good}/correct", json={"body": bad, "reason": "typo"}
    )
    for refused in (created, corrected):
        assert refused.status_code == 422, refused.text
        issues = refused.json()["detail"]["issues"]
        assert "out_of_range" in {issue["code"] for issue in issues}


@pytest.mark.parametrize("degrees", [-60.0, -10.1, -10.0, 0.0, 50.0, 50.1, 59.9])
def test_saving_and_reading_agree_on_temperature(degrees: float) -> None:
    group = f"{1 if degrees < 0 else 0}{round(abs(degrees) * 10):03d}"
    saved = messages(s3_max_temp=group, s3_min_temp="")
    shown = public.temperature(group)
    assert (saved == {}) is (shown is not None)


@pytest.mark.parametrize("indicator", ["0", "1", "3", "4"])
@pytest.mark.parametrize("speed", ["100", "128", "129", "250", "251", "999"])
def test_saving_and_reading_agree_on_wind(speed: str, indicator: str) -> None:
    saved = messages(wind_speed=speed, wind_indicator=indicator)
    shown = public.decode(
        public_tests.row(wind_dir="07", wind_speed=speed, wind_indicator=indicator)
    )
    assert (saved == {}) is (shown.wind_speed_kt is not None)


def test_the_most_rain_a_group_can_hold_is_inside_the_limit() -> None:
    assert messages(precip_amount="989", precip_period="4", precip_indicator="1") == {}
    assert messages(s3_rainfall_24h="9998") == {}
    assert public.rain("989")[0] == 989
    assert public.rain_24h_mm("9998") == 999.8
    assert public.rain_24h_mm(f"{value_limits.RAIN_MAX_MM}.1") is None


def test_a_dew_point_worked_out_from_the_humidity_has_the_same_limit() -> None:
    shown = public.decode(public_tests.row(air_temp="0254", dew_point="9001"))
    assert (shown.dew_point_c, shown.relative_humidity) == (None, 1)


def test_a_cloud_base_needs_a_total_cloud_that_can_be_read() -> None:
    """A clear sky has no base, and a stored 0 that is not text may mean one."""
    shown = public.decode(public_tests.row(total_cloud=0, cloud_base="9"))
    assert (shown.cloud_base_min_m, shown.cloud_base_max_m) == (None, None)


@pytest.mark.parametrize("body", ['["15"]', '"15"', "15", "true"])
async def test_a_stored_body_that_is_not_an_object_stops_neither_list_nor_save(
    send_client: tuple[httpx.AsyncClient, User], body: str
) -> None:
    client, _ = send_client
    odd = await send_tests.save(client)
    register = await anext(app.dependency_overrides[get_session]())
    await register.execute(
        text(
            "UPDATE register_observations SET body = CAST(:body AS jsonb),"
            " observed_at = observed_at - interval '1 hour' WHERE id = :id"
        ),
        {"body": body, "id": odd},
    )
    await register.commit()
    # The hour after it still saves, and the list names the odd row.
    await send_tests.save(client)
    listed = await client.get("/api/v1/eregister/observations", params={"limit": 10})
    assert listed.status_code == 200, listed.text
    (row,) = [r for r in listed.json()["observations"] if r["id"] == odd]
    assert row["body"] == {}
    assert [(i["field"], i["code"]) for i in row["issues"]] == [("body", "wrong_type")]
    # A decision on it is saved, and its reply says so.
    rejected = await client.post(
        f"/api/v1/eregister/observations/{odd}/reject",
        json={"reason": "Not an observation"},
    )
    assert rejected.status_code == 200, rejected.text
    assert (rejected.json()["state"], rejected.json()["body"]) == ("rejected", {})


def test_the_hourly_import_lists_the_hour_and_saves_nothing_for_it() -> None:
    (report,) = cl1_tests.check([cl1_tests.cells(c13=501)])
    assert report.status == "blocked"
    (issue,) = [i for i in report.errors if i.field == "air_temp"]
    assert issue.message == f"Air temperature 50.1 °C is not possible: {LIMIT_C}"


def test_the_daily_import_lists_the_row_and_saves_nothing_for_it() -> None:
    hot = daily_tests.row(highest_temp_c="50.1")
    cold = daily_tests.row(lowest_temp_c="-10.1")
    gust = daily_tests.row(
        "", strongest_gust_kt="251", gust_time_local="2026-10-05 14:00"
    )
    for report, field in (
        (hot, "s3_max_temp"),
        (cold, "s3_min_temp"),
        (gust, "wind_gust"),
    ):
        assert report.status == "blocked"
        assert daily_tests.codes(report) == {field: "out_of_range"}
        assert (report.fields, report.gusts) == ({}, {})
    assert gust.issues[0].message == f"The gust 251 kt is not possible: {LIMIT_KT}"
