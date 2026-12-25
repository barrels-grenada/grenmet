"""The widest values an observation here can really have, for saving and for reading.

One table (#3041), so that the two cannot drift apart: ``rules`` refuses a value outside
it on every save, correction and approval, the importers list it, and ``public`` leaves a
stored one out. A value inside it can still be unusual; those checks only warn.
"""

from typing import Final

TEMPERATURE_MIN_C: Final = -10
TEMPERATURE_MAX_C: Final = 50
# The strongest gust on record is 220 kt (WMO, Barrow Island 1996).
WIND_MAX_KT: Final = 250
WIND_DIRECTION_MAX: Final = 360
# Group 5appp: ppp is three digits in tenths of a hectopascal.
PRESSURE_CHANGE_MAX_TENTHS: Final = 999
RAIN_MAX_MM: Final = 1000
# Clean air alone hides everything beyond about 300 km.
VISIBILITY_MAX_KM: Final = 300

KNOTS_PER_MS: Final = 1.943844
# Code table 1855 iw: 0 and 1 give the wind in metres per second, 3 and 4 in knots.
METRES_PER_SECOND: Final = frozenset({"0", "1"})


def possible_temperature(degrees: float) -> bool:
    return TEMPERATURE_MIN_C <= degrees <= TEMPERATURE_MAX_C


def temperature_problem(label: str, degrees: float) -> str | None:
    """The sentence for a temperature that cannot be real; None for one that can."""
    if possible_temperature(degrees):
        return None
    return (
        f"{label} {degrees:.1f} °C is not possible: the limit is "
        f"{TEMPERATURE_MIN_C} to {TEMPERATURE_MAX_C} °C."
    )


def wind_knots(speed: int, indicator: str) -> int:
    """A keyed wind speed in whole knots; an empty indicator means knots."""
    return round(speed * KNOTS_PER_MS) if indicator in METRES_PER_SECOND else speed


def direction_problem(label: str, degrees: int) -> str | None:
    """The sentence for a direction that no wind has; None for one that can be."""
    if degrees <= WIND_DIRECTION_MAX:
        return None
    return f"{label} {degrees}° is not possible: the limit is {WIND_DIRECTION_MAX}°."


def wind_problem(label: str, speed: int, indicator: str) -> str | None:
    """The sentence for a wind that cannot be real; None for one that can."""
    knots = wind_knots(speed, indicator)
    if knots <= WIND_MAX_KT:
        return None
    keyed = (
        f"{speed} m/s ({knots} kt)" if indicator in METRES_PER_SECOND else f"{knots} kt"
    )
    return f"{label} {keyed} is not possible: the limit is {WIND_MAX_KT} kt."
