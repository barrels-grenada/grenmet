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

TABLE = (
    Path(__file__).resolve().parents[4] / "packages/gms/src/awkward-moments.cases.json"
)
CASES: list[dict[str, Any]] = json.loads(TABLE.read_text(encoding="utf-8"))["cases"]

at_each_moment = pytest.mark.parametrize(
    "case", CASES, ids=[case["name"] for case in CASES]
)


@at_each_moment
def test_the_register_takes_an_hour_from_one_hour_before_it(
    case: dict[str, Any],
) -> None:
    observed_at = datetime.fromisoformat(case["observedAt"])
    issues = observation_date.check(
        observed_at, now=datetime.fromisoformat(case["now"])
    )
    refused = [] if case["accepted"] else [observation_date.CODE]
    assert [issue.code for issue in issues] == refused


@at_each_moment
def test_the_typed_day_and_hour_are_those_of_the_reading(case: dict[str, Any]) -> None:
    workbook = SynopWorkbook(day=case["day"], time_utc=case["hour"])
    observed_at = datetime.fromisoformat(case["observedAt"])
    assert rules.check_observation_time(workbook, observed_at) == []
    # Dated one month or one day off, the same entry would not pass or not be right.
    for wrong in (observed_at - timedelta(days=1), observed_at + timedelta(hours=1)):
        assert rules.check_observation_time(workbook, wrong) != []


@at_each_moment
def test_the_reading_belongs_to_its_day_in_grenada(case: dict[str, Any]) -> None:
    day = date.fromisoformat(case["grenadaDay"])
    start = public.grenada_day_start(datetime.fromisoformat(case["observedAt"]))
    assert start == datetime(day.year, day.month, day.day, 4, tzinfo=UTC)
