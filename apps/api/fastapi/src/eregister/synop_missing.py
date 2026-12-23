"""A note for each value that every hourly report carries and nobody entered (#3041).

The entry form starts empty, so a box somebody forgot is a missing value, never an
invented one. The note says which. A slash (``/``) is an answer: not observed.
"""

from .synop_checker import _Checker

#: The box the note is about, the name of the value, and every field that can hold it.
ALWAYS_REPORTED = (
    ("visibility_km", "visibility", ("visibility",)),
    ("total_cloud", "total cloud", ()),
    ("wind_dir", "wind direction", ()),
    ("wind_speed", "wind speed", ()),
    ("air_temp", "air temperature", ()),
    ("wet_bulb", "wet bulb temperature", ("dew_point", "relative_humidity")),
    ("barometer_reading", "barometer", ("station_pressure", "msl_pressure")),
)


def check(c: _Checker) -> None:
    for field, name, others in ALWAYS_REPORTED:
        if not any(c.raw(key) for key in (field, *others)):
            c.add(
                field,
                "missing_value",
                f"The {name} is missing. Leave it empty only if it was not observed.",
                "warning",
            )
