from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.config import wis2box_cap_config
from src.cap.models import CapAlert, CapJobEvent, CapMessageType, CapScope, CapStatus
from src.cap.picture import Standing
from src.storage.wis2box_incoming import wis2box_incoming_config

# Channels without a publisher are not queued. A queued row would finish like a
# success or sit as "skipped". MQTT is not planned (owner decision, 2026-10-30).
# WIS2 (``publish.wis2box``) is queued only while its settings are set
# (``wis2box_enabled``) and never for an imported alert; it is not in
# ``PUBLISH_JOB_KINDS``. The integrations view reports the channels that are not
# configured from ``not_configured_channels()``.
PUBLISH_JOB_KINDS = (
    "publish.webhooks",
    "publish.pdf",
    "publish.social_image",
    "publish.last_known_good",
    "publish.email",
    "publish.push",
    # Last, so that drawing never holds back a warning that is being sent.
    "publish.static_map",
)

#: Kinds that draw a warning from its state at the time they run.
PICTURE_KINDS = ("publish.social_image", "publish.static_map")


def enqueue_picture_redraws(
    *, session: AsyncSession, alert: CapAlert, standing: Standing
) -> None:
    """Draw a cancelled, replaced or ended warning's pictures again.

    Nothing else is sent for it: the Cancel or Update message has its own jobs.
    ``standing`` is the key ``pictures.state_of`` gives for that change, kept in the
    payload so that a redraw which gave up is not queued again for the same state.
    """
    if alert.status != CapStatus.ACTUAL or alert.scope != CapScope.PUBLIC:
        return
    for kind in PICTURE_KINDS:
        session.add(
            CapJobEvent(
                alert_id=alert.id,
                kind=kind,
                payload={"alert_id": str(alert.id), "standing": standing},
            )
        )


WIS2_KIND = "publish.wis2box"
#: Message types handed to wis2box; an Ack or Error never is.
WIS2_MSG_TYPES = (CapMessageType.ALERT, CapMessageType.UPDATE, CapMessageType.CANCEL)


def wis2box_enabled() -> bool:
    """True when the CAP key prefix and a wis2box storage target are both set."""
    return bool(
        wis2box_cap_config.WIS2BOX_CAP_TOPIC_HIERARCHY and wis2box_incoming_config.sink
    )


NOT_CONFIGURED_CHANNELS: tuple[dict[str, str], ...] = (
    {
        "kind": "publish.wis2box",
        "name": "WIS2 (wis2box)",
        "status": "not_configured",
        "reason": "Publishing starts once the local wis2box is live.",
    },
    {
        "kind": "publish.mqtt",
        "name": "MQTT",
        "status": "not_configured",
        "reason": "MQTT publishing is not planned.",
    },
)


def not_configured_channels() -> list[dict[str, object]]:
    """The channels to report as not configured: WIS2 drops out once it is set up."""
    enabled = wis2box_enabled()
    return [
        dict(item)
        for item in NOT_CONFIGURED_CHANNELS
        if not (enabled and item["kind"] == WIS2_KIND)
    ]


def _job_kinds(*, imported: bool, msg_type: CapMessageType) -> tuple[str, ...]:
    if imported or msg_type not in WIS2_MSG_TYPES or not wis2box_enabled():
        return PUBLISH_JOB_KINDS
    # Before the map, so that drawing stays last.
    *rest, last = PUBLISH_JOB_KINDS
    return (*rest, WIS2_KIND, last)


async def enqueue_publish_side_effects(
    *,
    session: AsyncSession,
    alert_id: object,
    snapshot_id: object,
    status: CapStatus,
    scope: CapScope,
    signed: bool = False,
    signing_failed: bool = False,
    imported: bool = False,
    msg_type: CapMessageType = CapMessageType.ALERT,
) -> list[CapJobEvent]:
    """Record publish side effects for a worker to process.

    The rows are durable in Postgres. The ARQ worker (``process_cap_jobs`` in
    ``src/cap/jobs.py``, running ``src/cap/publish/dispatch.py``) consumes them,
    with retries and backoff. The payload is also the CAP webhook body, so
    ``signed`` and ``signing_failed`` reach receivers inside the HMAC-signed body
    (ADR-0089), never as a marker in the XML. ``imported`` is True for a message of
    an alert received from another sender: it is never handed to wis2box.
    """
    if status != CapStatus.ACTUAL or scope != CapScope.PUBLIC:
        return []
    events = [
        CapJobEvent(
            alert_id=alert_id,
            snapshot_id=snapshot_id,
            kind=kind,
            payload={
                "alert_id": str(alert_id),
                "snapshot_id": str(snapshot_id),
                "signed": signed,
                "signing_failed": signing_failed,
            },
        )
        for kind in _job_kinds(imported=imported, msg_type=msg_type)
    ]
    for event in events:
        session.add(event)
    return events
