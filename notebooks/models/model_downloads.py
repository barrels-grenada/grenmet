"""Download weather model runs for Grenada, for any of the daily runs.

One catalogue (``CATALOGUE``) says which files each model gives, and one
downloader fetches them. The notebooks in this folder and the command line both
use it, so a change at the source is repaired in one place.

    python model_downloads.py --models all --runs 4          # last four complete runs
    python model_downloads.py --models noaa_gfs --runs "2026-12-27 06"
    python model_downloads.py --models all --runs 4 --plan   # sizes only

    python model_downloads.py --models all --runs 4 --keep 8 --max-gb 50

ECMWF and NOAA publish global files with an index of byte ranges, so only the
wanted fields are fetched. The other sources publish one file per field. Every
field is cut to ``AREA`` and saved as GRIB2, so that one reader serves them all.
"""

import argparse
import json
import math
import os
import re
import shutil
import threading
import time
from collections.abc import Callable, Iterable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from functools import cache
from pathlib import Path
from urllib.parse import quote

import eccodes
import numpy as np
import requests
from netCDF4 import Dataset, chartostring, date2num, num2date
from scipy.spatial import cKDTree

MODELS_DIR = Path(__file__).resolve().parent
RUN_HOURS = (0, 6, 12, 18)
# South, west, north, east: Lesser Antilles, Caribbean and the tropical Atlantic
# that Grenada's waves and Saharan dust come from.
AREA = (0.0, -85.0, 30.0, -15.0)
AREAS: dict[str, tuple[float, float, float, float] | None] = {
    "standard": AREA,
    # As far as the Sahara, where the dust and most of the storms begin.
    "atlantic": (0.0, -85.0, 35.0, 20.0),
    "eastern-caribbean": (8.0, -66.0, 20.0, -55.0),
    "globe": None,
}
# Models that are cut to another area than the standard one.
MODEL_AREAS = {
    "noaa_gefs_aerosol": "atlantic",
    "dwd_icon_art": "atlantic",
    "cams_dust": "atlantic",
}

# Mirrors run by the cloud providers, tried in order. ECMWF limits its own
# server to 500 connections in total, so it comes last.
ECMWF_HOSTS = (
    "https://storage.googleapis.com/ecmwf-open-data",
    "https://ecmwf-forecasts.s3.eu-central-1.amazonaws.com",
    "https://data.ecmwf.int/forecasts",
)
GFS_HOSTS = (
    "https://noaa-gfs-bdp-pds.s3.amazonaws.com",
    "https://storage.googleapis.com/global-forecast-system",
)
GEFS_HOSTS = (
    "https://noaa-gefs-pds.s3.amazonaws.com",
    "https://storage.googleapis.com/gfs-ensemble-forecast-system",
)

NOAA_AI_HOSTS = ("https://noaa-nws-graphcastgfs-pds.s3.amazonaws.com",)
HAFS_HOSTS = ("https://noaa-nws-hafs-pds.s3.amazonaws.com",)
NHC_HOSTS = ("https://ftp.nhc.noaa.gov/atcf",)
DWD_HOSTS = ("https://opendata.dwd.de/weather/nwp/v1/m",)
UKMO_HOSTS = ("https://met-office-atmospheric-model-data.s3.eu-west-2.amazonaws.com",)
UKMO_ENS_HOSTS = (
    "https://met-office-global-ensemble-model-data.s3.eu-west-2.amazonaws.com",
)
STOFS_HOSTS = ("https://noaa-gestofs-pds.s3.amazonaws.com",)
CFS_HOSTS = ("https://noaa-cfs-pds.s3.amazonaws.com",)
NMME_HOSTS = ("https://ftp.cpc.ncep.noaa.gov/NMME/realtime_anom",)
CANADA_HOSTS = ("https://dd.weather.gc.ca",)
CAMS_URL = "https://ads.atmosphere.copernicus.eu/api"

WORKERS = 8
ATTEMPTS = 6
TIMEOUT_SECONDS = 60
LATE_HOURS = 12
# Copernicus has no list to ask, so a run counts as ready after this time.
CAMS_HOURS = 11
# A file that lacks fields is fetched again until its run is this old. The
# slowest source, the Met Office ensemble, needs about 11 hours.
RECENT_HOURS = 24
LEVELS = (1000, 925, 850, 700, 600, 500, 400, 300, 250, 200)
SNAPSHOT_LEVELS = (850, 700, 500, 300, 250)


class NotPublishedError(Exception):
    """No source has the file: the run is not complete, or never has it."""


# ── What to download ──────────────────────────────────────────────────────────


@dataclass(frozen=True)
class FileSpec:
    """One local file and where its fields come from.

    ``urls`` gives the remote paths for a run and step. ``wanted`` maps a label
    to a test on an index line; a label that matches nothing is reported.
    """

    name: str
    hosts: tuple[str, ...]
    steps: tuple[int, ...]
    urls: Callable[[datetime, int], list[str]]
    wanted: dict[str, Callable[[dict], bool]]
    runs: tuple[int, ...] = RUN_HOURS
    full: bool = False
    whole_file: bool = False
    # Sources without an index: field name to the path of its own file.
    parts: dict[str, str] | None = None
    # Fields that do not exist at step 0, such as a maximum since the last hour.
    not_at_start: tuple[str, ...] = ()
    cams: bool = False
    # Water level at named places, as a time series: one netCDF file per field.
    points: bool = False


@dataclass
class Report:
    model: str
    run: datetime
    file: str
    status: str
    megabytes: float = 0.0
    fetched_megabytes: float = 0.0
    fields: int = 0
    missing: list[str] = field(default_factory=list)

    def row(self) -> dict:
        return {
            "model": self.model,
            "run": f"{self.run:%Y-%m-%d %H}Z",
            "file": self.file,
            "status": self.status,
            "fetched MB": round(self.fetched_megabytes, 1),
            "saved MB": round(self.megabytes, 1),
            "fields": self.fields,
            "missing": ", ".join(self.missing),
        }


def _span(start: int, stop: int, every: int) -> tuple[int, ...]:
    return tuple(range(start, stop + 1, every))


# ── ECMWF ─────────────────────────────────────────────────────────────────────


def _ecmwf_urls(
    model: str, stream: str, kind: str, step_name: Callable[[int], int] = lambda s: s
) -> Callable[[datetime, int], list[str]]:
    def urls(run: datetime, step: int) -> list[str]:
        return [
            f"{run:%Y%m%d}/{run:%H}z/{model}/0p25/{stream}/"
            f"{run:%Y%m%d%H}0000-{step_name(step)}h-{stream}-{kind}.grib2"
        ]

    return urls


def _ecmwf_wanted(
    params: Iterable[str],
    levels: Iterable[int] | None = None,
    kind: str | None = None,
    steps: Iterable[str] | None = None,
) -> dict[str, Callable[[dict], bool]]:
    level_names = None if levels is None else {str(level) for level in levels}
    step_names = None if steps is None else {str(step) for step in steps}

    def test(param: str) -> Callable[[dict], bool]:
        def matches(line: dict) -> bool:
            return (
                line["param"] == param
                and (kind is None or line["type"] == kind)
                and (step_names is None or line["step"] in step_names)
                and (
                    line.get("levtype") != "pl"
                    if level_names is None
                    else line.get("levelist") in level_names
                )
            )

        return matches

    return {param: test(param) for param in params}


def _tracks(model: str, stream: str, last: Callable[[int], int]) -> FileSpec:
    def urls(run: datetime, _step: int) -> list[str]:
        return [
            f"{run:%Y%m%d}/{run:%H}z/{model}/0p25/{stream}/"
            f"{run:%Y%m%d%H}0000-{last(run.hour)}h-{stream}-tf.bufr"
        ]

    name = "tc_tracks_hres.bufr" if stream == "oper" else "ens_tc_tracks.bufr"
    return FileSpec(name, ECMWF_HOSTS, (0,), urls, {}, whole_file=True)


IFS_SFC = [
    "2t",
    "2d",
    "skt",
    "mn2t3",
    "mx2t3",
    "10u",
    "10v",
    "10fg",
    "100u",
    "100v",
    "msl",
    "sp",
    "tp",
    "cp",
    "tprate",
    "tcc",
    "lcc",
    "mcc",
    "hcc",
    "tcwv",
    "ro",
    "ssrd",
    "strd",
    "ttr",
    "mucape",
]
IFS_PL = ["t", "gh", "u", "v", "w", "q", "r", "vo", "d"]
AIFS_SFC = [
    "2t",
    "2d",
    "skt",
    "10u",
    "10v",
    "100u",
    "100v",
    "msl",
    "sp",
    "tp",
    "cp",
    "tcc",
    "lcc",
    "mcc",
    "hcc",
    "tcw",
    "ssrd",
    "strd",
]
# The ensemble files give geopotential (z); divide by 9.80665 for height.
AIFS_PL = ["t", "gh", "u", "v", "w", "q"]
AIFS_ENS_PL = ["t", "z", "u", "v", "w", "q"]
RAIN_PROBS = ["tpg1", "tpg5", "tpg10", "tpg20", "tpg25", "tpg50", "tpg100"]
WAVE_PROBS = ["swhg2", "swhg4", "swhg6", "swhg8"]


def _ifs_last(hour: int) -> int:
    return 360 if hour in (0, 12) else 144


def _windows(last: int) -> list[str]:
    return [f"{start}-{start + 24}" for start in range(0, last - 23, 12)]


def _ep_urls(model: str, stream: str) -> Callable[[datetime, int], list[str]]:
    """Ensemble products sit in two files per run, to 240 h and to 360 h."""
    return _ecmwf_urls(model, stream, "ep", lambda s: 240 if s <= 240 else 360)


def _ecmwf_ifs() -> list[FileSpec]:
    oper = _ecmwf_urls("ifs", "oper", "fc")
    wave = _ecmwf_urls("ifs", "wave", "fc")
    sfc = _ecmwf_wanted(IFS_SFC)
    pl = _ecmwf_wanted(IFS_PL, LEVELS)
    sea = _ecmwf_wanted(["swh", "mwd", "mwp", "pp1d"])
    e = ECMWF_HOSTS
    main = (0, 12)
    late = _span(123, 144, 3)
    return [
        FileSpec("msl_f024.grib2", e, (24,), oper, _ecmwf_wanted(["msl"])),
        FileSpec(
            "sfc_f024.grib2",
            e,
            (24,),
            oper,
            _ecmwf_wanted(["2t", "msl", "10u", "10v", "skt"]),
        ),
        FileSpec(
            "pl_f024.grib2",
            e,
            (24,),
            oper,
            _ecmwf_wanted(["gh", "t", "u", "v"], SNAPSHOT_LEVELS),
        ),
        FileSpec(
            "wave_f024.grib2",
            e,
            (24,),
            wave,
            _ecmwf_wanted(["swh", "mwd", "pp1d"]),
        ),
        FileSpec("sfc_f000-f120_3h.grib2", e, _span(0, 120, 3), oper, sfc),
        FileSpec("pl_f000-f120_12h.grib2", e, _span(0, 120, 12), oper, pl),
        FileSpec("wave_f000-f120_3h.grib2", e, _span(0, 120, 3), wave, sea),
        _tracks("ifs", "oper", _ifs_last),
        FileSpec("sfc_f123-f144_3h.grib2", e, late, oper, sfc, full=True),
        FileSpec("pl_f132-f144_12h.grib2", e, (132, 144), oper, pl, full=True),
        FileSpec("wave_f123-f144_3h.grib2", e, late, wave, sea, full=True),
        *(
            FileSpec(name, e, steps, source, wanted, runs=main, full=True)
            for name, steps, source, wanted in (
                ("sfc_f150-f360_6h.grib2", _span(150, 360, 6), oper, sfc),
                ("pl_f156-f360_12h.grib2", _span(156, 360, 12), oper, pl),
                ("wave_f150-f360_6h.grib2", _span(150, 360, 6), wave, sea),
            )
        ),
    ]


def _ecmwf_ens() -> list[FileSpec]:
    e = ECMWF_HOSTS
    main, short = (0, 12), (6, 18)
    ep = _ep_urls("ifs", "enfo")
    members = _ecmwf_urls("ifs", "enfo", "ef")
    wave_members = _ecmwf_urls("ifs", "waef", "ef")
    steps = [str(s) for s in _span(0, 120, 6)]

    def summary(kind: str) -> dict:
        return _ecmwf_wanted(["msl"], None, kind, steps) | {
            f"{p} (levels)": test
            for p, test in _ecmwf_wanted(
                ["gh", "t", "ws"], (1000, 850, 500, 300, 250), kind, steps
            ).items()
        }

    rain = _span(12, 120, 12)
    return [
        # ECMWF makes these summaries for 00 and 12 UTC only.
        FileSpec(
            "ens_prob_precip_d1-d5.grib2",
            e,
            (240,),
            ep,
            _ecmwf_wanted(RAIN_PROBS, None, "ep", _windows(120)),
            runs=main,
        ),
        FileSpec(
            "ens_prob_wave_d1-d5.grib2",
            e,
            (240,),
            _ep_urls("ifs", "waef"),
            _ecmwf_wanted(WAVE_PROBS, None, "ep", _span(12, 120, 12)),
            runs=main,
        ),
        FileSpec(
            "ens_mean_f000-f120_6h.grib2", e, (240,), ep, summary("em"), runs=main
        ),
        FileSpec(
            "ens_spread_f000-f120_6h.grib2", e, (240,), ep, summary("es"), runs=main
        ),
        # For 06 and 18 UTC the members are the only source of probabilities.
        FileSpec(
            "ens_members_tp_f012-f120_12h.grib2",
            e,
            rain,
            members,
            _ecmwf_wanted(["tp"]),
            runs=short,
        ),
        FileSpec(
            "ens_members_swh_f012-f120_12h.grib2",
            e,
            rain,
            wave_members,
            _ecmwf_wanted(["swh"]),
            runs=short,
        ),
        _tracks("ifs", "enfo", _ifs_last),
        FileSpec(
            "ens_members_sfc_f000-f144_6h.grib2",
            e,
            _span(0, 144, 6),
            members,
            _ecmwf_wanted(["2t", "10u", "10v", "10fg", "msl", "tp"]),
            full=True,
        ),
        FileSpec(
            "ens_prob_precip_to_d15.grib2",
            e,
            (240, 360),
            ep,
            _ecmwf_wanted(RAIN_PROBS, None, "ep", _windows(360)[9:]),
            runs=main,
            full=True,
        ),
    ]


def _ecmwf_aifs() -> list[FileSpec]:
    e = ECMWF_HOSTS
    oper = _ecmwf_urls("aifs-single", "oper", "fc")
    wave = _ecmwf_urls("aifs-single", "wave", "fc")
    sfc = _ecmwf_wanted(AIFS_SFC)
    pl = _ecmwf_wanted(AIFS_PL, LEVELS)
    sea = _ecmwf_wanted(["swh", "mwd", "mwp"])
    return [
        FileSpec("msl_f024.grib2", e, (24,), oper, _ecmwf_wanted(["msl"])),
        FileSpec(
            "sfc_f024.grib2",
            e,
            (24,),
            oper,
            _ecmwf_wanted(["2t", "msl", "10u", "10v", "skt"]),
        ),
        FileSpec(
            "pl_f024.grib2",
            e,
            (24,),
            oper,
            _ecmwf_wanted(["gh", "t", "u", "v"], SNAPSHOT_LEVELS),
        ),
        FileSpec("sfc_f000-f120_6h.grib2", e, _span(0, 120, 6), oper, sfc),
        FileSpec("pl_f000-f120_12h.grib2", e, _span(0, 120, 12), oper, pl),
        FileSpec("wave_f000-f120_6h.grib2", e, _span(0, 120, 6), wave, sea),
        _tracks("aifs-single", "oper", lambda _hour: 360),
        FileSpec("sfc_f126-f360_6h.grib2", e, _span(126, 360, 6), oper, sfc, full=True),
        FileSpec("pl_f132-f360_12h.grib2", e, _span(132, 360, 12), oper, pl, full=True),
        FileSpec(
            "wave_f126-f360_6h.grib2", e, _span(126, 360, 6), wave, sea, full=True
        ),
    ]


def _ecmwf_aifs_ens() -> list[FileSpec]:
    e = ECMWF_HOSTS
    ep = _ep_urls("aifs-ens", "enfo")
    control = _ecmwf_urls("aifs-ens", "enfo", "cf")
    members = _ecmwf_urls("aifs-ens", "enfo", "pf")
    sfc = _ecmwf_wanted(AIFS_SFC)
    pl = _ecmwf_wanted(AIFS_ENS_PL, LEVELS)
    steps = _span(0, 120, 6)
    mean = ["2t", "msl", "10si", "100si"]
    return [
        FileSpec(
            "aifs_ens_mean_f000-f120_6h.grib2",
            e,
            (240,),
            ep,
            _ecmwf_wanted(mean, None, "em", steps),
        ),
        FileSpec(
            "aifs_ens_spread_f000-f120_6h.grib2",
            e,
            (240,),
            ep,
            _ecmwf_wanted(mean, None, "es", steps),
        ),
        FileSpec(
            "aifs_ens_prob_precip_d1-d5.grib2",
            e,
            (240,),
            ep,
            _ecmwf_wanted(RAIN_PROBS, None, "ep", _windows(120)),
        ),
        FileSpec(
            "aifs_ens_prob_wave_d1-d5.grib2",
            e,
            (240,),
            _ep_urls("aifs-ens", "waef"),
            _ecmwf_wanted(WAVE_PROBS, None, "ep", _span(12, 120, 12)),
        ),
        FileSpec("aifs_ens_cf_sfc_f000-f120_6h.grib2", e, steps, control, sfc),
        FileSpec(
            "aifs_ens_cf_pl_f000-f120_12h.grib2", e, _span(0, 120, 12), control, pl
        ),
        _tracks("aifs-ens", "enfo", lambda _hour: 360),
        FileSpec(
            "aifs_ens_cf_sfc_f126-f360_6h.grib2",
            e,
            _span(126, 360, 6),
            control,
            sfc,
            full=True,
        ),
        FileSpec(
            "aifs_ens_members_sfc_f000-f120_6h.grib2",
            e,
            steps,
            members,
            _ecmwf_wanted(["2t", "10u", "10v", "msl", "tp"]),
            full=True,
        ),
    ]


# ── NOAA ──────────────────────────────────────────────────────────────────────


def _noaa_wanted(patterns: dict[str, str]) -> dict[str, Callable[[dict], bool]]:
    """``patterns``: label to a regular expression on ``VAR:level:time``."""

    def test(pattern: str) -> Callable[[dict], bool]:
        compiled = re.compile(pattern)
        return lambda line: compiled.match(line["text"]) is not None

    return {label: test(pattern) for label, pattern in patterns.items()}


# GFS gives rain twice: since the run began, and since the last 6-hour mark.
# Only the first is taken, because readers such as cfgrib mix the two up.
_SINCE_START = r":0-\d+ (?:hour|day) acc"
_NOW = r":(?:anl|\d+ hour fcst)"
_COLUMN = r"entire atmosphere \(considered as a single layer\)"

GFS_SFC = {
    "TMP 2 m": r"TMP:2 m above ground:",
    "DPT 2 m": r"DPT:2 m above ground:",
    "SPFH 2 m": r"SPFH:2 m above ground:",
    "TMP surface": r"TMP:surface:",
    "UGRD 10 m": r"UGRD:10 m above ground:",
    "VGRD 10 m": r"VGRD:10 m above ground:",
    "GUST": r"GUST:surface:",
    "VIS": r"VIS:surface:",
    "PRMSL": r"PRMSL:mean sea level:",
    "PRES surface": r"PRES:surface:",
    "APCP": rf"APCP:surface{_SINCE_START}",
    "ACPCP": rf"ACPCP:surface{_SINCE_START}",
    "WATR": r"WATR:surface:",
    "PWAT": rf"PWAT:{_COLUMN}:",
    "TCDC": rf"TCDC:entire atmosphere{_NOW}",
    "LCDC": rf"LCDC:low cloud layer{_NOW}",
    "MCDC": rf"MCDC:middle cloud layer{_NOW}",
    "HCDC": rf"HCDC:high cloud layer{_NOW}",
    "LHTFL": r"LHTFL:surface:",
    "SHTFL": r"SHTFL:surface:",
    "ULWRF top": r"ULWRF:top of atmosphere:",
    "DSWRF": r"DSWRF:surface:",
    "DLWRF": r"DLWRF:surface:",
    "HPBL": r"HPBL:surface:",
    "CAPE": r"CAPE:surface:",
    "CIN": r"CIN:surface:",
    "LFTX": r"LFTX:surface:",
    "4LFTX": r"4LFTX:surface:",
}


def _levels_pattern(levels: Iterable[int]) -> str:
    return f"(?:{'|'.join(str(level) for level in levels)}) mb:"


def _noaa_pl(params: str, levels: Iterable[int]) -> dict[str, str]:
    return {p: rf"{p}:{_levels_pattern(levels)}" for p in params.split()}


def _noaa_gfs() -> list[FileSpec]:
    def atmos(run: datetime, step: int) -> list[str]:
        return [
            f"gfs.{run:%Y%m%d}/{run:%H}/atmos/gfs.t{run:%H}z.pgrb2.0p25.f{step:03d}"
        ]

    def wave(run: datetime, step: int) -> list[str]:
        return [
            f"gfs.{run:%Y%m%d}/{run:%H}/wave/gridded/"
            f"gfswave.t{run:%H}z.global.0p25.f{step:03d}.grib2"
        ]

    g = GFS_HOSTS
    sfc = _noaa_wanted(GFS_SFC)
    pl = _noaa_wanted(_noaa_pl("HGT TMP UGRD VGRD VVEL SPFH RH ABSV", LEVELS))
    # DIRPW is the wave direction; WDIR in the same file is the wind direction.
    sea = _noaa_wanted({p: rf"{p}:surface:" for p in ("HTSGW", "DIRPW", "PERPW")})
    radar = _noaa_wanted({"REFC": r"REFC:entire atmosphere:"})
    snapshot = {k: GFS_SFC[k] for k in ("TMP 2 m", "PRMSL", "UGRD 10 m", "VGRD 10 m")}
    base, late = _span(0, 120, 3), _span(123, 384, 3)
    return [
        FileSpec(
            "msl_f024.grib2",
            g,
            (24,),
            atmos,
            _noaa_wanted({"PRMSL": GFS_SFC["PRMSL"]}),
        ),
        FileSpec("sfc_f024.grib2", g, (24,), atmos, _noaa_wanted(snapshot)),
        FileSpec(
            "pl_f024.grib2",
            g,
            (24,),
            atmos,
            _noaa_wanted(_noaa_pl("HGT TMP UGRD VGRD", SNAPSHOT_LEVELS)),
        ),
        FileSpec("wave_f024.grib2", g, (24,), wave, sea),
        FileSpec("sfc_f000-f120_3h.grib2", g, base, atmos, sfc),
        FileSpec("refc_f000-f120_3h.grib2", g, base, atmos, radar),
        FileSpec("pl_f000-f120_12h.grib2", g, _span(0, 120, 12), atmos, pl),
        FileSpec("wave_f000-f120_3h.grib2", g, base, wave, sea),
        FileSpec("sfc_f123-f384_3h.grib2", g, late, atmos, sfc, full=True),
        FileSpec(
            "pl_f132-f384_12h.grib2", g, _span(132, 384, 12), atmos, pl, full=True
        ),
        FileSpec("wave_f123-f384_3h.grib2", g, late, wave, sea, full=True),
    ]


GEFS_SFC = {
    label: GFS_SFC[label]
    for label in (
        "TMP 2 m",
        "DPT 2 m",
        "UGRD 10 m",
        "VGRD 10 m",
        "GUST",
        "VIS",
        "PRMSL",
        "PRES surface",
        "PWAT",
        "ULWRF top",
        "SHTFL",
        "LHTFL",
        "DSWRF",
        "DLWRF",
        "CAPE",
        "CIN",
    )
} | {
    "RH 2 m": r"RH:2 m above ground:",
    # Rain since the last 6-hour mark; the GEFS has no running total.
    "APCP": r"APCP:surface:",
    "TCDC": r"TCDC:entire atmosphere:",
}
GEFS_MEMBERS = ("c00", *(f"p{n:02d}" for n in range(1, 31)))


def _noaa_gefs() -> list[FileSpec]:
    def atmos(
        members: Iterable[str], folder: str = "pgrb2sp25", tail: str = "pgrb2s.0p25"
    ) -> Callable[[datetime, int], list[str]]:
        names = tuple(members)
        return lambda run, step: [
            f"gefs.{run:%Y%m%d}/{run:%H}/atmos/{folder}/"
            f"ge{name}.t{run:%H}z.{tail}.f{step:03d}"
            for name in names
        ]

    def wave(run: datetime, step: int) -> list[str]:
        return [
            f"gefs.{run:%Y%m%d}/{run:%H}/wave/gridded/"
            f"gefs.wave.t{run:%H}z.mean.global.0p25.f{step:03d}.grib2"
        ]

    half_degree = ("pgrb2ap5", "pgrb2a.0p50")
    g = GEFS_HOSTS
    sfc = _noaa_wanted(GEFS_SFC)
    pl = _noaa_wanted(
        _noaa_pl("HGT TMP UGRD VGRD RH", (1000, 925, 850, 700, 500, 250, 200))
    )
    sea = _noaa_wanted({p: rf"{p}:surface:" for p in ("HTSGW", "DIRPW", "PERPW")})
    base, late = _span(0, 120, 6), _span(126, 240, 6)
    return [
        FileSpec("gefs_mean_f000-f120_6h.grib2", g, base, atmos(["avg"]), sfc),
        FileSpec("gefs_spread_f000-f120_6h.grib2", g, base, atmos(["spr"]), sfc),
        FileSpec(
            "gefs_mean_pl_f000-f120_12h.grib2",
            g,
            _span(0, 120, 12),
            atmos(["avg"], *half_degree),
            pl,
        ),
        FileSpec("gefs_mean_wave_f000-f120_6h.grib2", g, base, wave, sea),
        FileSpec(
            "gefs_members_apcp_f006-f120_6h.grib2",
            g,
            _span(6, 120, 6),
            atmos(GEFS_MEMBERS),
            _noaa_wanted({"APCP": GEFS_SFC["APCP"]}),
        ),
        FileSpec(
            "gefs_mean_f126-f240_6h.grib2", g, late, atmos(["avg"]), sfc, full=True
        ),
        FileSpec(
            "gefs_spread_f126-f240_6h.grib2", g, late, atmos(["spr"]), sfc, full=True
        ),
        FileSpec(
            "gefs_members_sfc_f000-f120_6h.grib2",
            g,
            base,
            atmos(GEFS_MEMBERS),
            _noaa_wanted(
                {k: GFS_SFC[k] for k in ("TMP 2 m", "UGRD 10 m", "VGRD 10 m", "PRMSL")}
            ),
            full=True,
        ),
    ]


def _noaa_gefs_aerosol() -> list[FileSpec]:
    """Dust and other particles. One member of the GEFS, to 120 h."""

    def urls(run: datetime, step: int) -> list[str]:
        return [
            f"gefs.{run:%Y%m%d}/{run:%H}/chem/pgrb2ap25/"
            f"gefs.chem.t{run:%H}z.a2d_0p25.f{step:03d}.grib2"
        ]

    column = r"entire atmosphere:[^:]*:aerosol="
    wave = r":[^:]*:aerosol_wavelength >=5\.45e-07"
    wanted = {
        "AOTK dust 550 nm": rf"AOTK:{column}Dust dry{wave}",
        "AOTK total 550 nm": rf"AOTK:{column}Total aerosol{wave}",
        "PM2.5 dust": r"PMTF:surface:[^:]*:aerosol=Dust dry",
        "PM10 dust": r"PMTC:surface:[^:]*:aerosol=Dust dry",
        "PM2.5 total": r"PMTF:surface:[^:]*:aerosol=Total aerosol",
        "PM10 total": r"PMTC:surface:[^:]*:aerosol=Total aerosol",
    }
    return [
        FileSpec(
            "dust_f000-f120_3h.grib2",
            GEFS_HOSTS[:1],
            _span(0, 120, 3),
            urls,
            _noaa_wanted(wanted),
        )
    ]


def _noaa_aigfs() -> list[FileSpec]:
    """NOAA's own AI model, trained from GraphCast."""

    def urls(kind: str) -> Callable[[datetime, int], list[str]]:
        return lambda run, step: [
            f"aigfs.{run:%Y%m%d}/{run:%H}/model/atmos/grib2/"
            f"aigfs.t{run:%H}z.{kind}.f{step:03d}.grib2"
        ]

    names = ("TMP 2 m", "DPT 2 m", "TMP surface", "UGRD 10 m", "VGRD 10 m")
    sfc = _noaa_wanted(
        {k: GFS_SFC[k] for k in (*names, "PRMSL", "PRES surface", "APCP")}
        | {
            "UGRD 100 m": r"UGRD:100 m above ground:",
            "VGRD 100 m": r"VGRD:100 m above ground:",
        }
    )
    pl = _noaa_wanted(_noaa_pl("HGT TMP UGRD VGRD VVEL SPFH", LEVELS))
    h = NOAA_AI_HOSTS
    return [
        FileSpec("sfc_f000-f120_6h.grib2", h, _span(0, 120, 6), urls("sfc"), sfc),
        FileSpec("pl_f000-f120_12h.grib2", h, _span(0, 120, 12), urls("pres"), pl),
        FileSpec(
            "sfc_f126-f384_6h.grib2", h, _span(126, 384, 6), urls("sfc"), sfc, full=True
        ),
    ]


HAFS_SFC = {
    "PRMSL": r"PRMSL:mean sea level:",
    "UGRD 10 m": GFS_SFC["UGRD 10 m"],
    "VGRD 10 m": GFS_SFC["VGRD 10 m"],
    "GUST 10 m": r"GUST:10 m above ground:",
    "WIND 10 m max": r"WIND:10 m above ground:",
    "APCP": GFS_SFC["APCP"],
    "PWAT": GFS_SFC["PWAT"],
    "REFC": r"REFC:entire atmosphere",
}


def _noaa_hafs(storms: Iterable[str]) -> list[FileSpec]:
    """NOAA's hurricane model: one set of files for each storm it follows."""

    def path(storm: str, tail: str) -> Callable[[datetime, int], list[str]]:
        return lambda run, step: [
            f"hfsa/{run:%Y%m%d}/{run:%H}/{storm}.{run:%Y%m%d%H}.hfsa."
            + tail.format(step=step)
        ]

    specs = []
    for storm in storms:
        specs += [
            FileSpec(
                f"{storm}_track.atcf",
                HAFS_HOSTS,
                (0,),
                path(storm, "trak.atcfunix"),
                {},
                whole_file=True,
            ),
            FileSpec(
                f"{storm}_sfc_f000-f126_6h.grib2",
                HAFS_HOSTS,
                _span(0, 126, 6),
                path(storm, "parent.atm.f{step:03d}.grb2"),
                _noaa_wanted(HAFS_SFC),
            ),
        ]
    return specs


def _nhc_tracks(storms: Iterable[str]) -> list[FileSpec]:
    """Tracks from the National Hurricane Center, as ATCF text files.

    ``a`` files hold the forecasts of every model, and the official one under
    the name OFCL. ``b`` files hold where the storm has been.
    """
    return [
        FileSpec(name, NHC_HOSTS, (0,), lambda _r, _s, p=path: [p], {}, whole_file=True)
        for storm in storms
        for name, path in (
            (f"a{storm}.dat.gz", f"aid_public/a{storm}.dat.gz"),
            (f"b{storm}.dat", f"btk/b{storm}.dat"),
        )
    ]


# ── One file per field: DWD, Met Office, Canada ───────────────────────────────


def _parts_spec(
    name: str,
    hosts: tuple[str, ...],
    steps: tuple[int, ...],
    parts: dict[str, str],
    **settings: object,
) -> FileSpec:
    """``parts`` are paths with ``{run}``, ``{step}`` and ``{valid}`` to fill in."""
    late = settings.get("not_at_start", ())

    def urls(run: datetime, step: int) -> list[str]:
        valid = run + timedelta(hours=step)
        return [
            path.format(run=run, step=step, valid=valid)
            for label, path in parts.items()
            if step or label not in late
        ]

    wanted = dict.fromkeys(parts, lambda _line: False)
    return FileSpec(name, hosts, steps, urls, wanted, parts=parts, **settings)


_DWD_TAIL = "r/{run:%Y-%m-%dT%H}%3A00/s/PT{step:03d}H00M.grib2"


def _dwd_parts(model: str, fields: str) -> dict[str, str]:
    return {f: f"{model}/p/{f}/{_DWD_TAIL}" for f in fields.split()}


def _dwd_icon() -> list[FileSpec]:
    """German global model on 13 km triangles, saved here on a 0.125 degree grid."""
    sfc = _dwd_parts(
        "icon",
        "T_2M TD_2M T_G U_10M V_10M VMAX_10M PMSL TOT_PREC RAIN_CON "
        "CLCT CLCL CLCM CLCH TQV CAPE_ML",
    )
    pl = {
        f"{f} {level} hPa": f"icon/p/{f}/lvt1/100/lv1/{level * 100}/{_DWD_TAIL}"
        for f in ("T", "U", "V", "FI", "RELHUM")
        for level in (925, 850, 700, 500, 250)
    }
    d = DWD_HOSTS
    late = {"not_at_start": ("VMAX_10M",)}
    return [
        _parts_spec("sfc_f000-f120_6h.grib2", d, _span(0, 120, 6), sfc, **late),
        _parts_spec("pl_f000-f120_12h.grib2", d, _span(0, 120, 12), pl, full=True),
        _parts_spec(
            "sfc_f126-f180_6h.grib2",
            d,
            _span(126, 180, 6),
            sfc,
            runs=(0, 12),
            full=True,
        ),
    ]


def _dwd_icon_art() -> list[FileSpec]:
    """German dust forecast on 26 km triangles, saved here on 0.25 degrees."""
    parts = _dwd_parts("icon-art", "TAOD_DUST DUST_TOTAL_MC_VI")
    # Model level 120 is the one next to the ground.
    parts["DUST_TOTAL_MC ground"] = (
        f"icon-art/p/DUST_TOTAL_MC/lvt1/150/lv1/120/{_DWD_TAIL}"
    )
    name = "dust_f000-f120_6h.grib2"
    return [
        _parts_spec(name, DWD_HOSTS, _span(0, 120, 6), parts),
        _parts_spec(
            "dust_f126-f180_6h.grib2",
            DWD_HOSTS,
            _span(126, 180, 6),
            parts,
            runs=(0, 12),
            full=True,
        ),
    ]


def _dwd_aicon() -> list[FileSpec]:
    """DWD's AI model."""
    parts = _dwd_parts("aicon", "T_2M RELHUM_2M U_10M V_10M PMSL TOT_PREC")
    return [_parts_spec("sfc_f006-f120_6h.grib2", DWD_HOSTS, _span(6, 120, 6), parts)]


# Met Office file name to the GRIB name that it is saved under.
UKMO_NAMES = {
    "temperature_at_screen_level": "2t",
    "temperature_of_dew_point_at_screen_level": "2d",
    "pressure_at_mean_sea_level": "msl",
    "wind_speed_at_10m": "10si",
    "wind_direction_at_10m": "10wdir",
    "wind_gust_at_10m": "gust",
    "cloud_amount_of_total_cloud": "tcc",
    "visibility_at_screen_level": "vis",
    "CAPE_surface": "cape",
    "precipitation_accumulation": "tp",
    "rainfall_accumulation": "tp",
}


def _ukmo_parts(folder: str, names: Iterable[str], period: str = "") -> dict[str, str]:
    valid = "{valid:%Y%m%dT%H00Z}-PT{step:04d}H00M-"
    return {n: f"{folder}/{valid}{n}{period}.nc" for n in names}


def _ukmo_global() -> list[FileSpec]:
    """UK Met Office global model, 10 km. Twice daily to 120 h, else to 66 h."""
    folder = "global-deterministic-10km/{run:%Y%m%dT%H00Z}"
    names = [n for n in UKMO_NAMES if not n.endswith("accumulation")]
    sfc = _ukmo_parts(folder, names)
    u, main, short = UKMO_HOSTS, (0, 12), (6, 18)
    rain = ["precipitation_accumulation"]
    hourly = _ukmo_parts(folder, rain, "-PT01H")
    slower = _ukmo_parts(folder, rain, "-PT03H")
    return [
        _parts_spec("sfc_f000-f120_6h.grib2", u, _span(0, 120, 6), sfc, runs=main),
        _parts_spec("sfc_f000-f066_6h.grib2", u, _span(0, 66, 6), sfc, runs=short),
        _parts_spec("rain_f001-f054_1h.grib2", u, _span(1, 54, 1), hourly),
        _parts_spec("rain_f057-f120_3h.grib2", u, _span(57, 120, 3), slower, runs=main),
        _parts_spec("rain_f057-f066_3h.grib2", u, _span(57, 66, 3), slower, runs=short),
    ]


def _ukmo_ens() -> list[FileSpec]:
    """UK Met Office ensemble (MOGREPS-G), 18 members at 20 km, about 11 h late."""
    folder = "global-ensemble/{run:%Y/%m/%d}/T{run:%H00Z}"
    u = UKMO_ENS_HOSTS
    return [
        _parts_spec(
            "members_rain_f001-f120_1h.grib2",
            u,
            _span(1, 120, 1),
            _ukmo_parts(folder, ["rainfall_accumulation"], "-PT01H"),
        ),
        _parts_spec(
            "members_wind_f012-f120_12h.grib2",
            u,
            _span(12, 120, 12),
            _ukmo_parts(folder, ["wind_speed_at_10m"]),
        ),
    ]


def _canada_gdps() -> list[FileSpec]:
    """Canadian global model, 15 km, 00 and 12 UTC."""
    tail = "_LatLon0.15_PT{step:03d}H.grib2"
    folder = "{run:%Y%m%d}/WXO-DD/model_gdps/15km/{run:%H}/{step:03d}/"
    names = [
        "AirTemp_AGL-2m",
        "DewPointDepression_AGL-2m",
        "WindU_AGL-10m",
        "WindV_AGL-10m",
        "WindGust_AGL-10m",
        "Pressure_MSL",
        "Precip-Accum_Sfc",
        "TotalCloudCover_Sfc",
        "CAPE_EAtm",
    ]
    parts = {n: folder + "{run:%Y%m%dT%HZ}_MSC_GDPS_" + n + tail for n in names}
    late = ("WindGust_AGL-10m", "Precip-Accum_Sfc")
    settings = {"runs": (0, 12), "not_at_start": late}
    c = CANADA_HOSTS
    return [
        _parts_spec("sfc_f000-f120_6h.grib2", c, _span(0, 120, 6), parts, **settings),
        _parts_spec(
            "sfc_f126-f240_6h.grib2",
            c,
            _span(126, 240, 6),
            parts,
            full=True,
            **settings,
        ),
    ]


def _canada_geps() -> list[FileSpec]:
    """Canadian ensemble: each file holds one field for all members."""
    folder = "{run:%Y%m%d}/WXO-DD/ensemble/geps/grib2/raw/{run:%H}/{step:03d}/"
    tail = "_latlon0p5x0p5_{run:%Y%m%d%H}_P{step:03d}_allmbrs.grib2"
    parts = {
        n: folder + "CMC_geps-raw_" + n + tail for n in ("APCP_SFC_0", "WIND_TGL_10")
    }
    name = "members_f012-f120_12h.grib2"
    return [
        _parts_spec(name, CANADA_HOSTS, _span(12, 120, 12), parts, runs=(0, 12)),
    ]


# ── Copernicus: needs a free account ──────────────────────────────────────────

CAMS_FIELDS = (
    "dust_aerosol_optical_depth_550nm",
    "total_aerosol_optical_depth_550nm",
    "particulate_matter_2.5um",
    "particulate_matter_10um",
)


def _cams_dust() -> list[FileSpec]:
    """European dust and particles, 0.4 degrees, 00 and 12 UTC, to 120 h."""
    return [
        FileSpec(
            "dust_f000-f120_3h.grib2",
            (CAMS_URL,),
            _span(0, 120, 3),
            lambda _run, _step: [],
            dict.fromkeys(CAMS_FIELDS, lambda _line: False),
            runs=(0, 12),
            cams=True,
        )
    ]


# These follow storms, so their files are known only once the run is chosen.
def _noaa_gfs_wave() -> list[FileSpec]:
    """Wind sea and up to three swells, each with height, period and direction.

    The Atlantic grid, about 18 km, west of 50 W. The files of ``noaa_gfs`` have
    only the total height, which hides a long swell under a short wind sea.
    """

    def urls(run: datetime, step: int) -> list[str]:
        return [
            f"gfs.{run:%Y%m%d}/{run:%H}/wave/gridded/"
            f"gfswave.t{run:%H}z.atlocn.0p16.f{step:03d}.grib2"
        ]

    names = "HTSGW PERPW DIRPW WVHGT WVPER WVDIR UGRD VGRD"
    wanted = _noaa_wanted(
        {name: rf"{name}:surface:" for name in names.split()}
        | {
            f"{name} {n}": rf"{name}:{n} in sequence:"
            for name in ("SWELL", "SWPER", "SWDIR")
            for n in (1, 2, 3)
        }
    )
    g = GFS_HOSTS
    return [
        FileSpec("swell_f000-f120_3h.grib2", g, _span(0, 120, 3), urls, wanted),
        FileSpec(
            "swell_f123-f384_3h.grib2", g, _span(123, 384, 3), urls, wanted, full=True
        ),
    ]


WAVE_CHANCES = {"HTSGW": (1, 2, 3, 4), "PERPW": (9, 11, 13, 15)}


def _noaa_gefs_wave() -> list[FileSpec]:
    """Chance of high or long waves from 31 members, to 10 days."""

    def urls(names: Iterable[str]) -> Callable[[datetime, int], list[str]]:
        members = tuple(names)
        return lambda run, step: [
            f"gefs.{run:%Y%m%d}/{run:%H}/wave/gridded/"
            f"gefs.wave.t{run:%H}z.{name}.global.0p25.f{step:03d}.grib2"
            for name in members
        ]

    chances = _noaa_wanted(
        {
            f"{name} above {limit}": rf"{name}:surface:[^:]*:prob >{limit}:"
            for name, limits in WAVE_CHANCES.items()
            for limit in limits
        }
    )
    height = _noaa_wanted({"HTSGW": r"HTSGW:surface:"})
    swell = {
        f"{name} {n}": rf"{name}:{n} in sequence:"
        for name in ("SWELL", "SWPER", "SWDIR")
        for n in (1, 2)
    }
    g, steps = GEFS_HOSTS, _span(0, 240, 6)
    return [
        FileSpec("wave_chance_f000-f240_6h.grib2", g, steps, urls(["prob"]), chances),
        FileSpec("wave_mean_f000-f240_6h.grib2", g, steps, urls(["mean"]), height),
        FileSpec("wave_spread_f000-f240_6h.grib2", g, steps, urls(["spread"]), height),
        FileSpec(
            "wave_members_f000-f240_12h.grib2",
            g,
            _span(0, 240, 12),
            urls(GEFS_MEMBERS),
            height | _noaa_wanted(swell),
            full=True,
        ),
    ]


def _noaa_stofs() -> list[FileSpec]:
    """Tide and storm surge at places on the coast, every 6 minutes to 180 h.

    Grenada's place is Prickly Bay. The maps on a regular grid stop at Puerto
    Rico, and the files with every point of the model are 10 GB and more.
    """
    folder = "stofs_2d_glo.{run:%Y%m%d}/stofs_2d_glo.t{run:%H}z.points."
    names = {"water level": "cwl", "tide": "htp", "surge": "swl"}
    parts = {name: f"{folder}{short}.nc" for name, short in names.items()}
    spec = _parts_spec("water_level_points.nc", STOFS_HOSTS, (0,), parts)
    return [replace(spec, points=True)]


# Whole months after the month in which the run starts.
CFS_MONTHS = tuple(range(1, 10))
CFS_DAYS = 45


def _month(start: datetime, ahead: int) -> str:
    months = start.year * 12 + start.month - 1 + ahead
    return f"{months // 12}{months % 12 + 1:02d}"


def _noaa_cfs() -> list[FileSpec]:
    """Weeks to months ahead: monthly means, and 6-hourly values to 45 days."""

    def monthly(kind: str) -> Callable[[datetime, int], list[str]]:
        return lambda run, ahead: [
            f"cfs.{run:%Y%m%d}/{run:%H}/monthly_grib_01/"
            f"{kind}.01.{run:%Y%m%d%H}.{_month(run, ahead)}.avrg.grib.grb2"
        ]

    def series(
        names: Iterable[str], members: Iterable[int]
    ) -> Callable[[datetime, int], list[str]]:
        pairs = [(name, member) for member in members for name in names]
        return lambda run, _: [
            f"cfs.{run:%Y%m%d}/{run:%H}/time_grib_{member:02d}/"
            f"{name}.{member:02d}.{run:%Y%m%d%H}.daily.grb2"
            for name, member in pairs
        ]

    def to_day_45(patterns: dict[str, str]) -> dict[str, Callable[[dict], bool]]:
        """A series file has every hour to 10 months in one file."""

        def early(line: dict) -> bool:
            hour = re.search(r":(\d+) hour fcst", line["text"])
            return hour is not None and int(hour[1]) <= CFS_DAYS * 24

        return {
            label: lambda line, matches=matches: matches(line) and early(line)
            for label, matches in _noaa_wanted(patterns).items()
        }

    surface = _noaa_wanted(
        {
            "PRATE": r"PRATE:surface:",
            "TMP 2 m": r"TMP:2 m above ground:",
            "TMAX 2 m": r"TMAX:2 m above ground:",
            "TMIN 2 m": r"TMIN:2 m above ground:",
            "TMP surface": r"TMP:surface:",
            "SOILW 0-0.1 m": r"SOILW:0-0\.1 m below ground:",
            "PWAT": rf"PWAT:{_COLUMN}:",
            "wind 10 m": r"UGRD:10 m above ground:",
        }
    )
    upper = _noaa_wanted(
        {
            "PRMSL": r"PRMSL:mean sea level:",
            "HGT": r"HGT:(?:200|500|850) mb:",
            "wind": r"UGRD:(?:200|850) mb:",
            "VPOT": r"VPOT:200 mb:",
        }
    )
    daily = {
        "PRATE": r"PRATE:surface:",
        "TMP 2 m": r"TMP:2 m above ground:",
        "UGRD": r"UGRD:(?:200|850) mb:",
        "VGRD": r"VGRD:(?:200|850) mb:",
        "VPOT": r"VPOT:200 mb:",
    }
    h, last = CFS_HOSTS, (CFS_DAYS * 24,)
    names = ("prate", "tmp2m", "wnd850", "wnd200", "chi200")
    return [
        FileSpec("monthly_sfc_m1-m9.grib2", h, CFS_MONTHS, monthly("flxf"), surface),
        FileSpec("monthly_pl_m1-m9.grib2", h, CFS_MONTHS, monthly("pgbf"), upper),
        FileSpec(
            "daily_rain_members_d1-d45.grib2",
            h,
            last,
            series(["prate"], range(1, 5)),
            to_day_45({"PRATE": daily["PRATE"]}),
        ),
        FileSpec("daily_d1-d45.grib2", h, last, series(names, [1]), to_day_45(daily)),
    ]


# In the folder of December 2026; "NMME" is the mean of the others. NASA_GEOS5v2 has
# been absent since November 2026.
NMME_MODELS = (
    "NMME",
    "CFSv2",
    "CanESM5",
    "GEM5.2_NEMO",
    "NCAR_CCSM4",
    "NCAR_CESM1",
)
NMME_DAY = 8  # the folder of each month is named after its 8th, at 00 UTC


def _noaa_nmme() -> list[FileSpec]:
    """How far each coming month is from normal, from five seasonal models.

    New once a month. The files are small and global, and are kept as they are.
    """

    def urls(model: str, name: str) -> Callable[[datetime, int], list[str]]:
        return lambda run, _: [
            f"ENSMEAN/{run:%Y%m%d%H}/{model}.{name}.{run:%Y%m}.ENSMEAN.anom.nc"
        ]

    return [
        FileSpec(
            f"{model}.{name}.anom.nc",
            NMME_HOSTS,
            (0,),
            urls(model, name),
            {name: lambda _: True},
            runs=(0,),
            whole_file=True,
        )
        for model in NMME_MODELS
        for name in ("prate", "tmp2m", "tmpsfc")
    ]


BY_STORM: dict[str, Callable[[Iterable[str]], list[FileSpec]]] = {
    "noaa_hafs": _noaa_hafs,
    "nhc_tracks": _nhc_tracks,
}

CATALOGUE: dict[str, list[FileSpec]] = {
    "ecmwf_ifs": _ecmwf_ifs(),
    "ecmwf_ens": _ecmwf_ens(),
    "ecmwf_aifs": _ecmwf_aifs(),
    "ecmwf_aifs_ens": _ecmwf_aifs_ens(),
    "noaa_gfs": _noaa_gfs(),
    "noaa_gefs": _noaa_gefs(),
    "noaa_gefs_aerosol": _noaa_gefs_aerosol(),
    "dwd_icon_art": _dwd_icon_art(),
    "cams_dust": _cams_dust(),
    "dwd_icon": _dwd_icon(),
    "dwd_aicon": _dwd_aicon(),
    "noaa_aigfs": _noaa_aigfs(),
    "ukmo_global": _ukmo_global(),
    "ukmo_ens": _ukmo_ens(),
    "canada_gdps": _canada_gdps(),
    "canada_geps": _canada_geps(),
    "noaa_hafs": _noaa_hafs(["<storm>"]),
    "nhc_tracks": _nhc_tracks(["<storm>"]),
    "noaa_gfs_wave": _noaa_gfs_wave(),
    "noaa_gefs_wave": _noaa_gefs_wave(),
    "noaa_stofs": _noaa_stofs(),
    "noaa_cfs": _noaa_cfs(),
    "noaa_nmme": _noaa_nmme(),
}
# Short names for --models. The first six models are the ones that the analysis
# and compare notebooks read.
GROUPS: dict[str, list[str]] = {
    "all": list(CATALOGUE),
    "main": list(CATALOGUE)[:6],
    "dust": ["noaa_gefs_aerosol", "dwd_icon_art", "cams_dust"],
    "hurricane": ["noaa_hafs", "nhc_tracks"],
    "ocean": ["noaa_gfs_wave", "noaa_gefs_wave", "noaa_stofs"],
    "seasonal": ["noaa_cfs", "noaa_nmme"],
    "ai": ["ecmwf_aifs", "ecmwf_aifs_ens", "dwd_aicon", "noaa_aigfs"],
}
# What to write beside any map or table made from the data.
SOURCES: dict[str, str] = {
    "ecmwf": "ECMWF, CC BY 4.0",
    "noaa": "NOAA, public domain",
    "nhc": "NOAA National Hurricane Center, public domain",
    "dwd": "Deutscher Wetterdienst (DWD), CC BY 4.0",
    "cams": "Copernicus Atmosphere Monitoring Service, CC BY",
    "ukmo": "British Crown copyright, the Met Office, CC BY-SA 4.0",
    "canada": "Data Source: Environment and Climate Change Canada",
}


def choose_models(names: str | Iterable[str]) -> list[str]:
    """Model names from group names, model names or both, each once."""
    chosen: list[str] = []
    for name in [names] if isinstance(names, str) else names:
        if name not in GROUPS and name not in CATALOGUE:
            known = ", ".join([*GROUPS, *CATALOGUE])
            raise ValueError(f"Unknown model {name!r}. Choose from {known}")
        chosen += GROUPS.get(name, [name])
    return list(dict.fromkeys(chosen))


@cache
def storms(model: str, run: datetime) -> tuple[str, ...]:
    """Atlantic storms, and areas being watched, that a source has for this run."""
    if model == "noaa_hafs":
        folder = f"hfsa/{run:%Y%m%d}/{run:%H}/"
        query = f"?list-type=2&prefix={quote(folder)}"
        page = _get(HAFS_HOSTS, query).decode()
        return tuple(sorted(set(re.findall(rf"<Key>{folder}(\d\dl)\.", page))))
    page = _get(NHC_HOSTS, "aid_public/").decode()
    entry = r'href="a(al\d{6})\.dat\.gz".*?(\d{4}-\d\d-\d\d \d\d:\d\d)'
    return tuple(
        storm
        for storm, changed in re.findall(entry, page)
        if datetime.strptime(changed, "%Y-%m-%d %H:%M")  # noqa: DTZ007
        >= run - timedelta(hours=6)
    )


def files_for(model: str, run: datetime, full: bool = False) -> list[FileSpec]:
    """The files a model gives for this run; ``full`` adds the long and large ones."""
    if model not in CATALOGUE:
        raise ValueError(f"Unknown model {model!r}. Choose from {', '.join(CATALOGUE)}")
    if model in BY_STORM:
        return BY_STORM[model](storms(model, run))
    return [
        spec
        for spec in CATALOGUE[model]
        if run.hour in spec.runs and (full or not spec.full)
    ]


# ── Fetching ──────────────────────────────────────────────────────────────────

_local = threading.local()


def _session() -> requests.Session:
    if not hasattr(_local, "session"):
        _local.session = requests.Session()
    return _local.session


def _get(
    hosts: tuple[str, ...], path: str, byte_range: tuple[int, int] | None = None
) -> bytes:
    """Read a file or a byte range, moving to the next source after a failure."""
    headers = {}
    if byte_range is not None:
        headers["Range"] = f"bytes={byte_range[0]}-{byte_range[1]}"
    absent: set[str] = set()
    problem = "no source answered"
    for attempt in range(ATTEMPTS):
        host = hosts[attempt % len(hosts)]
        if host in absent:
            continue
        try:
            reply = _session().get(
                f"{host}/{path}", headers=headers, timeout=TIMEOUT_SECONDS
            )
        except requests.RequestException as error:
            problem = f"{host}: {error}"
        else:
            if reply.status_code == 404:
                absent.add(host)
                if len(absent) == len(hosts):
                    break
                continue
            expected = 200 if byte_range is None else 206
            if reply.status_code == expected and (
                byte_range is None
                or len(reply.content) == byte_range[1] - byte_range[0] + 1
            ):
                return reply.content
            problem = f"{host}: status {reply.status_code}"
        time.sleep(min(2**attempt * 0.5, 8))
    if absent:
        # A source that says 404 is believed even if another one is unreachable.
        raise NotPublishedError(path)
    raise ConnectionError(f"Could not read {path} ({problem})")


def _index_path(path: str) -> str:
    return f"{path[:-6]}.index" if "/0p25/" in path else f"{path}.idx"


@cache
def _index(hosts: tuple[str, ...], path: str) -> tuple[dict, ...]:
    text = _get(hosts, _index_path(path)).decode()
    return tuple(parse_index(text))


def parse_index(text: str) -> Iterator[dict]:
    """Read an ECMWF (JSON lines) or NOAA (colon separated) index."""
    lines = [line for line in text.splitlines() if line.strip()]
    if lines and lines[0].startswith("{"):
        yield from _ecmwf_index([json.loads(line) for line in lines])
        return
    offsets = [int(line.split(":")[1]) for line in lines]
    # Two fields can share one message (UGRD and VGRD in some files).
    starts = sorted(set(offsets))
    ends = dict(zip(starts, [*starts[1:], None], strict=True))
    for line, offset in zip(lines, offsets, strict=True):
        end = ends[offset]
        yield {
            "text": ":".join(line.split(":")[3:]),
            "offset": offset,
            "length": None if end is None else end - offset,
        }


def _ecmwf_index(entries: list[dict]) -> Iterator[dict]:
    """Give each entry its place in the file.

    ECMWF joins the ensemble mean, spread and probability files into one, but
    the offsets of each part start again at zero (seen 27 Dec 2026 on the
    AIFS-ENS files, at every source). Read as they are, they point at the wrong
    fields. The parts lie one after the other in the order of the index lines.
    ``check_message`` proves each field, so a new layout stops the download.
    """
    ends: dict[str, int] = {}
    for entry in entries:
        end = entry["_offset"] + entry["_length"]
        ends[entry["type"]] = max(end, ends.get(entry["type"], 0))
    starts = sorted(entry["_offset"] for entry in entries)
    overlap = len(starts) != len(set(starts))
    base: dict[str, int] = {}
    position = 0
    for kind, end in ends.items() if overlap else ():
        base[kind] = position
        position += end
    for entry in entries:
        yield entry | {
            "offset": entry["_offset"] + base.get(entry["type"], 0),
            "length": entry["_length"],
        }


def check_message(message: bytes, line: dict) -> None:
    """Stop when an ECMWF message is not the field that the index promised."""
    if "param" not in line:
        return
    handle = eccodes.codes_new_from_message(message)
    try:
        name = eccodes.codes_get(handle, "shortName")
        step = eccodes.codes_get(handle, "endStep", int)
        kind = eccodes.codes_get(handle, "type")
    finally:
        eccodes.codes_release(handle)
    expected = int(str(line["step"]).split("-")[-1])
    if (
        step != expected
        or name not in (line["param"], "unknown")
        or (kind != line["type"])
    ):
        raise ValueError(
            f"Index says {line['type']} {line['param']} at {line['step']} h, "
            f"the file has {kind} {name} at {step} h"
        )


def select(
    index: Iterable[dict], wanted: dict[str, Callable[[dict], bool]]
) -> tuple[list[dict], set[str]]:
    """The wanted index lines in file order, and the labels that matched."""
    chosen: dict[int, dict] = {}
    seen_text: set[str] = set()
    found: set[str] = set()
    for line in index:
        labels = [label for label, matches in wanted.items() if matches(line)]
        if not labels:
            continue
        found.update(labels)
        text = line.get("text")
        # GFS lists the 0-3 and 0-6 hour rain twice, once per kind of total.
        if text is not None and text in seen_text:
            continue
        if text is not None:
            seen_text.add(text)
        chosen[line["offset"]] = line
    return [chosen[offset] for offset in sorted(chosen)], found


def _ranges(lines: list[dict]) -> list[tuple[int, int | None]]:
    """Join neighbouring messages, so that fewer requests are needed."""
    joined: list[list] = []
    for line in lines:
        start, length = line["offset"], line["length"]
        end = None if length is None else start + length - 1
        if joined and joined[-1][1] is not None and joined[-1][1] + 1 == start:
            joined[-1][1] = end
        else:
            joined.append([start, end])
    return [tuple(pair) for pair in joined]


def _messages(data: bytes) -> Iterator[bytes]:
    """Split bytes into GRIB2 messages, whose length is in bytes 8 to 15."""
    position = 0
    while position < len(data):
        if data[position : position + 4] != b"GRIB":
            raise ValueError("Expected the start of a GRIB message")
        length = int.from_bytes(data[position + 8 : position + 16], "big")
        yield data[position : position + length]
        position += length


def split_fields(message: bytes) -> list[bytes]:
    """One message per field. NOAA puts both parts of the wind in one message.

    ecCodes reads only the first field of such a message. A GRIB2 message is a
    16-byte start, numbered sections (length in 4 bytes, number in 1) and "7777".
    Sections 2 to 7 may repeat; one that is left out is the same as before.
    """
    sections: dict[int, bytes] = {}
    fields = []
    position = 16
    while message[position : position + 4] != b"7777":
        length = int.from_bytes(message[position : position + 4], "big")
        number = message[position + 4]
        if length < 5 or position + length > len(message) - 4:
            raise ValueError("A GRIB message has a section of the wrong length")
        section = message[position : position + length]
        # A sixth section with 254 says: use the bitmap of the field before.
        if not (number == 6 and section[5] == 254):
            sections[number] = section
        if number == 7:
            body = b"".join(sections[n] for n in sorted(sections)) + b"7777"
            total = (16 + len(body)).to_bytes(8, "big")
            fields.append(message[:8] + total + body)
        position += length
    return fields


def cut(message: bytes, area: tuple[float, float, float, float]) -> bytes:
    """Cut a latitude-longitude message to south, west, north, east.

    A regional grid, such as a hurricane model's, is cut to the part that it
    shares with the area. The result always runs from north to south.
    """
    south, west, north, east = area
    handle = eccodes.codes_new_from_message(message)
    try:
        if eccodes.codes_get(handle, "gridType") == "regular_gg":
            _even_rows(handle, south, north)
        ni = eccodes.codes_get(handle, "Ni")
        nj = eccodes.codes_get(handle, "Nj")
        d_lon = eccodes.codes_get(handle, "iDirectionIncrementInDegrees")
        d_lat = eccodes.codes_get(handle, "jDirectionIncrementInDegrees")
        first_lat = eccodes.codes_get(handle, "latitudeOfFirstGridPointInDegrees")
        first_lon = eccodes.codes_get(handle, "longitudeOfFirstGridPointInDegrees")
        values = eccodes.codes_get_values(handle).reshape(nj, ni)
        if eccodes.codes_get(handle, "jScansPositively"):
            values = values[::-1]
            first_lat += (nj - 1) * d_lat
            eccodes.codes_set(handle, "jScansPositively", 0)
        top = max(round((first_lat - north) / d_lat), 0)
        bottom = min(round((first_lat - south) / d_lat), nj - 1)
        if ni * d_lon >= 359.9:
            left = round(((west - first_lon) % 360) / d_lon)
            width = round((east - west) / d_lon) + 1
            values = np.roll(values, -left, axis=1)
            first = 0
        else:
            offset = ((west - first_lon + 180) % 360 - 180) / d_lon
            left = first = max(round(offset), 0)
            width = min(round(offset + (east - west) / d_lon), ni - 1) - left + 1
        if bottom < top or width < 1:
            raise ValueError("The grid of this file does not touch the area")
        part = values[top : bottom + 1, first : first + width]
        start_lon = first_lon + left * d_lon
        for key, value in (
            ("Ni", width),
            ("Nj", bottom - top + 1),
            ("latitudeOfFirstGridPointInDegrees", first_lat - top * d_lat),
            ("latitudeOfLastGridPointInDegrees", first_lat - bottom * d_lat),
            ("longitudeOfFirstGridPointInDegrees", start_lon % 360),
            (
                "longitudeOfLastGridPointInDegrees",
                (start_lon + (width - 1) * d_lon) % 360,
            ),
            ("packingType", "grid_simple"),
            ("bitsPerValue", 16),
        ):
            eccodes.codes_set(handle, key, value)
        eccodes.codes_set_values(handle, part.ravel())
        return eccodes.codes_get_message(handle)
    finally:
        eccodes.codes_release(handle)


def _even_rows(handle: int, south: float, north: float) -> None:
    """Turn a Gaussian grid into a regular one with the rows from south to north.

    Its rows are evenly spaced to a thousandth of a degree away from the poles.
    """
    ni, nj = eccodes.codes_get(handle, "Ni"), eccodes.codes_get(handle, "Nj")
    lats = eccodes.codes_get_array(handle, "distinctLatitudes")
    values = eccodes.codes_get_values(handle).reshape(nj, ni)
    if lats[0] < lats[-1]:
        raise ValueError("Expected a Gaussian grid from north to south")
    rows = np.flatnonzero((lats >= south) & (lats <= north))
    if rows.size < 2 or max(abs(south), abs(north)) > 80:
        raise ValueError("A Gaussian grid can only be cut away from the poles")
    top, bottom = lats[rows[0]], lats[rows[-1]]
    eccodes.codes_set(handle, "gridType", "regular_ll")
    _set_grid(
        handle, ni, rows.size, top, 0.0, (top - bottom) / (rows.size - 1), 360 / ni
    )
    eccodes.codes_set_values(handle, values[rows].ravel())


@cache
def _nearest_cells(
    hosts: tuple[str, ...], clat: str, area: tuple[float, float, float, float]
) -> tuple[np.ndarray, int, int, float]:
    """For each point of a regular grid, the DWD triangle whose centre is nearest.

    Returns the cell numbers, the grid's columns and rows, and its spacing.
    """
    centres = []
    for path in (clat, clat.replace("/CLAT/", "/CLON/")):
        handle = eccodes.codes_new_from_message(_get(hosts, path))
        try:
            centres.append(np.radians(eccodes.codes_get_values(handle)))
        finally:
            eccodes.codes_release(handle)
    # 2,949,120 triangles of 13 km, or 737,280 of 26 km.
    spacing = 0.125 if centres[0].size > 1_000_000 else 0.25
    south, west, north, east = area
    ni = round((east - west) / spacing) + 1
    nj = round((north - south) / spacing) + 1
    lats = np.radians(north - np.arange(nj) * spacing)
    lons = np.radians(west + np.arange(ni) * spacing)
    grid = np.meshgrid(lats, lons, indexing="ij")

    def xyz(lat: np.ndarray, lon: np.ndarray) -> np.ndarray:
        flat = np.cos(lat)
        return np.column_stack(
            [
                (flat * np.cos(lon)).ravel(),
                (flat * np.sin(lon)).ravel(),
                np.sin(lat).ravel(),
            ]
        )

    _, cells = cKDTree(xyz(*centres)).query(xyz(*grid))
    return cells, ni, nj, spacing


_cells_lock = threading.Lock()
# The netCDF library crashes when two threads use it at once.
_netcdf_lock = threading.Lock()


def _set_grid(
    handle: int, ni: int, nj: int, north: float, west: float, d_lat: float, d_lon: float
) -> None:
    for key, value in (
        ("Ni", ni),
        ("Nj", nj),
        ("latitudeOfFirstGridPointInDegrees", north),
        ("latitudeOfLastGridPointInDegrees", north - (nj - 1) * d_lat),
        ("longitudeOfFirstGridPointInDegrees", west % 360),
        ("longitudeOfLastGridPointInDegrees", (west + (ni - 1) * d_lon) % 360),
        ("iDirectionIncrementInDegrees", d_lon),
        ("jDirectionIncrementInDegrees", d_lat),
        ("jScansPositively", 0),
        ("packingType", "grid_simple"),
        ("bitsPerValue", 16),
    ):
        eccodes.codes_set(handle, key, value)


def _from_triangles(
    message: bytes, spec: FileSpec, path: str, area: tuple[float, float, float, float]
) -> bytes:
    """Put a DWD field on a regular grid, by the nearest triangle."""
    clat = re.sub(r"/p/.*?/r/(.*?)/s/.*", r"/p/CLAT/r/\1/s/PT000H00M.grib2", path)
    # AICON has the grid of ICON, and does not publish the cell centres itself.
    clat = clat.replace("aicon/", "icon/")
    with _cells_lock:
        cells, ni, nj, spacing = _nearest_cells(spec.hosts, clat, area)
    handle = eccodes.codes_new_from_message(message)
    try:
        values = eccodes.codes_get_values(handle)
        if cells.max() >= values.size:
            raise ValueError(f"{path}: the grid is not the one of {clat}")
        eccodes.codes_set(handle, "gridType", "regular_ll")
        _set_grid(handle, ni, nj, area[2], area[1], spacing, spacing)
        eccodes.codes_set_values(handle, values[cells])
        return eccodes.codes_get_message(handle)
    finally:
        eccodes.codes_release(handle)


def _from_netcdf(
    data: bytes, name: str, run: datetime, area: tuple[float, float, float, float]
) -> list[bytes]:
    """Turn a Met Office file into GRIB2, one message per ensemble member."""
    with _netcdf_lock, Dataset("met-office.nc", memory=data) as file:
        lats = np.ma.filled(file["latitude"][:].astype(float), np.nan)
        lons = np.ma.filled(file["longitude"][:].astype(float), np.nan)
        rows = np.flatnonzero((lats >= area[0]) & (lats <= area[2]))
        columns = np.flatnonzero((lons >= area[1]) & (lons <= area[3]))
        field = next(
            v
            for v in file.variables.values()
            if v.dimensions[-2:] == ("latitude", "longitude")
        )
        values = field[
            ..., rows[0] : rows[-1] + 1, columns[0] : columns[-1] + 1
        ].astype(float)
        units = field.units
        end = int(file["forecast_period"][...]) / 3600
        start = end
        if "forecast_period_bnds" in file.variables:
            start = int(file["forecast_period_bnds"][0]) / 3600
        members = int(file.dimensions["realization"].size) if values.ndim == 3 else 0
    lats, lons = lats[rows], lons[columns]
    if lats[0] < lats[-1]:
        lats, values = lats[::-1], values[..., ::-1, :]
    if name == "tp":
        if units != "m":
            raise ValueError(f"Rain is in {units}, not in metres")
        values = values * 1000  # GRIB2 counts rain in kg per m2, which is mm
    elif name == "tcc":
        values = values * (100 if units == "1" else 1)
    messages = []
    for member in range(max(members, 1)):
        part = values[member] if members else values
        handle = eccodes.codes_grib_new_from_samples("regular_ll_sfc_grib2")
        try:
            eccodes.codes_set(handle, "centre", "egrr")
            total = 8 if name == "tp" else 0
            template = total + (1 if members else 0) + (2 if total and members else 0)
            eccodes.codes_set(handle, "productDefinitionTemplateNumber", template)
            eccodes.codes_set(handle, "dataDate", int(f"{run:%Y%m%d}"))
            eccodes.codes_set(handle, "dataTime", run.hour * 100)
            eccodes.codes_set(handle, "shortName", name)
            if members:
                eccodes.codes_set(handle, "perturbationNumber", member)
            step = f"{start:g}-{end:g}" if total else f"{end:g}"
            eccodes.codes_set(handle, "stepRange", step)
            d_lat, d_lon = (
                abs(axis[-1] - axis[0]) / (axis.size - 1) for axis in (lats, lons)
            )
            _set_grid(handle, lons.size, lats.size, lats[0], lons[0], d_lat, d_lon)
            if np.ma.is_masked(part):
                eccodes.codes_set(handle, "bitmapPresent", 1)
                eccodes.codes_set(handle, "missingValue", 9999)
            eccodes.codes_set_values(handle, np.ma.filled(part, 9999).ravel())
            messages.append(eccodes.codes_get_message(handle))
        finally:
            eccodes.codes_release(handle)
    return messages


def _fetch_part(
    spec: FileSpec, run: datetime, step: int, label: str, area: tuple | None
) -> tuple[bytes, int, int, set[str], str]:
    """One field from a source with a file per field; last item: what is absent."""
    path = spec.parts[label].format(
        run=run, step=step, valid=run + timedelta(hours=step)
    )
    try:
        data = _get(spec.hosts, path)
    except NotPublishedError:
        return b"", 0, 0, set(), f"{label} at {step} h"
    box = (-90.0, -180.0, 90.0, 180.0) if area is None else area
    if path.endswith(".nc"):
        output = _from_netcdf(data, UKMO_NAMES[label], run, box)
    else:
        output = list(_messages(data))
        if spec.hosts is DWD_HOSTS:  # the readers need a regular grid, also worldwide
            output = [_from_triangles(m, spec, path, box) for m in output]
        elif area is not None:
            output = [cut(m, area) for m in output]
    return b"".join(output), len(data), len(output), {label}, ""


def _fetch_points(
    spec: FileSpec, run: datetime, area: tuple | None, part: Path
) -> tuple[int, int, list[str]]:
    """Water level at the places in the area: (bytes fetched, fields, absent)."""
    south, west, north, east = area or (-90.0, -180.0, 90.0, 180.0)
    fetched, absent, columns = 0, [], {}
    for label, path in spec.parts.items():
        try:
            data = _get(spec.hosts, path.format(run=run))
        except NotPublishedError:
            absent.append(label)
            continue
        fetched += len(data)
        with _netcdf_lock, Dataset("points.nc", memory=data) as file:
            lats, lons = file["y"][:], file["x"][:]
            inside = np.flatnonzero(
                (lats >= south) & (lats <= north) & (lons >= west) & (lons <= east)
            )
            names = chartostring(file["station_name"][:])[inside]
            clock = file["time"]
            columns[label] = {
                "names": [str(name).strip() for name in names],
                "lat": lats[inside],
                "lon": lons[inside],
                "time": num2date(clock[:], clock.units.split("!")[0].strip()),
                "level": np.ma.filled(file["zeta"][:, inside].astype(float), np.nan),
            }
    if not columns:
        return fetched, 0, absent
    first = next(iter(columns.values()))
    if any(
        other["names"] != first["names"] or list(other["time"]) != list(first["time"])
        for other in columns.values()
    ):
        raise ValueError("The water level files do not have the same places or times")
    with _netcdf_lock, Dataset(part, "w") as file:
        file.source = "NOAA STOFS-2D-Global, metres above the geoid"
        file.createDimension("time", len(first["time"]))
        file.createDimension("place", len(first["names"]))
        clock = file.createVariable("time", "f8", ("time",))
        clock.units = f"seconds since {run:%Y-%m-%d %H}:00:00"
        clock[:] = date2num(first["time"], clock.units)
        file.createVariable("name", str, ("place",))[:] = np.array(
            first["names"], dtype=object
        )
        for key in ("lat", "lon"):
            file.createVariable(key, "f4", ("place",))[:] = first[key]
        for label, column in columns.items():
            level = file.createVariable(
                label.replace(" ", "_"), "f4", ("time", "place"), zlib=True
            )
            level.units = "m"
            level[:] = column["level"]
    return fetched, len(columns), absent


def _cams_key() -> str | None:
    """The person's own key, from ADS_API_KEY or from ``~/.cdsapirc``."""
    if os.environ.get("ADS_API_KEY"):
        return os.environ["ADS_API_KEY"]
    settings = Path.home() / ".cdsapirc"
    found = settings.exists() and re.search(
        r"^key:\s*(\S+)", settings.read_text(), re.MULTILINE
    )
    return found[1] if found else None


def _fetch_cams(
    spec: FileSpec, run: datetime, area: tuple | None, key: str, target: Path
) -> None:
    """Ask Copernicus to prepare the file, wait for it and save it."""
    import cdsapi

    request = {
        "variable": list(spec.wanted),
        "date": [f"{run:%Y-%m-%d}/{run:%Y-%m-%d}"],
        "time": [f"{run:%H}:00"],
        "leadtime_hour": [str(step) for step in spec.steps],
        "type": ["forecast"],
        "data_format": "grib",
    }
    if area is not None:
        south, west, north, east = area
        request["area"] = [north, west, south, east]
    client = cdsapi.Client(url=CAMS_URL, key=key, quiet=True)
    client.retrieve("cams-global-atmospheric-composition-forecasts", request).download(
        str(target)
    )


def _fetch_remote(
    spec: FileSpec, path: str, area: tuple | None
) -> tuple[bytes, int, int, set[str]]:
    """One remote file: (GRIB bytes, bytes fetched, messages, labels found)."""
    lines, found = select(_index(spec.hosts, path), spec.wanted)
    output, fetched = [], 0
    for start, end in _ranges(lines):
        if end is None:
            end = _size(spec.hosts, path) - 1
        data = _get(spec.hosts, path, (start, end))
        fetched += len(data)
        output += _messages(data)
    if len(output) != len(lines):
        raise ValueError(f"{path}: {len(lines)} fields wanted, {len(output)} read")
    for message, line in zip(output, lines, strict=True):
        check_message(message, line)
    output = [part for message in output for part in split_fields(message)]
    count = len(output)
    if area is not None:
        output = [cut(message, area) for message in output]
    return b"".join(output), fetched, count, found


def _size(hosts: tuple[str, ...], path: str) -> int:
    for host in hosts:
        try:
            reply = _session().head(f"{host}/{path}", timeout=TIMEOUT_SECONDS)
        except requests.RequestException:
            continue
        if reply.status_code == 200:
            return int(reply.headers["Content-Length"])
    raise NotPublishedError(path)


def _exists(hosts: tuple[str, ...], path: str) -> bool:
    try:
        _size(hosts, path)
    except NotPublishedError:
        return False
    return True


# ── Runs ──────────────────────────────────────────────────────────────────────


def is_complete(model: str, run: datetime, now: datetime | None = None) -> bool:
    """True when the last step of every file for this run is at a source.

    After ``LATE_HOURS`` a file that is still absent will not come, so the run
    counts when its first file is there; ``download`` then names the absent one.
    """
    now = now or datetime.now(UTC)
    age = now.replace(tzinfo=None) - run
    specs = files_for(model, run)
    if not specs:
        return False  # not a run hour of this model, or no storm to follow
    if model == "cams_dust":
        return age >= timedelta(hours=CAMS_HOURS)
    last = [
        (spec.hosts, spec.urls(run, spec.steps[-1])[-1])
        for spec in specs
        if not spec.whole_file
    ]
    if age > timedelta(hours=LATE_HOURS):
        last = last[:1]
    return all(_exists(hosts, path) for hosts, path in dict.fromkeys(last))


def recent_runs(
    model: str, count: int = 4, now: datetime | None = None
) -> list[datetime]:
    """The newest ``count`` complete runs, newest first.

    Models that follow storms give fewer runs, or none, when there is no storm.
    """
    now = now or datetime.now(UTC)
    run = now.replace(minute=0, second=0, microsecond=0, tzinfo=None)
    run -= timedelta(hours=run.hour % 6)
    found: list[datetime] = []
    if model == "nhc_tracks":
        # Each file holds every forecast of the storm so far.
        return [run] if storms(model, run) else []
    if model == "noaa_nmme":
        return _recent_months(count, run)
    for _ in range(count + 8):
        if is_complete(model, run, now):
            found.append(run)
            if len(found) == count:
                return found
        run -= timedelta(hours=6)
    if model in BY_STORM:
        return found
    raise NotPublishedError(f"Only {len(found)} complete runs of {model} found")


def _recent_months(count: int, now: datetime) -> list[datetime]:
    """The newest months of the NMME, which comes out once a month."""
    first = CATALOGUE["noaa_nmme"][0]
    found: list[datetime] = []
    for back in range(count + 2):
        run = datetime.strptime(  # noqa: DTZ007
            f"{_month(now, -back)}{NMME_DAY:02d}", "%Y%m%d"
        )
        if _exists(first.hosts, first.urls(run, 0)[0]):
            found.append(run)
            if len(found) == count:
                return found
    raise NotPublishedError(f"Only {len(found)} months of the NMME found")


def parse_run(text: str) -> datetime:
    """``2026-12-27 06`` or ``2026-12-27_06Z``."""
    cleaned = text.strip().rstrip("Zz").replace("_", " ").replace("T", " ")
    run = datetime.strptime(cleaned, "%Y-%m-%d %H")  # noqa: DTZ007
    if run.hour not in RUN_HOURS:
        raise ValueError(f"Runs start at 00, 06, 12 and 18 UTC, not {run.hour:02d}")
    return run


def choose_runs(model: str, runs: str | int | Iterable[str]) -> list[datetime]:
    """``"latest"``, a number of recent runs, or one or more dates with an hour."""
    if runs == "latest":
        return recent_runs(model, 1)
    if isinstance(runs, int) or (isinstance(runs, str) and runs.isdigit()):
        return recent_runs(model, int(runs))
    return [parse_run(r) for r in ([runs] if isinstance(runs, str) else runs)]


def runs_for(
    models: Iterable[str],
    runs: str | int | Iterable[str],
    say: Callable[[str], None] = print,
) -> dict[str, list[datetime]]:
    """Runs of each model. A model that cannot be reached does not stop the rest."""
    chosen: dict[str, list[datetime]] = {}
    for model in models:
        try:
            chosen[model] = choose_runs(model, runs)
        except (NotPublishedError, ConnectionError) as error:
            say(f"{model}: left out, no complete run could be reached ({error})")
            continue
        if not chosen[model]:
            say(f"{model}: no storm in the last runs")
    return chosen


def area_for(model: str, area: str | tuple | None) -> tuple | None:
    """Four edges from a name in ``AREAS``; ``"default"`` depends on the model."""
    if area == "default":
        area = MODEL_AREAS.get(model, "standard")
    return AREAS[area] if isinstance(area, str) else area


def run_folder(model: str, run: datetime, base: Path = MODELS_DIR) -> Path:
    return base / model / "data" / f"{run:%Y-%m-%d_%H}Z"


# ── Downloading ───────────────────────────────────────────────────────────────


def _request_key(spec: FileSpec, area: tuple | None) -> dict:
    return {
        "steps": list(spec.steps),
        "fields": sorted(spec.wanted),
        "area": None if area is None else list(area),
    }


def _read_manifest(folder: Path) -> dict:
    path = folder / "manifest.json"
    return json.loads(path.read_text()) if path.exists() else {}


def _shorten(missing: list[str], spec: FileSpec) -> list[str]:
    """Name a field once when the source has it at no step at all."""
    counts = dict.fromkeys(spec.parts, 0)
    for line in missing:
        counts[line.rsplit(" at ", 1)[0]] += 1
    never = {
        label
        for label, count in counts.items()
        if count and count >= len(spec.steps) - (label in spec.not_at_start)
    }
    rest = [line for line in missing if line.rsplit(" at ", 1)[0] not in never]
    return sorted(never) + rest


def used_gb(base: Path = MODELS_DIR) -> float:
    """Disk space that all downloaded runs take, in GB."""
    files = base.glob("*/data/????-??-??_??Z/*")
    return sum(file.stat().st_size for file in files if file.is_file()) / 1e9


def remove_old_runs(model: str, keep: int, base: Path = MODELS_DIR) -> list[Path]:
    """Delete all but the newest ``keep`` run folders of a model.

    Only folders that this downloader made, which hold a manifest, are touched.
    """
    if keep < 1:
        raise ValueError("Keep at least one run")
    folders = sorted((base / model / "data").glob("????-??-??_??Z"))
    old = [f for f in folders if (f / "manifest.json").exists()][:-keep]
    for folder in old:
        shutil.rmtree(folder)
    return old


def _download_file(
    model: str,
    run: datetime,
    spec: FileSpec,
    folder: Path,
    area: tuple | None,
    pool: ThreadPoolExecutor,
) -> Report:
    report = Report(model, run, spec.name, "saved")
    target = folder / spec.name
    if spec.cams and not (key := _cams_key()):
        report.status = "needs a key"
        return report
    paths = [path for step in spec.steps for path in spec.urls(run, step)]
    # Ensemble products repeat one file for several steps.
    paths = list(dict.fromkeys(paths))
    part = target.with_name(f"{target.name}.{os.getpid()}.part")
    try:
        if spec.whole_file:
            data = _get(spec.hosts, paths[0])
            part.write_bytes(data)
            report.fetched_megabytes = len(data) / 1e6
        elif spec.cams:
            _fetch_cams(spec, run, area, key, part)
            report.fetched_megabytes = part.stat().st_size / 1e6
            with part.open("rb") as file:
                report.fields = eccodes.codes_count_in_file(file)
        elif spec.points:
            fetched, report.fields, report.missing = _fetch_points(
                spec, run, area, part
            )
            report.fetched_megabytes = fetched / 1e6
            if not report.fields:
                report.status = "not published"
            elif report.missing:
                report.status = "incomplete"
        elif spec.parts:
            jobs = [
                (step, label)
                for step in spec.steps
                for label in spec.parts
                if step or label not in spec.not_at_start
            ]
            with part.open("wb") as out:
                for data, fetched, count, _, absent in pool.map(
                    lambda job: _fetch_part(spec, run, *job, area), jobs
                ):
                    out.write(data)
                    report.fetched_megabytes += fetched / 1e6
                    report.fields += count
                    report.missing += [absent] if absent else []
            if not report.fields:
                report.status = "not published"
            elif report.missing:
                report.status = "incomplete"
            report.missing = _shorten(report.missing, spec)
        else:
            found: set[str] = set()
            with part.open("wb") as out:
                for data, fetched, count, labels in pool.map(
                    lambda path: _fetch_remote(spec, path, area), paths
                ):
                    out.write(data)
                    report.fetched_megabytes += fetched / 1e6
                    report.fields += count
                    found |= labels
            report.missing = sorted(set(spec.wanted) - found)
            if not report.fields:
                report.status = "nothing found"
    except NotPublishedError as error:
        no_storm = model in BY_STORM and spec.whole_file
        report.status = "no storms" if no_storm else "not published"
        report.missing = [] if no_storm else [str(error)]
    except (
        requests.RequestException,
        OSError,
        ValueError,
        RuntimeError,
        eccodes.CodesInternalError,
    ) as error:
        report.status = "failed"
        report.missing = [str(error)]
    if report.status not in ("saved", "incomplete"):
        part.unlink(missing_ok=True)
        return report
    part.replace(target)
    report.megabytes = target.stat().st_size / 1e6
    return report


def download(
    model: str,
    run: datetime,
    *,
    full: bool = False,
    area: str | tuple[float, float, float, float] | None = "default",
    base: Path = MODELS_DIR,
    again: bool = False,
    only: Iterable[str] | None = None,
    max_gb: float = math.inf,
    say: Callable[[str], None] = print,
) -> list[Report]:
    """Download one run. Files that are already complete are kept.

    ``area`` is a name in ``AREAS`` or south, west, north, east; ``None`` keeps
    the whole globe. ``only`` limits the work to some file
    names. A file is written under a temporary name and appears only when every
    step is there, so a stopped download never leaves half a file behind. No new
    file is started once all runs together take ``max_gb`` on disk.

    A file that lacks fields is kept but reported as incomplete, and fetched
    again on the next call while the run is recent.
    """
    area = area_for(model, area)
    folder = run_folder(model, run, base)
    specs = files_for(model, run, full)
    if only is not None:
        names = set(only)
        unknown = names - {spec.name for spec in specs}
        if unknown:
            raise ValueError(f"Not files of {model} at {run:%H} UTC: {unknown}")
        specs = [spec for spec in specs if spec.name in names]
    if not specs:
        reason = "no storm" if model in BY_STORM else f"no {run:%H} UTC run"
        say(f"{model} {run:%Y-%m-%d %H}Z  {reason}")
        return []
    folder.mkdir(parents=True, exist_ok=True)
    manifest = _read_manifest(folder)
    reports = []
    age = datetime.now(UTC).replace(tzinfo=None) - run
    recent = age < timedelta(hours=RECENT_HOURS)
    with ThreadPoolExecutor(WORKERS) as pool:
        for spec in specs:
            key = _request_key(spec, area)
            known = manifest.get(spec.name, {})
            lacking = bool(spec.parts and known.get("missing"))
            target = folder / spec.name
            if (
                not again
                and not (lacking and recent)
                and target.exists()
                and known.get("request") == key
                and known.get("bytes") == target.stat().st_size
            ):
                report = Report(
                    model,
                    run,
                    spec.name,
                    "incomplete" if lacking else "already here",
                    target.stat().st_size / 1e6,
                    0.0,
                    known["fields"],
                    known["missing"],
                )
            elif used_gb(base) >= max_gb:
                report = Report(model, run, spec.name, "disk limit")
            else:
                report = _download_file(model, run, spec, folder, area, pool)
                if report.status in ("saved", "incomplete"):
                    manifest[spec.name] = {
                        "request": key,
                        "bytes": target.stat().st_size,
                        "fields": report.fields,
                        "missing": report.missing,
                    }
                    (folder / "manifest.json").write_text(
                        json.dumps(manifest, indent=2)
                    )
            reports.append(report)
            missing = (
                f"  missing: {', '.join(report.missing)}" if report.missing else ""
            )
            say(
                f"{model} {run:%Y-%m-%d %H}Z  {spec.name:<42} {report.status:<13}"
                f"{report.fetched_megabytes:8.1f} MB fetched"
                f"{report.megabytes:8.1f} MB saved{missing}"
            )
    return reports


def plan(model: str, run: datetime, *, full: bool = False) -> list[dict]:
    """Expected download per file, from the size of its middle step."""
    rows = []
    for spec in files_for(model, run, full):
        size = 0.0
        if spec.parts:
            middle = spec.steps[len(spec.steps) // 2]
            for path in spec.urls(run, middle):
                try:
                    size += _size(spec.hosts, path) / 1e6
                except NotPublishedError:
                    continue  # download() names the absent field
            size *= len(spec.steps)
        elif not (spec.whole_file or spec.cams):
            groups = [spec.urls(run, step) for step in spec.steps]
            middle = groups[len(groups) // 2][0]
            try:
                lines, _ = select(_index(spec.hosts, middle), spec.wanted)
            except NotPublishedError:
                lines = []  # download() names the absent file
            size = sum(line["length"] or 0 for line in lines) / 1e6
            size *= sum(len(group) for group in groups)
        rows.append(
            {
                "model": model,
                "run": f"{run:%Y-%m-%d %H}Z",
                "file": spec.name,
                "steps": len(spec.steps),
                "about MB": round(size),
            }
        )
    return rows


def coverage() -> list[dict]:
    """Which file each model gives for each run hour."""
    return [
        {
            "model": model,
            "file": spec.name,
            **{
                f"{hour:02d}Z": "yes" if hour in spec.runs else "-"
                for hour in RUN_HOURS
            },
            "set": "full" if spec.full else "core",
            "source": SOURCES[model.split("_", maxsplit=1)[0]],
            "fields": "storm tracks"
            if model in BY_STORM and spec.whole_file
            else ", ".join(spec.wanted),
        }
        for model, specs in CATALOGUE.items()
        for spec in specs
    ]


def main(arguments: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Download weather model runs")
    parser.add_argument(
        "--models",
        nargs="+",
        default=["main"],
        help=f"{', '.join(GROUPS)}, or model names: {', '.join(CATALOGUE)}",
    )
    parser.add_argument(
        "--runs",
        nargs="+",
        default=["latest"],
        help='"latest", a number of recent runs, or dates such as "2026-12-27 06"',
    )
    parser.add_argument("--full", action="store_true", help="long range and members")
    parser.add_argument("--area", choices=["default", *AREAS], default="default")
    parser.add_argument("--globe", action="store_true", help="same as --area globe")
    parser.add_argument("--again", action="store_true", help="download again")
    parser.add_argument("--plan", action="store_true", help="show sizes only")
    parser.add_argument(
        "--keep", type=int, help="delete all but this many newest runs of each model"
    )
    parser.add_argument(
        "--max-gb", type=float, default=math.inf, help="stop at this much disk space"
    )
    options = parser.parse_args(arguments)
    models = choose_models(options.models)
    runs = options.runs[0] if len(options.runs) == 1 else options.runs
    chosen = runs_for(models, runs)
    failed = len(models) - len(chosen)
    for model in chosen:
        for run in chosen[model]:
            if options.plan:
                rows = plan(model, run, full=options.full)
                total = sum(row["about MB"] for row in rows)
                print(f"{model} {run:%Y-%m-%d %H}Z: about {total:,} MB")
                continue
            reports = download(
                model,
                run,
                full=options.full,
                area="globe" if options.globe else options.area,
                again=options.again,
                max_gb=options.max_gb,
            )
            failed += sum(
                r.status not in ("saved", "already here", "no storms", "needs a key")
                for r in reports
            )
        if options.keep and not options.plan:
            for folder in remove_old_runs(model, options.keep):
                print(f"{model}: deleted {folder.name}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
