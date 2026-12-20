"""Real TGPY TAF and METAR pairs from the recorded corpus (no network, no model).

Shared by the offline eval test and ``scripts/eval_taf_summary.py --corpus``. Each TAF
is paired with the METAR observed closest to its issue time.
"""

import json
from datetime import datetime
from pathlib import Path

CORPUS = Path(__file__).resolve().parents[1] / "fixtures" / "aviation_corpus"
HOME = "TGPY"


def _time(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def pairs() -> list[dict[str, str]]:
    """Real ``{name, taf, metar}`` cases, deduplicated, oldest first.

    Every real TGPY TAF with the METAR closest to its issue time, and every real TGPY
    METAR with the TAF in force when it was observed (the latest issued before it, or
    the first one when none is).
    """
    tafs = sorted(
        (
            t
            for t in json.loads((CORPUS / "tafs.json").read_text())["messages"]
            if t["station"] == HOME
        ),
        key=lambda t: t["issued"],
    )
    metars = [
        (_time(m["observed"]), m["raw"])
        for m in json.loads((CORPUS / "metars_tgpy.json").read_text())["messages"]
    ]
    issued = [(_time(t["issued"]), t["raw"]) for t in tafs]
    found: dict[tuple[str, str], str] = {}
    for at, taf in issued:
        _, metar = min(metars, key=lambda o: abs(o[0] - at))
        found.setdefault((taf, metar), f"{HOME} TAF {at:%Y-%m-%d %H:%M}")
    for at, metar in metars:
        before = [raw for when, raw in issued if when <= at]
        taf = before[-1] if before else issued[0][1]
        found.setdefault((taf, metar), f"{HOME} METAR {at:%Y-%m-%d %H:%M}")
    return [{"name": n, "taf": t, "metar": m} for (t, m), n in found.items()]
