"""Shutdown and idle timeouts that only work in the right order (#2068).

- Each arq worker's compose ``stop_grace_period`` must exceed its
  ``job_completion_wait``, or SIGKILL lands while jobs are still finishing.
- uvicorn's keep-alive must exceed Traefik's backend idle timeout, or Traefik can
  reuse a connection the API already closed (an occasional 502).
- Postgres gets a grace period too, so a deploy never SIGKILLs it mid-checkpoint.

The same file holds one rule about what the production image carries.
"""

import re
from pathlib import Path

from src.nhc.worker import NhcWorkerSettings
from src.worker.main import WorkerSettings

ROOT = Path(__file__).resolve().parents[4]
COMPOSE = ROOT / "infra" / "docker" / "docker-compose.deploy.yml"
DOCKERFILE = ROOT / "apps" / "api" / "fastapi" / "Dockerfile.prod"
#: Seconds left after the last job finishes, for arq and Redis to close.
SHUTDOWN_MARGIN = 10


def _service(name: str) -> str:
    """One top-level service's block of the deploy compose file, as text. Read as
    text (no YAML library): two-space service keys, as the file is written."""
    text = COMPOSE.read_text()
    match = re.search(
        rf"^  {re.escape(name)}:\n(.*?)(?=^  [a-z0-9-]+:\n|\Z)", text, re.M | re.S
    )
    assert match, f"no service {name!r} in {COMPOSE.name}"
    return match.group(1)


def _setting(block: str, key: str) -> str:
    match = re.search(rf"^    {re.escape(key)}: *(\S+)", block, re.M)
    assert match, f"missing {key}"
    return match.group(1)


def _seconds(value: str) -> int:
    match = re.fullmatch(r"(\d+)s", value)
    assert match, f"expected a value like '60s', got {value!r}"
    return int(match.group(1))


def test_each_worker_stops_after_its_jobs_can_finish() -> None:
    for name, settings in (
        ("worker", WorkerSettings),
        ("nhc-worker", NhcWorkerSettings),
    ):
        grace = _seconds(_setting(_service(name), "stop_grace_period"))
        assert grace >= settings.job_completion_wait + SHUTDOWN_MARGIN, name


def test_the_database_has_a_grace_period_and_is_spared_by_the_oom_killer() -> None:
    db = _service("db")
    assert _seconds(_setting(db, "stop_grace_period")) >= 60
    assert int(_setting(db, "oom_score_adj")) < 0


def test_the_production_image_ships_without_uv() -> None:
    """uv builds the venv in the builder stage. Nothing runs it afterwards, so a
    copy in the runtime stage only adds its scanner findings."""
    runtime = DOCKERFILE.read_text().split("\nFROM ")[-1]
    assert "/bin/uv" not in runtime
    assert "UV_" not in runtime


def test_the_api_keeps_connections_longer_than_traefik() -> None:
    [traefik_idle] = re.findall(
        r"--serversTransport\.forwardingTimeouts\.idleConnTimeout=(\S+)",
        _service("proxy"),
    )
    keep_alive = re.search(r'"--timeout-keep-alive", "(\d+)"', DOCKERFILE.read_text())
    assert keep_alive, "Dockerfile.prod must set --timeout-keep-alive"
    assert int(keep_alive.group(1)) > _seconds(traefik_idle)
