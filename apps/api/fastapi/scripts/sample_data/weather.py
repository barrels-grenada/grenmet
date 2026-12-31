"""Sample weather: hourly readings, forecasts and practice warnings.

What keeps each kind inside the system:

* **Readings** are saved as ``historical`` (archive) rows of station 78958. The register
  never sends an archive row to the WMO and never shows one as the current reading
  (``src/eregister/transitions.py``, ``public.py``). They fill whole UTC days that hold
  no reading at all, and leave the newest two days empty: those belong to the observers
  and to ``rehearse_observation_day.py``, which needs a day without any hour.
* **Forecasts** are published, so the public site and GMS Pro have something to show.
  The one mail that quotes a forecast is the daily newsletter, and it leaves out every
  forecast that starts with the SAMPLE mark (``src/forecasts/newsletter_source.py``). A
  real forecast keeps its place: no sample is published for a day that has a real land
  forecast, nor while a real evening forecast runs (``_makes_way``).
* **Bulletins and the tropical outlook** are drafts.
* **Warnings** are drafts with the CAP status Exercise. Publishing is what queues mail,
  push, webhook and WIS2 deliveries, and the seed never submits or publishes.
"""

from __future__ import annotations

import json
import math
from datetime import UTC, date, datetime, time, timedelta
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID, uuid5

from pydantic import ValidationError
from sqlalchemy import select, text

from scripts.rehearse_observation_day import STATION, made_up_hour
from src import advisory_snapshot
from src.cap import service as cap_service
from src.cap.levels import level_parameters
from src.cap.models import CapAlert, CapStatus
from src.cap.schemas import CapAlertCreate, CapAreaCreate, CapInfoCreate
from src.eregister import database as register_database
from src.eregister import entries
from src.eregister.config import eregister_settings
from src.eregister.schemas import RegisterObservationCreate
from src.exceptions import AppException
from src.forecasts.newsletter_source import SAMPLE_MARK
from src.hazard_library.levels import GmsColour, GmsProduct, severity_for
from src.product_values import ISSUE_HOURS
from src.utils.timezones import GRENADA
from src.wxproducts import database as products_database
from src.wxproducts import published_source, validation
from src.wxproducts import service as products_service
from src.wxproducts.config import wxproducts_settings
from src.wxproducts.exceptions import RevisionConflict
from src.wxproducts.schemas import ProductWrite, ProductWriteAdapter

from .common import (
    Database,
    SampleSeedRefusedError,
    SeedResult,
    acting_as,
    database_of,
    sample_user,
)

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from src.auth.models import User
    from src.published_products import PublishedIssue

#: Fixed, so the same item has the same id on every run and every machine.
NAMESPACE: Final = UUID("5e1a2f0c-7d1b-4c57-9a3e-0d6a5b7c1e24")
#: The account the weather samples are signed by.
FORECASTER: Final = ("forecast-desk", "Sample", "Forecaster")
MARK: Final = f"{SAMPLE_MARK}, not real weather."
READING_NOTE: Final = "SAMPLE DATA: made-up values, not an observation."
#: What ``seed_products`` publishes; the rest are drafts.
FORECAST_KINDS: Final = (*ISSUE_HOURS, "marine-forecast")
#: UTC days before today that get readings, oldest first; yesterday and the day before
#: stay empty.
READING_DAYS: Final = tuple(range(9, 2, -1))

_WIND: Final = {
    "windDirFrom": "ENE",
    "windDirTo": "E",
    "windSpeedMin": "10",
    "windSpeedMax": "18",
}
_SEA: Final = {
    "seaStateFrom": "Slight",
    "seaStateTo": "Moderate",
    "waveHeightMin": "1.0",
    "waveHeightMax": "1.8",
}
_SKY: Final = {"condition": "Partly cloudy", "rainChance": "Low"}

GRENADA_BOX: Final = [
    [
        [-61.82, 11.97],
        [-61.58, 11.97],
        [-61.58, 12.25],
        [-61.82, 12.25],
        [-61.82, 11.97],
    ]
]

#: key, event, product, colour, what it says, what to do.
WARNINGS: Final = (
    (
        "heavy-rain",
        "Heavy rain",
        GmsProduct.WARNING,
        GmsColour.ORANGE,
        "Made-up heavy showers over the south of the island.",
        "Practice text: keep away from rivers and low bridges.",
    ),
    (
        "high-surf",
        "High surf",
        GmsProduct.WATCH,
        GmsColour.YELLOW,
        "Made-up long swells on the north and east coasts.",
        "Practice text: small craft stay in harbour.",
    ),
    (
        "strong-wind",
        "Strong wind",
        GmsProduct.WARNING,
        GmsColour.YELLOW,
        "Made-up gusts on high ground.",
        "Practice text: tie down loose objects.",
    ),
)


def databases() -> list[Database | None]:
    return [
        database_of("weather products", wxproducts_settings.DATABASE_URL),
        database_of("observation register", eregister_settings.DATABASE_URL),
    ]


def plan() -> list[str]:
    return [
        f"hourly readings of {STATION} for {len(READING_DAYS)} past UTC days, "
        "as archive rows, only on days without any reading",
        "published SAMPLE forecasts: yesterday's evening, and today's morning, "
        "midday, evening and marine",
        "drafts: one tropical outlook, one marine and one heat bulletin",
        f"{len(WARNINGS)} practice warnings (CAP status Exercise), as drafts",
    ]


def sample_id(name: str) -> UUID:
    return uuid5(NAMESPACE, name)


async def _author(session: AsyncSession, result: SeedResult) -> User:
    return acting_as(await sample_user(session, *FORECASTER, result))


async def seed(session: AsyncSession, result: SeedResult) -> None:
    now = datetime.now(UTC)
    author = await _author(session, result)
    await seed_readings(session, author, result, now)
    await seed_products(session, author, result, now)
    await seed_warnings(session, author, result, now)


# ── Readings ─────────────────────────────────────────────────────────────────


def reading(day: date, hour: int) -> dict[str, str]:
    """One valid coded hour: warmest at 14:00 local, coolest before dawn."""
    warmth = math.cos((hour - 18) / 24 * 2 * math.pi)
    shift = day.toordinal() % 5
    air = 270 + round(28 * warmth) + shift
    body = made_up_hour(day, hour)
    body.update(
        air_temp=f"0{air}",
        dew_point=f"0{225 + shift}",
        wind_speed=f"{8 + round(4 * warmth) + shift:02d}",
        wind_dir=f"{7 + shift % 3:02d}",
        # Two waves a day, as the real pressure has in the tropics.
        barometer_reading=f"{1013 + 1.2 * math.cos((hour - 14) / 12 * 2 * math.pi):.1f}",
        notes=READING_NOTE,
    )
    return body


async def seed_readings(
    session: AsyncSession, author: User, result: SeedResult, now: datetime
) -> None:
    register = register_database.create_session()
    if register is None:
        result.skipped.append("readings: EREGISTER_DATABASE_URL is not set")
        return
    async with register:
        for days_ago in READING_DAYS:
            day = now.date() - timedelta(days=days_ago)
            await _seed_day(register, session, author, day, result)


async def _seed_day(
    register: AsyncSession,
    session: AsyncSession,
    author: User,
    day: date,
    result: SeedResult,
) -> None:
    start = datetime.combine(day, time(), tzinfo=UTC)
    # Every state and kind counts, also a rejected row: a day somebody worked on is theirs.
    held = (
        await register.execute(
            text(
                "SELECT observed_at, body ->> 'notes' AS notes"
                " FROM register_observations WHERE station_id = :station"
                " AND observed_at >= :start AND observed_at < :end"
            ),
            {"station": STATION, "start": start, "end": start + timedelta(days=1)},
        )
    ).all()
    await register.rollback()
    if any(row.notes != READING_NOTE for row in held):
        result.skipped.append(f"readings:{day}: the day already holds other readings")
        return
    filled = {row.observed_at for row in held}
    added = 0
    for hour in range(24):
        at = start + timedelta(hours=hour)
        if at in filled:
            continue
        try:
            await entries.create(
                register=register,
                app_session=session,
                data=RegisterObservationCreate(
                    station_id=STATION,
                    kind="SYNOP",
                    observed_at=at,
                    body=reading(day, hour),
                ),
                user=author,
                state="historical",
                expect_empty=True,
            )
        except AppException as error:
            # Somebody saved this hour in between: it is theirs.
            if error.status_code != 409:
                raise
            result.skipped.append(f"readings:{at:%Y-%m-%d %H} UTC: already there")
            continue
        added += 1
    if added:
        result.created.append(f"readings:{day}:{added} hours")


# ── Forecasts, bulletins and the outlook ─────────────────────────────────────


def _forecast(kind: str, day: date) -> dict[str, str]:
    """The values of one daily forecast. The service fills in area, times and byline."""
    values = {"issuedAt": f"{day}T07:00", **_WIND, **_SEA}
    if kind == "marine-forecast":
        return {
            **values,
            "synopsis": f"{MARK} A made-up high pressure area keeps a steady trade wind.",
            "outlook": f"{MARK} Little change in the next two days.",
        }
    values |= {
        **_SKY,
        "summary": f"{MARK} Partly cloudy with a few brief showers, mostly inland.",
        "minTemperature": "24",
    }
    if kind != "evening":
        values["maxTemperature"] = "30"
    if kind == "midday":
        values["observedTemperature"] = "29"
    if kind == "evening":
        for number in range(1, 5):
            prefix = f"day{number}"
            values |= {
                f"{prefix}Weather": f"{MARK} Sunny spells and a passing shower.",
                f"{prefix}Max": str(29 + number % 3),
                f"{prefix}Min": str(23 + number % 2),
                f"{prefix}WindDirFrom": "E",
                f"{prefix}WindSpeedMin": "10",
                f"{prefix}SeaStateFrom": "Slight",
                f"{prefix}WaveHeightMin": "1.0",
            }
    return values


def _drafts(now: datetime) -> dict[str, dict[str, str]]:
    local = now.astimezone(GRENADA).replace(minute=0)
    issue = {
        "issuedAt": f"{local:%Y-%m-%dT%H:%M}",
        "validFrom": f"{local:%Y-%m-%dT%H:%M}",
        "validTo": f"{local + timedelta(days=1):%Y-%m-%dT%H:%M}",
        "nextUpdate": f"{local + timedelta(hours=12):%Y-%m-%dT%H:%M}",
    }
    bulletin = {
        **issue,
        "area": "Grenada, Carriacou and Petite Martinique",
        "level": "Green",
        "notice": "Information",
        "likelihood": "Low",
        "impact": "Minor",
        "impacts": f"{MARK} Made-up minor impacts.",
        "response": f"{MARK} No action is needed.",
    }
    return {
        "outlook": {
            **issue,
            "area": "Tropical Atlantic and Caribbean Sea",
            "source": "Made up for testing",
            "specialInterest": "None",
            "systems": f"{MARK} One invented tropical wave, far to the east.",
            "formation": f"{MARK} Formation is not expected.",
            "formationChance48h": "0",
            "formationChance7d": "10",
        },
        "marine": {
            **bulletin,
            **_WIND,
            **_SEA,
            "synopsis": f"{MARK} A moderate swell from the northeast.",
            "weather": "Fair",
            "visibilityMin": "10",
        },
        "heat": {
            **bulletin,
            "synopsis": f"{MARK} Three warm afternoons in a row.",
            "eventType": "Hot Spell",
            "assessmentBasis": "Forecast",
            "maxTemperature": "32",
            "minTemperature": "26",
            "consecutiveDays": "3",
        },
    }


def decode_evening(content: bytes) -> str:
    """Refuse a damaged file: a replacement character would be published for good."""
    try:
        return content.decode("utf-8")
    except UnicodeDecodeError:
        raise SampleSeedRefusedError("The evening file is not UTF-8 text") from None


def read_evening(raw: str) -> dict[str, str]:
    """The values of one evening forecast from a private JSON file, marked as a sample.

    Such a file may hold text the Met Service wrote, so it never enters the repository
    and no message repeats it. It is checked in full here, before anything is written, and
    the checked values are the ones that are saved.
    """
    try:
        values = json.loads(raw)
    except ValueError:
        raise SampleSeedRefusedError("The evening file is not JSON") from None
    if not isinstance(values, dict) or not all(
        isinstance(value, str) for value in values.values()
    ):
        raise SampleSeedRefusedError("The evening file must hold one object of texts")
    if not all(_storable(value) for value in values.values()):
        raise SampleSeedRefusedError(
            "The evening file is not a forecast that can be saved: it holds a "
            "character the database refuses"
        )
    # Before the mark is added: with it, an empty text would pass as a filled one.
    texts = {
        key: values.get(key, "").removeprefix(MARK).strip()
        for key in ("summary", *(f"day{number}Weather" for number in range(1, 5)))
    }
    if missing := [key for key, words in texts.items() if not words]:
        raise SampleSeedRefusedError(
            "The evening file is not a forecast that can be saved: it lacks "
            f"{', '.join(missing)}"
        )
    values |= {key: f"{MARK} {words}" for key, words in texts.items()}
    complete: dict[str, str] = {}
    try:
        # As given first: completing a value can replace one that is too long to save.
        _product("evening-file", "evening", values)
        complete = validation.normalize("evening", values, forecaster="Sample")
        errors = validation.validate(_product("evening-file", "evening", complete))
    except (ValidationError, ValueError) as error:
        errors = [type(error).__name__]
    if errors:
        raise SampleSeedRefusedError(
            f"The evening file is not a forecast that can be saved: {'; '.join(errors)}"
        ) from None
    if complete["issuedAt"][:10] > datetime.now(GRENADA).date().isoformat():
        raise SampleSeedRefusedError(
            "The evening file is not a forecast that can be saved: its date is after "
            "today"
        )
    return complete


def _storable(value: str) -> bool:
    """PostgreSQL refuses a NUL in JSON, and half a surrogate pair is not UTF-8."""
    try:
        return b"\0" not in value.encode()
    except UnicodeEncodeError:
        return False


async def seed_evening(
    session: AsyncSession, result: SeedResult, values: dict[str, str]
) -> None:
    """Add the evening forecast of a private file, under the sample account's byline."""
    weather = products_database.create_session()
    if weather is None:
        raise SampleSeedRefusedError("WXPRODUCTS_DATABASE_URL is not set")
    now = datetime.now(UTC)
    day = date.fromisoformat(values["issuedAt"][:10])
    async with weather:
        running = await _in_force(weather, now)
        name = f"evening-file:{day}"
        if any(issue.id == sample_id(name) for issue in running):
            return
        if _makes_way("evening", day, [i for i in running if not _is_sample(i, now)]):
            result.skipped.append(f"{name}: a real forecast is already published")
            return
        newer = sorted(
            _day_of(issue)
            for issue in running
            if issue.kind == "evening" and _day_of(issue) > day.isoformat()
        )
        if newer:
            # Only another sample gets here. Publishing would leave the private text in
            # the database for good, on a page nobody sees.
            result.skipped.append(
                f"{name}: hidden by the sample evening forecast of "
                f"{' and '.join(newer)}. Withdraw every one of them at the forecast "
                "desk, then run this again"
            )
            return
        author = await _author(session, result)
        await _write(
            weather,
            author,
            result,
            kind="evening",
            name=name,
            values=values,
            action="publish",
            advisories=await advisory_snapshot.capture(session, weather),
        )


def _is_sample(issue: PublishedIssue, now: datetime) -> bool:
    """One of the seed's own forecasts, for as long as it still says so.

    A forecaster who takes over a sample and removes the mark has made it a real one.
    """
    today = now.astimezone(GRENADA).date()
    own = {
        sample_id(f"{name}:{today - timedelta(days=back)}")
        for back in range(7)
        for name in ("evening-file", *(f"forecast:{kind}" for kind in FORECAST_KINDS))
    }
    says = issue.values.get("summary") or issue.values.get("synopsis", "")
    return issue.id in own and says.startswith(SAMPLE_MARK)


def _day_of(issue: PublishedIssue) -> str:
    return issue.values.get("issuedAt", "")[:10]


async def _in_force(weather: AsyncSession, now: datetime) -> list[PublishedIssue]:
    """The forecasts the public pages can show between now and midnight.

    The same rule as those pages decides it, so a stored forecast without an end time
    counts here exactly when it counts there. The evening is asked for as well because a
    forecast can be published before its issue hour.
    """
    tonight = datetime.combine(
        now.astimezone(GRENADA).date(), time(23, 59), tzinfo=GRENADA
    )
    found = {
        product.id: product
        for at in (now, tonight)
        for product in await products_service.list_published_products(
            weather, None, now=at
        )
    }
    await weather.rollback()
    return [
        published_source.issue(product)
        for product in found.values()
        if product.kind in FORECAST_KINDS
    ]


def _makes_way(kind: str, day: date, real: list[PublishedIssue]) -> bool:
    """Whether a sample would take the place of one of the ``real`` forecasts.

    The public page shows the newest land forecast of a day whatever its kind, and the
    four days after it from the newest evening forecast, which runs until the fifth.
    """
    if kind not in ISSUE_HOURS:
        return any(issue.kind == kind for issue in real)
    return any(
        issue.kind == "evening"
        or (issue.kind in ISSUE_HOURS and _day_of(issue) == day.isoformat())
        for issue in real
    )


async def seed_products(
    session: AsyncSession, author: User, result: SeedResult, now: datetime
) -> None:
    weather = products_database.create_session()
    if weather is None:
        result.skipped.append("forecasts: WXPRODUCTS_DATABASE_URL is not set")
        return
    today = now.astimezone(GRENADA).date()
    # Yesterday's evening forecast covers the next four days, so the public site has a
    # full outlook at once and not only after 18:00.
    due = [("evening", today - timedelta(days=1))]
    due += [(kind, today) for kind in ("marine-forecast", "morning", "midday")]
    due += [("evening", today)]
    async with weather:
        running = await _in_force(weather, now)
        real = [issue for issue in running if not _is_sample(issue, now)]
        files = {
            sample_id(f"evening-file:{today - timedelta(days=back)}")
            for back in range(7)
        }
        file_runs = any(issue.id in files for issue in running)
        for kind, day in due:
            if _makes_way(kind, day, real):
                result.skipped.append(
                    f"forecast:{kind}:{day}: a real forecast would lose its place to it"
                )
                continue
            if kind == "evening" and file_runs:
                result.skipped.append(
                    f"forecast:{kind}:{day}: the one from the evening file is running"
                )
                continue
            await _write(
                weather,
                author,
                result,
                kind=kind,
                name=f"forecast:{kind}:{day}",
                values=_forecast(kind, day),
                action="publish",
                advisories=await advisory_snapshot.capture(session, weather),
            )
        for kind, values in _drafts(now).items():
            await _write(
                weather,
                author,
                result,
                kind=kind,
                name=f"draft:{kind}",
                values=values,
                action="draft",
            )


def _product(
    name: str, kind: str, values: dict[str, str], action: str = "publish"
) -> ProductWrite:
    return ProductWriteAdapter.validate_python(
        {
            "id": sample_id(name),
            "expectedRevision": 0,
            "kind": kind,
            "values": values,
            "action": action,
            "changeSummary": "Sample data",
            "reviewed": True,
        }
    )


async def _write(
    weather: AsyncSession,
    author: User,
    result: SeedResult,
    *,
    kind: str,
    name: str,
    values: dict[str, str],
    action: str,
    advisories: str | None = None,
) -> None:
    """Save a product once. A saved one is never saved again, so edits stay."""
    # The reads before this opened a transaction; the service begins its own.
    await weather.rollback()
    body = _product(name, kind, values, action)
    try:
        await products_service.write_product(
            weather, body, author, advisories=advisories
        )
    except RevisionConflict:
        return
    result.created.append(name)


# ── Practice warnings ────────────────────────────────────────────────────────


def _warning(identifier: str, now: datetime, item: tuple[Any, ...]) -> CapAlertCreate:
    _key, event, product, colour, description, instruction = item
    start = now.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
    return CapAlertCreate(
        identifier=identifier,
        status=CapStatus.EXERCISE,
        note=MARK,
        info=[
            CapInfoCreate(
                event=event,
                severity=severity_for(colour),
                headline=f"SAMPLE, practice only: {event}",
                description=f"{MARK} {description}",
                instruction=instruction,
                effective=start,
                expires=start + timedelta(hours=12),
                parameters=level_parameters(product, colour),
                areas=[CapAreaCreate(area_desc="Grenada", polygons=GRENADA_BOX)],
            )
        ],
    )


async def seed_warnings(
    session: AsyncSession, author: User, result: SeedResult, now: datetime
) -> None:
    for item in WARNINGS:
        identifier = f"urn:grenmet:cap:{sample_id(f'warning:{item[0]}')}"
        if await session.scalar(
            select(CapAlert.id).where(CapAlert.identifier == identifier)
        ):
            continue
        await cap_service.create_alert(
            session=session,
            current_user=author,
            payload=_warning(identifier, now, item),
        )
        result.created.append(f"warning:{item[0]}")
