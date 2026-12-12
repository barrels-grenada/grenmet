from datetime import timedelta
from uuid import uuid4

import pytest
from sqlalchemy import text

from src.main import app
from src.wxproducts import forecast
from src.wxproducts.dependencies import get_session
from src.wxproducts.schemas import PublishedProductAdapter
from src.wxproducts.validation import ISSUE_HOURS, local_time
from tests.wxproducts.test_public_products import insert_product
from tests.wxproducts.test_public_products import weather_db as weather_db


def publication(kind="morning", day="2026-09-14", revision=1):
    values = {
        "issuedAt": f"{day}T{ISSUE_HOURS[kind]:02}:00",
        "summary": kind,
        "maxTemperature": "" if kind == "evening" else "31.5",
        "minTemperature": "25",
        "observedTemperature": "25.9" if kind == "midday" else "",
        "forecaster": "PRIVATE FORECASTER",
        "wind": "ENE",
        "highTides": "09:15",
    }
    for index in range(1, 5):
        values.update(
            {
                f"day{index}Weather": f"Weather day {index}",
                f"day{index}Max": "32",
                f"day{index}Min": "25",
                f"day{index}Wind": "E",
            }
        )
    return PublishedProductAdapter.validate_python(
        {
            "id": uuid4(),
            "kind": kind,
            "revision": revision,
            "publishedAt": f"{day}T10:00:00Z",
            "values": values,
        }
    )


def at(time, products=None):
    if products is None:
        products = [publication(kind) for kind in ISSUE_HOURS]
    return forecast.select_forecast(products, local_time(time))


@pytest.mark.parametrize(
    ("time", "kind"),
    [
        ("2026-09-14T07:00", "morning"),
        ("2026-09-14T11:59", "morning"),
        ("2026-09-14T12:00", "midday"),
        ("2026-09-14T17:59", "midday"),
        ("2026-09-14T18:00", "evening"),
        ("2026-09-15T00:00", "evening"),
        ("2026-09-15T06:59", "evening"),
        # No issue yet on the 15th: the 14th's evening outlook covers today.
        ("2026-09-15T07:00", "evening"),
    ],
)
def test_selection_boundaries(time, kind):
    result = at(time)
    selected = result.periods[0]
    assert (selected.source.kind if selected.source else None) == kind
    assert len(result.periods) == 5
    assert selected.valid_to.hour == 11  # serialized schema normalizes to UTC


def test_late_publications_and_midnight():
    assert at("2026-09-14T13:00", [publication()]).periods[0].source.kind == "morning"
    assert (
        at("2026-09-14T19:00", [publication("midday")]).periods[0].source.kind
        == "midday"
    )
    assert at("2026-09-15T02:00").base_date == "2026-09-14"
    morning = at("2026-09-15T07:00")
    assert morning.base_date == "2026-09-15"
    assert morning.periods[0].period_key == "day1"
    assert morning.periods[0].details["summary"] == "Weather day 1"
    assert morning.periods[1].details["summary"] == "Weather day 2"
    # Today's own issue replaces the outlook day once it is published.
    issued = at(
        "2026-09-15T08:00", [publication(day="2026-09-15"), publication("evening")]
    )
    assert issued.periods[0].source.kind == "morning"
    assert issued.periods[0].period_key == ""
    # An older outlook supplies its matching day.
    older = at("2026-09-15T07:00", [publication("evening", day="2026-09-13")])
    assert older.periods[0].period_key == "day2"
    assert older.periods[0].details["summary"] == "Weather day 2"
    # With no evening outlook either, today stays empty.
    assert at("2026-09-15T07:00", [publication()]).periods[0].source is None


def test_outlook_rollover_revision_and_observation():
    reports = [publication("evening", "2026-09-13"), publication("evening")]
    assert (
        at("2026-09-14T12:00", reports).periods[1].details["summary"] == "Weather day 2"
    )
    assert (
        at("2026-09-14T18:00", reports).periods[1].details["summary"] == "Weather day 1"
    )
    newer = publication("midday", revision=2)
    newer.values["summary"] = "Updated"
    result = at("2026-09-14T13:00", [publication("midday"), newer])
    assert result.periods[0].source.product_id == newer.id
    assert result.periods[0].source.revision == 2
    assert result.periods[0].high == 31.5
    assert result.observation.temperature == 25.9
    assert result.observation.time_basis == "product_issue"
    assert "PRIVATE" not in result.model_dump_json()


def test_future_expiry_and_year_rollover():
    future = publication()
    future.publishedAt = "2026-09-14T18:00:00Z"
    assert at("2026-09-14T08:00", [future]).periods[0].source is None
    assert all(p.source is None for p in at("2026-09-19T07:00").periods)
    result = at("2026-12-30T18:00", [publication("evening", "2026-12-30")])
    assert result.periods[-1].date == "2027-01-03"
    for period in result.periods[1:]:
        assert period.valid_to - period.valid_from == timedelta(days=1)
    assert result.periods[0].high is None


async def test_public_endpoint_privacy_withdrawal_and_outage(
    async_client, weather_db, monkeypatch
):
    await insert_product(weather_db, publication())
    await insert_product(weather_db, publication("midday"), published=False)
    original = forecast.load_forecast

    async def fixed_clock(session, _now):
        return await original(session, local_time("2026-09-14T13:00"))

    monkeypatch.setattr(forecast, "load_forecast", fixed_clock)

    async def override():
        yield weather_db

    app.dependency_overrides[get_session] = override
    url = "/api/v1/wxproducts/public/forecast"
    try:
        result = await async_client.get(url)
        assert result.status_code == 200, result.text
        assert result.headers["cache-control"] == "no-store"
        assert result.json()["periods"][0]["source"]["kind"] == "morning"
        assert "PRIVATE" not in result.text
        await weather_db.execute(text("UPDATE authored_products SET published=NULL"))
        result = await async_client.get(url)
        assert result.status_code == 200
        assert result.json()["periods"][0]["source"] is None

        async def unavailable():
            yield None

        app.dependency_overrides[get_session] = unavailable
        assert (await async_client.get(url)).status_code == 503
    finally:
        app.dependency_overrides.pop(get_session, None)


def test_periods_carry_display_ready_conditions():
    morning = at("2026-09-14T08:00", [publication()]).periods[0]
    tiles = {(c.icon, c.value, c.label) for c in morning.conditions}
    assert ("thermometer-sun", "31.5°C", "Max temp") in tiles
    assert ("wind", "ENE", "Wind") in tiles  # legacy free text falls back
    assert ("arrow-up-to-line", "09:15", "High tides") in tiles
    outlook_day = at("2026-09-14T19:00", [publication("evening")]).periods[1]
    assert ("thermometer-sun", "32°C", "Max temp") in {
        (c.icon, c.value, c.label) for c in outlook_day.conditions
    }


def test_outlook_days_carry_conditions_and_rain_chance():
    evening = publication("evening")
    values = {
        **evening.values,
        "condition": "Fair",
        "rainChance": "Low",
        **{f"day{n}Condition": "Partly cloudy" for n in range(1, 5)},
        **{f"day{n}RainChance": "Medium" for n in range(1, 5)},
    }
    evening = PublishedProductAdapter.validate_python(
        {**evening.model_dump(mode="json"), "values": values}
    )
    tonight, *outlook = at("2026-09-14T19:00", [evening]).periods
    assert tonight.details["condition"] == "Fair"
    assert ("umbrella", "Low", "Chance of rain") in {
        (c.icon, c.value, c.label) for c in tonight.conditions
    }
    for day in outlook:
        assert day.details["condition"] == "Partly cloudy"
        assert ("umbrella", "Medium", "Chance of rain") in {
            (c.icon, c.value, c.label) for c in day.conditions
        }
    # Issues saved before the fields existed send no condition at all.
    older = at("2026-09-14T19:00", [publication("evening")]).periods
    assert all("condition" not in p.details for p in older)


def test_today_issues_keep_earlier_issues_beside_the_newest():
    newer = publication("morning", revision=2)
    newer.values["summary"] = "Morning update"
    products = [publication(), newer, publication("midday"), publication("evening")]
    result = at("2026-09-14T13:00", products)
    kinds = [issue.source.kind for issue in result.today_issues]
    assert kinds == ["morning", "midday"]  # evening is not eligible until 18:00
    assert result.today_issues[0].details["summary"] == "Morning update"
    assert result.today_issues[-1].source == result.periods[0].source
    assert at("2026-09-15T07:00", products).today_issues == []


def test_conditions_carry_the_numbers_for_a_unit_switch():
    values = {
        "issuedAt": "2026-09-14T07:00",
        "maxTemperature": "31.5",
        "minTemperature": "25",
        "windSpeedMin": "7",
        "windSpeedMax": "11",
        "windGust": "28",
        "waveHeightMin": "1.2",
        "waveHeightMax": "1.8",
        "swellHeight": "1.5",
        "swellDir": "NE",
        "tide1Time": "09:15",
        "tide1Type": "High",
        "tide1Height": "0.5",
        "tide2Time": "15:40",
        "tide2Type": "Low",
        "sunrise": "5:59",
    }
    from src.wxproducts import presentation

    tiles = {t.public_label or t.label: t for t in presentation.build_tiles(values)}
    assert (tiles["Max temp"].quantity, tiles["Max temp"].low) == ("temperature", 31.5)
    assert (tiles["Min temp"].high, tiles["Min temp"].quantity) == (25.0, "temperature")
    wind = tiles["Wind speed"]
    assert (wind.quantity, wind.low, wind.high) == ("speed", 7.0, 11.0)
    assert wind.value == "8–13 mph"  # the text stays in GMS's default units
    assert (tiles["Gusts"].quantity, tiles["Gusts"].low) == ("speed", 28.0)
    waves = tiles["Wave height"]
    assert (waves.quantity, waves.low, waves.high) == ("height", 1.2, 1.8)
    assert tiles["Swell · NE"].quantity == "height"
    assert tiles["Swell · NE"].low == 1.5
    high_tide = tiles["High tide"]
    assert (high_tide.quantity, high_tide.low) == ("height", 0.5)
    # The unit-free label is for the public feed; the PDF label keeps its feet.
    assert high_tide.label == "High tide (1.6 ft)"
    assert tiles["Low tide"].quantity is None
    assert tiles["Sunrise"].quantity is None
    # The PDF still gets plain (icon, value, label) tuples, unchanged.
    assert (
        "arrow-up-to-line",
        "09:15",
        "High tide (1.6 ft)",
    ) in presentation.conditions(values)


def test_public_feed_sends_unit_free_labels_and_numbers():
    morning = publication()
    morning.values.update(windSpeedMin="7", windSpeedMax="11")
    period = at("2026-09-14T08:00", [morning]).periods[0]
    wind = next(c for c in period.conditions if c.label == "Wind speed")
    assert (wind.quantity, wind.low, wind.high) == ("speed", 7.0, 11.0)
    assert all("ft)" not in c.label for c in period.conditions)
