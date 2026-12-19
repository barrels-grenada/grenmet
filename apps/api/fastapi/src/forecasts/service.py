"""Public forecast selection; one server clock and explicit source periods."""

import math
from datetime import UTC, datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from src import product_presentation, published_products
from src.product_values import ISSUE_HOURS, local_time, number
from src.published_products import PublishedIssue
from src.utils.timezones import GRENADA

from .schemas import (
    ForecastCondition,
    ForecastObservation,
    ForecastPeriod,
    ForecastSource,
    PublicForecast,
)


def source(product: PublishedIssue) -> ForecastSource:
    values = product.values
    return ForecastSource(
        product_id=product.id,
        revision=product.revision,
        kind=product.kind,
        issued_at=local_time(
            f"{values['issuedAt'][:10]}T{ISSUE_HOURS[product.kind]:02}:00"
        ).astimezone(UTC),
        published_at=datetime.fromisoformat(product.published_at).astimezone(UTC),
    )


def temperature(value: str) -> float | None:
    result = number(value)
    return result if value.strip() and math.isfinite(result) else None


def period(product: PublishedIssue, day: datetime, prefix: str) -> ForecastPeriod:
    provenance = source(product)
    values = product.values

    def value(key: str) -> str:
        return values.get(prefix + key[0].upper() + key[1:] if prefix else key, "")

    details = {
        key: value(key)
        for key in ("wind", "seaState", "highTides", "lowTides", "sunrise", "sunset")
    }
    details["summary"] = values.get(prefix + "Weather" if prefix else "summary", "")
    # The forecaster's sky choice (Clear … Overcast) drives the site's icon;
    # outlook days have it too since 10 Nov 2026. Absent on older issues.
    if value("condition"):
        details["condition"] = value("condition")
    if not prefix:
        for key in ("observedTemperature", "word", "definition"):
            if values.get(key):
                details[key] = values[key]
    return ForecastPeriod(
        date=day.date().isoformat(),
        valid_from=day.astimezone(UTC) if prefix else provenance.issued_at,
        valid_to=(day + timedelta(days=1)).astimezone(UTC),
        source=provenance,
        period_key=prefix,
        high=temperature(
            values.get(prefix + "Max" if prefix else "maxTemperature", "")
        ),
        low=temperature(values.get(prefix + "Min" if prefix else "minTemperature", "")),
        details=details,
        conditions=[
            ForecastCondition(
                icon=tile.icon,
                value=tile.value,
                label=tile.public_label or tile.label,
                quantity=tile.quantity,
                low=tile.low,
                high=tile.high,
            )
            for tile in product_presentation.build_tiles(values, prefix)
        ],
    )


def select_forecast(products: list[PublishedIssue], now: datetime) -> PublicForecast:
    if now.tzinfo is None:
        raise ValueError("Forecast clock must be timezone aware")
    base = (now.astimezone(GRENADA) - timedelta(hours=7)).replace(
        hour=7, minute=0, second=0, microsecond=0
    )
    forecasts = sorted(
        (
            p
            for p in products
            if p.kind in ISSUE_HOURS and published_products.is_current(p, now)
        ),
        key=lambda p: (
            source(p).issued_at,
            source(p).published_at,
            p.revision,
            str(p.id),
        ),
        reverse=True,
    )
    current = next(
        (p for p in forecasts if source(p).issued_at.date() == base.date()), None
    )
    outlook = next((p for p in forecasts if p.kind == "evening"), None)
    periods = []
    for offset in range(5):
        day = base + timedelta(days=offset)
        if offset == 0 and current:
            periods.append(period(current, day, ""))
        # Until today's first issue is published, today comes from the newest
        # evening outlook (last night's day1), as GMS issued it.
        elif outlook and 1 <= (day.date() - source(outlook).issued_at.date()).days <= 4:
            index = (day.date() - source(outlook).issued_at.date()).days
            periods.append(period(outlook, day, f"day{index}"))
        else:
            periods.append(
                ForecastPeriod(
                    date=day.date().isoformat(),
                    valid_from=day.astimezone(UTC),
                    valid_to=(day + timedelta(days=1)).astimezone(UTC),
                )
            )
    observed = next(
        (
            p
            for p in forecasts
            if p.kind == "midday"
            and source(p).issued_at.date() == base.date()
            and temperature(p.values.get("observedTemperature", "")) is not None
        ),
        None,
    )
    observation = None
    if observed:
        value = temperature(observed.values.get("observedTemperature", ""))
        if value is not None:
            observation = ForecastObservation(
                temperature=value, source=source(observed)
            )
    today = [p for p in forecasts if source(p).issued_at.date() == base.date()]
    # One per kind (the newest revision), in issue order.
    by_kind = {p.kind: p for p in reversed(today)}
    return PublicForecast(
        as_of=now.astimezone(UTC),
        base_date=base.date().isoformat(),
        periods=periods,
        observation=observation,
        today_issues=[
            period(p, base, "")
            for p in sorted(by_kind.values(), key=lambda p: source(p).issued_at)
        ],
    )


async def load_forecast(session: AsyncSession, now: datetime) -> PublicForecast:
    return select_forecast(await published_products.list_current(session, now=now), now)
