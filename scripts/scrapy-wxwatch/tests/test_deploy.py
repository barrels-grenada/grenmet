"""The systemd files in ``deploy/`` start jobs that exist, and nothing else."""

import re
from pathlib import Path

import run_crawlers

DEPLOY = Path(__file__).parents[1] / "deploy"
SERVICE = (DEPLOY / "wxwatch-collector@.service").read_text()


def _values(text: str, key: str) -> list[str]:
    return re.findall(rf"^{key}=(.*)$", text, flags=re.MULTILINE)


def test_each_timer_is_named_after_a_job():
    timers = {
        path.name.removeprefix("wxwatch-collector@").removesuffix(".timer"): path
        for path in DEPLOY.glob("*.timer")
    }

    assert set(timers) == {"goes19", "goes19-phone", "ecmwf_charts"}
    assert set(timers) <= set(run_crawlers.JOBS)
    for path in timers.values():
        text = path.read_text()
        # Without ``Unit=`` a timer starts the service of the same name.
        assert _values(text, "Unit") == []
        assert len(_values(text, "OnCalendar")) == 1


def test_a_missed_small_run_is_not_made_up_beside_the_desk_run():
    small = (DEPLOY / "wxwatch-collector@goes19-phone.timer").read_text()

    assert _values(small, "Persistent") == ["false"]


def test_the_desk_run_starts_after_the_picture_is_out_and_between_two_small_runs():
    small = (DEPLOY / "wxwatch-collector@goes19-phone.timer").read_text()
    desk = (DEPLOY / "wxwatch-collector@goes19.timer").read_text()
    (first,) = re.findall(r"^\*:(\d\d)/10$", *_values(small, "OnCalendar"))
    (minute,) = re.findall(
        r"^\*-\*-\* 00/3:(\d\d):00 UTC$", *_values(desk, "OnCalendar")
    )

    assert int(minute) >= 20
    # Four minutes or more on both sides.
    assert 4 <= (int(minute) - int(first)) % 10 <= 6


def test_the_service_runs_one_job_without_a_shell_or_a_container():
    assert _values(SERVICE, "ExecStart") == [
        "/opt/wxwatch-collector/.venv/bin/python run_crawlers.py %i"
    ]
    assert _values(SERVICE, "EnvironmentFile") == ["/etc/wxwatch-collector/env"]
    for other in ("docker", "wis2box", "surface"):
        assert other not in SERVICE.lower()


def test_the_service_may_not_write_on_the_machine():
    assert _values(SERVICE, "ProtectSystem") == ["strict"]
    assert _values(SERVICE, "ReadWritePaths") == []
    assert _values(SERVICE, "User") == ["wxwatch"]


def test_systemd_waits_longer_than_the_program_allows_itself():
    (limit,) = _values(SERVICE, "TimeoutStartSec")
    minutes = int(limit.removesuffix("min"))
    jobs = ("goes19", "goes19-phone", "ecmwf_charts")
    longest = max(run_crawlers.CRAWL_POLICIES[job].timeout_seconds for job in jobs)

    assert minutes * 60 > longest
