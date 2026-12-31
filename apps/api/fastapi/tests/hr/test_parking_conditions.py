"""The HR app shows the parking conditions a person signs word for word as on the form."""

import re
from pathlib import Path

from src.hr.parking import pdf

PAGE = (Path(__file__).parents[5] / "apps/web/hr/src/lib/parking-shared.ts").read_text()


def test_the_hr_app_shows_the_conditions_of_the_paper_form() -> None:
    shown = PAGE.split("PARKING_CONDITIONS = [", 1)[1].split("]", 1)[0]
    assert tuple(re.findall(r'"([^"]*)"', shown)) == pdf.RULES
