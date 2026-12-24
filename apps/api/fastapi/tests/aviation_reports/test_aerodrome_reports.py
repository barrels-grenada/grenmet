"""The Met Service's observations as the source of aerodrome reports (#2888)."""

import asyncio
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta

import pytest

from src import aerodrome_reports, alert_sources
from src.aerodrome_reports import AerodromeReport, Latest
from src.aviation_reports import aerodrome_reports as source
from src.aviation_reports.observations import (
    ObservationKind,
    ObservationProvenance,
    ObservationRecord,
)
from src.domains import run_registrations
from tests.naive_time import naive_utc

pytestmark = pytest.mark.asyncio


async def test_aviation_reports_is_the_registered_source() -> None:
    run_registrations()
    assert aerodrome_reports._source is source.nearest_report
    assert aerodrome_reports._latest_source is source.latest_report


async def test_no_source_means_no_report(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(aerodrome_reports, "_source", None)
    assert (
        await aerodrome_reports.nearest("TGPY", naive_utc(2026, 11, 26, 14, 10)) is None
    )


async def test_the_registered_source_answers(monkeypatch: pytest.MonkeyPatch) -> None:
    report = AerodromeReport("TGPY", naive_utc(2026, 11, 26, 14, 0), "METAR 1400")

    async def fake(station: str, at: datetime) -> AerodromeReport | None:
        assert (station, at) == ("TGPY", naive_utc(2026, 11, 26, 14, 10))
        return report

    monkeypatch.setattr(aerodrome_reports, "_source", None)
    aerodrome_reports.register(fake)
    aerodrome_reports.register(fake)  # the same source again is fine
    assert (
        await aerodrome_reports.nearest("TGPY", naive_utc(2026, 11, 26, 14, 10))
        == report
    )

    async def other(_station: str, _at: datetime) -> AerodromeReport | None:
        return None

    with pytest.raises(ValueError, match="already have a source"):
        aerodrome_reports.register(other)


async def test_nearest_report_without_an_observation_store(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(alert_sources, "_session", None)
    assert await source.nearest_report("TGPY", naive_utc(2026, 11, 26, 14, 10)) is None


def _weather_session(monkeypatch: pytest.MonkeyPatch) -> None:
    async def provider() -> AsyncGenerator[object]:
        yield object()

    monkeypatch.setattr(alert_sources, "_session", provider)


def _row(
    kind: ObservationKind, observed: datetime | None, text: str | None
) -> ObservationRecord:
    return ObservationRecord(
        id=f"x:{kind}:{text}",
        kind=kind,
        station="TGPY",
        observed_at=observed,
        payload={},
        provenance=ObservationProvenance(
            source_system="test", time_basis="source_observation", raw_tac=text
        ),
    )


@pytest.mark.parametrize("correction_first", [True, False])
@pytest.mark.parametrize("known", [True, False])
async def test_of_two_reports_of_one_time_the_correction_counts(
    monkeypatch: pytest.MonkeyPatch, correction_first: bool, known: bool
) -> None:
    observed = datetime(2026, 11, 26, 14, 0, tzinfo=UTC)
    first = _row("METAR", observed, "METAR TGPY 261400Z 09012KT 9999")
    fixed = _row("METAR", observed, "METAR COR TGPY 261400Z 09012KT 3000")
    if known:
        first.issued_at, fixed.issued_at = observed, observed + timedelta(minutes=4)

    async def fake_list(_session: object, **kwargs: object) -> list[ObservationRecord]:
        rows = [fixed, first] if correction_first else [first, fixed]
        return rows if kwargs["kind"] == "METAR" else []

    _weather_session(monkeypatch)
    monkeypatch.setattr(source, "list_observations", fake_list)
    report = await source.nearest_report("TGPY", naive_utc(2026, 11, 26, 14, 10))
    assert report is not None
    assert report.text == "METAR COR TGPY 261400Z 09012KT 3000"


async def test_nearest_report_picks_the_closest_across_metar_and_speci(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    at = naive_utc(2026, 11, 26, 14, 10)
    windows: list[tuple[object, object]] = []

    async def fake_list(_session: object, **kwargs: object) -> list[ObservationRecord]:
        windows.append((kwargs["start"], kwargs["end"]))
        if kwargs["kind"] == "METAR":
            return [
                _row("METAR", datetime(2026, 11, 26, 14, 0, tzinfo=UTC), "METAR 1400"),
                _row("METAR", datetime(2026, 11, 26, 13, 0, tzinfo=UTC), "METAR 1300"),
                _row("METAR", datetime(2026, 11, 26, 14, 9, tzinfo=UTC), None),
            ]
        return [
            _row("SPECI", datetime(2026, 11, 26, 14, 12, tzinfo=UTC), " SPECI 1412 ")
        ]

    _weather_session(monkeypatch)
    monkeypatch.setattr(source, "list_observations", fake_list)
    report = await source.nearest_report("TGPY", at)
    assert report == AerodromeReport(
        station="TGPY", observed_at=naive_utc(2026, 11, 26, 14, 12), text="SPECI 1412"
    )
    assert windows[0] == (
        datetime(2026, 11, 26, 12, 40, tzinfo=UTC),
        datetime(2026, 11, 26, 14, 40, tzinfo=UTC),
    )


async def test_nearest_report_survives_a_weather_database_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def broken(_session: object, **_kwargs: object) -> list[ObservationRecord]:
        raise OSError("connection refused")

    _weather_session(monkeypatch)
    monkeypatch.setattr(source, "list_observations", broken)
    assert await source.nearest_report("TGPY", naive_utc(2026, 11, 26, 14, 10)) is None


async def test_the_latest_read_gives_the_report_or_the_time_of_the_last(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    asked: list[object] = []

    async def fake_list(_session: object, **kwargs: object) -> list[ObservationRecord]:
        asked.append(kwargs["start"])
        start = kwargs["start"]
        assert isinstance(start, datetime)
        rows = [
            _row("METAR", datetime(2026, 11, 26, 15, 0, tzinfo=UTC), None),
            _row("SPECI", datetime(2026, 11, 26, 14, 12, tzinfo=UTC), "SPECI 1412"),
            _row("METAR", datetime(2026, 11, 26, 14, 0, tzinfo=UTC), "METAR 1400"),
        ]
        return [
            row
            for row in rows
            if row.kind == kwargs["kind"]
            and row.observed_at is not None
            and row.observed_at >= start
        ]

    _weather_session(monkeypatch)
    monkeypatch.setattr(source, "list_observations", fake_list)
    near = await source.latest_report("TGPY", naive_utc(2026, 11, 26, 14, 20))
    observed = naive_utc(2026, 11, 26, 14, 12)
    assert near == Latest(AerodromeReport("TGPY", observed, "SPECI 1412"))
    assert len(asked) == 2  # A report is there, so the last one is not looked for.

    late = await source.latest_report("TGPY", naive_utc(2026, 11, 26, 18, 0))
    assert late == Latest(last_observed_at=observed)


async def test_the_latest_read_says_when_it_cannot_tell_and_never_waits_twice(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    at = naive_utc(2026, 11, 26, 14, 20)
    calls = 0

    async def hangs(_session: object, **_kwargs: object) -> list[ObservationRecord]:
        nonlocal calls
        calls += 1
        await asyncio.Event().wait()
        return []

    _weather_session(monkeypatch)
    monkeypatch.setattr(source, "READ_SECONDS", 0.01)
    monkeypatch.setattr(source, "list_observations", hangs)
    assert await source.latest_report("TGPY", at) == Latest(readable=False)
    assert calls == 1
    monkeypatch.setattr(alert_sources, "_session", None)
    assert await source.latest_report("TGPY", at) == Latest(readable=False)
