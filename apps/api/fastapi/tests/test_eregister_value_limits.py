"""One table of possible values for saving, importing and reading (#3041)."""

import re
import time

import httpx
import pytest
from sqlalchemy import text

from src.auth.models import User
from src.eregister import awc, metar, metar_decode, public, value_limits
from src.eregister.dependencies import get_session
from src.eregister.schemas import SynopWorkbook
from src.iwxxm import aviation_rules
from src.main import app
from tests import test_eregister_cl1_import as cl1_tests
from tests import test_eregister_daily_import as daily_tests
from tests import test_eregister_public as public_tests
from tests import test_eregister_send as send_tests
from tests import test_eregister_validation as rules_tests

send_client = send_tests.send_client

LIMIT_C = "the limit is -10 to 50 °C."
LIMIT_KT = "the limit is 250 kt."
LIKE_A_WIND = "Type it like 09015KT or 09015G25KT."
LIKE_A_TEMPERATURE = "Type it like 28/21, or 28/// without a dew point."
ANOTHER_GROUP = "If it is another group, check how it is typed or type it after RMK."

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
        *(
            (typed, f"METAR wind 300 kt is not possible: {LIMIT_KT}")
            for typed in ("090300 KT", "090300 G 25KT", "090 300 KT", "0803 00KT")
        ),
        *(
            (typed, "METAR wind direction 999° is not possible: the limit is 360°.")
            for typed in ("99915KT", "999 15KT", "99915G25KT")
        ),
        *(
            (
                f"WS020/{degrees}45KT",
                f"METAR wind shear {degrees}° is not possible: the limit is 360°.",
            )
            for degrees in (361, 999)
        ),
        *(
            (
                typed,
                f"METAR wind variation {degrees}° is not possible: the limit is 360°.",
            )
            for typed, degrees in (
                ("060V361", 361),
                ("361V060", 361),
                ("060V 369", 369),
                ("999V120", 999),
            )
        ),
        *(
            (
                typed,
                f"METAR wind direction ({typed}) {degrees}° is not possible: "
                f"the limit is 360°. {LIKE_A_WIND}",
            )
            for typed, degrees in (("99915KTS", 999), ("361//KT", 361))
        ),
        *(
            (typed, f"METAR {read} is not possible: {LIMIT_KT} {LIKE_A_WIND}")
            for typed, read in (
                ("090300KTS", "wind (090300KTS) 300 kt"),
                ("0903000KT", "wind (0903000KT) 3000 kt"),
                ("300KT", "wind (300KT) 300 kt"),
                ("090P300KT", "wind (090P300KT) 300 kt"),
                ("///300KT", "wind (///300KT) 300 kt"),
                ("09015GP300KT", "gust (09015GP300KT) 300 kt"),
                ("///15G300KT", "gust (///15G300KT) 300 kt"),
                ("090//G300KT", "gust (090//G300KT) 300 kt"),
                ("090200MPS", "wind (090200MPS) 200 m/s (389 kt)"),
            )
        ),
        *(
            (typed, f"METAR {read} is not possible: {LIMIT_C} {LIKE_A_TEMPERATURE}")
            for typed, read in (
                ("280/21", "temperature (280/21) 280.0 °C"),
                ("28/213", "dew point (28/213) 213.0 °C"),
                ("-15/21", "temperature (-15/21) -15.0 °C"),
                ("///60", "dew point (///60) 60.0 °C"),
                ("/// 60", "dew point (///60) 60.0 °C"),
                ("280 / 21", "temperature (280/21) 280.0 °C"),
                ("280/ 21", "temperature (280/21) 280.0 °C"),
                ("28/ 213", "dew point (28/213) 213.0 °C"),
            )
        ),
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
        "15G25KT",
        "140P99KT",
        "140P99GP99KT",
        "09012MPS",
        "/////KT",
        "//////KT",
        "///15KT",
        "090//KT",
        "36015KT",
        "060V360",
        "WS020/36045KT",
        "8/1",
        "1/2",
        "28/",
        "28///",
        "28 / 21",
        "28 ///",
        "10KM",
        "///21",
        "/// 21",
        "/////",
        "090// KT",
        "090 // KT",
        "28/21 Q 1013",
    ],
)
def test_a_possible_number_in_another_form_is_not_refused(group: str) -> None:
    assert errors(group) == []


@pytest.mark.parametrize(
    "report",
    [
        "METAR TGPY 191200Z 09015G25KT 060V120 9999 VCSH FEW018CB SCT030 28/21 Q1013=",
        "SPECI TGPY 191217Z AUTO VRB02KT 0800 R10/1200U +TSRA BKN008/// OVC///CB ///// Q////",
        "METAR TGPY 191200Z 00000KT 4000 1200NE R10L/P2000N R28R/0600V1000D HZ NSC 28/21 Q1013",
        "METAR TGPY 191200Z 09015KT CAVOK 28/21 Q1013 RERA WS R10 WS RWY10 W28/S4 R10/290150",
        "METAR TGPY 191200Z 09015KT 1/2SM P6SM M1/4SM 1 1/2SM WS020/09045KT 28/21 A2992",
        "METAR K2G4 191200Z AUTO 09015KT 10SM CLR 28/21 A3004",
        "METAR TGPY 191200Z 09015KT 9999 ///015 //////CB 28/21 Q1013 RMK T0280/021 090300KT.",
        *(
            f"METAR TGPY 191200Z 09015KT 9999 FEW018 28/21 Q1013 {word} T0280/0210 090300KT"
            for word in ("RMKS", "RMK:", "REMARKS", "REMARKS:", "TEMPO", "NOSIG=")
        ),
        "METAR TGPY 191200Z 09015KT 9999 R10 RWY10L R10LL/1200 R88////// 28/21 Q1013",
        "METAR CCA TGPY 191200Z 09015KT ////NDV FEW018 28/21 Q1013",
        "SPECI CCB TGPY 191217Z 09015KT 9999 FEW018 28/21 Q1013 WS TKOF RWY10",
        "METAR CC A TGPY 191200Z 09015KT 9999 FEW018 28/21 Q1013 WS LDG RWY10L",
    ],
)
def test_every_other_group_of_a_report_is_left_alone(report: str) -> None:
    assert errors(report) == []


@pytest.mark.parametrize(
    ("form", "group"),
    [
        (form, group)
        for form, groups in (
            (aviation_rules.WIND, "/////KT ///15KT 090//KT 09015G25MPS VRB02KT"),
            (aviation_rules.WIND_VARIATION, "060V120 350V360"),
            (aviation_rules.VISIBILITY, "//// ////NDV ////SW 9999NDV 1200NE 0800"),
            (aviation_rules.RVR, "R10/1200 R10L/P2000 R28R/M0050V1000D"),
            (aviation_rules.CLOUD, "FEW018TCU OVC///CB BKN008/// SCT///"),
            (aviation_rules.VERTICAL_VIS, "VV001 VV///"),
            (aviation_rules.WEATHER, "-RASNGSPL VCTS +FC TSRAGR BLSN UP"),
            (aviation_rules.RECENT, "RETS RETSGR REFZDZ REBLSN"),
            (aviation_rules.WINDSHEAR, "WS ALL RWY10 RWY28L"),
            (aviation_rules.TEMPERATURE, "28/ 28/21 M05/M10"),
            (aviation_rules.QNH, "Q1013 A2992"),
            (re.compile("|".join(aviation_rules.SKY_STATES)), "NSC NCD SKC CLR //////"),
        )
        for group in groups.split()
    ],
)
def test_every_form_the_aviation_reports_take_can_be_typed(
    form: re.Pattern[str], group: str
) -> None:
    assert form.match(group)
    assert errors(group) == []


def test_a_very_long_text_is_read_quickly() -> None:
    """Each step once copied all the steps before it."""
    started = time.process_time()
    groups = metar.main_groups("METAR TGPY 191200Z " + "09015 KT " * 10_000)
    unread = metar.impossible(SynopWorkbook.model_construct(metar_text="HI " * 20_000))
    assert time.process_time() - started < 5
    assert groups[2:] == ["191200Z", *["09015KT"] * 10_000]
    assert len(unread) == 1


@pytest.mark.parametrize(
    "group",
    [
        "0905KT",
        "9015KT",
        "2510G20KT",
        "0915G300KT",
        "G300KT",
        "090/15KT",
        "0901OKT",
        "VRB05",
        "09015G300",
        "09015KT9999",
        "090300KT.",
        "09030000KT",
        "090300KMH",
        "090300KNT",
        "090300KNOTS",
        "090300K",
        "300KNOTS",
        "R09300KT",
        "R09/300KT",
        "R090300KMH",
        "15K",
        "KT",
        "020/09045KT",
        "9" * 390 + "KT",
    ],
)
def test_a_wind_that_cannot_be_read_is_refused(group: str) -> None:
    shown = group if len(group) <= 20 else f"{group[:20]}…"
    assert errors(group) == [
        (
            "invalid_format",
            f"METAR group {shown} cannot be read as a wind. {LIKE_A_WIND} "
            f"{ANOTHER_GROUP}",
        )
    ]


@pytest.mark.parametrize(
    "group",
    [
        "28/21Q1013",
        "28210/",
        "2" * 380 + "/",
        "280-21",
        "28-21",
        "RVR10/1200",
        "R1/1200",
        "SCT018/020",
        "60//",
        "28//",
        "28/21.",
        "28/21/",
        "28C/21C",
        "28.5/21.3",
        "28/2I",
        "FEW01828/21",
        "/21",
        "\N{MINUS SIGN}15/21",
        "28/21" + "0" * 380,
        "28",
    ],
)
def test_a_temperature_that_cannot_be_read_is_refused(group: str) -> None:
    shown = group if len(group) <= 20 else f"{group[:20]}…"
    assert errors(group) == [
        (
            "invalid_format",
            f"METAR group {shown} cannot be read as a temperature and dew point. "
            f"{LIKE_A_TEMPERATURE} {ANOTHER_GROUP}",
        )
    ]


@pytest.mark.parametrize(
    ("typed", "named"),
    [
        ("BKN1100", ["BKN1100"]),
        ("9" * 390, ["9" * 20 + "…"]),
        ("9999 FEW018 HELLO", ["HELLO"]),
        ("0510 KT", ["KT"]),
        ("28 21", ["28", "21"]),
        ("28 // Q1013", ["28"]),
        ("28/ 51.0", ["51.0"]),
        ("28/ 2I", ["2I"]),
        ("090300 KMH", ["090300", "KMH"]),
        ("28/21 /60", ["/60"]),
        ("0800 5KT", ["5KT"]),
        ("METAR CCA COR TGPY", ["TGPY"]),
        ("9999 TGPY", ["TGPY"]),
    ],
)
def test_every_group_that_a_report_cannot_have_is_named(
    typed: str, named: list[str]
) -> None:
    found = errors(typed)
    assert {code for code, _ in found} == {"invalid_format"}
    assert [message.split()[2] for _, message in found] == named


@pytest.mark.parametrize(
    "changes",
    [
        {},
        {"air_temp": ""},
        {"dew_point": ""},
        {"visibility": ""},
        {"total_cloud": "0"},
        {"total_cloud": "9"},
        {"wind_speed": "00", "wind_dir": "00"},
        {"wind_dir": "99", "wind_speed": "02"},
        {"wind_gust": "30"},
        {"s3_layer1_amount": "3", "s3_layer1_form": "9", "s3_layer1_height": "13"},
        {"s3_layer1_amount": "3", "s3_layer1_form": "9", "s3_layer1_height": "55"},
        {"air_temp": "1003", "dew_point": "1010"},
    ],
)
@pytest.mark.parametrize("correction", [False, True])
def test_the_report_the_register_writes_can_always_be_saved(
    changes: dict[str, str], correction: bool
) -> None:
    workbook = rules_tests.SynopWorkbook.model_validate(
        {**rules_tests.PAPER_ROW, **changes}
    )
    decoded = rules_tests.rules.validate_synop(workbook)[1]
    written = metar.text(workbook, decoded, correction=correction)
    assert written is not None
    assert metar.impossible(workbook.model_copy(update={"metar_text": written})) == []


BLANKS = [
    # As typed, the same group without the blank, and what is read from it.
    ("090300 KT", "090300KT", {"wind": ("090", 300, None)}),
    ("090300 G 25KT", "090300G25KT", {"wind": ("090", 300, 25)}),
    ("090// KT", "090//KT", {}),
    ("090 15KT", "09015KT", {"wind": ("090", 15, None)}),
    ("0901 5KT", "09015KT", {"wind": ("090", 15, None)}),
    ("0803 00KT", "080300KT", {"wind": ("080", 300, None)}),
    ("09015 G25KT", "09015G25KT", {"wind": ("090", 15, 25)}),
    ("09015G 300KT", "09015G300KT", {"wind": ("090", 15, 300)}),
    ("VRB 300KT", "VRB300KT", {"wind": ("VRB", 300, None)}),
    ("VRB 05 G 15 KT", "VRB05G15KT", {"wind": ("VRB", 5, 15)}),
    ("/// 60", "///60", {"dew_point": 60}),
    ("2 8/21", "28/21", {"temperature": 28, "dew_point": 21}),
    ("28/2 1", "28/21", {"temperature": 28, "dew_point": 21}),
    ("FEW 018 CB", "FEW018CB", {}),
    ("CAV OK", "CAVOK", {"visibility": "CAVOK"}),
    ("0800 NDV", "0800NDV", {"visibility": 800}),
    ("28 /21", "28/21", {"temperature": 28, "dew_point": 21}),
    ("28 / 21", "28/21", {"temperature": 28, "dew_point": 21}),
    ("28/ 21", "28/21", {"temperature": 28, "dew_point": 21}),
    ("M05 /M10", "M05/M10", {"temperature": -5, "dew_point": -10}),
    ("280 /21", "280/21", {}),
]


@pytest.mark.parametrize(("typed", "joined", "values"), BLANKS)
@pytest.mark.parametrize("nil", [False, True])
def test_a_blank_inside_a_group_changes_nothing(
    typed: str, joined: str, values: dict[str, object], nil: bool
) -> None:
    """The check, the comparison and the public decoder read the same groups."""
    row = {"day": "30", "time_utc": "12"} if nil else rules_tests.PAPER_ROW
    first, second = (
        rules_tests.rules.validate_synop(
            rules_tests.SynopWorkbook.model_validate(
                {**row, "metar_text": f"METAR TGPY 301200Z {group} Q1013="}
            )
        )[0]
        for group in (typed, joined)
    )
    assert [(i.code, i.message) for i in first] == [(i.code, i.message) for i in second]
    assert metar_decode.decode(typed) == metar_decode.decode(joined)
    for group in (typed, joined):
        read = awc.elements(group)
        assert {name: read[name] for name in read if read[name] is not None} == values


@pytest.mark.parametrize(
    "groups",
    [
        "9999 /////",
        "9999 // FEW018",
        "28 //",
        "28/ Q1013",
        "28/ 1013",
        "28/ 28/21",
        "28/ 1/2SM",
        "28/ 10SM",
        "28/ 5KM",
        "28/ 15KT",
        "28/ 060V120",
        "28 21",
        "99 99",
        "9999 15KT",
        "0800 30KT",
        # A visibility, not the first digits of a wind.
        "0800 5KT",
        "1200 5KT",
        "9999 5KT",
        "0800 5G25KT",
        "0800 5 KT",
        "15 25KT",
        "191200 KJFK",
        "K10G 222015Z",
        "FEW018 28/21",
    ],
)
def test_two_groups_are_never_joined(groups: str) -> None:
    assert metar.main_groups(f"{groups} RMK 28/ 21") == groups.split()


def errors(typed: str) -> list[tuple[str, str]]:
    """The errors of a good report with this typed METAR."""
    workbook = rules_tests.SynopWorkbook.model_validate(
        {**rules_tests.PAPER_ROW, "metar_text": typed}
    )
    issues, _ = rules_tests.rules.validate_synop(workbook)
    found = [i for i in issues if i.severity == "error"]
    assert {i.field for i in found} <= {"metar_text"}
    return [(i.code, i.message) for i in found]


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
    # The made-up hour is of March, so the row was also entered late.
    assert [(i["field"], i["code"]) for i in row["issues"]] == [
        ("body", "wrong_type"),
        ("day", "long_past"),
    ]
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
