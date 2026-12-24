from datetime import date

import pytest

from src.workorders.dates import WorkOrderPeriod, next_date


@pytest.mark.parametrize(
    ("first", "today", "every", "unit", "expected"),
    [
        ("2028-01-31", "2028-01-31", 1, "months", "2028-02-29"),
        ("2028-01-31", "2028-02-29", 1, "months", "2028-03-31"),
        ("2028-02-29", "2028-02-29", 12, "months", "2029-02-28"),
        ("2028-02-29", "2031-02-28", 12, "months", "2032-02-29"),
        ("2027-01-31", "2027-04-02", 1, "months", "2027-04-30"),
        ("2027-01-01", "2027-01-07", 2, "days", "2027-01-09"),
        ("2027-01-01", "2027-02-11", 2, "weeks", "2027-02-12"),
    ],
)
def test_first_occurrence_after_today(
    first: str, today: str, every: int, unit: str, expected: str
) -> None:
    assert next_date(
        date.fromisoformat(first),
        date.fromisoformat(today),
        every,
        WorkOrderPeriod(unit),
    ) == date.fromisoformat(expected)
