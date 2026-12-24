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

import httpx
from defusedxml import ElementTree as safe_et
from defusedxml.common import DefusedXmlException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import provider_health
from src.cap.config import Wis2boxCapConfig, wis2box_cap_config
from src.cap.models import (
    CapAlert,
    CapJobEvent,
    CapJobStatus,
    CapLifecycleState,
    CapMessageType,
    CapReference,
    CapScope,
    CapSettings,
    CapSnapshot,
    CapStatus,
)
from src.cap.publish.publishers import (
    PublishDeferred,
    PublishError,
    _resolve_alert,
)
from src.cap.tasks import WIS2_MSG_TYPES
from src.db_io import end_transaction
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


_CAP_NS = "urn:oasis:names:tc:emergency:cap:1.2"
_FIELDS = ("identifier", "status", "scope", "msgType", "sent")
_DECLARED_ENCODING = re.compile(
    r"\A<\?xml[^>]*?\sencoding\s*=\s*[\"']([^\"']+)[\"']", re.IGNORECASE
)


def _own_fields(xml: str) -> dict[str, str] | str | None:
    """The identifier, status, scope, msgType and sent the document itself states.

    Read with defusedxml (no DTD, no entities) from the bytes that will be written.
    Returns ``None`` when it cannot be used as a CAP 1.2 ``alert`` (not XML, a byte-order
    mark, a declared encoding other than UTF-8, another root), or the name of the first
    field that appears more than once. Only the root's own children in the CAP 1.2
    namespace count; the text is kept exactly, with no stripping.
    """
    if xml.startswith("\ufeff"):
        return None
    declared = _DECLARED_ENCODING.match(xml)
    if declared is not None and declared.group(1).lower() != "utf-8":
        return None
    try:
        root = safe_et.fromstring(xml.encode("utf-8"), forbid_dtd=True)
    except ParseError, DefusedXmlException, ValueError:
        return None
    if root.tag != f"{{{_CAP_NS}}}alert":
        return None
    found: dict[str, str] = {}
    for child in root:
        for name in _FIELDS:
            if child.tag == f"{{{_CAP_NS}}}{name}":
                if name in found:
                    return name
                found[name] = child.text or ""
    return found


def _same_instant(text: str | None, sent: datetime) -> bool:
    """Whether the document's ``sent`` is the argument, to the second, in UTC."""
    try:
        own = datetime.fromisoformat(text or "")
    except ValueError:
        return False
    if own.tzinfo is None:
        return False
    when = sent.replace(tzinfo=UTC) if sent.tzinfo is None else sent
    return own.astimezone(UTC) == when.astimezone(UTC).replace(microsecond=0)


def _document_mismatch(
    xml: str,
    *,
    identifier: str,
    msg_type: CapMessageType,
    status: CapStatus,
    scope: CapScope,
    sent: datetime,
) -> str | None:
    """The name of the first field where the document differs from the arguments.

    ``"document"`` when it cannot be used at all. An identifier, status, scope or
    msgType with spaces at its edges does not match (nothing is stripped).
    """
    own = _own_fields(xml)
    if own is None:
        return "document"
    if isinstance(own, str):
        return own
    expected = {
        "identifier": identifier,
        "status": status.value,
        "scope": scope.value,
        "msgType": msg_type.value,
    }
    for name, value in expected.items():
        if own.get(name) != value:
            return name
    return None if _same_instant(own.get("sent"), sent) else "sent"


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
    identifier, status, scope, msgType and sent, else ``PublishError`` (``XmlMismatch``) and
    nothing is written.

    Order: (1) status, scope and message type guards (skip); (2) no prefix: skip
    "not configured"; (3) no sink: skip "not configured"; (4) document check; (5) build
    the key; (6) write. A switched-off hand-off therefore never raises.
    """
    if status != CapStatus.ACTUAL or scope != CapScope.PUBLIC:
        return _skipped("only Actual, Public messages go to wis2box")
    if msg_type not in WIS2_MSG_TYPES:
        return _skipped("only Alert, Update and Cancel go to wis2box")
    prefix = (config or wis2box_cap_config).WIS2BOX_CAP_TOPIC_HIERARCHY
    if not prefix:
        return _skipped("not configured")
    # Built only now, so an unset prefix never makes a storage client.
    sink = sink or default_sink(storage or wis2box_incoming_config)
    if sink is None:
        return _skipped("not configured")
    mismatch = _document_mismatch(
        xml,
        identifier=identifier,
        msg_type=msg_type,
        status=status,
        scope=scope,
        sent=sent,
    )
    if mismatch is not None:
        # Never the body: only which field disagrees.
        raise PublishError(
            {
                "error": "XmlMismatch",
                "identifier": identifier,
                "field": mismatch,
                "permanent": True,
            }
        )
    try:
        key = build_key(
            prefix=prefix, msg_type=msg_type, sent=sent, identifier=identifier
        )
    except UnsafeKeyError as exc:
        # Cannot succeed on retry: ``permanent`` tells the dispatcher not to retry.
        raise PublishError(
            {"error": "UnsafeKeyError", "identifier": identifier, "permanent": True}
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


_UNPUBLISHED = (
    CapLifecycleState.DRAFT,
    CapLifecycleState.SUBMITTED,
    CapLifecycleState.APPROVED,
)


async def publish_wis2box_job(
    *, session: AsyncSession, job: CapJobEvent, http_client: httpx.AsyncClient
) -> dict[str, Any]:
    """The ``publish.wis2box`` job: hand the alert's stored snapshot to wis2box.

    Status, scope, message type, identifier and sent come from the database row and
    the snapshot is the one the job names (the latest of the alert when it names none);
    nothing comes from the job payload. An imported alert, and an unpublished one are
    skipped. A sender that is not the configured CAP sender is a permanent failure.
    """
    _ = http_client
    alert = await _resolve_alert(session=session, job=job)
    if alert.import_source is not None:
        return _skipped("imported alerts are not handed to wis2box")
    # A Cancel or Update of another sender's alert has no import marker of its own,
    # and a staff draft can carry any sender: only this service's own warnings go.
    # A mismatch is reported as a failed hand-off, never skipped quietly: a Cancel
    # that did not leave must be seen.
    settings = await session.scalar(
        select(CapSettings).order_by(CapSettings.created_at).limit(1)
    )
    if alert.sender != (settings.sender if settings else CapSettings().sender):
        raise PublishError(
            {
                "error": "SenderMismatch",
                "identifier": alert.identifier,
                "permanent": True,
            }
        )
    if alert.lifecycle_state in _UNPUBLISHED:
        return _skipped("alert is not published")
    # A later message of the warning names this one: once that message has been
    # handed over, this one is dropped, also on a retry by hand (#913). While it is
    # being handed over this one waits, because that hand-off can still fail.
    later = await session.execute(
        select(CapAlert.identifier, CapJobEvent.status)
        .join(CapReference, CapReference.alert_id == CapAlert.id)
        .join(CapJobEvent, CapJobEvent.alert_id == CapAlert.id)
        .where(
            CapReference.identifier == alert.identifier,
            CapAlert.msg_type.in_((CapMessageType.UPDATE, CapMessageType.CANCEL)),
            CapAlert.published_at.is_not(None),
            CapAlert.id != alert.id,
            CapJobEvent.kind == KIND,
            CapJobEvent.status.in_((CapJobStatus.SUCCEEDED, CapJobStatus.RUNNING)),
        )
    )
    states = {status: identifier for identifier, status in later.all()}
    if handed_over := states.get(CapJobStatus.SUCCEEDED):
        return _skipped(
            f"a later message ({handed_over}) of this warning was handed over"
        )
    if CapJobStatus.RUNNING in states:
        raise PublishDeferred(
            {"error": "LaterMessageRunning", "identifier": alert.identifier}
        )
    snapshot = (
        await session.get(CapSnapshot, job.snapshot_id) if job.snapshot_id else None
    )
    if snapshot is None and job.snapshot_id is None:
        snapshot = await session.scalar(
            select(CapSnapshot)
            .where(CapSnapshot.alert_id == alert.id)
            .order_by(CapSnapshot.generated_at.desc())
            .limit(1)
        )
    if snapshot is None or snapshot.alert_id != alert.id:
        raise PublishError(
            {"error": "snapshot not found", "identifier": alert.identifier}
        )
    xml, identifier, sent = snapshot.xml, alert.identifier, alert.sent
    msg_type, status, scope = alert.msg_type, alert.status, alert.scope
    # Everything is read: no transaction while the target is written to (#2842).
    await end_transaction(session)
    return await publish_wis2box(
        xml=xml,
        identifier=identifier,
        msg_type=msg_type,
        status=status,
        scope=scope,
        sent=sent,
    )
