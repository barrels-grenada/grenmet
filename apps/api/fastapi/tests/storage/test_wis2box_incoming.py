"""The wis2box incoming storage target (#913)."""

import os
from pathlib import Path
from typing import Any

import pytest
from botocore.exceptions import EndpointConnectionError

from src import provider_health, recipients
from src.storage.service import StorageService
from src.storage.wis2box_incoming import (
    Wis2boxIncomingConfig,
    default_sink,
    directory_sink,
    s3_sink,
)


@pytest.fixture(autouse=True)
def _no_real_target(monkeypatch: pytest.MonkeyPatch) -> None:
    """No test can reach a real wis2box target, whatever the machine's settings hold."""
    for name in list(os.environ):
        if name.upper().startswith("WIS2BOX_"):
            monkeypatch.delenv(name, raising=False)


S3 = {
    "WIS2BOX_S3_ENDPOINT_URL": "https://s3.example",
    "WIS2BOX_S3_ACCESS_KEY_ID": "k",
    "WIS2BOX_S3_SECRET_ACCESS_KEY": "s",
}


def test_directory_sink_writes_bytes_without_leftovers(tmp_path: Path) -> None:
    put = directory_sink(
        Wis2boxIncomingConfig(_env_file=None, WIS2BOX_INCOMING_DIR=str(tmp_path))
    )
    put("a/b/file.xml", b"<x>\xc3\xa9</x>", "application/xml")
    assert (tmp_path / "a/b/file.xml").read_bytes() == b"<x>\xc3\xa9</x>"
    assert [p.name for p in (tmp_path / "a/b").iterdir()] == ["file.xml"]


def test_directory_sink_leaves_no_part_file_when_the_write_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fail(_self: Path, _target: Any) -> None:
        raise OSError("rename failed")

    put = directory_sink(
        Wis2boxIncomingConfig(_env_file=None, WIS2BOX_INCOMING_DIR=str(tmp_path))
    )
    monkeypatch.setattr(Path, "replace", fail)
    with pytest.raises(OSError, match="rename failed"):
        put("a/file.xml", b"x", "application/xml")
    assert list(tmp_path.rglob("*.part")) == []
    assert not (tmp_path / "a/file.xml").exists()


def test_directory_sink_refuses_a_key_outside_the_incoming_directory(
    tmp_path: Path,
) -> None:
    root = tmp_path / "incoming"
    root.mkdir()
    put = directory_sink(
        Wis2boxIncomingConfig(_env_file=None, WIS2BOX_INCOMING_DIR=str(root))
    )
    with pytest.raises(ValueError, match="escapes"):
        put("../outside.xml", b"x", "application/xml")
    assert not (tmp_path / "outside.xml").exists()


@pytest.mark.parametrize("environment", ["local", "staging", "production"])
def test_only_production_writes_to_a_bucket(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, environment: str
) -> None:
    """The bucket may be that of the wis2box that publishes to the world."""
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", environment)
    production = environment == "production"
    bucket = Wis2boxIncomingConfig(_env_file=None, **S3)
    assert bucket.sink == ("s3" if production else None)
    assert (default_sink(bucket) is not None) is production
    folder = Wis2boxIncomingConfig(
        _env_file=None, WIS2BOX_INCOMING_DIR=str(tmp_path), **S3
    )
    assert folder.sink == "dir"


def test_s3_sink_puts_the_key_bytes_and_content_type(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, bytes, str | None]] = []

    def fake_put(
        _self: StorageService, key: str, data: bytes, *, content_type: str | None = None
    ) -> None:
        calls.append((key, data, content_type))

    monkeypatch.setattr(StorageService, "put_object", fake_put)
    config = Wis2boxIncomingConfig(_env_file=None, **S3)
    put = default_sink(config)
    assert put is not None
    put("p/alert_x.xml", b"<a/>", "application/xml")
    assert calls == [("p/alert_x.xml", b"<a/>", "application/xml")]
    assert s3_sink(config) is not None


def test_no_sink_when_nothing_is_configured() -> None:
    assert default_sink(Wis2boxIncomingConfig(_env_file=None)) is None


def test_a_failed_write_counts_for_wis2box_and_not_for_the_platform_storage(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class Down:
        def put_object(self, **_: Any) -> None:
            raise EndpointConnectionError(endpoint_url="https://s3.example")

    counted: list[tuple[str, str]] = []
    monkeypatch.setattr(StorageService, "client", Down())
    monkeypatch.setattr(
        provider_health,
        "record_failure",
        lambda provider, operation, _error: counted.append((provider, operation)),
    )
    put = s3_sink(Wis2boxIncomingConfig(_env_file=None, **S3))
    with pytest.raises(EndpointConnectionError):
        put("p/alert_x.xml", b"<a/>", "application/xml")
    assert counted == [("wis2box", "put")]
