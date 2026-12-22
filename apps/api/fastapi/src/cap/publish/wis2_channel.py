"""CAP wis2box hand-off: drop one published message's stored XML into the incoming storage.

``publish_wis2box`` writes ONE object per message at ``<prefix>/<status>_<sent>_<slug>.xml``
with the stored bytes unchanged (a signed message must stay intact). It is meant to
run from a worker job after the publish commit; it never touches the database.
Failures raise ``PublishError`` so the dispatcher's retry applies.

The sink code is a small copy of ``src/eregister/publisher.py`` because one product
module may not import another (ADR-0077); ``tests/cap/test_wis2_channel.py`` keeps the
shared settings in step.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import re
import tempfile
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from src import provider_health
from src.cap.config import Wis2boxCapConfig, wis2box_cap_config
from src.cap.models import CapScope, CapStatus
from src.cap.publish.publishers import PublishError
from src.storage.config import StorageConfig
from src.storage.service import StorageService

logger = logging.getLogger(__name__)

KIND = "publish.wis2box"
CONTENT_TYPE = "application/xml"
_SLUG_MAX = 60
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")

# (object key, XML bytes) -> stored
Sink = Callable[[str, bytes], None]


class UnsafeKeyError(ValueError):
    """A prefix or identifier that could leave the CAP dataset folder."""


def _check_prefix(prefix: str) -> str:
    if (
        not prefix
        or prefix.startswith("/")
        or "\\" in prefix
        or _CONTROL.search(prefix)
    ):
        raise UnsafeKeyError("unsafe wis2box key prefix")
    if any(part in ("", ".", "..") for part in prefix.split("/")):
        raise UnsafeKeyError("unsafe wis2box key prefix")
    return prefix


def _slug(identifier: str) -> str:
    """Lower-case ``[a-z0-9-]`` text plus a hash of the full identifier.

    The hash (first 16 hex characters of SHA-256 over the whole identifier) keeps two
    identifiers that clean to the same text, or that are cut at the length limit, apart.
    """
    if not identifier or _CONTROL.search(identifier):
        raise UnsafeKeyError("unsafe CAP identifier")
    text = re.sub(r"[^a-z0-9]+", "-", identifier.lower()).strip("-")[:_SLUG_MAX]
    digest = hashlib.sha256(identifier.encode("utf-8")).hexdigest()[:16]
    return f"{text.strip('-')}-{digest}" if text.strip("-") else digest


def build_key(
    *, prefix: str, status: CapStatus | str, sent: datetime, identifier: str
) -> str:
    """The object key; raises ``UnsafeKeyError`` rather than cleaning a hostile input."""
    prefix = _check_prefix(prefix)
    when = sent.replace(tzinfo=UTC) if sent.tzinfo is None else sent.astimezone(UTC)
    state = status.value if isinstance(status, CapStatus) else str(status)
    state = re.sub(r"[^a-z]", "", state.lower())
    if not state:
        raise UnsafeKeyError("unsafe CAP status")
    return f"{prefix}/{state}_{when:%Y%m%dT%H%M%S}_{_slug(identifier)}.xml"


def directory_sink(config: Wis2boxCapConfig) -> Sink:
    def put(key: str, content: bytes) -> None:
        root = Path(config.WIS2BOX_INCOMING_DIR or "")
        target = (root / key).resolve()
        if root.resolve() not in target.parents:
            raise ValueError("Object key escapes the incoming directory")
        target.parent.mkdir(parents=True, exist_ok=True)
        # Write then rename so wis2box never reads a half-written file.
        handle, temporary = tempfile.mkstemp(dir=target.parent, suffix=".part")
        try:
            with os.fdopen(handle, "wb") as stream:
                stream.write(content)
            Path(temporary).replace(target)
        except BaseException:
            Path(temporary).unlink(missing_ok=True)
            raise

    return put


def s3_sink(config: Wis2boxCapConfig) -> Sink:
    service = StorageService(
        StorageConfig(
            STORAGE_ENDPOINT_URL=config.WIS2BOX_S3_ENDPOINT_URL,
            STORAGE_BUCKET=config.WIS2BOX_S3_BUCKET,
            STORAGE_ACCESS_KEY_ID=config.WIS2BOX_S3_ACCESS_KEY_ID,
            STORAGE_SECRET_ACCESS_KEY=config.WIS2BOX_S3_SECRET_ACCESS_KEY,
        )
    )

    def put(key: str, content: bytes) -> None:
        service.put_object(key, content, content_type=CONTENT_TYPE)

    return put


def default_sink(config: Wis2boxCapConfig) -> Sink | None:
    kind = config.sink
    if kind == "dir":
        return directory_sink(config)
    if kind == "s3":
        return s3_sink(config)
    return None


def _skipped(reason: str) -> dict[str, Any]:
    return {"skipped": True, "reason": reason, "kind": KIND}


async def publish_wis2box(
    *,
    xml: str,
    identifier: str,
    status: CapStatus,
    scope: CapScope,
    sent: datetime,
    config: Wis2boxCapConfig | None = None,
    sink: Sink | None = None,
) -> dict[str, Any]:
    """Write the stored XML (``CapSnapshot.xml``) of one message to wis2box.

    Returns ``{"skipped": True, "reason": ...}`` when wis2box is not configured or the
    message is not Actual and Public; otherwise ``{"key": ..., "bytes": n}``.
    """
    if status != CapStatus.ACTUAL or scope != CapScope.PUBLIC:
        return _skipped("only Actual, Public messages go to wis2box")
    config = config or wis2box_cap_config
    sink = sink or default_sink(config)
    prefix = config.WIS2BOX_CAP_TOPIC_HIERARCHY
    if sink is None or not prefix:
        return _skipped("not configured")
    try:
        key = build_key(prefix=prefix, status=status, sent=sent, identifier=identifier)
    except UnsafeKeyError as exc:
        raise PublishError(
            {"error": "UnsafeKeyError", "identifier": identifier}
        ) from exc
    # The same bytes the public XML route serves: the stored text, UTF-8, untouched.
    body = xml.encode("utf-8")
    try:
        # Blocking file or S3 write: off the event loop, as eRegister's _deliver does.
        await asyncio.to_thread(sink, key, body)
    except Exception as exc:
        logger.warning("CAP wis2box hand-off failed", extra={"key": key})
        provider_health.record_failure("wis2box", "cap", exc)
        raise PublishError(
            {"error": type(exc).__name__, "key": key, "identifier": identifier}
        ) from exc
    provider_health.record_success("wis2box", "cap")
    return {"key": key, "bytes": len(body), "kind": KIND}
