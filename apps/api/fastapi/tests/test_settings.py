"""Tests for global Settings validation (CORS wildcard guard) and for every settings class."""

import ast
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from src.config import Settings

SRC = Path(__file__).resolve().parents[1] / "src"


def _required(**overrides: Any) -> dict[str, Any]:
    """Minimum required fields with production-strength secrets."""
    base: dict[str, Any] = {
        "PROJECT_NAME": "test",
        "POSTGRES_SERVER": "localhost",
        "POSTGRES_USER": "user",
        "POSTGRES_PASSWORD": "abc123" * 3,  # 18 chars, mixed
        "FIRST_SUPERUSER": "admin@example.com",
        "FIRST_SUPERUSER_PASSWORD": "abc123" * 2,  # 12 chars, mixed
    }
    base.update(overrides)
    return base


def test_wildcard_cors_rejected_in_production() -> None:
    """FRONTEND_HOST is a raw str, so a wildcard reaches all_cors_origins -> reject."""
    with pytest.raises(ValidationError, match="Wildcard CORS"):
        Settings(
            ENVIRONMENT="production", FRONTEND_HOST="*", _env_file=None, **_required()
        )


def test_explicit_cors_allowed_in_production() -> None:
    settings = Settings(
        ENVIRONMENT="production",
        FRONTEND_HOST="https://app.example.test",
        _env_file=None,
        **_required(),
    )
    assert settings.all_cors_origins[-1] == "https://app.example.test"


def test_wildcard_cors_allowed_locally() -> None:
    # Local must not raise on a wildcard. (Ambient env may inject other origins,
    # so assert membership rather than exact equality.)
    settings = Settings(
        ENVIRONMENT="local", FRONTEND_HOST="*", _env_file=None, **_required()
    )
    assert "*" in settings.all_cors_origins


def test_a_settings_class_keeps_the_rules_of_its_base() -> None:
    """``class Mine(Ours, BaseSettings)`` loses what ``Ours`` says in ``model_config``:
    the bases are merged from left to right, and ``BaseSettings`` brings a value for every
    rule. Then an empty variable no longer means the default, and ``.env.local`` is not
    read. Such a class says ``model_config`` itself."""
    silent = [
        f"{path.relative_to(SRC)}: {node.name}"
        for path in sorted(SRC.rglob("*.py"))
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(node, ast.ClassDef)
        and len(node.bases) > 1
        and ast.unparse(node.bases[-1]) == "BaseSettings"
        and not any(
            isinstance(line, ast.Assign)
            and any(ast.unparse(target) == "model_config" for target in line.targets)
            for line in node.body
        )
    ]
    assert silent == [], "say model_config in the class itself: " + ", ".join(silent)
