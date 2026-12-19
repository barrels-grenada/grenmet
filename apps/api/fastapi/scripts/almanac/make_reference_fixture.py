"""Generate the almanac reference fixture from an independent ephemeris.

The USNO API (aa.usno.navy.mil) is not reachable from our build hosts, so the
reference values come from Skyfield with JPL DE421, which shares no code with
Astral (used by ``src/almanac/astro.py``).

Run without adding Skyfield to the project:

    uv run --with skyfield==1.55 --no-project python scripts/almanac/make_reference_fixture.py

The DE421 file is downloaded to the cache directory (default
``~/.cache/grenmet-de421``) and never committed. Sunrise and sunset use the
USNO standard: upper limb, 34 arcminutes refraction, horizon -0.8333 degrees
(built into Skyfield's ``sunrise_sunset``; recorded in the fixture's
``source`` block).
"""

import argparse
import json
import urllib.request
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import skyfield
from skyfield import almanac
from skyfield.api import Loader, wgs84

LATITUDE = 12.00
LONGITUDE = -61.79
TZ = ZoneInfo("America/Grenada")  # UTC-4, no daylight saving
HORIZON_DEGREES = -0.8333
EPHEMERIS_URL = "https://ssd.jpl.nasa.gov/ftp/eph/planets/bsp/de421.bsp"
YEAR = 2026
DAYS = [
    date(YEAR, 1, 3),
    date(YEAR, 2, 14),
    date(YEAR, 3, 20),  # equinox
    date(YEAR, 4, 25),
    date(YEAR, 5, 17),
    date(YEAR, 6, 21),  # solstice
    date(YEAR, 7, 30),
    date(YEAR, 8, 22),
    date(YEAR, 9, 23),  # equinox
    date(YEAR, 10, 31),
    date(YEAR, 11, 25),
    date(YEAR, 12, 21),  # solstice
]
PHASE_KEYS = ["new", "first_quarter", "full", "last_quarter"]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--cache", type=Path, default=Path.home() / ".cache" / "grenmet-de421"
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=Path(__file__).resolve().parents[2]
        / "tests/almanac/fixtures/reference_grenada_de421.json",
    )
    args = parser.parse_args()

    args.cache.mkdir(parents=True, exist_ok=True)
    bsp = args.cache / "de421.bsp"
    if not bsp.exists():
        urllib.request.urlretrieve(EPHEMERIS_URL, bsp)
    load = Loader(str(args.cache))
    ts = load.timescale()
    eph = load("de421.bsp")
    here = wgs84.latlon(LATITUDE, LONGITUDE)
    rise_set = almanac.sunrise_sunset(eph, here)

    phases: list[tuple[str, date]] = []
    t0 = ts.utc(YEAR - 1, 12, 1)
    t1 = ts.utc(YEAR + 1, 1, 31)
    times, events = almanac.find_discrete(t0, t1, almanac.moon_phases(eph))
    for t, event in zip(times, events, strict=True):
        phases.append((PHASE_KEYS[int(event)], t.astimezone(TZ).date()))

    days = []
    for day in DAYS:
        start = datetime(day.year, day.month, day.day, tzinfo=TZ)
        ta = ts.from_datetime(start.astimezone(UTC))
        tb = ts.from_datetime((start + timedelta(days=1)).astimezone(UTC))
        times, events = almanac.find_discrete(ta, tb, rise_set)
        rise = next(t for t, e in zip(times, events, strict=True) if e == 1)
        sets = next(t for t, e in zip(times, events, strict=True) if e == 0)
        key, phase_date = min(phases, key=lambda item: abs((item[1] - day).days))
        days.append(
            {
                "date": day.isoformat(),
                "sunrise": rise.astimezone(TZ).isoformat(timespec="seconds"),
                "sunset": sets.astimezone(TZ).isoformat(timespec="seconds"),
                "phase": key,
                "phase_date": phase_date.isoformat(),
            }
        )

    payload = {
        "source": {
            "generator": "scripts/almanac/make_reference_fixture.py",
            "ephemeris": "JPL DE421",
            "library": f"skyfield {skyfield.__version__}",
            "location": {"latitude": LATITUDE, "longitude": LONGITUDE, "tz": "UTC-4"},
            "horizon_degrees": HORIZON_DEGREES,
            "horizon_note": "upper limb, 34 arcmin refraction (USNO standard; Skyfield default)",
            "generated": datetime.now(UTC).date().isoformat(),
        },
        "days": days,
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {args.out}")


if __name__ == "__main__":
    main()
