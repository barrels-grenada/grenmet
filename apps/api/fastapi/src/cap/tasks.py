from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.models import CapAlert, CapJobEvent, CapScope, CapStatus

# Channels without a publisher are not queued. A queued row would finish like a
# success or sit as "skipped". MQTT is not planned; WIS2 waits for the local
# wis2box (owner decision, 2026-10-30). The integrations view reports them from
# NOT_CONFIGURED_CHANNELS instead.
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


def enqueue_picture_redraws(*, session: AsyncSession, alert: CapAlert) -> None:
    """Draw a cancelled or replaced warning's pictures again.

    Nothing else is sent for it: the Cancel or Update message has its own jobs.
    """
    if alert.status != CapStatus.ACTUAL or alert.scope != CapScope.PUBLIC:
        return
    for kind in PICTURE_KINDS:
        session.add(
            CapJobEvent(
                alert_id=alert.id, kind=kind, payload={"alert_id": str(alert.id)}
            )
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


async def enqueue_publish_side_effects(
    *,
    session: AsyncSession,
    alert_id: object,
    snapshot_id: object,
    status: CapStatus,
    scope: CapScope,
    signed: bool = False,
    signing_failed: bool = False,
) -> list[CapJobEvent]:
    """Record publish side effects for a worker to process.

    The rows are durable in Postgres. The ARQ worker (``process_cap_jobs`` in
    ``src/cap/jobs.py``, running ``src/cap/publish/dispatch.py``) consumes them,
    with retries and backoff. The payload is also the CAP webhook body, so
    ``signed`` and ``signing_failed`` reach receivers inside the HMAC-signed body
    (ADR-0089), never as a marker in the XML.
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
        for kind in PUBLISH_JOB_KINDS
    ]
    for event in events:
        session.add(event)
    return events
