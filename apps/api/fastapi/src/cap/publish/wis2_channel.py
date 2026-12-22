"""CAP wis2box hand-off: drop one published message's stored XML into the incoming storage.

``publish_wis2box`` writes ONE object per message at ``<prefix>/<msgtype>_<sent>_<slug>.xml``
with the stored bytes unchanged (a signed message must stay intact). It is meant to
run from a worker job after the publish commit; it never touches the database.
Failures raise ``PublishError`` so the dispatcher's retry applies. The storage target
and its writers are in ``src.storage.wis2box_incoming``.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import re
from datetime import UTC, datetime
from typing import Any
from xml.etree.ElementTree import ParseError

from defusedxml import ElementTree as safe_et
from defusedxml.common import DefusedXmlException

from src import provider_health
from src.cap.config import Wis2boxCapConfig, wis2box_cap_config
from src.cap.models import CapMessageType, CapScope, CapStatus
from src.cap.publish.publishers import PublishError
from src.storage.wis2box_incoming import (
    Sink,
    Wis2boxIncomingConfig,
    default_sink,
    wis2box_incoming_config,
)

logger = logging.getLogger(__name__)

KIND = "publish.wis2box"
CONTENT_TYPE = "application/xml"
_SLUG_MAX = 60
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
_SEGMENT = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:-]*")
_SENDABLE = (CapMessageType.ALERT, CapMessageType.UPDATE, CapMessageType.CANCEL)


class UnsafeKeyError(ValueError):
    """A prefix or identifier that could leave the CAP dataset folder."""


def _check_prefix(prefix: str) -> str:
    """Each ``/``-separated segment must be plain: letters, digits, ``_ . : -``.

    A topic path and a dataset identifier such as ``urn:wmo:md:...`` pass; an empty,
    ``.`` or ``..`` segment, a space, a backslash or any other character is refused.
    """
    if not all(_SEGMENT.fullmatch(part) for part in prefix.split("/")):
        raise UnsafeKeyError("unsafe wis2box key prefix")
    if any(part in (".", "..") for part in prefix.split("/")):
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
    text = text.strip("-")
    digest = hashlib.sha256(identifier.encode("utf-8")).hexdigest()[:16]
    return f"{text}-{digest}" if text else digest


def build_key(
    *,
    prefix: str,
    msg_type: CapMessageType,
    sent: datetime,
    identifier: str,
) -> str:
    """The object key; raises ``UnsafeKeyError`` rather than cleaning a hostile input."""
    prefix = _check_prefix(prefix)
    when = sent.replace(tzinfo=UTC) if sent.tzinfo is None else sent.astimezone(UTC)
    return f"{prefix}/{msg_type.value.lower()}_{when:%Y%m%dT%H%M%S}_{_slug(identifier)}.xml"


def _own_fields(xml: str) -> dict[str, str] | None:
    """The top-level identifier, status, scope and msgType the document itself states.

    Read with defusedxml (no DTD, no entities); ``None`` when it cannot be parsed.
    """
    try:
        root = safe_et.fromstring(xml.encode("utf-8"), forbid_dtd=True)
    except ParseError, DefusedXmlException, ValueError:
        return None
    wanted = ("identifier", "status", "scope", "msgType")
    found: dict[str, str] = {}
    for child in root:
        name = child.tag.rsplit("}", 1)[-1]
        if name in wanted and name not in found:
            found[name] = (child.text or "").strip()
    return found


def _document_mismatch(
    xml: str,
    *,
    identifier: str,
    msg_type: CapMessageType,
    status: CapStatus,
    scope: CapScope,
) -> str | None:
    """The name of the first field where the document differs from the arguments."""
    own = _own_fields(xml)
    if own is None:
        return "document"
    expected = {
        "identifier": identifier,
        "status": status.value,
        "scope": scope.value,
        "msgType": msg_type.value,
    }
    return next(
        (name for name, value in expected.items() if own.get(name) != value), None
    )


def _skipped(reason: str) -> dict[str, Any]:
    return {"skipped": True, "reason": reason, "kind": KIND}


async def publish_wis2box(
    *,
    xml: str,
    identifier: str,
    msg_type: CapMessageType,
    status: CapStatus,
    scope: CapScope,
    sent: datetime,
    config: Wis2boxCapConfig | None = None,
    storage: Wis2boxIncomingConfig | None = None,
    sink: Sink | None = None,
) -> dict[str, Any]:
    """Write the stored XML (``CapSnapshot.xml``) of one message to wis2box.

    Returns ``{"skipped": True, "reason": ...}`` when wis2box is not configured or the
    message is not an Actual, Public Alert, Update or Cancel; otherwise
    ``{"key": ..., "bytes": n, "kind": ...}``. The document must itself state the same
    identifier, status, scope and msgType, else ``PublishError`` (``XmlMismatch``) and
    nothing is written.

    Order: (1) status, scope and message type guards (skip); (2) no prefix: skip
    "not configured"; (3) no sink: skip "not configured"; (4) document check; (5) build
    the key; (6) write. A switched-off hand-off therefore never raises.
    """
    if status != CapStatus.ACTUAL or scope != CapScope.PUBLIC:
        return _skipped("only Actual, Public messages go to wis2box")
    if msg_type not in _SENDABLE:
        return _skipped("only Alert, Update and Cancel go to wis2box")
    prefix = (config or wis2box_cap_config).WIS2BOX_CAP_TOPIC_HIERARCHY
    if not prefix:
        return _skipped("not configured")
    # Built only now, so an unset prefix never makes a storage client.
    sink = sink or default_sink(storage or wis2box_incoming_config)
    if sink is None:
        return _skipped("not configured")
    mismatch = _document_mismatch(
        xml, identifier=identifier, msg_type=msg_type, status=status, scope=scope
    )
    if mismatch is not None:
        # Never the body: only which field disagrees.
        raise PublishError(
            {"error": "XmlMismatch", "identifier": identifier, "field": mismatch}
        )
    try:
        key = build_key(
            prefix=prefix, msg_type=msg_type, sent=sent, identifier=identifier
        )
    except UnsafeKeyError as exc:
        # Cannot succeed on retry. The dispatcher has no notion of a permanent
        # failure, so it retries and records the same error each time.
        raise PublishError(
            {"error": "UnsafeKeyError", "identifier": identifier}
        ) from exc
    # The same bytes the public XML route serves: the stored text, UTF-8, untouched.
    body = xml.encode("utf-8")
    try:
        # Blocking file or S3 write: off the event loop, as eRegister's _deliver does.
        await asyncio.to_thread(sink, key, body, CONTENT_TYPE)
    except Exception as exc:
        logger.warning(
            "CAP wis2box hand-off failed",
            extra={"key": key, "identifier": identifier},
        )
        provider_health.record_failure("wis2box", "cap", exc)
        raise PublishError(
            {"error": type(exc).__name__, "key": key, "identifier": identifier}
        ) from exc
    provider_health.record_success("wis2box", "cap")
    return {"key": key, "bytes": len(body), "kind": KIND}
