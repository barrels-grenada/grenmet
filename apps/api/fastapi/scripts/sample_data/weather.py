"""Sample weather: hourly readings, forecasts and practice warnings.

What keeps each kind inside the system:

* **Readings** are saved as ``historical`` (archive) rows of station 78958. The register
  never sends an archive row to the WMO and never shows one as the current reading
  (``src/eregister/transitions.py``, ``public.py``). They fill whole UTC days that hold
  no reading at all, and leave the newest two days empty: those belong to the observers
  and to ``rehearse_observation_day.py``, which needs a day without any hour.
* **Forecasts** are published, so the public site and GMS Pro have something to show.
  The one mail that quotes a forecast is the daily newsletter, by its temperatures only,
  without the SAMPLE mark. While that newsletter is switched on the forecasts are saved
  as drafts. A forecast somebody else published for the same day is left to stand alone,
  and so is somebody else's evening forecast for as long as it runs.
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

from sqlalchemy import bindparam, select, text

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
from src.feature_flags import service as flag_service
from src.feature_flags.keys import NEWSLETTER_DIGEST
from src.hazard_library.levels import GmsColour, GmsProduct, severity_for
from src.subscriptions.config import subscriptions_settings
from src.utils.timezones import GRENADA
from src.wxproducts import database as products_database
from src.wxproducts import service as products_service
from src.wxproducts.config import wxproducts_settings
from src.wxproducts.exceptions import ProductValidationError, RevisionConflict
from src.wxproducts.schemas import ProductWriteAdapter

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

#: Fixed, so the same item has the same id on every run and every machine.
NAMESPACE: Final = UUID("5e1a2f0c-7d1b-4c57-9a3e-0d6a5b7c1e24")
MARK: Final = "SAMPLE DATA, not real weather."
READING_NOTE: Final = "SAMPLE DATA: made-up values, not an observation."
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
    return acting_as(
        await sample_user(session, "forecast-desk", "Sample", "Forecaster", result)
    )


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


async def _forecast_action(session: AsyncSession, result: SeedResult) -> str:
    if not await flag_service.is_enabled_or(
        session,
        NEWSLETTER_DIGEST,
        fallback=subscriptions_settings.NEWSLETTER_DIGEST_ENABLED,
    ):
        return "publish"
    result.skipped.append(
        "forecasts: saved as drafts, not published, because the daily newsletter is on "
        "and would quote them"
    )
    return "draft"


def read_evening(raw: str) -> dict[str, str]:
    """The values of one evening forecast from a private JSON file, marked as a sample.

    Such a file may hold text the Met Service wrote, so it never enters the repository.
    """
    try:
        values = json.loads(raw)
    except ValueError as error:
        raise SampleSeedRefusedError(
            f"The evening file is not JSON: {error}"
        ) from error
    if not isinstance(values, dict) or not all(
        isinstance(value, str) for value in values.values()
    ):
        raise SampleSeedRefusedError("The evening file must hold one object of texts")
    for key in ("summary", *(f"day{number}Weather" for number in range(1, 5))):
        values[key] = f"{MARK} {values.get(key, '').removeprefix(MARK).strip()}"
    return values


async def seed_evening(
    session: AsyncSession, result: SeedResult, values: dict[str, str]
) -> None:
    """Add the evening forecast of a private file, under the sample account's byline."""
    author = await _author(session, result)
    weather = products_database.create_session()
    if weather is None:
        raise SampleSeedRefusedError("WXPRODUCTS_DATABASE_URL is not set")
    action = await _forecast_action(session, result)
    async with weather:
        try:
            await _write(
                weather,
                author,
                result,
                kind="evening",
                name=f"evening-file:{values.get('issuedAt', '')[:10]}",
                values=values,
                action=action,
                advisories=await advisory_snapshot.capture(session, weather),
            )
        except ProductValidationError as error:
            raise SampleSeedRefusedError(
                f"The evening file is not a forecast that can be saved: {error}"
            ) from error


async def seed_products(
    session: AsyncSession, author: User, result: SeedResult, now: datetime
) -> None:
    weather = products_database.create_session()
    if weather is None:
        result.skipped.append("forecasts: WXPRODUCTS_DATABASE_URL is not set")
        return
    action = await _forecast_action(session, result)
    today = now.astimezone(GRENADA).date()
    # Yesterday's evening forecast covers the next four days, so the public site has a
    # full outlook at once and not only after 18:00.
    due = [("evening", today - timedelta(days=1))]
    due += [(kind, today) for kind in ("marine-forecast", "morning", "midday")]
    due += [("evening", today)]
    async with weather:
        for kind, day in due:
            if await _published_by_others(weather, kind, day, now):
                result.skipped.append(
                    f"forecast:{kind}:{day}: one is already published"
                )
                continue
            await _write(
                weather,
                author,
                result,
                kind=kind,
                name=f"forecast:{kind}:{day}",
                values=_forecast(kind, day),
                action=action,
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


async def _published_by_others(
    weather: AsyncSession, kind: str, day: date, now: datetime
) -> bool:
    """Whether a forecast this seed did not write already speaks for ``day``.

    An evening forecast runs for five days and a newer one replaces it on the public
    site, so any that is still running counts, whatever its day.
    """
    own = [
        sample_id(f"forecast:{kind}:{day - timedelta(days=back)}") for back in range(7)
    ]
    found = await weather.scalar(
        text(
            "SELECT 1 FROM authored_products WHERE kind = :kind"
            " AND id NOT IN :own AND published IS NOT NULL"
            " AND (left(published -> 'values' ->> 'issuedAt', 10) = :day"
            " OR (kind = 'evening' AND published -> 'values' ->> 'validTo' > :now))"
            " LIMIT 1"
        ).bindparams(bindparam("own", expanding=True)),
        {
            "kind": kind,
            "own": own,
            "day": day.isoformat(),
            # Stored times are Grenada wall-clock text of this one shape, so they sort.
            "now": f"{now.astimezone(GRENADA):%Y-%m-%dT%H:%M}",
        },
    )
    await weather.rollback()
    return found is not None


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
    body = ProductWriteAdapter.validate_python(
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
