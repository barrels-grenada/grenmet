"""Download ECMWF and NOAA model runs for Grenada, for any of the four daily runs.

One catalogue (``CATALOGUE``) says which files each model gives, and one
downloader fetches them. The notebooks in this folder and the command line both
use it, so a change at the source is repaired in one place.

    python model_downloads.py --models all --runs 4          # last four complete runs
    python model_downloads.py --models noaa_gfs --runs "2026-12-27 06"
    python model_downloads.py --models all --runs 4 --plan   # sizes only

The sources publish global files with an index of byte ranges. Only the wanted
fields are fetched, and each one is cut to ``AREA`` before it is saved.
"""

import argparse
import json
import os
import re
import threading
import time
from collections.abc import Callable, Iterable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from functools import cache
from pathlib import Path

import eccodes
import numpy as np
import requests

MODELS_DIR = Path(__file__).resolve().parent
RUN_HOURS = (0, 6, 12, 18)
# South, west, north, east: Lesser Antilles, Caribbean and the tropical Atlantic
# that Grenada's waves and Saharan dust come from.
AREA = (0.0, -85.0, 30.0, -15.0)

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

WORKERS = 8
ATTEMPTS = 6
TIMEOUT_SECONDS = 60
LATE_HOURS = 12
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


CATALOGUE: dict[str, list[FileSpec]] = {
    "ecmwf_ifs": _ecmwf_ifs(),
    "ecmwf_ens": _ecmwf_ens(),
    "ecmwf_aifs": _ecmwf_aifs(),
    "ecmwf_aifs_ens": _ecmwf_aifs_ens(),
    "noaa_gfs": _noaa_gfs(),
    "noaa_gefs": _noaa_gefs(),
}


def files_for(model: str, run: datetime, full: bool = False) -> list[FileSpec]:
    """The files a model gives for this run; ``full`` adds the long and large ones."""
    if model not in CATALOGUE:
        raise ValueError(f"Unknown model {model!r}. Choose from {', '.join(CATALOGUE)}")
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
    return f"{path}.idx" if "gfs" in path or "gefs" in path else f"{path[:-6]}.index"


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


def cut(message: bytes, area: tuple[float, float, float, float]) -> bytes:
    """Cut a global regular latitude-longitude message to south, west, north, east."""
    south, west, north, east = area
    handle = eccodes.codes_new_from_message(message)
    try:
        ni = eccodes.codes_get(handle, "Ni")
        nj = eccodes.codes_get(handle, "Nj")
        d_lon = eccodes.codes_get(handle, "iDirectionIncrementInDegrees")
        d_lat = eccodes.codes_get(handle, "jDirectionIncrementInDegrees")
        first_lat = eccodes.codes_get(handle, "latitudeOfFirstGridPointInDegrees")
        first_lon = eccodes.codes_get(handle, "longitudeOfFirstGridPointInDegrees")
        if eccodes.codes_get(handle, "jScansPositively") or ni * d_lon < 359.9:
            raise ValueError("Expected a global grid that runs from north to south")
        values = eccodes.codes_get_values(handle).reshape(nj, ni)
        top = round((first_lat - north) / d_lat)
        bottom = round((first_lat - south) / d_lat)
        left = round(((west - first_lon) % 360) / d_lon)
        width = round((east - west) / d_lon) + 1
        part = np.roll(values, -left, axis=1)[top : bottom + 1, :width]
        for key, value in (
            ("Ni", width),
            ("Nj", bottom - top + 1),
            ("latitudeOfFirstGridPointInDegrees", first_lat - top * d_lat),
            ("latitudeOfLastGridPointInDegrees", first_lat - bottom * d_lat),
            ("longitudeOfFirstGridPointInDegrees", west % 360),
            ("longitudeOfLastGridPointInDegrees", east % 360),
            ("packingType", "grid_simple"),
            ("bitsPerValue", 16),
        ):
            eccodes.codes_set(handle, key, value)
        eccodes.codes_set_values(handle, part.ravel())
        return eccodes.codes_get_message(handle)
    finally:
        eccodes.codes_release(handle)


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
    last = [
        (spec.hosts, spec.urls(run, spec.steps[-1])[-1])
        for spec in files_for(model, run)
        if not spec.whole_file
    ]
    now = now or datetime.now(UTC)
    age = now.replace(tzinfo=None) - run
    if age > timedelta(hours=LATE_HOURS):
        last = last[:1]
    return all(_exists(hosts, path) for hosts, path in dict.fromkeys(last))


def recent_runs(
    model: str, count: int = 4, now: datetime | None = None
) -> list[datetime]:
    """The newest ``count`` complete runs, newest first."""
    now = now or datetime.now(UTC)
    run = now.replace(minute=0, second=0, microsecond=0, tzinfo=None)
    run -= timedelta(hours=run.hour % 6)
    found: list[datetime] = []
    for _ in range(count + 8):
        if is_complete(model, run, now):
            found.append(run)
            if len(found) == count:
                return found
        run -= timedelta(hours=6)
    raise NotPublishedError(f"Only {len(found)} complete runs of {model} found")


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
    paths = [path for step in spec.steps for path in spec.urls(run, step)]
    # Ensemble products repeat one file for several steps.
    paths = list(dict.fromkeys(paths))
    part = target.with_name(f"{target.name}.{os.getpid()}.part")
    try:
        if spec.whole_file:
            data = _get(spec.hosts, paths[0])
            part.write_bytes(data)
            report.fetched_megabytes = len(data) / 1e6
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
        report.status = "no storms" if spec.whole_file else "not published"
        report.missing = [] if spec.whole_file else [str(error)]
    except (ConnectionError, ValueError, eccodes.CodesInternalError) as error:
        report.status = "failed"
        report.missing = [str(error)]
    if report.status != "saved":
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
    area: tuple[float, float, float, float] | None = AREA,
    base: Path = MODELS_DIR,
    again: bool = False,
    only: Iterable[str] | None = None,
    say: Callable[[str], None] = print,
) -> list[Report]:
    """Download one run. Files that are already complete are kept.

    ``area=None`` keeps the whole globe. ``only`` limits the work to some file
    names. A file is written under a temporary name and appears only when every
    step is there, so a stopped download never leaves half a file behind.
    """
    folder = run_folder(model, run, base)
    specs = files_for(model, run, full)
    if only is not None:
        names = set(only)
        unknown = names - {spec.name for spec in specs}
        if unknown:
            raise ValueError(f"Not files of {model} at {run:%H} UTC: {unknown}")
        specs = [spec for spec in specs if spec.name in names]
    folder.mkdir(parents=True, exist_ok=True)
    manifest = _read_manifest(folder)
    reports = []
    with ThreadPoolExecutor(WORKERS) as pool:
        for spec in specs:
            key = _request_key(spec, area)
            known = manifest.get(spec.name, {})
            target = folder / spec.name
            if (
                not again
                and target.exists()
                and known.get("request") == key
                and known.get("bytes") == target.stat().st_size
            ):
                report = Report(
                    model,
                    run,
                    spec.name,
                    "already here",
                    target.stat().st_size / 1e6,
                    0.0,
                    known["fields"],
                    known["missing"],
                )
            else:
                report = _download_file(model, run, spec, folder, area, pool)
                if report.status == "saved":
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
        if not spec.whole_file:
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
            "fields": "storm tracks" if spec.whole_file else ", ".join(spec.wanted),
        }
        for model, specs in CATALOGUE.items()
        for spec in specs
    ]


def main(arguments: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Download weather model runs")
    parser.add_argument("--models", nargs="+", default=["all"])
    parser.add_argument(
        "--runs",
        nargs="+",
        default=["latest"],
        help='"latest", a number of recent runs, or dates such as "2026-12-27 06"',
    )
    parser.add_argument("--full", action="store_true", help="long range and members")
    parser.add_argument("--globe", action="store_true", help="do not cut to the area")
    parser.add_argument("--again", action="store_true", help="download again")
    parser.add_argument("--plan", action="store_true", help="show sizes only")
    options = parser.parse_args(arguments)
    models = list(CATALOGUE) if options.models == ["all"] else options.models
    runs = options.runs[0] if len(options.runs) == 1 else options.runs
    failed = 0
    for model in models:
        for run in choose_runs(model, runs):
            if options.plan:
                rows = plan(model, run, full=options.full)
                total = sum(row["about MB"] for row in rows)
                print(f"{model} {run:%Y-%m-%d %H}Z: about {total:,} MB")
                continue
            reports = download(
                model,
                run,
                full=options.full,
                area=None if options.globe else AREA,
                again=options.again,
            )
            failed += sum(
                r.status not in ("saved", "already here", "no storms") for r in reports
            )
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
