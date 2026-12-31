"""The hazard register's "today" is the date in Grenada, not the UTC date (#797, #1878).

From 20:00 in Grenada the UTC date is already tomorrow: somebody on the evening shift
must still be able to choose today, and nothing is overdue before its day is over."""

from datetime import UTC, date, datetime

import pytest

from src.cases import hazard_controls, hazards
from src.exceptions import AppValidationError
from src.utils import timezones

pytestmark = pytest.mark.no_db_reset

#: 21:30 on 1 March in Grenada.
EVENING = datetime(2027, 3, 2, 1, 30, tzinfo=UTC).replace(tzinfo=None)
TODAY = date(2027, 3, 1)
TOMORROW = date(2027, 3, 2)


@pytest.fixture(autouse=True)
def _evening(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(timezones, "utc_now", lambda: EVENING)
    monkeypatch.setattr(hazards, "utc_now", lambda: EVENING)


def test_today_is_the_date_in_grenada() -> None:
    assert hazards.today() == TODAY


def test_the_present_day_can_be_chosen_in_the_evening() -> None:
    hazards.require_not_past(TODAY, "The review date")


def test_an_action_cannot_have_been_taken_tomorrow() -> None:
    with pytest.raises(AppValidationError):
        hazard_controls._action_taken(TOMORROW, "A. Person")
