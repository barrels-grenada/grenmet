"""ICAO accuracy, moderate rain and persistence in TAF verification (#4102).

Pure: no database and no network. The precipitation case is the worked example of the
Hong Kong Observatory's Technical Note 105, Appendix D.
"""

from collections.abc import Iterable
from datetime import UTC, date, datetime, timedelta

import pytest

from src.forecast_verification import taf_service
from src.forecast_verification.schemas_taf import TafSkill, TafVerification
from src.forecast_verification.taf import score
from src.forecast_verification.taf.accuracy import AccuracyElement, visibility_range
from src.forecast_verification.taf.conditions import Exact, read_report
from src.verification_sources import IssuedTaf, ReportText

pytestmark = pytest.mark.no_db_reset

START = datetime(2026, 6, 18, tzinfo=UTC)
FAIR = "09010KT 9999 FEW018"
SMOG = "09010KT 2000 HZ FEW018"


def _verify(
    taf: str,
    changes: Iterable[tuple[float, str]] = (),
    *,
    hours: int = 24,
    use_groups: bool = True,
    before: str = FAIR,
) -> TafVerification:
    """Score one TAF valid from ``START`` against half-hourly reports. ``changes`` are
    ``(hour, report)`` from which each report holds; ``before`` holds until the first."""
    end = START + timedelta(hours=hours)
    period = f"1800/{end - timedelta(hours=1):%d}{(end.hour or 24):02d}"
    issued = IssuedTaf(START - timedelta(hours=2), f"TAF TGPY 172200Z {period} {taf}")
    steps = sorted({-3.0: before, **dict(changes)}.items())
    times = sorted({*(h / 2 for h in range(-6, hours * 2)), *(at for at, _ in steps)})
    reports = []
    for at in times:
        body = next(text for since, text in reversed(steps) if since <= at)
        moment = START + timedelta(hours=at)
        reports.append(
            ReportText(
                moment,
                f"METAR TGPY {moment:%d%H%M}Z {body} 28/24 Q1013",
                issued_at=moment,
            )
        )
    result = taf_service.score_texts(
        [issued], reports, until=end, use_groups=use_groups
    )
    return taf_service.summarise(
        result,
        aerodrome="TGPY",
        start=date(2026, 6, 18),
        end=date(2026, 6, 18),
        start_hour=None,
        use_groups=use_groups,
    )


def _within(found: TafVerification, element: AccuracyElement) -> tuple[float, float]:
    row = next(r for r in found.icao_accuracy if r.element is element)
    assert row.within_rate is not None
    return row.hours, row.within_rate


def test_the_worked_example_of_the_hong_kong_observatory() -> None:
    """1500 of 1800 minutes: a TEMPO that never came, a BECMG under way, an early end."""
    found = _verify(
        "09010KT 8000 FEW010 SCT020 BKN040 TEMPO 1803/1806 4000 RA "
        "BECMG 1809/1811 4000 RA FM181800 36010KT 9999 FEW010",
        [
            (8.75, "09010KT 4000 RA SCT010"),
            (10.5, FAIR),
            (12, "09010KT 4000 RA SCT010"),
            (20.25, FAIR),
        ],
        hours=30,
    )
    hours, rate = _within(found, AccuracyElement.PRECIPITATION)
    assert hours == 30
    assert rate == round(1500 / 1800, 3)


@pytest.mark.parametrize(
    ("called", "lowest", "highest"),
    [
        (300, 100, 500),
        (800, 600, 1000),
        (2200, 1500, 2900),  # the note's own example
        (3000, 2100, 3900),
        (5000, 3500, 7000),
        (10_000, 7000, 13_000),
    ],
)
def test_the_range_of_a_forecast_visibility(
    called: int, lowest: int, highest: int
) -> None:
    assert visibility_range(called) == (lowest, highest)


@pytest.mark.parametrize(
    ("element", "taf", "seen", "right"),
    [
        (AccuracyElement.WIND_DIRECTION, FAIR, "11010KT 9999 FEW018", True),
        (AccuracyElement.WIND_DIRECTION, FAIR, "12010KT 9999 FEW018", False),
        (
            AccuracyElement.WIND_DIRECTION,
            "35010KT 9999 FEW018",
            "01010KT 9999 FEW018",
            True,
        ),
        (AccuracyElement.WIND_SPEED, FAIR, "09015KT 9999 FEW018", True),
        (AccuracyElement.WIND_SPEED, FAIR, "09016KT 9999 FEW018", False),
        (AccuracyElement.VISIBILITY, FAIR, "09010KT 7000 FEW018", True),
        (AccuracyElement.VISIBILITY, FAIR, "09010KT 6000 FEW018", False),
        (AccuracyElement.VISIBILITY, "09010KT CAVOK", FAIR, True),
        # Light rain is not asked for; a thunderstorm always counts.
        (AccuracyElement.PRECIPITATION, FAIR, "09010KT 9999 -SHRA FEW018", True),
        (AccuracyElement.PRECIPITATION, FAIR, "09010KT 9999 SHRA FEW018", False),
        (AccuracyElement.PRECIPITATION, FAIR, "09010KT 9999 -TSRA FEW018CB", False),
        (AccuracyElement.PRECIPITATION, FAIR, "09010KT 9999 VCTS FEW018CB", True),
        # Below 1500 ft one category apart, above it BKN or OVC on both sides or none.
        (AccuracyElement.CLOUD_AMOUNT, FAIR, "09010KT 9999 FEW014 SCT020", True),
        (AccuracyElement.CLOUD_AMOUNT, FAIR, "09010KT 9999 SCT014", False),
        (AccuracyElement.CLOUD_AMOUNT, FAIR, "09010KT 9999 BKN018", False),
        (AccuracyElement.CLOUD_AMOUNT, FAIR, "09010KT 9999 FEW018 BKN050", True),
        (AccuracyElement.CLOUD_AMOUNT, FAIR, "09010KT 0400 FG VV001", False),
        (
            AccuracyElement.CLOUD_HEIGHT,
            "09010KT 9999 BKN008",
            "09010KT 9999 BKN009",
            True,
        ),
        (
            AccuracyElement.CLOUD_HEIGHT,
            "09010KT 9999 BKN008",
            "09010KT 9999 BKN010",
            False,
        ),
        (
            AccuracyElement.CLOUD_HEIGHT,
            "09010KT 9999 BKN020",
            "09010KT 9999 FEW010 BKN026",
            True,
        ),
        (
            AccuracyElement.CLOUD_HEIGHT,
            "09010KT 9999 BKN020",
            "09010KT 9999 BKN013",
            False,
        ),
    ],
)
def test_one_value_in_or_out_of_range(
    element: AccuracyElement, taf: str, seen: str, right: bool
) -> None:
    assert _within(_verify(taf, before=seen), element) == (24, float(right))


@pytest.mark.parametrize(
    ("element", "taf", "seen"),
    [
        # Light or variable wind has no direction to verify.
        (AccuracyElement.WIND_DIRECTION, FAIR, "20005KT 9999 FEW018"),
        (AccuracyElement.WIND_DIRECTION, FAIR, "VRB08KT 9999 FEW018"),
        (AccuracyElement.WIND_DIRECTION, "VRB03KT 9999 FEW018", FAIR),
        # A height needs BKN or OVC on both sides, and one of them below 5000 ft.
        (AccuracyElement.CLOUD_HEIGHT, "09010KT 9999 BKN020", FAIR),
        (AccuracyElement.CLOUD_HEIGHT, FAIR, "09010KT 9999 BKN020"),
        (AccuracyElement.CLOUD_HEIGHT, "09010KT 9999 BKN060", "09010KT 9999 OVC090"),
        # What the report does not say is not verified.
        (AccuracyElement.VISIBILITY, FAIR, "09010KT //// FEW018"),
        (AccuracyElement.CLOUD_AMOUNT, FAIR, "09010KT 9999 BKN///"),
    ],
)
def test_what_is_not_verified(element: AccuracyElement, taf: str, seen: str) -> None:
    found = _verify(taf, before=seen)
    row = next(r for r in found.icao_accuracy if r.element is element)
    assert (row.hours, row.within_rate) == (0, None)


def test_a_temporary_group_earns_at_most_half_its_period() -> None:
    taf = f"{FAIR} TEMPO 1806/1812 4000 SHRA"
    wet = "09010KT 4000 SHRA FEW018"
    # Two hours of the six: all right. All six: only half, it was not temporary.
    for wet_hours, wrong in ((2, 0), (6, 3)):
        found = _verify(taf, [(6, wet), (6 + wet_hours, FAIR)])
        for element in (AccuracyElement.PRECIPITATION, AccuracyElement.VISIBILITY):
            assert _within(found, element) == (24, round((24 - wrong) / 24, 3))
    # Never: a third of the period is lost, unless the groups are left out.
    assert _within(_verify(taf), AccuracyElement.PRECIPITATION) == (
        24,
        round(22 / 24, 3),
    )
    assert _within(_verify(taf, use_groups=False), AccuracyElement.PRECIPITATION) == (
        24,
        1,
    )
    # The group says nothing about the wind, which stays right throughout.
    assert _within(_verify(taf), AccuracyElement.WIND_SPEED) == (24, 1)


@pytest.mark.parametrize(
    ("weather", "stated"),
    [
        ("VCSH", False),
        ("VCTS", False),
        ("SQ", False),
        ("FC", False),
        ("SQ FC", False),
        # Precipitation to ICAO, moderate or light, although the rain score leaves it out.
        ("DZ", True),
        ("-DZ", True),
        ("-RA", True),
        ("NSW", True),
        ("BR", True),
    ],
)
def test_what_a_temporary_group_says_about_precipitation(
    weather: str, stated: bool
) -> None:
    rain = "09010KT 9999 RA FEW018"
    found = _verify(f"{rain} TEMPO 1806/1812 {weather}", before=rain)
    hours, rate = _within(found, AccuracyElement.PRECIPITATION)
    # It rained throughout. Only drizzle of moderate intensity agrees with that; a group
    # that says light or none costs a third of its six hours.
    loses = stated and weather != "DZ"
    assert (hours, rate) == (24, round((22 if loses else 24) / 24, 3))


def test_the_limits_of_a_group_come_from_its_period_not_from_the_hours_verified() -> (
    None
):
    """A cloud height is verified only under a ceiling, here for part of the TEMPO."""
    low = "09010KT 9999 BKN010"
    # The ceiling came for two of the six hours, as a TEMPO should: all of it is right.
    came = _verify(f"{FAIR} TEMPO 1806/1812 BKN010", [(6, low), (8, FAIR)])
    assert _within(came, AccuracyElement.CLOUD_HEIGHT) == (2, 1)
    # For five hours it was no longer temporary: half of the six is the most it earns.
    stayed = _verify(f"{FAIR} TEMPO 1806/1812 BKN010", [(6, low), (11, FAIR)])
    assert _within(stayed, AccuracyElement.CLOUD_HEIGHT) == (5, 0.6)
    # It never came: a third of the six hours, out of the three that can be verified.
    high = "09010KT 9999 BKN030"
    never = _verify(f"{high} TEMPO 1806/1812 BKN010", [(6, high), (9, FAIR)])
    assert _within(never, AccuracyElement.CLOUD_HEIGHT) == (3, 0.333)


def test_hours_without_a_report_are_no_part_of_a_groups_period() -> None:
    wet, silent = "09010KT 4000 SHRA FEW018", "/////KT //// // //////"
    found = _verify(
        f"{FAIR} TEMPO 1806/1812 4000 SHRA", [(6, wet), (8, silent), (12, FAIR)]
    )
    # Two of the six hours were seen, and it rained in both: half of the two counts.
    assert _within(found, AccuracyElement.PRECIPITATION) == (20, 0.95)


def test_two_groups_at_once_never_count_an_hour_twice() -> None:
    found = _verify(
        f"{FAIR} TEMPO 1806/1812 4000 SHRA PROB30 1808/1810 3000 +TSRA",
        [(8, "09010KT 4000 SHRA FEW018"), (9, FAIR)],
    )
    assert _within(found, AccuracyElement.PRECIPITATION) == (24, 1)


@pytest.mark.parametrize(
    ("groups", "missed"),
    [
        ("TEMPO 1806/1808 4000 HZ BECMG 1806/1808 2000 HZ", 1),
        ("BECMG 1806/1808 2000 HZ TEMPO 1806/1808 4000 HZ", 2),
    ],
)
def test_of_two_groups_that_begin_together_the_one_written_first_counts(
    groups: str, missed: int
) -> None:
    """4000 m for the two hours, as the TEMPO said, and 2000 m after them. A TEMPO
    that is right earns half of its period; the BECMG was right in neither hour, and
    costs both of them because the forecast before it was wrong as well."""
    found = _verify(f"{FAIR} {groups}", [(6, "09010KT 4000 HZ FEW018"), (8, SMOG)])
    hours, rate = _within(found, AccuracyElement.VISIBILITY)
    assert (hours, rate) == (24, round((24 - missed) / 24, 3))


def test_the_exact_values_of_a_report() -> None:
    def exact(body: str) -> Exact:
        read = read_report(f"METAR TGPY 181200Z {body} 28/24 Q1013")
        assert read is not None
        return read.exact

    assert exact("09010KT 9999 SHRA FEW018CB BKN040") == Exact(
        10_000, precipitation=True, layers=((1, 1800), (3, 4000))
    )
    assert exact("09010KT CAVOK") == Exact(10_000, precipitation=False, layers=())
    assert exact("09010KT 0300 FG VV001") == Exact(
        300, precipitation=False, layers=((4, 100),)
    )
    assert exact("09010KT //// // //////") == Exact()


# --- moderate and heavy rain --------------------------------------------------------


def test_light_rain_is_rain_in_one_score_and_not_in_the_other() -> None:
    found = _verify(
        "09010KT 9999 SHRA FEW018",
        [(6, "09010KT 9999 -SHRA FEW018"), (12, "09010KT 6000 SHRA FEW018")],
        before="09010KT 9999 SHRA FEW018",
    )
    rain = next(w for w in found.overall.weather if w.phenomenon.value == "rain")
    assert (rain.hours_observed, rain.hours_hit, rain.false_alarm_hours) == (24, 24, 0)
    heavy = found.overall.moderate_rain
    assert (heavy.hours_observed, heavy.hours_hit, heavy.false_alarm_hours) == (
        18,
        18,
        6,
    )
    spans = {(p.from_hour, p.to_hour): p.score.moderate_rain for p in found.projections}
    assert spans[6, 12].false_alarm_hours == 6
    assert spans[12, 18].hours_hit == 6


def test_light_rain_that_was_forecast_is_no_forecast_of_moderate_rain() -> None:
    found = _verify("09010KT 9999 -SHRA FEW018", before="09010KT 9999 SHRA FEW018")
    heavy = found.overall.moderate_rain
    assert (heavy.hours_hit, heavy.hours_observed) == (0, 24)


# --- against persistence ------------------------------------------------------------


def _skill(found: TafVerification, element: str) -> TafSkill:
    return next(row for row in found.skill if row.element == element)


def test_a_taf_is_compared_with_the_report_known_at_its_issue() -> None:
    low = "09010KT 9999 BKN008"
    # Low cloud until 12Z. The TAF clears it at 06Z, the last report never does.
    found = _verify(
        "09010KT 9999 BKN008 FM180600 09010KT 9999 FEW018", [(12, FAIR)], before=low
    )
    row = _skill(found, "ceiling")
    assert (row.taf_rate, row.persistence_rate, row.skill) == (0.75, 0.5, 0.5)
    # Nothing left to gain where the last report was right all the time.
    assert _skill(found, "visibility").skill is None


def test_a_report_at_or_after_the_issue_is_not_known_yet() -> None:
    # The cloud lowers in the report of 22Z, the very minute of issue.
    found = _verify(FAIR, [(-2, "09010KT 9999 BKN008")])
    row = _skill(found, "ceiling")
    assert (row.taf_rate, row.persistence_rate) == (0, 0)


def _against_reports(
    issued_at: datetime,
    reports: Iterable[tuple[datetime, str]],
    corrected: tuple[datetime, str, datetime | None] | None = None,
) -> dict[str, TafSkill]:
    """The comparison for one TAF over ``START``'s day and the reports given, each
    sent at its own time. ``corrected`` is one more: its time, its text and when it
    was sent."""
    sent = [(at, body, at) for at, body in reports]
    given = sorted([*sent, *([corrected] if corrected else [])], key=lambda r: r[0])
    result = taf_service.score_texts(
        [IssuedTaf(issued_at, f"TAF TGPY {issued_at:%d%H%M}Z 1800/1824 {FAIR}")],
        [
            ReportText(at, f"METAR TGPY {at:%d%H%M}Z {body}", issued_at=since)
            for at, body, since in given
        ],
        until=START + timedelta(hours=24),
    )
    return {row.element: row for row in taf_service._skill(result.skill)}


def test_across_a_gap_a_later_report_is_never_the_last_one() -> None:
    """21Z fair, 22Z missing, 23Z low cloud. At 2230Z only the first was known."""
    low = "09010KT 9999 BKN008"
    found = _against_reports(
        START - timedelta(hours=1, minutes=30),
        [
            (START - timedelta(hours=3), FAIR),
            *((START + timedelta(hours=h), low) for h in range(-1, 24)),
        ],
    )
    row = found["ceiling"]
    assert (row.hours, row.taf_rate, row.persistence_rate) == (24, 0, 0)


@pytest.mark.parametrize(("minutes", "hours"), [(180, 24), (181, 0)])
def test_the_last_report_is_at_most_three_hours_old(minutes: int, hours: int) -> None:
    issued_at = START - timedelta(hours=1)
    found = _against_reports(
        issued_at,
        [
            (issued_at - timedelta(minutes=minutes), FAIR),
            *((START + timedelta(hours=h), FAIR) for h in range(24)),
        ],
    )
    assert found["ceiling"].hours == hours


@pytest.mark.parametrize(
    ("minutes", "rate"),
    [(10, 1), (60, 0), (75, 0), (None, 0)],
    ids=["before", "at the issue", "after", "not known when"],
)
def test_a_correction_counts_only_once_it_was_sent(
    minutes: int | None, rate: int
) -> None:
    """Low cloud at 21Z, corrected to fair; the TAF is issued at 22Z."""
    at = START - timedelta(hours=3)
    sent = None if minutes is None else at + timedelta(minutes=minutes)
    found = _against_reports(
        START - timedelta(hours=2),
        [
            (at, "09010KT 9999 BKN008"),
            *((START + timedelta(hours=h), FAIR) for h in range(24)),
        ],
        corrected=(at, FAIR, sent),
    )
    row = found["ceiling"]
    assert (row.hours, row.taf_rate, row.persistence_rate) == (24, 1, rate)


def test_a_known_correction_that_says_less_does_not_bring_the_old_one_back() -> None:
    at = START - timedelta(hours=3)
    found = _against_reports(
        START - timedelta(hours=2),
        [
            (at, "09010KT 9999 BKN008"),
            *((START + timedelta(hours=h), FAIR) for h in range(24)),
        ],
        corrected=(at, "09010KT 9999 //////", at + timedelta(minutes=5)),
    )
    assert found["ceiling"].hours == 0


def test_both_are_counted_over_the_hours_the_taf_can_be_verified() -> None:
    """An FM group that gives no visibility is accepted, with a note from the coding
    rules. From then on neither the TAF nor the last report counts for it."""
    found = _verify("09010KT 4000 HZ FEW018 FM180600 09012KT FEW018")
    for element in ("visibility", "flight_category"):
        row = _skill(found, element)
        assert (row.hours, row.taf_rate, row.persistence_rate) == (6, 0, 1)
        assert row.skill is None
    assert _skill(found, "ceiling").hours == 24
    assert _skill(found, "wind").hours == 24


def test_without_a_report_before_the_issue_there_is_no_comparison() -> None:
    issued = IssuedTaf(START - timedelta(hours=2), f"TAF TGPY 172200Z 1800/1824 {FAIR}")
    reports = [
        ReportText(
            at := START + timedelta(hours=h),
            f"METAR TGPY 18{h:02d}00Z {FAIR}",
            issued_at=at,
        )
        for h in range(24)
    ]
    result = taf_service.score_texts(
        [issued], reports, until=START + timedelta(hours=24)
    )
    assert result.skill["ceiling"].slots == 0
    assert result.overall().ceiling.total() == 24 * 12


# --- measures of too few TAFs -------------------------------------------------------


def _month(
    tafs: Iterable[str],
    reports: dict[int, str] | None = None,
    *,
    hours: dict[tuple[int, int], str] | None = None,
    use_groups: bool = True,
    unknown: Iterable[int] = (),
) -> score.Result:
    """TAFs of one day each (``{day}`` in the text), from ``START`` on, against hourly
    reports: fair, or the text ``reports`` gives for a day or ``hours`` for an hour.
    ``unknown`` are the days whose TAF has no complete report before its issue."""
    before = {
        (day - 1, hour): "09010KT //// FEW018"
        for day in unknown
        for hour in (19, 20, 21)
    }
    hours = before | (hours or {})
    issued, sent = [], []
    for hour in (19, 20, 21):
        at = START - timedelta(hours=24 - hour)
        seen = hours.get((-1, hour), FAIR)
        sent.append(ReportText(at, f"METAR TGPY {at:%d%H%M}Z {seen}", issued_at=at))
    for day, body in enumerate(tafs):
        begin = START + timedelta(days=day)
        end = begin + timedelta(days=1)
        issued.append(
            IssuedTaf(
                begin - timedelta(hours=2),
                f"TAF TGPY {begin - timedelta(hours=2):%d%H%M}Z "
                f"{begin:%d%H}/{end:%d%H} {body.format(day=f'{begin:%d}')}",
            )
        )
        for hour in range(24):
            at = begin + timedelta(hours=hour)
            seen = hours.get((day, hour)) or (reports or {}).get(day, FAIR)
            sent.append(ReportText(at, f"METAR TGPY {at:%d%H%M}Z {seen}", issued_at=at))
    return taf_service.score_texts(
        issued, sent, until=START + timedelta(days=30), use_groups=use_groups
    )


def test_a_measure_of_too_few_tafs_is_withheld() -> None:
    """Ten TAFs, but the visibility was observed for one of them only, and one of them
    has a TEMPO group: neither may be shown."""
    found = _month(
        [f"{FAIR} TEMPO 1806/1808 4000 SHRA", *[FAIR] * 9],
        dict.fromkeys(range(1, 10), "09010KT //// FEW018"),
    )
    assert found.tafs_scored == 10
    assert found.overall().visibility.total() == 24 * 12
    found.withhold(10)
    overall = found.overall()
    assert (overall.visibility.total(), overall.flight.total()) == (0, 0)
    assert overall.ceiling.total() == overall.wind.total == 10 * 24 * 12
    assert found.accuracy.elements[AccuracyElement.VISIBILITY].slots == 0
    assert found.accuracy.elements[AccuracyElement.WIND_SPEED].slots == 10 * 24 * 12
    # The last report of the day before has no visibility: nine have no comparison.
    assert all(both.slots == 0 for both in found.skill.values())
    assert all(tally.slots == 0 for tally in found.groups.tempo.values())


@pytest.mark.parametrize("least", [10, 1])
def test_a_rate_over_part_of_the_hours_needs_enough_tafs_for_that_part(
    least: int,
) -> None:
    """Ten TAFs with a TEMPO and a PROB group. On the first day alone a gust was
    forecast and observed, the TEMPO was justified and the PROB came with its rain."""
    groups = "TEMPO {day}06/{day}08 BKN008 PROB30 {day}12/{day}14 4000 SHRA"
    gust = FAIR.replace("KT", "G25KT")
    found = _month(
        [f"{gust} {groups}", *[f"{FAIR} {groups}"] * 9],
        {0: gust},
        hours={
            (0, 6): gust.replace("FEW018", "BKN008"),
            (0, 12): gust.replace("9999", "4000 SHRA"),
        },
    )
    found.withhold(least)
    shown = taf_service.summarise(
        found,
        aerodrome="TGPY",
        start=START.date(),
        end=START.date() + timedelta(days=9),
        start_hour=None,
        use_groups=True,
    )
    tempo = next(t for t in shown.tempo if t.element.value == "ceiling")
    prob = next(p for p in shown.prob if p.element.value == "visibility")
    # Ten TAFs stand behind these, whatever is asked.
    assert (tempo.hours, prob.hours) == (20, 20)
    assert tempo.justified_rate
    assert shown.overall.gusts.hours_hit
    narrow = [
        shown.overall.gusts.speed_right_rate,
        tempo.hit_rate,
        tempo.improved_rate,
        prob.verified_with_weather_rate,
    ]
    assert [rate is None for rate in narrow] == [least == 10] * 4


def test_the_least_number_holds_for_each_element_and_start_hour() -> None:
    """Ten TAFs from 00Z and ten from 12Z, but nine of the latter saw no visibility."""
    issued, sent = [], []
    for day in range(10):
        for hour in (0, 12):
            begin = START + timedelta(days=day, hours=hour)
            at = begin - timedelta(hours=2)
            end = begin + timedelta(hours=24)
            period = f"{begin:%d%H}/{end:%d%H}"
            issued.append(IssuedTaf(at, f"TAF TGPY {at:%d%H%M}Z {period} {FAIR}"))
    # The TAF from 12Z on the last day alone is seen for longer than the one before it.
    blind = FAIR.replace("9999", "////")
    for hour in range(24 * 10 + 12):
        at = START + timedelta(hours=hour)
        seen = FAIR if at.hour < 12 or hour >= 24 * 9 else blind
        sent.append(ReportText(at, f"METAR TGPY {at:%d%H%M}Z {seen}", issued_at=at))

    def visibility(start_hour: int | None, *, each_start: bool) -> int:
        found = taf_service.score_texts(
            issued, sent, until=START + timedelta(days=30), start_hour=start_hour
        )
        assert dict(found.tafs_by_start) == {0: 10, 12: 10}
        found.withhold(10, each_start=each_start)
        first = found.projections[(0, 3)]
        assert first.ceiling.total() == found.tafs_scored * 3 * 12
        return first.visibility.total()

    assert visibility(None, each_start=False) == 11 * 3 * 12
    # From 00Z ten TAFs stand behind it, from 12Z one: neither is given alone.
    assert visibility(0, each_start=False) == 10 * 3 * 12
    assert visibility(0, each_start=True) == 0
    assert visibility(12, each_start=True) == 0


@pytest.mark.parametrize(
    ("group", "with_it", "held"),
    [
        # What speaks for rain and visibility says nothing of ceiling and wind.
        ("PROB30 {day}12/{day}14 4000 SHRA", 1, {"visibility", "flight", "weather"}),
        ("PROB30 {day}12/{day}14 4000 SHRA", 9, {"visibility", "flight", "weather"}),
        ("PROB30 {day}12/{day}14 4000 SHRA", 10, set()),
        # Mist is scored as weather or not by the visibility beside it.
        ("TEMPO {day}12/{day}14 4000", 1, {"visibility", "flight", "weather"}),
        ("TEMPO {day}12/{day}14 BKN008", 1, {"ceiling", "flight"}),
        # Weather that the coding rules forbid takes its hours out of the score.
        ("TEMPO {day}12/{day}14 MIRA", 1, {"weather"}),
        (
            "TEMPO {day}12/{day}14 12025G40KT",
            1,
            {"direction", "speed", "wind", "gust_speed"},
        ),
        # A BECMG is part of the forecast with and without the groups.
        ("BECMG {day}12/{day}14 4000 SHRA", 1, set()),
    ],
)
def test_a_score_without_groups_holds_back_what_few_groups_changed(
    group: str, with_it: int, held: set[str]
) -> None:
    gust = FAIR.replace("KT", "G25KT")
    tafs = [*[gust] * (12 - with_it), *[f"{gust} {group}"] * with_it]
    hours = {(11, 12): gust.replace("9999", "4000 SHRA")}
    # The afternoon alone has groups; the hours before 12 are no secret.
    before, during = (6, 12), (12, 18)
    everything = set(score.Tally().compared())

    def shown(result: score.Result, span: tuple[int, int]) -> set[str]:
        return {n for n, slots in result.projections[span].compared().items() if slots}

    seen = dict.fromkeys(range(12), gust)
    plain = _month(tafs, seen, hours=hours, use_groups=False)
    assert shown(plain, during) == everything
    plain.withhold(10)
    assert shown(plain, before) == everything
    assert everything - shown(plain, during) == held
    names = {"flight_category" if name == "flight" else name for name in held}
    assert {n for n, both in plain.skill.items() if not both.slots} == names & {
        *plain.skill
    }
    accuracy = {e for e, within in plain.accuracy.elements.items() if not within.slots}
    assert (AccuracyElement.VISIBILITY in accuracy) == ("visibility" in held)
    rain = "weather" in held and "RA" in group
    assert (AccuracyElement.PRECIPITATION in accuracy) == rain
    assert (AccuracyElement.WIND_SPEED in accuracy) == ("wind" in held)
    if "weather" in held:
        assert plain.moderate_rain[during] == score.Events()
    # The score with the groups is what it was.
    full = _month(tafs, seen, hours=hours)
    full.withhold(10)
    assert shown(full, during) == everything


RAIN = "PROB30 {day}12/{day}14 4000 SHRA"
WIND = "TEMPO {day}12/{day}14 12025G40KT"


@pytest.mark.parametrize(
    ("group", "unseen", "held"),
    [
        (RAIN, None, set()),
        # The visibility of one day was not observed while the group ran.
        (RAIN, "09010KT //// FEW018", {AccuracyElement.VISIBILITY}),
        # Nor the wind: the visibility was.
        (RAIN, "/////KT 9999 FEW018", set()),
        (WIND, "/////KT 9999 FEW018", {AccuracyElement.WIND_SPEED}),
        (WIND, "09010KT //// FEW018", set()),
    ],
)
def test_a_group_without_a_report_of_its_element_does_not_count(
    group: str, unseen: str | None, held: set[AccuracyElement]
) -> None:
    """Ten TAFs have the group. With nine of them compared, the difference between the
    scores with and without groups would say what the nine groups did."""
    tafs = [FAIR, FAIR, *[f"{FAIR} {group}"] * 10]
    hours = {(5, hour): unseen for hour in (12, 13)} if unseen else {}
    found = _month(tafs, hours=hours, use_groups=False)
    found.withhold(10)
    during = found.projections[(12, 18)].compared()
    looked_at = {
        AccuracyElement.VISIBILITY: "visibility",
        AccuracyElement.WIND_SPEED: "speed",
    }
    for element, measure in looked_at.items():
        shown = element not in held
        assert bool(found.accuracy.elements[element].slots) == shown
        assert bool(during[measure]) == shown
    assert bool(found.skill["visibility"].slots) == (
        AccuracyElement.VISIBILITY not in held
    )
    assert bool(found.skill["wind"].slots) == (AccuracyElement.WIND_SPEED not in held)


def test_reports_of_one_category_are_each_looked_at() -> None:
    """A cloud height is verified below 5000 ft only: of these two ceilings of one
    category, the second."""
    ceilings = {(0, 12): "09010KT 9999 BKN060", (0, 13): "09010KT 9999 BKN040"}
    group = "TEMPO {day}12/{day}14 BKN060"
    found = _month([f"{FAIR} {group}"], hours=ceilings, use_groups=False)
    height = ("accuracy", AccuracyElement.CLOUD_HEIGHT)
    assert found.groups_left_out[0][height] == 1


@pytest.mark.parametrize(
    ("without", "shown"), [(0, True), (1, False), (9, False), (10, True)]
)
def test_tafs_without_a_last_report_are_not_found_by_subtraction(
    without: int, shown: bool
) -> None:
    """They are in the result of all TAFs and not in the comparison, slot for slot. So
    the one less the other is their result."""
    tafs = [FAIR] * (10 + without)
    found = _month(tafs, unknown=range(without))
    right = found.overall()
    for element, table in (
        ("ceiling", right.ceiling),
        ("visibility", right.visibility),
    ):
        compared = found.skill[element]
        apart = table.total() - compared.slots
        assert (apart > 0) == (without > 0)
        assert (
            sum(n for (was, called), n in table.items() if was == called) - apart
            == compared.taf_right
        )
    found.withhold(10)
    assert found.overall().wind.total == len(tafs) * 24 * 12
    assert {both.slots > 0 for both in found.skill.values()} == {shown}


@pytest.mark.parametrize(
    ("known", "unknown", "shown"),
    [
        (10, 0, True),
        # Nine of the TAFs with a group are in the comparison.
        (9, 10, False),
        # Of three it could be worked out from four results: all TAFs and the
        # comparison, both with and without the groups.
        (10, 3, False),
        (10, 10, True),
        (0, 10, True),
    ],
)
def test_groups_of_tafs_without_a_last_report_are_not_found_by_subtraction(
    known: int, unknown: int, shown: bool
) -> None:
    """Twelve TAFs with a last report and twelve without: so many of each have a group."""
    tafs = [
        f"{FAIR} {RAIN}" if place < number else FAIR
        for number in (known, unknown)
        for place in range(12)
    ]
    found = _month(tafs, use_groups=False, unknown=range(12, 24))
    found.withhold(10)
    assert found.projections[(12, 18)].visibility.total()
    assert found.accuracy.elements[AccuracyElement.VISIBILITY].slots
    assert bool(found.skill["visibility"].slots) == shown
    assert bool(found.skill["flight_category"].slots) == shown
    # The group says nothing of the wind.
    assert found.skill["wind"].slots


def test_few_groups_of_one_start_hour_are_held_back_for_every_start_hour() -> None:
    result = score.Result()
    key = ("accuracy", AccuracyElement.VISIBILITY)
    for hour, groups in ((0, 12), (12, 3)):
        result.tafs_by_start[hour] = 15
        result.contributors[hour][key] = 15
        result.groups_left_out[hour][key] = groups

    def visibility(*, each_start: bool) -> int:
        result.accuracy.elements[AccuracyElement.VISIBILITY].slots = 100
        result.withhold(10, each_start=each_start)
        return result.accuracy.elements[AccuracyElement.VISIBILITY].slots

    assert visibility(each_start=False) == 100
    assert visibility(each_start=True) == 0


def test_few_tafs_without_a_last_report_are_held_back_for_every_start_hour() -> None:
    """From 12Z three of thirteen had none; from 00Z ten of twenty."""
    issued, blind = [], set()
    for day in range(20):
        for hour, unknown in ((0, 10), (12, 3)) if day < 13 else ((0, 10),):
            begin = START + timedelta(days=day, hours=hour)
            at = begin - timedelta(hours=2)
            end = begin + timedelta(hours=24)
            period = f"{begin:%d%H}/{end:%d%H}"
            issued.append(IssuedTaf(at, f"TAF TGPY {at:%d%H%M}Z {period} {FAIR}"))
            if day < unknown:
                blind |= {at - timedelta(hours=back) for back in (1, 2, 3)}
    sent = []
    for hour in range(-5, 24 * 20):
        at = START + timedelta(hours=hour)
        seen = FAIR.replace("9999", "////") if at in blind else FAIR
        sent.append(ReportText(at, f"METAR TGPY {at:%d%H%M}Z {seen}", issued_at=at))

    def compared(start_hour: int | None) -> bool:
        found = taf_service.score_texts(
            issued, sent, until=START + timedelta(days=30), start_hour=start_hour
        )
        assert dict(found.tafs_by_start) == {0: 20, 12: 13}
        found.withhold(10, each_start=start_hour is not None)
        assert found.overall().wind.total
        return found.skill["wind"].slots > 0

    assert compared(None)
    # What is shown for one start hour is shown for the others too.
    assert not compared(0)
    assert not compared(12)


def test_a_duplicate_that_says_nothing_does_not_replace_a_report() -> None:
    def scored(*blank: str) -> score.Result:
        taf = IssuedTaf(
            START - timedelta(hours=1), f"TAF TGPY 172300Z 1800/1824 {FAIR}"
        )
        reports = []
        for hour in range(-2, 24):
            at = START + timedelta(hours=hour)
            later = at + timedelta(minutes=5)
            whole = f"METAR TGPY {at:%d%H%M}Z {FAIR}"
            reports.append(ReportText(at, whole, issued_at=at))
            # Sent after it, so it stands behind it in the list.
            reports += [ReportText(at, text, issued_at=later) for text in blank]
        return taf_service.score_texts([taf], reports, until=START + timedelta(days=2))

    alone = scored()
    assert alone.slots_observed == 24 * 12
    assert alone.skill["visibility"].slots == 24 * 12
    nothing = "METAR TGPY 180000Z AUTO /////KT //// // ////// //// Q////"
    for blank in ("", "METAR TGPY 180000Z NIL", nothing):
        found = scored(blank)
        assert found.slots_observed == alone.slots_observed
        assert found.skill == alone.skill
        assert found.reports_unreadable == 26


def test_enough_tafs_are_shown_as_they_are() -> None:
    found, same = (_month([FAIR] * 11) for _ in range(2))
    found.withhold(10)
    assert found == same
    assert found.skill["visibility"].slots == 11 * 24 * 12


def test_the_tafs_of_every_start_hour_are_counted() -> None:
    issued = [
        IssuedTaf(START - timedelta(hours=2), f"TAF TGPY 172200Z 1800/1824 {FAIR}"),
        IssuedTaf(START + timedelta(hours=5), f"TAF TGPY 180500Z 1806/1906 {FAIR}"),
        # Nothing was observed for this one.
        IssuedTaf(START + timedelta(days=5), f"TAF TGPY 230000Z 2306/2406 {FAIR}"),
    ]
    reports = [
        ReportText(
            at := START + timedelta(hours=h),
            f"METAR TGPY {at:%d%H%M}Z {FAIR}",
            issued_at=at,
        )
        for h in range(30)
    ]
    found = taf_service.score_texts(
        issued, reports, until=START + timedelta(days=9), start_hour=0
    )
    assert found.tafs_scored == 1
    assert dict(found.tafs_by_start) == {0: 1, 6: 1}
