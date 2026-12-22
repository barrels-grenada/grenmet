"""CAP hand-off to the wis2box incoming storage (#913, slice 1)."""

from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest

from src import provider_health
from src.cap.config import Wis2boxCapConfig
from src.cap.models import CapScope, CapStatus
from src.cap.publish import wis2_channel
from src.cap.publish.publishers import PublishError
from src.cap.publish.wis2_channel import UnsafeKeyError, build_key, publish_wis2box
from src.eregister.config import Wis2boxConfig

PREFIX = "origin/a/wis2/gd-metservice/data/core/weather/advisories-warnings"
SENT = datetime(2026, 12, 22, 9, 30, 5, tzinfo=UTC)
IDENT = "urn:oid:2.49.0.1.308.0.2026.12.22.1"
XML = '<?xml version="1.0" encoding="UTF-8"?><alert><note>Très fort ☃</note></alert>'


def _config(tmp_path: Path, prefix: str | None = PREFIX) -> Wis2boxCapConfig:
    return Wis2boxCapConfig(
        WIS2BOX_INCOMING_DIR=str(tmp_path), WIS2BOX_CAP_TOPIC_HIERARCHY=prefix
    )


async def _send(
    config: Wis2boxCapConfig,
    *,
    identifier: str = IDENT,
    status: CapStatus = CapStatus.ACTUAL,
    scope: CapScope = CapScope.PUBLIC,
    sent: datetime = SENT,
    sink: Any = None,
) -> dict[str, Any]:
    return await publish_wis2box(
        xml=XML,
        identifier=identifier,
        status=status,
        scope=scope,
        sent=sent,
        config=config,
        sink=sink,
    )


def _parts(root: Path) -> list[Path]:
    return list(root.rglob("*.part"))


def _files(root: Path) -> list[Path]:
    return sorted(p for p in root.rglob("*") if p.is_file())


async def test_writes_one_file_with_the_served_bytes(tmp_path: Path) -> None:
    result = await _send(_config(tmp_path))
    files = _files(tmp_path)
    assert len(files) == 1
    key = result["key"]
    assert files[0] == tmp_path / key
    assert key.startswith(f"{PREFIX}/actual_20261222T093005_")
    assert key.endswith(".xml")
    # Same encoding as the public XML route (Response(content=str, charset utf-8)).
    assert files[0].read_bytes() == XML.encode("utf-8")
    assert not _parts(tmp_path)


async def test_update_and_cancel_get_their_own_files(tmp_path: Path) -> None:
    config = _config(tmp_path)
    original = await _send(config)
    update = await _send(
        config, identifier=IDENT + ".2", sent=SENT + timedelta(hours=1)
    )
    cancel = await _send(
        config, identifier=IDENT + ".3", sent=SENT + timedelta(hours=2)
    )
    assert len({original["key"], update["key"], cancel["key"]}) == 3
    assert len(_files(tmp_path)) == 3


@pytest.mark.parametrize(
    "status", [CapStatus.TEST, CapStatus.EXERCISE, CapStatus.DRAFT, CapStatus.SYSTEM]
)
async def test_other_statuses_write_nothing(tmp_path: Path, status: CapStatus) -> None:
    result = await _send(_config(tmp_path), status=status)
    assert result["skipped"] is True
    assert _files(tmp_path) == []


@pytest.mark.parametrize("scope", [CapScope.RESTRICTED, CapScope.PRIVATE])
async def test_non_public_scope_writes_nothing(tmp_path: Path, scope: CapScope) -> None:
    result = await _send(_config(tmp_path), scope=scope)
    assert result["skipped"] is True
    assert _files(tmp_path) == []


async def test_not_configured_writes_nothing_and_does_not_raise(
    tmp_path: Path,
) -> None:
    no_prefix = await _send(_config(tmp_path, prefix=None))
    no_sink = await _send(
        Wis2boxCapConfig(WIS2BOX_CAP_TOPIC_HIERARCHY=PREFIX, WIS2BOX_INCOMING_DIR=None)
    )
    for result in (no_prefix, no_sink):
        assert result["skipped"] is True
        assert result["reason"] == "not configured"
    assert _files(tmp_path) == []


async def test_failing_sink_raises_and_records_health(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[tuple[str, str, str]] = []
    monkeypatch.setattr(
        provider_health,
        "record_failure",
        lambda provider, op, _error: calls.append(("fail", provider, op)),
    )
    monkeypatch.setattr(
        provider_health,
        "record_success",
        lambda provider, op: calls.append(("ok", provider, op)),
    )

    def boom(_key: str, _content: bytes) -> None:
        raise OSError("storage down")

    with pytest.raises(PublishError):
        await _send(_config(tmp_path), sink=boom)
    assert calls == [("fail", "wis2box", "cap")]
    await _send(_config(tmp_path))
    assert calls[-1] == ("ok", "wis2box", "cap")


async def test_unsafe_prefix_is_refused_by_the_handler(tmp_path: Path) -> None:
    with pytest.raises(PublishError):
        await _send(_config(tmp_path, prefix="a/../b"))
    assert _files(tmp_path) == []


@pytest.mark.parametrize(
    "prefix",
    [
        "../x",
        "a/../b",
        "/abs",
        "a\\b",
        "a//b",
        "a/",
        "",
        ".",
        "a/./b",
        "a\x00b",
        "a\nb",
    ],
)
def test_hostile_prefix_is_refused(prefix: str) -> None:
    with pytest.raises(UnsafeKeyError):
        build_key(prefix=prefix, status=CapStatus.ACTUAL, sent=SENT, identifier=IDENT)


@pytest.mark.parametrize("identifier", ["", "a\x00b", "a\nb"])
def test_hostile_identifier_is_refused(identifier: str) -> None:
    with pytest.raises(UnsafeKeyError):
        build_key(
            prefix=PREFIX, status=CapStatus.ACTUAL, sent=SENT, identifier=identifier
        )


@pytest.mark.parametrize("identifier", ["../../etc/passwd", "a\\b", "/x", "a..b"])
def test_path_like_identifier_stays_inside_the_prefix(identifier: str) -> None:
    key = build_key(
        prefix=PREFIX, status=CapStatus.ACTUAL, sent=SENT, identifier=identifier
    )
    name = key.removeprefix(f"{PREFIX}/")
    assert "/" not in name
    assert ".." not in name
    assert name.removesuffix(".xml").replace("_", "").replace("-", "").isalnum()


def test_key_is_stable_lower_case_and_converts_sent_to_utc() -> None:
    zone = timezone(timedelta(hours=-4))
    local = SENT.astimezone(zone)
    one = build_key(prefix=PREFIX, status=CapStatus.ACTUAL, sent=SENT, identifier=IDENT)
    two = build_key(
        prefix=PREFIX, status=CapStatus.ACTUAL, sent=local, identifier=IDENT
    )
    assert one == two
    name = one.removeprefix(f"{PREFIX}/")
    assert name.startswith(
        "actual_20261222T093005_urn-oid-2-49-0-1-308-0-2026-12-22-1-"
    )
    assert name.split("_", 2)[2] == name.split("_", 2)[2].lower()


def test_identifiers_that_clean_alike_never_share_a_key() -> None:
    keys = {
        build_key(prefix=PREFIX, status=CapStatus.ACTUAL, sent=SENT, identifier=i)
        for i in ["A.B", "a-b", "a:b", "a_b", "x" * 200 + "1", "x" * 200 + "2"]
    }
    assert len(keys) == 6


def test_directory_sink_refuses_a_key_outside_the_incoming_directory(
    tmp_path: Path,
) -> None:
    root = tmp_path / "incoming"
    root.mkdir()
    put = wis2_channel.directory_sink(Wis2boxCapConfig(WIS2BOX_INCOMING_DIR=str(root)))
    with pytest.raises(ValueError, match="escapes"):
        put("../outside.xml", b"x")
    assert not (tmp_path / "outside.xml").exists()


@pytest.mark.parametrize(
    "env",
    [
        {},
        {"WIS2BOX_INCOMING_DIR": "/tmp/in"},
        {
            "WIS2BOX_S3_ENDPOINT_URL": "https://s3.example",
            "WIS2BOX_S3_ACCESS_KEY_ID": "k",
            "WIS2BOX_S3_SECRET_ACCESS_KEY": "s",
        },
        {"WIS2BOX_S3_ENDPOINT_URL": "https://s3.example"},
        {
            "WIS2BOX_INCOMING_DIR": "/tmp/in",
            "WIS2BOX_S3_ENDPOINT_URL": "https://s3.example",
            "WIS2BOX_S3_ACCESS_KEY_ID": "k",
            "WIS2BOX_S3_SECRET_ACCESS_KEY": "s",
            "WIS2BOX_S3_BUCKET": "other",
        },
    ],
)
def test_storage_settings_stay_in_step_with_eregister(
    env: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Guard against the CAP copy and eRegister's settings drifting apart."""
    for name in Wis2boxConfig.model_fields:
        monkeypatch.delenv(name, raising=False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    shared = [
        n for n in Wis2boxCapConfig.model_fields if n in Wis2boxConfig.model_fields
    ]
    assert set(shared) == {
        "WIS2BOX_INCOMING_DIR",
        "WIS2BOX_S3_ENDPOINT_URL",
        "WIS2BOX_S3_BUCKET",
        "WIS2BOX_S3_ACCESS_KEY_ID",
        "WIS2BOX_S3_SECRET_ACCESS_KEY",
    }
    cap = Wis2boxCapConfig(_env_file=None)
    erg = Wis2boxConfig(_env_file=None)
    for name in shared:
        assert getattr(cap, name) == getattr(erg, name), name
        assert (
            Wis2boxCapConfig.model_fields[name].default
            == Wis2boxConfig.model_fields[name].default
        )
    assert cap.sink == erg.sink
