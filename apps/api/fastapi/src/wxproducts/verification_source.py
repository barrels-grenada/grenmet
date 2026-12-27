"""Published forecasts as the forecast side of forecast verification (#4102).

Registered with ``src.verification_sources`` from this module's manifest, so
the verification module reads forecasts without importing wxproducts.

A forecast day runs from 07:00 to 07:00 (``validation.normalize``), and the minimum of
Day 1 is the lowest in those 24 hours. The minimum of the block Tonight
(``minTemperature``) is the lowest from 18:00 to 07:00 before it (GMS, 24 December 2026).

What is matched: the forecast for a Grenada day as the evening outlook of the
day before gave it (``day1Max``, ``day1Min``, ``day1RainChance``, ``day1Wind...``). Only the
newest published revision saved before that day began counts, and a withdrawn
product is not a forecast: a revision published late, or after the event, never
creates skill. The public forecast is national; the station comparison says so
(``docs/operations/forecast-quality.md``).

Rain: GMS has not defined the rain chance event, so the reading here is
provisional and lives in ``RAIN_EXPECTED`` and ``RAIN_PERCENT_MIN``: the words
Medium and High, or 50 % and over, call for rain.
"""

import json
import math
from collections import defaultdict
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any

from sqlalchemy import text

from src import verification_sources
from src.verification_sources import ForecastDay
from src.worker import cron_monitor

from . import database as wx_database
from .validation import GRENADA, possible_temperature

EVENING_KIND = "evening"
#: The words of the rain chance field and whether each calls for rain.
RAIN_EXPECTED = {"low": False, "medium": True, "high": True}
#: Older issues carry a percentage; this and above calls for rain.
RAIN_PERCENT_MIN = Decimal(50)
_POINTS = (
    *("N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE"),
    *("S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"),
)
#: Above any wind; an older issue with more is a typing error.
MAX_KT = 250

_SQL = text(
    """
    SELECT r.product_id, r.revision, r.action, r.created_at,
           r.content -> 'values' AS vals
    FROM authored_product_revisions r
    JOIN authored_products p ON p.id = r.product_id
    WHERE p.kind = :kind
      AND r.action IN ('publish', 'withdraw')
      AND left(r.content #>> '{values,issuedAt}', 10) BETWEEN :first AND :last
    ORDER BY r.product_id, r.revision
    """
)


def _number(value: object) -> Decimal | None:
    try:
        number = Decimal(str(value).strip())
    except InvalidOperation:
        return None
    return number if number.is_finite() and math.isfinite(float(number)) else None


def rain_expected(value: object) -> bool | None:
    """Whether a rain chance entry calls for rain; ``None`` when it is blank or odd."""
    word = str(value or "").strip().lower()
    if word in RAIN_EXPECTED:
        return RAIN_EXPECTED[word]
    number = _number(word.removesuffix("%"))
    if number is None or not Decimal(0) <= number <= Decimal(100):
        return None
    return number >= RAIN_PERCENT_MIN


def _direction(value: object) -> int | None:
    """Degrees of a compass point, north as 360; ``None`` for Variable or blank."""
    point = str(value or "").strip().upper()
    return (_POINTS.index(point) * 45 // 2 or 360) if point in _POINTS else None


def _knots(value: object) -> Decimal | None:
    number = _number(value)
    return number if number is not None and 0 <= number <= MAX_KT else None


def _celsius(value: object) -> Decimal | None:
    number = _number(value)
    return number if number is not None and possible_temperature(number) else None


def _wind(values: dict[str, Any]) -> dict[str, Any]:
    """The wind of Day 1. A sector with one end that is no point has no direction."""
    ends = [
        str(values.get(f"day1WindDir{end}") or "").strip() for end in ("From", "To")
    ]
    degrees = [_direction(end) for end in ends]
    if any(end and found is None for end, found in zip(ends, degrees, strict=True)):
        degrees = [None, None]
    return {
        "wind_from_deg": degrees[0],
        "wind_to_deg": degrees[1],
        "wind_min_kt": _knots(values.get("day1WindSpeedMin")),
        "wind_max_kt": _knots(values.get("day1WindSpeedMax")),
        "gust_kt": _knots(values.get("day1WindGust")),
    }


def _values(raw: Any) -> dict[str, Any]:
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError:
            return {}
    return raw if isinstance(raw, dict) else {}


def _day_start(day: date) -> datetime:
    return datetime(day.year, day.month, day.day, tzinfo=GRENADA).astimezone(UTC)


async def forecast_days(first: date, last: date) -> list[ForecastDay]:
    """The day-ahead forecast of each Grenada day from ``first`` to ``last``."""
    session = wx_database.create_session()
    if session is None:
        await cron_monitor.missing_database(
            "score_forecasts", "WXPRODUCTS_DATABASE_URL"
        )
        return []
    window = {
        "kind": EVENING_KIND,
        "first": (first - timedelta(days=1)).isoformat(),
        "last": (last - timedelta(days=1)).isoformat(),
    }
    async with session:
        rows = (await session.execute(_SQL, window)).mappings().all()
    by_product: dict[Any, list[Any]] = defaultdict(list)
    for row in rows:
        by_product[row["product_id"]].append(row)
    # Per target day, the newest revision (across products) saved before the day.
    chosen: dict[date, Any] = {}
    for revisions in by_product.values():
        for row in revisions:
            values = _values(row["vals"])
            issued = str(values.get("issuedAt") or "")[:10]
            try:
                day = date.fromisoformat(issued) + timedelta(days=1)
            except ValueError:
                continue
            if not first <= day <= last or row["created_at"] >= _day_start(day):
                continue
            current = chosen.get(day)
            if current is None or row["created_at"] > current["created_at"]:
                chosen[day] = row
    days: list[ForecastDay] = []
    for day, row in sorted(chosen.items()):
        values = _values(row["vals"])
        if row["action"] != "publish":
            continue
        stated = str(values.get("day1Date") or "")[:10]
        if stated and stated != day.isoformat():
            continue
        days.append(
            ForecastDay(
                day=day,
                product_id=str(row["product_id"]),
                revision=row["revision"],
                published_at=row["created_at"],
                max_c=_celsius(values.get("day1Max")),
                min_c=_celsius(values.get("day1Min")),
                rain_expected=rain_expected(values.get("day1RainChance")),
                tonight_min_c=_celsius(values.get("minTemperature")),
                **_wind(values),
            )
        )
    return days


def register() -> None:
    verification_sources.register_forecasts(forecast_days)
