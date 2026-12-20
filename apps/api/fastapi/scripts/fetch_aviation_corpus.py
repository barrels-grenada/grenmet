"""Record real TAFs and METARs for the conformance corpus (tests/fixtures/aviation_corpus).

Run by hand, never by a test: ``python -m scripts.fetch_aviation_corpus`` from
``apps/api/fastapi``. It reads the public Aviation Weather Center data API, which keeps
about the last 15 days, and writes each message with the values that service decoded
from it. Those decoded values are the independent reference the corpus tests compare
our own parsers with (``tests/test_aviation_real_corpus.py``).

The messages are internationally exchanged operational reports; the source and the
retrieval date are written into each file. Re-running replaces the corpus, so read the
diff and re-baseline ``baseline.json`` in the same change.
"""

import json
import sys
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx

BASE_URL = "https://aviationweather.gov/api/data"
USER_AGENT = "weather-test-corpus"
SOURCE = "aviationweather.gov data API"
HOME = "TGPY"
# Neighbouring aerodromes, for shapes the home station rarely writes.
NEIGHBOURS = (
    "TBPB",
    "TTPP",
    "TTCP",
    "TLPL",
    "TVSA",
    "TFFF",
    "TFFR",
    "TAPA",
    "TKPK",
    "TDPD",
    "TNCM",
)
DAYS = 15
STEP_HOURS = 6
PER_NEIGHBOUR = 15
METAR_HOURS = 360
PAUSE_SECONDS = 1.0
MAX_BYTES = (
    5_000_000  # a 6-hour TAF page is far smaller; this only stops a runaway body
)
RETRIES = 3  # the service answers 502 now and then
OUT = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "aviation_corpus"

TAF_FORECAST_KEYS = (
    "timeFrom",
    "timeTo",
    "timeBec",
    "fcstChange",
    "probability",
    "wdir",
    "wspd",
    "wgst",
    "visib",
    "vertVis",
    "wxString",
    "notDecoded",
)
METAR_KEYS = ("wdir", "wspd", "wgst", "visib", "temp", "dewp", "altim", "fltCat")


def _read(client: httpx.Client, path: str, params: dict[str, str]) -> tuple[int, bytes]:
    """One GET, streamed and counted: the request is abandoned past ``MAX_BYTES``."""
    with client.stream("GET", f"{BASE_URL}/{path}", params=params) as response:
        declared = response.headers.get("content-length")
        if declared is not None and declared.isdigit() and int(declared) > MAX_BYTES:
            raise ValueError(f"{path}: the response is larger than {MAX_BYTES} bytes")
        body = bytearray()
        for chunk in response.iter_bytes():
            body.extend(chunk)
            if len(body) > MAX_BYTES:
                raise ValueError(
                    f"{path}: the response is larger than {MAX_BYTES} bytes"
                )
        return response.status_code, bytes(body)


def _get(client: httpx.Client, path: str, params: dict[str, str]) -> list[Any]:
    status, body = _read(client, path, params)
    for attempt in range(1, RETRIES + 1):
        if status < httpx.codes.INTERNAL_SERVER_ERROR:
            break
        time.sleep(PAUSE_SECONDS * 5 * attempt)
        status, body = _read(client, path, params)
    if status == httpx.codes.NO_CONTENT:
        return []
    httpx.Response(status, request=httpx.Request("GET", BASE_URL)).raise_for_status()
    payload = json.loads(body)
    if not isinstance(payload, list):
        raise TypeError(f"{path}: expected a list, got {type(payload).__name__}")
    return payload


def _clouds(layers: object) -> list[list[Any]]:
    if not isinstance(layers, list):
        return []
    return [[layer.get("cover"), layer.get("base")] for layer in layers]


def _taf(row: dict[str, Any]) -> dict[str, Any]:
    forecasts = []
    for forecast in row.get("fcsts", []):
        kept = {key: forecast.get(key) for key in TAF_FORECAST_KEYS}
        kept["clouds"] = _clouds(forecast.get("clouds"))
        forecasts.append(kept)
    return {
        "station": row["icaoId"],
        "raw": " ".join(str(row["rawTAF"]).split()),
        "issued": row["issueTime"],
        "valid_from": row.get("validTimeFrom"),
        "valid_to": row.get("validTimeTo"),
        "forecasts": forecasts,
    }


def _metar(row: dict[str, Any]) -> dict[str, Any]:
    kept = {key: row.get(key) for key in METAR_KEYS}
    kept["clouds"] = _clouds(row.get("clouds"))
    return {
        "station": row["icaoId"],
        "raw": " ".join(str(row["rawOb"]).split()),
        "observed": row["reportTime"],
        "decoded": kept,
    }


def fetch_tafs(client: httpx.Client, now: datetime) -> list[dict[str, Any]]:
    seen: dict[str, dict[str, Any]] = {}
    stations = ",".join((HOME, *NEIGHBOURS))
    for step in range(DAYS * 24 // STEP_HOURS):
        moment = now - timedelta(hours=step * STEP_HOURS)
        rows = _get(
            client,
            "taf",
            {
                "ids": stations,
                "format": "json",
                "date": moment.strftime("%Y%m%d_%H%M"),
            },
        )
        for row in rows:
            taf = _taf(row)
            seen.setdefault(taf["raw"], taf)
        time.sleep(PAUSE_SECONDS)
    kept: list[dict[str, Any]] = []
    for station in (HOME, *NEIGHBOURS):
        own = sorted(
            (taf for taf in seen.values() if taf["station"] == station),
            key=lambda taf: taf["issued"],
        )
        if station != HOME and len(own) > PER_NEIGHBOUR:
            # An even spread over the period, so the sample is not one weather regime.
            stride = len(own) / PER_NEIGHBOUR
            own = [own[int(i * stride)] for i in range(PER_NEIGHBOUR)]
        kept.extend(own)
    return kept


def fetch_metars(client: httpx.Client) -> list[dict[str, Any]]:
    rows = _get(
        client, "metar", {"ids": HOME, "format": "json", "hours": str(METAR_HOURS)}
    )
    metars = {metar["raw"]: metar for metar in map(_metar, rows)}
    return sorted(metars.values(), key=lambda metar: metar["observed"])


def _write(
    name: str, kind: str, retrieved: str, messages: list[dict[str, Any]]
) -> None:
    lines = [
        json.dumps(message, sort_keys=True, separators=(",", ":"))
        for message in messages
    ]
    body = ",\n    ".join(lines)
    header = json.dumps(
        {"kind": kind, "source": SOURCE, "retrieved": retrieved}, sort_keys=True
    )[1:-1]
    (OUT / name).write_text(
        f'{{\n  {header},\n  "messages": [\n    {body}\n  ]\n}}\n', encoding="utf-8"
    )


def main() -> int:
    now = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    retrieved = now.date().isoformat()
    OUT.mkdir(parents=True, exist_ok=True)
    with httpx.Client(
        timeout=30.0,
        follow_redirects=False,
        trust_env=False,
        headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
    ) as client:
        tafs = fetch_tafs(client, now)
        metars = fetch_metars(client)
    _write("tafs.json", "TAF", retrieved, tafs)
    _write("metars_tgpy.json", "METAR", retrieved, metars)
    sys.stdout.write(f"wrote {len(tafs)} TAFs and {len(metars)} METARs to {OUT}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
