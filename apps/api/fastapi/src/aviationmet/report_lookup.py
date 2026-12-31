"""Did our METARs, SPECIs and TAFs arrive? Looked up at the Aviation Weather Center.

The Met Office emails its reports to the American gateway (EDIS), which promises no
receipt. The public data API of aviationweather.gov shows what came through, so a
report found there did leave the office. The API is free and needs no key; its terms
ask for a User-Agent of one's own and few requests: this makes two every ten minutes.

What a report is comes from its own text, not from the fields beside it. Nothing here
sends a report, and an answer that cannot be read changes nothing.
"""

import asyncio
import json
import logging
import re
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Literal
from uuid import uuid4

import httpx
from sqlalchemy import update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from src.iwxxm.aviation_rules import BROKEN_PERIOD

from .config import aviationmet_settings
from .models import FoundReport, ReportKind, ReportLookup

logger = logging.getLogger(__name__)

AERODROME = "TGPY"
BASE_URL = "https://aviationweather.gov/api/data"
USER_AGENT = "barrels-grenada-verification"
TIMEOUT_SECONDS = 10.0
#: For a whole answer: the one above starts again with every part of it.
TOTAL_SECONDS = 20.0
MAX_BYTES = 1_000_000
#: Reports of a full day, so that a pause of the job leaves no gap.
HOURS = 24
MAX_TEXT = 1000
#: Every routine TAF of ours is for a day.
TAF_LENGTH = timedelta(hours=24)
METAR_PAUSE = timedelta(minutes=30)
# The TAF list has no history. One missed poll leaves a gap.
TAF_PAUSE = timedelta(minutes=15)

type List = Literal["metar", "taf"]
LISTS: tuple[List, ...] = ("metar", "taf")
_TEXT_FIELD: dict[List, str] = {"metar": "rawOb", "taf": "rawTAF"}

_OBSERVED = re.compile(
    r"^(?:(METAR|SPECI) )?(?:COR )?([A-Z]{4}) (\d{2})(\d{2})(\d{2})Z (?!NIL\b)"
)
_FORECAST = re.compile(
    r"^(?:TAF )?((?:(?:AMD|COR) )*)([A-Z]{4}) (?:\d{6}Z )?"
    r"(\d{2})(\d{2}) ?/ ?(\d{2})(\d{2}) (?!CNL\b|NIL\b)"
)
#: A change without a period that can be read.
_BROKEN_CHANGE = re.compile(
    r"\b(?:BECMG|TEMPO|PROB[34]0(?! TEMPO))(?! \d{4}/\d{4}\b)(?: \S+){0,2}"
)


class LookupFailedError(Exception):
    """The site gave no answer that can be read."""


@dataclass(frozen=True)
class Found:
    kind: ReportKind
    for_at: datetime  # naive UTC
    text: str
    received_at: datetime | None  # naive UTC


def make_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(
        timeout=TIMEOUT_SECONDS,
        follow_redirects=False,
        trust_env=False,
        headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
    )


async def _fetch(client: httpx.AsyncClient, which: List) -> list[Any]:
    params: dict[str, str | int] = {"ids": AERODROME, "format": "json"}
    if which == "metar":
        params["hours"] = HOURS
    body = bytearray()
    try:
        async with (
            asyncio.timeout(TOTAL_SECONDS),
            client.stream("GET", f"{BASE_URL}/{which}", params=params) as answer,
        ):
            if answer.status_code != 200:
                raise LookupFailedError(f"HTTP {answer.status_code}")
            async for chunk in answer.aiter_bytes():
                body.extend(chunk)
                if len(body) > MAX_BYTES:
                    raise LookupFailedError("too large")
        found = json.loads(body)
    except (httpx.HTTPError, TimeoutError, ValueError, RecursionError) as exc:
        raise LookupFailedError(type(exc).__name__) from exc
    if not isinstance(found, list):
        raise LookupFailedError("not a list")
    if not found:
        # Reports go out every hour, so nothing at all is a fault of the site.
        raise LookupFailedError("empty")
    return found


def _nearest(day: int, hour: int, minute: int, now: datetime) -> datetime | None:
    """The moment a report means by day and time: the one nearest to now."""
    first = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    months = (first, first - timedelta(days=1), first + timedelta(days=32))
    moments = []
    for month in months:
        try:
            start = month.replace(day=day, hour=0)
        except ValueError:
            continue
        # A forecast may write midnight as hour 24.
        moments.append(start + timedelta(hours=hour, minutes=minute))
    return min(moments, key=lambda at: abs(at - now), default=None)


def unreadable(kind: str, report: str) -> str | None:
    """The words of a TAF that others cannot read by machine; ``None`` when fine."""
    if kind != ReportKind.TAF.value:
        return None
    # Remarks are for people.
    report = f"{report} ".partition(" RMK ")[0].rstrip()
    broken = BROKEN_PERIOD.search(report) or _BROKEN_CHANGE.search(report)
    return broken[0] if broken else None


def _received(value: object, earliest: datetime, now: datetime) -> datetime | None:
    try:
        at = datetime.fromisoformat(str(value))
        if at.tzinfo is not None:
            at = at.astimezone(UTC).replace(tzinfo=None)
    except ValueError, OverflowError:
        return None
    # A time that cannot be true is left out, not shown.
    late = now + timedelta(minutes=5)
    return at.replace(microsecond=0) if earliest <= at <= late else None


def read(which: List, item: object, now: datetime) -> Found | None:
    """One report of the answer; ``None`` for anything that is not one of ours."""
    if not isinstance(item, dict):
        return None
    raw = item.get(_TEXT_FIELD[which])
    if not isinstance(raw, str):
        return None
    text = " ".join(raw.replace("=", " ").split())
    if not text.isprintable() or len(text) > MAX_TEXT:
        return None
    if which == "taf":
        match = _FORECAST.match(f"{text} ")
        if match is None or match[2] != AERODROME:
            return None
        at = _nearest(int(match[3]), int(match[4]), 0, now)
        if "AMD" in match[1]:
            # It may start later than the TAF that it amends, but ends with it.
            end = _nearest(int(match[5]), int(match[6]), 0, now)
            at = end - TAF_LENGTH if end else None
        if at is None:
            return None
        # A TAF has no time of receipt, only when the site stored it.
        stored = _received(item.get("dbPopTime"), at - timedelta(hours=8), now)
        return Found(ReportKind.TAF, at, text, stored)
    match = _OBSERVED.match(f"{text} ")
    if match is None or match[2] != AERODROME:
        return None
    at = _nearest(int(match[3]), int(match[4]), int(match[5]), now)
    if at is None:
        return None
    # The text says which it is; without the word, the field beside it does.
    kind = ReportKind.SPECI
    if (match[1] or item.get("metarType")) != ReportKind.SPECI.value:
        kind = ReportKind.METAR
        # Observed a few minutes before or after the hour that it is for.
        at = (at + timedelta(minutes=30)).replace(minute=0)
    received = _received(item.get("receiptTime"), at - timedelta(minutes=30), now)
    return Found(kind, at, text, received)


_NOTHING_SENT = re.compile(r"\b(?:NIL|CNL)\b")


def _read_all(which: List, items: list[Any], now: datetime) -> list[Found]:
    """The reports of an answer. One that has items but nothing to read is no answer:
    taken for one, it would call every report late.

    A single report that cannot be read is logged and left out, so the page calls it not
    found and somebody looks. The answer still counts: the site lists a report for a day,
    and until then no other report could be called late."""
    found: list[Found] = []
    unread = 0
    field = _TEXT_FIELD[which]
    for item in items:
        if report := read(which, item, now):
            found.append(report)
        elif not (
            isinstance(item, dict) and _NOTHING_SENT.search(str(item.get(field)))
        ):
            unread += 1
    if unread == len(items):
        raise LookupFailedError("nothing readable")
    if unread:
        logger.info(
            "aviationmet report lookup could not read %d of %d reports in the %s list",
            unread,
            len(items),
            which,
            extra={"area": "aviationmet"},
        )
    return found


async def _keep(
    session: AsyncSession, which: List, found: Iterable[Found], now: datetime
) -> int:
    rows = [
        {
            "id": uuid4(),
            "aerodrome": AERODROME,
            "kind": report.kind.value,
            "for_at": report.for_at,
            "text": report.text,
            "received_at": report.received_at,
            "found_at": now,
        }
        for report in found
    ]
    added = 0
    if rows:
        added = len(
            (
                await session.scalars(
                    insert(FoundReport)
                    .values(rows)
                    .on_conflict_do_nothing()
                    .returning(FoundReport.id)
                )
            ).all()
        )
    pause = TAF_PAUSE if which == "taf" else METAR_PAUSE
    lengthened = await session.scalar(
        update(ReportLookup)
        .where(
            ReportLookup.aerodrome == AERODROME,
            ReportLookup.list == which,
            ReportLookup.answered_at >= now - pause,
        )
        .values(answered_at=now)
        .returning(ReportLookup.answered_since)
    )
    if lengthened is None:
        await session.execute(
            insert(ReportLookup)
            .values(
                aerodrome=AERODROME, list=which, answered_since=now, answered_at=now
            )
            .on_conflict_do_nothing()
        )
    return added


async def run(
    session: AsyncSession,
    *,
    now: datetime,
    client: httpx.AsyncClient | None = None,
) -> int:
    """Look both lists up and keep what is new. Returns how many reports are new.

    A list that gives no answer keeps its old times, so nobody reads the
    silence as "not sent". It never alerts: the site is not ours.
    """
    if not aviationmet_settings.AVIATIONMET_REPORT_LOOKUP_ENABLED:
        return 0
    answers: dict[List, list[Found]] = {}
    async with client or make_client() as http:
        for which in LISTS:
            try:
                answers[which] = _read_all(which, await _fetch(http, which), now)
            except LookupFailedError as exc:
                logger.info(
                    "aviationmet report lookup got no answer: %s",
                    exc,
                    extra={"area": "aviationmet"},
                )
    # The database only now: it does not wait for the site.
    new = 0
    for which, reports in answers.items():
        new += await _keep(session, which, reports, now)
    return new
