"""CAP hand-off to the wis2box incoming storage (#913, slice 1)."""

import os
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest

from src import provider_health
from src.cap.config import Wis2boxCapConfig
from src.cap.models import CapMessageType, CapScope, CapStatus
from src.cap.publish import wis2_channel
from src.cap.publish.publishers import PublishError
from src.storage.service import StorageService
from src.storage.wis2box_incoming import Wis2boxIncomingConfig, default_sink

PREFIX = "origin/a/wis2/gd-metservice/data/core/weather/advisories-warnings"
SENT = datetime(2026, 12, 22, 9, 30, 5, tzinfo=UTC)
IDENT = "urn:oid:2.49.0.1.308.0.2026.12.22.1"
ALERT = CapMessageType.ALERT
NS = "urn:oasis:names:tc:emergency:cap:1.2"


def _xml(
    identifier: str = IDENT,
    msg_type: CapMessageType = ALERT,
    status: CapStatus = CapStatus.ACTUAL,
    scope: CapScope = CapScope.PUBLIC,
    sent: str = "2026-12-22T09:30:05-00:00",
    declaration: str = '<?xml version="1.0" encoding="UTF-8"?>',
    namespace: str = NS,
    extra: str = "",
    root: str = "alert",
) -> str:
    return (
        f"{declaration}"
        f'<{root} xmlns="{namespace}"><identifier>{identifier}</identifier>'
        f"<sender>gms@example.org</sender><sent>{sent}</sent>"
        f"<status>{status.value}</status><msgType>{msg_type.value}</msgType>"
        f"<scope>{scope.value}</scope><note>Très fort \u2603</note>{extra}</{root}>"
    )


XML = _xml()


@pytest.fixture(autouse=True)
def _no_real_target(monkeypatch: pytest.MonkeyPatch) -> None:
    """No test can reach a real wis2box target, whatever the machine's settings hold."""
    for name in list(os.environ):
        if name.upper().startswith("WIS2BOX_"):
            monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(
        wis2_channel, "wis2box_incoming_config", Wis2boxIncomingConfig(_env_file=None)
    )
    monkeypatch.setattr(
        wis2_channel, "wis2box_cap_config", Wis2boxCapConfig(_env_file=None)
    )


def test_defaults_seen_by_a_test_are_empty() -> None:
    assert wis2_channel.wis2box_cap_config.WIS2BOX_CAP_TOPIC_HIERARCHY is None
    assert wis2_channel.wis2box_incoming_config.sink is None
    assert default_sink(wis2_channel.wis2box_incoming_config) is None


def _stamp(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S-00:00")


async def _send(
    tmp_path: Path,
    *,
    prefix: str | None = PREFIX,
    identifier: str = IDENT,
    msg_type: CapMessageType = ALERT,
    status: CapStatus = CapStatus.ACTUAL,
    scope: CapScope = CapScope.PUBLIC,
    sent: datetime = SENT,
    sink: Any = None,
    storage: Wis2boxIncomingConfig | None = None,
    xml: str | None = None,
) -> dict[str, Any]:
    return await wis2_channel.publish_wis2box(
        xml=xml
        if xml is not None
        else _xml(identifier, msg_type, status, scope, _stamp(sent)),
        identifier=identifier,
        msg_type=msg_type,
        status=status,
        scope=scope,
        sent=sent,
        config=Wis2boxCapConfig(_env_file=None, WIS2BOX_CAP_TOPIC_HIERARCHY=prefix),
        storage=storage
        or Wis2boxIncomingConfig(_env_file=None, WIS2BOX_INCOMING_DIR=str(tmp_path)),
        sink=sink,
    )


def _parts(root: Path) -> list[Path]:
    return list(root.rglob("*.part"))


def _files(root: Path) -> list[Path]:
    return sorted(p for p in root.rglob("*") if p.is_file())


async def test_writes_one_file_with_the_served_bytes(tmp_path: Path) -> None:
    result = await _send(tmp_path)
    files = _files(tmp_path)
    assert len(files) == 1
    key = result["key"]
    assert files[0] == tmp_path / key
    assert key.startswith(f"{PREFIX}/alert_20261222T093005_")
    assert key.endswith(".xml")
    # Same encoding as the public XML route (Response(content=str, charset utf-8)).
    assert files[0].read_bytes() == XML.encode("utf-8")
    assert not _parts(tmp_path)


async def test_sink_gets_the_xml_content_type(tmp_path: Path) -> None:
    seen: list[tuple[str, bytes, str]] = []
    await _send(tmp_path, sink=lambda *args: seen.append(args))
    assert len(seen) == 1
    assert seen[0][1] == XML.encode("utf-8")
    assert seen[0][2] == "application/xml"


async def test_update_and_cancel_get_their_own_files(tmp_path: Path) -> None:
    original = await _send(tmp_path)
    update = await _send(
        tmp_path,
        identifier=IDENT + ".2",
        msg_type=CapMessageType.UPDATE,
        sent=SENT + timedelta(hours=1),
    )
    cancel = await _send(
        tmp_path,
        identifier=IDENT + ".3",
        msg_type=CapMessageType.CANCEL,
        sent=SENT + timedelta(hours=2),
    )
    assert len({original["key"], update["key"], cancel["key"]}) == 3
    assert "/update_" in update["key"]
    assert "/cancel_" in cancel["key"]
    assert len(_files(tmp_path)) == 3


@pytest.mark.parametrize(
    "status", [CapStatus.TEST, CapStatus.EXERCISE, CapStatus.DRAFT, CapStatus.SYSTEM]
)
async def test_other_statuses_write_nothing(tmp_path: Path, status: CapStatus) -> None:
    result = await _send(tmp_path, status=status)
    assert result["skipped"] is True
    assert _files(tmp_path) == []


@pytest.mark.parametrize("scope", [CapScope.RESTRICTED, CapScope.PRIVATE])
async def test_non_public_scope_writes_nothing(tmp_path: Path, scope: CapScope) -> None:
    result = await _send(tmp_path, scope=scope)
    assert result["skipped"] is True
    assert _files(tmp_path) == []


@pytest.mark.parametrize("msg_type", [CapMessageType.ACK, CapMessageType.ERROR])
async def test_ack_and_error_write_nothing(
    tmp_path: Path, msg_type: CapMessageType
) -> None:
    result = await _send(tmp_path, msg_type=msg_type)
    assert result["skipped"] is True
    assert _files(tmp_path) == []


async def test_not_configured_writes_nothing_and_does_not_raise(
    tmp_path: Path,
) -> None:
    no_prefix = await _send(tmp_path, prefix=None)
    no_sink = await _send(tmp_path, storage=Wis2boxIncomingConfig(_env_file=None))
    for result in (no_prefix, no_sink):
        assert result["skipped"] is True
        assert result["reason"] == "not configured"
    assert _files(tmp_path) == []


async def test_no_storage_client_is_built_without_a_prefix(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fail(_config: Any) -> Any:
        raise AssertionError("sink built without a prefix")

    monkeypatch.setattr(wis2_channel, "default_sink", fail)
    result = await _send(tmp_path, prefix=None)
    assert result["reason"] == "not configured"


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

    def boom(_key: str, _content: bytes, _content_type: str) -> None:
        raise OSError("storage down")

    with pytest.raises(PublishError) as raised:
        await _send(tmp_path, sink=boom)
    assert raised.value.details["identifier"] == IDENT
    assert "key" in raised.value.details
    assert calls == [("fail", "wis2box", "cap")]
    await _send(tmp_path)
    assert calls[-1] == ("ok", "wis2box", "cap")


async def test_unsafe_prefix_is_refused_by_the_handler(tmp_path: Path) -> None:
    with pytest.raises(PublishError) as raised:
        await _send(tmp_path, prefix="a/../b")
    assert raised.value.details["error"] == "UnsafeKeyError"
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
        "a b",
        "a%2e%2e/b",
        "a/\u0430b",  # Cyrillic a, a look-alike of Latin a
        "-a/b",
    ],
)
def test_hostile_prefix_is_refused(prefix: str) -> None:
    with pytest.raises(wis2_channel.UnsafeKeyError):
        wis2_channel.build_key(
            prefix=prefix, msg_type=ALERT, sent=SENT, identifier=IDENT
        )


@pytest.mark.parametrize("identifier", ["", "a\x00b", "a\nb"])
def test_hostile_identifier_is_refused(identifier: str) -> None:
    with pytest.raises(wis2_channel.UnsafeKeyError):
        wis2_channel.build_key(
            prefix=PREFIX, msg_type=ALERT, sent=SENT, identifier=identifier
        )


@pytest.mark.parametrize("identifier", ["../../etc/passwd", "a\\b", "/x", "a..b"])
def test_path_like_identifier_stays_inside_the_prefix(identifier: str) -> None:
    key = wis2_channel.build_key(
        prefix=PREFIX, msg_type=ALERT, sent=SENT, identifier=identifier
    )
    name = key.removeprefix(f"{PREFIX}/")
    assert "/" not in name
    assert ".." not in name
    assert name.removesuffix(".xml").replace("_", "").replace("-", "").isalnum()


def test_key_is_stable_lower_case_and_converts_sent_to_utc() -> None:
    local = SENT.astimezone(timezone(timedelta(hours=-4)))
    one = wis2_channel.build_key(
        prefix=PREFIX, msg_type=ALERT, sent=SENT, identifier=IDENT
    )
    two = wis2_channel.build_key(
        prefix=PREFIX, msg_type=ALERT, sent=local, identifier=IDENT
    )
    assert one == two
    name = one.removeprefix(f"{PREFIX}/")
    assert name.startswith("alert_20261222T093005_urn-oid-2-49-0-1-308-0-2026-12-22-1-")
    assert name.split("_", 2)[2] == name.split("_", 2)[2].lower()


def test_identifiers_that_clean_alike_never_share_a_key() -> None:
    keys = {
        wis2_channel.build_key(prefix=PREFIX, msg_type=ALERT, sent=SENT, identifier=i)
        for i in ["A.B", "a-b", "a:b", "a_b", "x" * 200 + "1", "x" * 200 + "2"]
    }
    assert len(keys) == 6


@pytest.mark.parametrize(
    "prefix",
    [
        PREFIX,
        "urn:wmo:md:gd-metservice:cap.warnings",
        "a_b/c-d/e.f",
    ],
)
def test_plain_prefixes_are_accepted(prefix: str) -> None:
    name = wis2_channel.build_key(
        prefix=prefix, msg_type=ALERT, sent=SENT, identifier=IDENT
    )
    assert name.startswith(f"{prefix}/alert_")


@pytest.mark.parametrize(
    ("field", "kwargs"),
    [
        ("identifier", {"identifier": "other-id"}),
        ("status", {"status": CapStatus.TEST}),
        ("scope", {"scope": CapScope.RESTRICTED}),
        ("msgType", {"msg_type": CapMessageType.CANCEL}),
    ],
)
async def test_document_that_differs_from_an_argument_is_not_written(
    tmp_path: Path, field: str, kwargs: dict[str, Any]
) -> None:
    # The document says Actual, Public, Alert and IDENT; one argument says otherwise.
    # A differing status or scope is skipped by the argument guard, so make the
    # argument the permitted value and the document the odd one.
    if field in ("status", "scope"):
        document = _xml(**kwargs)
        arguments: dict[str, Any] = {}
    elif field == "msgType":
        document = _xml(msg_type=CapMessageType.CANCEL)
        arguments = {}
    else:
        document = _xml(identifier="other-id")
        arguments = {}
    with pytest.raises(PublishError) as raised:
        await _send(tmp_path, xml=document, **arguments)
    assert raised.value.details == {
        "error": "XmlMismatch",
        "identifier": IDENT,
        "field": field,
        "permanent": True,
    }
    assert _files(tmp_path) == []


@pytest.mark.parametrize(
    "document",
    [
        "this is not xml",
        "",
        '<!DOCTYPE alert [<!ENTITY e "x">]><alert><identifier>&e;</identifier></alert>',
        "<alert><identifier>x</identifier>",
    ],
)
async def test_unparsable_or_dtd_document_is_not_written(
    tmp_path: Path, document: str
) -> None:
    with pytest.raises(PublishError) as raised:
        await _send(tmp_path, xml=document)
    assert raised.value.details["field"] == "document"
    assert "this is not xml" not in str(raised.value.details)
    assert _files(tmp_path) == []


async def test_switched_off_hand_off_skips_even_for_a_mismatching_document(
    tmp_path: Path,
) -> None:
    document = _xml(status=CapStatus.TEST)
    no_prefix = await _send(tmp_path, prefix=None, xml=document)
    no_sink = await _send(
        tmp_path, xml=document, storage=Wis2boxIncomingConfig(_env_file=None)
    )
    for result in (no_prefix, no_sink):
        assert result["skipped"] is True
        assert result["reason"] == "not configured"
    assert _files(tmp_path) == []


SIGNATURE = (
    '<Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><SignedInfo/>'
    "<SignatureValue>abc</SignatureValue></Signature>"
)


@pytest.mark.parametrize(
    ("field", "document"),
    [
        ("document", _xml(declaration='<?xml version="1.0" encoding="ISO-8859-1"?>')),
        ("document", _xml(declaration='<?xml version="1.0" encoding="utf-16"?>')),
        ("document", "\ufeff" + _xml()),
        ("document", _xml(namespace="urn:example:other")),
        ("document", _xml(root="feed")),
        ("identifier", _xml(extra="<identifier>other</identifier>")),
        ("status", _xml(extra="<status>Test</status>")),
        ("scope", _xml(extra="<scope>Private</scope>")),
        ("msgType", _xml(extra="<msgType>Cancel</msgType>")),
        ("sent", _xml(sent="2026-12-22T09:30:06-00:00")),
        ("sent", _xml(sent="2026-12-22T09:30:05")),
        ("sent", _xml(sent="not a time")),
        ("identifier", _xml(identifier=" " + IDENT)),
        ("identifier", _xml(identifier=IDENT + " ")),
    ],
)
async def test_hardened_document_check_refuses(
    tmp_path: Path, field: str, document: str
) -> None:
    with pytest.raises(PublishError) as raised:
        await _send(tmp_path, xml=document)
    assert raised.value.details["field"] == field
    assert raised.value.details["permanent"] is True
    assert _files(tmp_path) == []


async def test_a_field_named_inside_an_other_namespace_does_not_count(
    tmp_path: Path,
) -> None:
    foreign = '<x xmlns="urn:example:other"><identifier>zzz</identifier></x>'
    nested = _xml(extra=foreign)
    result = await _send(tmp_path, xml=nested)
    assert "key" in result


async def test_missing_field_is_refused(tmp_path: Path) -> None:
    document = _xml().replace("<scope>Public</scope>", "")
    with pytest.raises(PublishError) as raised:
        await _send(tmp_path, xml=document)
    assert raised.value.details["field"] == "scope"
    assert _files(tmp_path) == []


async def test_signed_message_is_written_unchanged(tmp_path: Path) -> None:
    document = _xml(extra=SIGNATURE)
    result = await _send(tmp_path, xml=document)
    assert (tmp_path / result["key"]).read_bytes() == document.encode("utf-8")


async def test_fractional_seconds_in_the_argument_still_match(tmp_path: Path) -> None:
    result = await _send(tmp_path, sent=SENT.replace(microsecond=123456))
    assert "key" in result


async def test_declared_utf8_in_any_case_is_accepted(tmp_path: Path) -> None:
    document = _xml(declaration="<?xml version='1.0' encoding='utf-8'?>")
    assert "key" in await _send(tmp_path, xml=document)


async def test_s3_write_through_the_handler(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, bytes, str | None]] = []

    def fake_put(
        _self: StorageService,
        name: str,
        data: bytes,
        *,
        content_type: str | None = None,
    ) -> None:
        calls.append((name, data, content_type))

    monkeypatch.setattr(StorageService, "put_object", fake_put)
    storage = Wis2boxIncomingConfig(
        _env_file=None,
        WIS2BOX_S3_ENDPOINT_URL="https://s3.example",
        WIS2BOX_S3_ACCESS_KEY_ID="id",
        WIS2BOX_S3_SECRET_ACCESS_KEY="value",
    )
    result = await _send(Path("."), storage=storage)
    assert len(calls) == 1
    assert calls[0][0] == result["key"]
    assert calls[0][1] == XML.encode("utf-8")
    assert calls[0][2] == "application/xml"
