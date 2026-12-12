"""The almanac scripts refuse a database unless it is local, or its host is confirmed.

A run needs no confirmation only when ENVIRONMENT is ``local`` AND the host is a local
one. Every other combination needs ``--confirm-host``, including ``local`` with a
remote host, and production with the Compose name ``db`` (#2210)."""

import pytest

from src.almanac.target import TargetNotConfirmedError, require_confirmed
from src.config import settings


@pytest.mark.parametrize("host", ["localhost", "127.0.0.1", "db"])
def test_local_environment_on_a_local_host_needs_no_confirmation(
    host: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "ENVIRONMENT", "local")
    require_confirmed(host, None)


def test_local_environment_with_a_remote_host_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A shell left on the default ENVIRONMENT=local but pointed at production."""
    monkeypatch.setattr(settings, "ENVIRONMENT", "local")
    with pytest.raises(TargetNotConfirmedError, match=r"--confirm-host db\.prod"):
        require_confirmed("db.prod", None)
    require_confirmed("db.prod", "db.prod")


def test_production_on_the_compose_host_db_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    with pytest.raises(TargetNotConfirmedError, match="--confirm-host db"):
        require_confirmed("db", None)
    require_confirmed("db", "db")


def test_remote_host_needs_its_name_repeated(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    with pytest.raises(TargetNotConfirmedError, match=r"--confirm-host db\.prod"):
        require_confirmed("db.prod", None)
    with pytest.raises(TargetNotConfirmedError):
        require_confirmed("db.prod", "db.staging")
    require_confirmed("db.prod", "db.prod")


@pytest.mark.parametrize("environment", ["staging", "production"])
@pytest.mark.parametrize("host", ["db", "postgres", "localhost"])
def test_a_deployed_environment_needs_its_host_even_if_it_looks_local(
    environment: str, host: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "ENVIRONMENT", environment)
    with pytest.raises(TargetNotConfirmedError, match=f"--confirm-host {host}"):
        require_confirmed(host, None)
    require_confirmed(host, host)
