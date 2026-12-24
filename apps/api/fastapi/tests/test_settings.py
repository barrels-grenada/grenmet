"""Tests for global Settings validation (CORS wildcard guard) and for every settings class."""

import importlib
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError
from pydantic_settings import BaseSettings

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


def _settings_classes() -> list[type[BaseSettings]]:
    """Every class under ``src`` whose file names ``BaseSettings``."""
    found: list[type[BaseSettings]] = []
    for path in sorted(SRC.rglob("*.py")):
        if "BaseSettings" not in path.read_text(encoding="utf-8"):
            continue
        name = ".".join(path.relative_to(SRC.parent).with_suffix("").parts)
        found += [
            item
            for item in vars(importlib.import_module(name)).values()
            if isinstance(item, type)
            and issubclass(item, BaseSettings)
            and item.__module__ == name
        ]
    return found


def test_an_empty_variable_means_the_default_in_every_settings_class() -> None:
    """The deployment passes a variable nobody filled in as an empty text.

    ``class Mine(Ours, BaseSettings)`` loses this rule although ``Ours`` states it: the
    bases are merged from left to right, and ``BaseSettings`` brings a value for every
    rule. Such a class says ``model_config`` itself."""
    classes = _settings_classes()
    assert len(classes) > 30
    others = [
        f"{item.__module__}.{item.__name__}"
        for item in classes
        if item.model_config.get("env_ignore_empty") is not True
    ]
    assert others == [], "say env_ignore_empty=True in: " + ", ".join(others)
