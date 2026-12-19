"""A missing test dependency fails in CI and skips on a developer machine (#4341)."""

import pytest

from tests.dependency_policy import missing_dependency


def test_a_missing_dependency_fails_in_ci(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CI", "true")
    with pytest.raises(pytest.fail.Exception, match="no Redis"):
        missing_dependency("no Redis")


def test_a_missing_dependency_skips_locally(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("CI", raising=False)
    with pytest.raises(pytest.skip.Exception, match="no Redis"):
        missing_dependency("no Redis")
