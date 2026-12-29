"""Read downloaded model files at one point, with the same names and units.

The models disagree: GFS and AIFS give rain in millimetres and IFS in metres;
cloud is a fraction in IFS and a percentage elsewhere; GEFS rain starts again
every 6 hours. These readers settle that once, so that the analysis notebooks
can treat all models alike:

- rain, convective rain and runoff: metres since the start of the run
- cloud: a fraction from 0 to 1
- probabilities: a fraction from 0 to 1
- everything else: the unit of the GRIB file
"""

import gzip
import math
from collections.abc import Iterable
from functools import partial
from pathlib import Path

import eccodes
import numpy as np
import pandas as pd
import xarray as xr

# TGPY: Maurice Bishop International Airport, Grenada
TGPY_LAT = 12.0042
TGPY_LON = -61.7862

RENAME = {
    "prmsl": "msl",
    "pwat": "tcwv",
    "tcw": "tcwv",
    "watr": "ro",
    "gust": "fg10",
    "acpcp": "cp",
    "sulwrf": "ulwrf",
    "sdswrf": "dswrf",
    "sdlwrf": "dlwrf",
    "avg_slhtf": "lhtfl",
    "avg_ishf": "shtfl",
    "dirpw": "mwd",
    "perpw": "pp1d",
    # DWD
    "T_G": "skt",
    "TQV": "tcwv",
    "CLCT": "tcc",
    "CLCL": "lcc",
    "CLCM": "mcc",
    "CLCH": "hcc",
    "CAPE_ML": "cape",
    "TAOD_DUST": "dust_aod",
    "DUST_TOTAL_MC": "dust_kg_m3",
    # Copernicus
    "duaod550": "dust_aod",
    "aod550": "aod",
    # Hurricane model
    "i10fg": "fg10",
}
# NOAA tells dust from all particles only by the aerosol type.
_ALL, _DUST = 62000, 62001
AEROSOLS = {
    ("unknown", _ALL): "aod",
    ("unknown", _DUST): "dust_aod",
    ("pmtf", _ALL): "pm2p5_ug",
    ("pmtf", _DUST): "dust_pm2p5_ug",
    ("pmtc", _ALL): "pm10_ug",
    ("pmtc", _DUST): "dust_pm10_ug",
}
TOTALS = ("tp", "cp", "ro")
CLOUD = ("tcc", "lcc", "mcc", "hcc")
RAIN_LIMITS_MM = {"tpg1": 1.0, "tpg5": 5.0}
WAVE_LIMITS_M = {"swhg2": 2.0, "swhg4": 4.0, "swhg6": 6.0}


def run_dirs(data: Path = Path("data"), holding: str | None = None) -> list[Path]:
    """Run folders, oldest first; ``holding`` keeps those that have that file."""
    return sorted(
        folder
        for folder in data.glob("????-??-??_??Z")
        if holding is None or (folder / holding).exists()
    )


def latest_run_dir(data: Path = Path("data"), holding: str | None = None) -> Path:
    folders = run_dirs(data, holding)
    if not folders:
        raise FileNotFoundError(
            f"No runs in {data.resolve()}. Run download.ipynb first."
        )
    return folders[-1]


def nearest_point(
    ds: xr.Dataset, lat: float = TGPY_LAT, lon: float = TGPY_LON
) -> xr.Dataset:
    """The nearest grid point, for files that count longitude to 180 or to 360."""
    if float(ds.longitude.max()) > 180:
        lon %= 360
    return ds.sel(latitude=lat, longitude=lon, method="nearest", tolerance=0.5)


def _records(path: Path) -> pd.DataFrame:
    """Every field in the file at TGPY, one row each, in common names and units.

    Reads with ecCodes: cfgrib is slow on files with many fields and drops one
    of two rain totals that end at the same hour.
    """
    rows = []
    with path.open("rb") as file:
        while (handle := eccodes.codes_grib_new_from_file(file)) is not None:
            try:
                rows.append(_record(handle))
            finally:
                eccodes.codes_release(handle)
    return pd.DataFrame(rows)


def _record(handle: int) -> dict:
    get = partial(eccodes.codes_get, handle)
    name = get("cfVarName")
    if name == "unknown" and (get("parameterCategory"), get("parameterNumber")) == (
        3,
        196,
    ):
        name = "hpbl"  # NOAA's own number for boundary layer height
    elif name == "t" and get("typeOfLevel") == "surface":
        name = "skt"
    name = RENAME.get(name, name)
    aerosol = AEROSOLS.get((name, _optional(handle, "aerosolType")))
    name = aerosol or name
    value = float(eccodes.codes_get_values(handle)[_nearest_index(handle)])
    if value == get("missingValue", float):
        value = math.nan  # land, in the wave files
    units = get("units")
    if name in TOTALS and units.startswith("kg"):
        value /= 1000  # 1 kg of water on 1 m2 is 1 mm
    elif name in CLOUD and units == "%":
        value /= 100
    return {
        "name": name,
        "time": pd.to_datetime(
            f"{get('validityDate')}{get('validityTime'):04d}", format="%Y%m%d%H%M"
        ),
        "hour": get("endStep", int),
        "start": get("startStep", int),
        "member": get("number") if eccodes.codes_is_defined(handle, "number") else 0,
        "value": value,
    }


def _optional(handle: int, key: str) -> int | None:
    if not eccodes.codes_is_defined(handle, key):
        return None
    return eccodes.codes_get(handle, key, int)


def _nearest_index(handle: int) -> int:
    """Place of the grid point nearest to TGPY in a north-to-south grid."""
    get = partial(eccodes.codes_get, handle)
    ni, nj = get("Ni"), get("Nj")
    d_lon = get("iDirectionIncrementInDegrees")
    d_lat = get("jDirectionIncrementInDegrees")
    column = round(
        ((TGPY_LON - get("longitudeOfFirstGridPointInDegrees")) % 360) / d_lon
    ) % round(360 / d_lon)
    row = round((get("latitudeOfFirstGridPointInDegrees") - TGPY_LAT) / d_lat)
    if get("jScansPositively") or not (0 <= row < nj and column < ni):
        raise ValueError("TGPY is outside this file, or the grid runs northward")
    return row * ni + column


def running(amounts: pd.DataFrame) -> pd.Series:
    """Total since the start of the run, by hour, however the source counts.

    ``amounts`` has ``start``, ``hour`` and ``value``. Some sources count from
    the start of the run, others from the last 1, 3 or 6 hours. An amount whose
    earlier part is absent gives no total, rather than one that is too small.
    """
    total = {0: 0.0}
    for start, hour, value in (
        amounts[["start", "hour", "value"]].sort_values(["hour", "start"]).to_numpy()
    ):
        if hour > start and int(hour) not in total and int(start) in total:
            total[int(hour)] = total[int(start)] + value
    return pd.Series(total).sort_index()


# Column of point_table: (field, factor, amount to add).
POINT_COLUMNS = {
    "temp C": ("t2m", 1, -273.15),
    "dew point C": ("d2m", 1, -273.15),
    "pressure hPa": ("msl", 0.01, 0),
    "wind m/s": ("si10", 1, 0),
    "gust m/s": ("fg10", 1, 0),
    "cloud %": ("tcc", 100, 0),
    "dust AOD": ("dust_aod", 1, 0),
    "all AOD": ("aod", 1, 0),
    "dust at ground ug/m3": ("dust_ug", 1, 0),
    "PM10 ug/m3": ("pm10_ug", 1, 0),
    "PM2.5 ug/m3": ("pm2p5_ug", 1, 0),
}


def point_table(run_dir: Path) -> pd.DataFrame:
    """The main surface values at TGPY for any model, one row per forecast hour.

    For an ensemble each value is the mean of the members.
    """
    files = [
        path
        for path in sorted(run_dir.glob("*.grib2"))
        if not path.name.startswith("pl_") and "_f024." not in path.name
    ]
    if not files:
        raise FileNotFoundError(f"No surface files in {run_dir}")
    records = pd.concat([_records(path) for path in files], ignore_index=True)
    rain = records[records["name"] == "tp"]
    table = (
        records[~records["name"].isin(TOTALS)]
        .pivot_table(index="hour", columns="name", values="value")
        .sort_index()
    )
    if {"u10", "v10"} <= set(table) and "si10" not in table:
        table["si10"] = np.hypot(table["u10"], table["v10"])
    for name, source in (("dust_ug", "dust_kg_m3"), ("pm10_ug", "pm10")):
        if source in table:
            table[name] = table[source] * 1e9
    if "pm2p5" in table:
        table["pm2p5_ug"] = table["pm2p5"] * 1e9
    if "dust_pm10_ug" in table:
        table["dust_ug"] = table["dust_pm10_ug"]
    result = pd.DataFrame(
        {
            column: table[name] * factor + add
            for column, (name, factor, add) in POINT_COLUMNS.items()
            if name in table
        }
    )
    if len(rain):
        by_member = pd.DataFrame({m: running(g) for m, g in rain.groupby("member")})
        result = result.join(
            (by_member.mean(axis=1) * 1000).rename("rain so far mm"), how="outer"
        )
        result = result.loc[result.index.isin(table.index) | (len(table) == 0)]
    return result.round(2)


def read_track(path: Path) -> pd.DataFrame:
    """Storm positions from an ATCF text file, plain or gzipped.

    One row per model (``OFCL`` is the official forecast), start and forecast
    hour, with the distance from TGPY. An empty wind or pressure is left out.
    """
    opener = gzip.open if path.suffix == ".gz" else open
    rows = []
    with opener(path, "rt") as file:
        for line in file:
            part = [item.strip() for item in line.split(",")]
            if len(part) < 10 or not part[6] or not part[7]:
                continue
            lat, lon = (
                int(text[:-1]) / 10 * (-1 if text[-1] in "SW" else 1)
                for text in part[6:8]
            )
            if lat == 0 and lon == 0:
                continue  # the model lost the storm
            rows.append(
                {
                    "storm": f"{part[0]}{part[1]}",
                    "start": pd.to_datetime(part[2], format="%Y%m%d%H"),
                    "model": part[4],
                    "hour": int(part[5] or 0),
                    "lat": lat,
                    "lon": lon,
                    "wind kt": int(part[8] or 0) or None,
                    "pressure hPa": int(part[9] or 0) or None,
                    "km from TGPY": round(_distance_km(lat, lon)),
                }
            )
    # One line per wind radius (34, 50 and 64 kt) repeats the same position.
    return pd.DataFrame(rows).drop_duplicates(["storm", "start", "model", "hour"])


def _distance_km(lat: float, lon: float) -> float:
    a, b = math.radians(lat), math.radians(TGPY_LAT)
    d_lon = math.radians(lon - TGPY_LON)
    cosine = math.sin(a) * math.sin(b) + math.cos(a) * math.cos(b) * math.cos(d_lon)
    return 6371 * math.acos(max(-1.0, min(1.0, cosine)))


def running_total(per_period: pd.Series, reset_hours: int = 6) -> pd.Series:
    """Turn totals that start again every ``reset_hours`` into one running total."""
    start = per_period.index[0]
    total, output = 0.0, []
    for moment, value in per_period.fillna(0.0).items():
        output.append(total + value)
        if (moment - start) % pd.Timedelta(hours=reset_hours) == pd.Timedelta(0):
            total += value
    return pd.Series(output, index=per_period.index)


def grib_to_df(path: Path, resets: Iterable[str] = ()) -> pd.DataFrame:
    """One row per valid time at TGPY.

    ``resets`` names the totals that start again every 6 hours: ``tp`` in GEFS
    and ``ro`` in GFS.
    """
    records = _records(path)
    table = records.pivot(index="time", columns="name", values="value").sort_index()
    table.columns.name = None
    for name in TOTALS:
        if name not in table.columns:
            continue
        # The sources leave rain out at the start of the run, where it is zero.
        table.loc[table.index[0], name] = np.nan_to_num(table[name].iloc[0])
        if name in resets:
            table[name] = running_total(table[name])
    return table


def _published(path: Path, names: Iterable[str]) -> pd.DataFrame:
    """ECMWF probabilities as fractions, one row per last hour of the window."""
    records = _records(path)
    records = records[records["name"].isin(list(names))]
    return records.pivot(index="hour", columns="name", values="value") / 100


def _members(path: Path, name: str) -> pd.DataFrame:
    """One row per forecast hour, one column per ensemble member."""
    records = _records(path)
    return (
        records[records["name"] == name]
        .pivot(index="hour", columns="member", values="value")
        .sort_index()
    )


def rain_probabilities(run_dir: Path, days: int = 5) -> pd.DataFrame:
    """Chance of at least 1 and 5 mm of rain in each 24 hours of the run.

    Uses ECMWF's own product where it exists, and otherwise counts members
    (ENS at 06 and 18 UTC, GEFS, the Met Office and Canada). The two ways differ a little: for ENS on
    27 Dec 2026 at 00 UTC, counting gave up to 10 percentage points less.
    """
    ends = [24 * day for day in range(1, days + 1)]
    for name in ("ens_prob_precip_d1-d5.grib2", "aifs_ens_prob_precip_d1-d5.grib2"):
        if (run_dir / name).exists():
            found = _published(run_dir / name, RAIN_LIMITS_MM)
            rows = {name: found.loc[ends, name].tolist() for name in RAIN_LIMITS_MM}
            return _by_window(rows, ends)
    ens = run_dir / "ens_members_tp_f012-f120_12h.grib2"
    gefs = run_dir / "gefs_members_apcp_f006-f120_6h.grib2"
    others = [
        run_dir / name  # Met Office and Canada
        for name in ("members_rain_f001-f120_1h.grib2", "members_f012-f120_12h.grib2")
        if (run_dir / name).exists()
    ]
    if ens.exists():
        totals = _members(ens, "tp")
    elif gefs.exists():
        totals = _members(gefs, "tp").cumsum()  # 6-hour amounts to a running total
    elif others:
        amounts = _records(others[0]).query("name == 'tp'")
        totals = pd.DataFrame(
            {member: running(group) for member, group in amounts.groupby("member")}
        ).drop(index=0)
    else:
        raise FileNotFoundError(f"No rain probabilities or members in {run_dir}")
    if totals.isna().any().any():
        raise ValueError(f"Some members lack rain in {run_dir}")
    totals.loc[0] = 0.0
    daily_mm = pd.DataFrame(
        {end: (totals.loc[end] - totals.loc[end - 24]) * 1000 for end in ends}
    ).round(3)
    rows = {
        name: [(daily_mm[end] >= limit).mean() for end in ends]
        for name, limit in RAIN_LIMITS_MM.items()
    }
    return _by_window(rows, ends)


def _by_window(rows: dict[str, list[float]], ends: list[int]) -> pd.DataFrame:
    return pd.DataFrame(rows, index=[f"{end - 24}-{end}h" for end in ends])


def wave_probabilities(run_dir: Path) -> pd.DataFrame:
    """Chance of waves above 2, 4 and 6 m, every 12 hours to 120."""
    for name in ("ens_prob_wave_d1-d5.grib2", "aifs_ens_prob_wave_d1-d5.grib2"):
        if (run_dir / name).exists():
            return _published(run_dir / name, WAVE_LIMITS_M).sort_index()
    heights = _members(run_dir / "ens_members_swh_f012-f120_12h.grib2", "swh")
    return pd.DataFrame(
        {name: (heights > limit).mean(axis=1) for name, limit in WAVE_LIMITS_M.items()}
    )
