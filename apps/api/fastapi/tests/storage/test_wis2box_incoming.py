"""The wis2box incoming storage target (#913)."""

import os
from pathlib import Path
from typing import Any

import pytest

from src.eregister.config import Wis2boxConfig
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


@pytest.mark.parametrize(
    "env",
    [
        {},
        {"WIS2BOX_INCOMING_DIR": "/tmp/in"},
        S3,
        {"WIS2BOX_S3_ENDPOINT_URL": "https://s3.example"},
        {**S3, "WIS2BOX_INCOMING_DIR": "/tmp/in", "WIS2BOX_S3_BUCKET": "other"},
    ],
)
def test_settings_stay_in_step_with_eregister(
    env: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Delete this test when eRegister uses ``src.storage.wis2box_incoming`` itself.

    Until then eRegister's ``Wis2boxConfig`` is a second copy of these settings and
    must keep the same names, defaults and dir/s3/none rule. It compares only the
    fields this module has, over the five environments listed above; eRegister's
    other fields and its sinks are not checked.
    """
    for name in Wis2boxConfig.model_fields:
        monkeypatch.delenv(name, raising=False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    shared = [
        n for n in Wis2boxIncomingConfig.model_fields if n in Wis2boxConfig.model_fields
    ]
    assert set(shared) == set(Wis2boxIncomingConfig.model_fields)
    ours = Wis2boxIncomingConfig(_env_file=None)
    theirs = Wis2boxConfig(_env_file=None)
    for name in shared:
        assert getattr(ours, name) == getattr(theirs, name), name
        assert (
            Wis2boxIncomingConfig.model_fields[name].default
            == Wis2boxConfig.model_fields[name].default
        )
    assert ours.sink == theirs.sink
