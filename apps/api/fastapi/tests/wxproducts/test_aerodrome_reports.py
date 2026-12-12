"""The Met Service's observations as the source of aerodrome reports (#2888)."""

from datetime import UTC, datetime

import pytest

from src import aerodrome_reports
from src.aerodrome_reports import AerodromeReport
from src.domains import run_registrations
from src.wxproducts import aerodrome_reports as source
from src.wxproducts import database as wx_database
from src.wxproducts.observations import (
    ObservationKind,
    ObservationProvenance,
    ObservationRecord,
)
from tests.naive_time import naive_utc

pytestmark = pytest.mark.asyncio


async def test_wxproducts_is_the_registered_source() -> None:
    run_registrations()
    assert aerodrome_reports._source is source.nearest_report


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
    monkeypatch.setattr(wx_database, "create_session", lambda: None)
    assert await source.nearest_report("TGPY", naive_utc(2026, 11, 26, 14, 10)) is None


class _FakeSession:
    async def __aenter__(self) -> _FakeSession:
        return self

    async def __aexit__(self, *_: object) -> None:
        return None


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

    monkeypatch.setattr(wx_database, "create_session", _FakeSession)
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

    monkeypatch.setattr(wx_database, "create_session", _FakeSession)
    monkeypatch.setattr(source, "list_observations", broken)
    assert await source.nearest_report("TGPY", naive_utc(2026, 11, 26, 14, 10)) is None
