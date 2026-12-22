"""The journeys stack's worker leaves out the WIS2 transfer job, and only that (#4632)."""

from pathlib import Path

from arq.worker import get_kwargs

from scripts import e2e_worker
from src.worker.main import WorkerSettings as RealWorker

STACK = Path(__file__).resolve().parents[4] / "scripts/verification/e2e-api.sh"


def test_the_journeys_worker_is_the_real_one_without_the_wis2_transfer() -> None:
    real = get_kwargs(RealWorker)
    journeys = get_kwargs(e2e_worker.WorkerSettings)
    left_out = [job for job in real["cron_jobs"] if job not in journeys["cron_jobs"]]
    assert [job.name for job in left_out] == ["cron:send_wis2_publications"]
    assert len(journeys["cron_jobs"]) == len(real["cron_jobs"]) - 1
    assert {k: v for k, v in journeys.items() if k != "cron_jobs"} == {
        k: v for k, v in real.items() if k != "cron_jobs"
    }


def test_the_journeys_stack_starts_that_worker() -> None:
    text = STACK.read_text()
    assert "arq scripts.e2e_worker.WorkerSettings &" in text
    assert "arq src.worker.main" not in text
