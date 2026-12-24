"""The moments where a date goes wrong, from the table the entry form is tested with too.

``packages/gms/src/awkward-moments.cases.json`` holds the cases; the web side of the same
table is ``apps/web/gaa-admin/src/components/wxproducts/eregister-time.test.ts``.
"""

import json
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from src.eregister import observation_date, public, rules
from src.eregister.schemas import SynopWorkbook
from tests.dependency_policy import missing_dependency

TABLE = (
    Path(__file__).resolve().parents[4] / "packages/gms/src/awkward-moments.cases.json"
)


@pytest.fixture(scope="module")
def cases() -> list[dict[str, Any]]:
    if not TABLE.exists():
        missing_dependency("monorepo packages not mounted (API-only container, #4341)")
    found: list[dict[str, Any]] = json.loads(TABLE.read_text(encoding="utf-8"))["cases"]
    assert found
    return found


def test_the_register_takes_an_hour_from_one_hour_before_it(
    cases: list[dict[str, Any]], subtests: pytest.Subtests
) -> None:
    for case in cases:
        with subtests.test(case["name"]):
            issues = observation_date.check(
                datetime.fromisoformat(case["observedAt"]),
                now=datetime.fromisoformat(case["now"]),
            )
            refused = [] if case["accepted"] else [observation_date.CODE]
            assert [issue.code for issue in issues] == refused


def test_the_typed_day_and_hour_are_those_of_the_reading(
    cases: list[dict[str, Any]], subtests: pytest.Subtests
) -> None:
    for case in cases:
        with subtests.test(case["name"]):
            workbook = SynopWorkbook(day=case["day"], time_utc=case["hour"])
            observed_at = datetime.fromisoformat(case["observedAt"])
            assert rules.check_observation_time(workbook, observed_at) == []
            # Dated one day or one hour off, the same entry is refused.
            for off in (timedelta(days=-1), timedelta(hours=1)):
                assert rules.check_observation_time(workbook, observed_at + off) != []


def test_the_reading_belongs_to_its_day_in_grenada(
    cases: list[dict[str, Any]], subtests: pytest.Subtests
) -> None:
    for case in cases:
        with subtests.test(case["name"]):
            day = date.fromisoformat(case["grenadaDay"])
            start = public.grenada_day_start(datetime.fromisoformat(case["observedAt"]))
            assert start == datetime(day.year, day.month, day.day, 4, tzinfo=UTC)
