"""Sun, twilight, moon events and principal phases (pure, no I/O).

Everything here is UTC-aware. ``local_date`` values are Grenada calendar dates
(America/Grenada, UTC-4 all year), the day a table row or an API day stands for.

Astral supplies rise, set and twilight. Principal phases use the UTC instants
from Astronomical Algorithms, chapter 49. Each principal name applies only on
the Grenada date containing that instant.
"""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from math import cos, radians, sin

from astral import Observer, moon, sun

from src.utils.timezones import GRENADA

SYNODIC_MONTH = 29.530588853
PRINCIPAL_PHASES = ("new", "first_quarter", "full", "last_quarter")

#: Each principal name is followed by the name for the days until the next phase.
PHASE_NAMES: tuple[str, ...] = (
    "New Moon",
    "Waxing Crescent",
    "First Quarter",
    "Waxing Gibbous",
    "Full Moon",
    "Waning Gibbous",
    "Last Quarter",
    "Waning Crescent",
)


@dataclass(frozen=True)
class AstroDay:
    local_date: date
    sunrise_utc: datetime
    sunset_utc: datetime
    civil_dawn_utc: datetime
    civil_dusk_utc: datetime
    moonrise_utc: datetime | None
    moonset_utc: datetime | None
    moon_phase: str


def year_days(year: int) -> list[date]:
    """Every calendar date of ``year``, in order."""
    day = date(year, 1, 1)
    days: list[date] = []
    while day.year == year:
        days.append(day)
        day += timedelta(days=1)
    return days


def _quarter_correction(m: float, mp: float, f: float, e: float, first: bool) -> float:
    """First and last quarter corrections in days, including opposite signs of W."""
    w = (
        0.00306
        - 0.00038 * e * cos(m)
        + 0.00026 * cos(mp)
        - 0.00002 * cos(mp - m)
        + 0.00002 * cos(mp + m)
        + 0.00002 * cos(2 * f)
    )
    return (
        -0.62801 * sin(mp)
        + 0.17172 * e * sin(m)
        - 0.01183 * e * sin(mp + m)
        + 0.00862 * sin(2 * mp)
        + 0.00804 * sin(2 * f)
        + 0.00454 * e * sin(mp - m)
        + 0.00204 * e**2 * sin(2 * m)
        - 0.00180 * sin(mp - 2 * f)
        - 0.00070 * sin(mp + 2 * f)
        - 0.00040 * sin(3 * mp)
        - 0.00034 * e * sin(2 * mp - m)
        + 0.00032 * e * sin(m + 2 * f)
        + 0.00032 * e * sin(m - 2 * f)
        - 0.00028 * e**2 * sin(mp + 2 * m)
        + 0.00027 * e * sin(2 * mp + m)
        - 0.00005 * sin(mp - m - 2 * f)
        + 0.00004 * sin(2 * mp + 2 * f)
        - 0.00004 * sin(mp + m + 2 * f)
        + 0.00004 * sin(mp - 2 * m)
        + 0.00003 * sin(mp + m - 2 * f)
        + 0.00003 * sin(3 * m)
        + 0.00002 * sin(2 * mp - 2 * f)
        + 0.00002 * sin(mp - m + 2 * f)
        - 0.00002 * sin(3 * mp + m)
        + (w if first else -w)
    )


def _new_full_correction(m: float, mp: float, f: float, e: float, full: bool) -> float:
    """New and full moon corrections in days. Only the first seven weights differ."""
    return (
        -(0.40614 if full else 0.40720) * sin(mp)
        + (0.17302 if full else 0.17241) * e * sin(m)
        + (0.01614 if full else 0.01608) * sin(2 * mp)
        + (0.01043 if full else 0.01039) * sin(2 * f)
        + (0.00734 if full else 0.00739) * e * sin(mp - m)
        - (0.00515 if full else 0.00514) * e * sin(mp + m)
        + (0.00209 if full else 0.00208) * e**2 * sin(2 * m)
        - 0.00111 * sin(mp - 2 * f)
        - 0.00057 * sin(mp + 2 * f)
        + 0.00056 * e * sin(2 * mp + m)
        - 0.00042 * sin(3 * mp)
        + 0.00042 * e * sin(m + 2 * f)
        + 0.00038 * e * sin(m - 2 * f)
        - 0.00024 * e * sin(2 * mp - m)
        - 0.00007 * sin(mp + 2 * m)
        + 0.00004 * sin(2 * mp - 2 * f)
        + 0.00004 * sin(3 * m)
        + 0.00003 * sin(mp + m - 2 * f)
        + 0.00003 * sin(2 * mp + 2 * f)
        - 0.00003 * sin(mp + m + 2 * f)
        + 0.00003 * sin(mp - m + 2 * f)
        - 0.00002 * sin(mp - m - 2 * f)
        - 0.00002 * sin(3 * mp + m)
        + 0.00002 * sin(4 * mp)
    )


def _planetary_correction(k: float, t: float) -> float:
    """Additional periodic terms common to all four phases, in days."""
    return (
        0.000325 * sin(radians(299.77 + 0.107408 * k - 0.009173 * t**2))
        + 0.000165 * sin(radians(251.88 + 0.016321 * k))
        + 0.000164 * sin(radians(251.83 + 26.651886 * k))
        + 0.000126 * sin(radians(349.42 + 36.412478 * k))
        + 0.000110 * sin(radians(84.66 + 18.206239 * k))
        + 0.000062 * sin(radians(141.74 + 53.303771 * k))
        + 0.000060 * sin(radians(207.14 + 2.453732 * k))
        + 0.000056 * sin(radians(154.84 + 7.306860 * k))
        + 0.000047 * sin(radians(34.52 + 27.261239 * k))
        + 0.000042 * sin(radians(207.19 + 0.121824 * k))
        + 0.000040 * sin(radians(291.34 + 1.844379 * k))
        + 0.000037 * sin(radians(161.72 + 24.198154 * k))
        + 0.000035 * sin(radians(239.56 + 25.513099 * k))
        + 0.000023 * sin(radians(331.55 + 3.592518 * k))
    )


def principal_phase_utc(quarter: int) -> datetime:
    """UTC instant to within a few minutes, counting from new moon 6 Jan 2000.

    One lunation advances the integer quarter count by four. Keep the calculation
    in sync with the public site's sky.ts.
    """
    k = quarter / 4
    t = k / 1236.85  # Julian centuries from J2000
    mean = (
        2451550.09765
        + SYNODIC_MONTH * k
        + 0.0001337 * t**2
        - 0.000000150 * t**3
        + 0.00000000073 * t**4
    )
    # Solar and lunar mean anomalies, argument of latitude and ascending node.
    e = 1 - 0.002516 * t - 0.0000074 * t**2
    m = radians(2.5534 + 29.10535670 * k - 0.0000014 * t**2 - 0.00000011 * t**3)
    mp = radians(
        201.5643
        + 385.81693528 * k
        + 0.0107582 * t**2
        + 0.00001238 * t**3
        - 0.000000058 * t**4
    )
    f = radians(
        160.7108
        + 390.67050284 * k
        - 0.0016118 * t**2
        - 0.00000227 * t**3
        + 0.000000011 * t**4
    )
    node = radians(124.7746 - 1.56375588 * k + 0.0020672 * t**2 + 0.00000215 * t**3)
    if quarter % 2:
        correction = _quarter_correction(m, mp, f, e, first=quarter % 4 == 1)
    else:
        correction = _new_full_correction(m, mp, f, e, full=quarter % 4 == 2)
    jde = mean + correction - 0.00017 * sin(node) + _planetary_correction(k, t)

    # Delta T in seconds (2005–2050 polynomial). UT1 and UTC differ by under 1 s.
    years = 100 * t
    delta_t = 62.92 + 0.32217 * years + 0.005589 * years**2
    return datetime(2000, 1, 1, 12, tzinfo=UTC) + timedelta(
        days=jde - 2451545, seconds=-delta_t
    )


def _nearest_quarter(day: date) -> int:
    """Estimate the nearest phase from the January 2000 new moon.

    Periodic corrections move a phase by less than a day, so the date can only
    be on this phase or in one of the two intervals bordering it.
    """
    return round((day - date(2000, 1, 6)).days * 4 / SYNODIC_MONTH)


def _phase_date(quarter: int) -> date:
    return principal_phase_utc(quarter).astimezone(GRENADA).date()


def phase_name(local_date: date) -> str:
    """The principal name on its Grenada day, otherwise the adjacent phase."""
    quarter = _nearest_quarter(local_date)
    event = _phase_date(quarter)
    index = 2 * (quarter % 4)
    if local_date == event:
        return PHASE_NAMES[index]
    return PHASE_NAMES[index - 1] if local_date < event else PHASE_NAMES[index + 1]


def principal_phase_dates(first_year: int, last_year: int) -> list[tuple[str, date]]:
    """Principal phases in order, filtering by Grenada year after conversion."""
    first = _nearest_quarter(date(first_year, 1, 1))
    last = _nearest_quarter(date(last_year, 12, 31))
    found: list[tuple[str, date]] = []
    for quarter in range(first - 1, last + 2):
        day = _phase_date(quarter)
        if first_year <= day.year <= last_year:
            found.append((PRINCIPAL_PHASES[quarter % 4], day))
    return found


def compute_day(latitude: float, longitude: float, local_date: date) -> AstroDay:
    """Sun, civil twilight, moon events and phase name for one Grenada date.

    Sun times use Grenada time (Astral's date match is reliable for the sun). Moon
    events are computed on UTC days and the first one inside the Grenada day is kept:
    Astral's Grenada-time moon mode raises spurious errors near local midnight.
    """
    observer = Observer(latitude=latitude, longitude=longitude, elevation=0)
    return AstroDay(
        local_date=local_date,
        sunrise_utc=_utc(sun.sunrise(observer, local_date, tzinfo=GRENADA)),
        sunset_utc=_utc(sun.sunset(observer, local_date, tzinfo=GRENADA)),
        civil_dawn_utc=_utc(sun.dawn(observer, local_date, tzinfo=GRENADA)),
        civil_dusk_utc=_utc(sun.dusk(observer, local_date, tzinfo=GRENADA)),
        moonrise_utc=_moon_event(moon.moonrise, observer, local_date),
        moonset_utc=_moon_event(moon.moonset, observer, local_date),
        moon_phase=phase_name(local_date),
    )


def grenada_day_bounds(local_date: date) -> tuple[datetime, datetime]:
    """The Grenada calendar day as a half-open UTC interval."""
    start = datetime.combine(local_date, time(0), tzinfo=GRENADA)
    return start.astimezone(UTC), (start + timedelta(days=1)).astimezone(UTC)


def _moon_event(
    event: Callable[..., datetime | None], observer: Observer, local_date: date
) -> datetime | None:
    """The first moonrise or moonset inside the Grenada day, or None.

    Astral raises ``ValueError`` ("never sets on this date") instead of returning None
    when there is no event on a UTC day. That is normal (about twice a month here), so
    it is not an error. A Grenada day spans two UTC days, so both are asked.
    """
    start, stop = grenada_day_bounds(local_date)
    for utc_day in (start.date(), stop.date()):
        try:
            value = event(observer, utc_day, tzinfo=UTC)
        except ValueError:
            continue
        if value is not None and start <= value.astimezone(UTC) < stop:
            return value.astimezone(UTC)
    return None


def _utc(value: datetime) -> datetime:
    return value.astimezone(UTC)
