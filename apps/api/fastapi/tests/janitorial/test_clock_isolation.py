"""The janitorial server clock is real unless a test asks for it to be frozen (#3303)."""

from datetime import datetime
from zoneinfo import ZoneInfo

from src.janitorial.work import service as work_service


def test_the_server_clock_runs_in_real_time_without_the_clock_fixture() -> None:
    real_now = datetime.now(ZoneInfo("America/Grenada"))
    drift = abs((work_service._now() - real_now).total_seconds())
    assert drift < 60
