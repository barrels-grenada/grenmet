"""The integration events CAP publishes (#1887 slice 2, ADR-0079).

``cap.alert_issued``, ``cap.alert_updated`` and ``cap.alert_cancelled``, only for a
message with status ``Actual`` and scope ``Public`` (as the publish side effects in
``tasks.py`` and ``publish/dispatch.py``: a Restricted or Private warning never leaves CAP; a test, exercise or draft never reaches a duty
log either). The occurrence key is ``<alert id>:<step>``, so a step published twice adds
nothing. The event carries no organisation: a CAP warning is national, and a
consumer decides which organisation records it. Payloads hold the warning's
identity, wording and validity only, no names of people.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events, warning_sheets
from src.models import BaseModel, UtcDateTime
from src.utils.datetime import utc_now

from .common import _as_naive
from .leading import is_all_clear, other_parts, part_to_tell, part_withdrawn
from .models import CapMessageType, CapScope, CapStatus
from .schemas import CapAlertPublic

PUBLISHER = "cap"
ALERT_ISSUED = f"{PUBLISHER}.alert_issued"
ALERT_UPDATED = f"{PUBLISHER}.alert_updated"
ALERT_CANCELLED = f"{PUBLISHER}.alert_cancelled"

_BY_MESSAGE = {
    CapMessageType.ALERT: (ALERT_ISSUED, "issue"),
    CapMessageType.UPDATE: (ALERT_UPDATED, "update"),
    CapMessageType.CANCEL: (ALERT_CANCELLED, "cancel"),
}


class AlertEvent(BaseModel):
    """What a consumer learns about a published CAP message."""

    alert_id: str
    identifier: str
    #: Identifier of the message this one updates or cancels, when it names one.
    references_identifier: str | None = None
    event: str | None = None
    headline: str | None = None
    severity: str | None = None
    area_desc: str | None = None
    #: Start of the part told here; it can be later than the event.
    effective: UtcDateTime | None = None
    expires: UtcDateTime | None = None
    #: The warning has more parts, each with its own level and areas.
    has_other_parts: bool = False
    note: str | None = None


async def publish_alert_step(
    session: AsyncSession, alert: CapAlertPublic, *, about: CapAlertPublic | None = None
) -> bool:
    """Publish the event for a just-published message, in the caller's transaction.

    ``about`` is the alert a cancellation withdraws, whose wording the event
    carries when the Cancel message has none of its own. Returns whether one was
    published (not for a status other than Actual, a scope other than Public, nor an Ack or Error)."""
    step = _BY_MESSAGE.get(alert.msg_type)
    if (
        step is None
        or alert.status != CapStatus.ACTUAL
        or alert.scope != CapScope.PUBLIC
    ):
        return False
    name, key = step
    infos, at = alert.info, utc_now()
    source = part_to_tell(infos, at)
    if source is None and about is not None:
        infos, at = about.info, _as_naive(about.expired_at or alert.sent)
        source = part_withdrawn(infos, at)
    headline = source.headline if source else None
    if not alert.info and source and is_all_clear(source):
        headline = warning_sheets.withdrawn_headline(source.event)
    area = source.areas[0].area_desc if source and source.areas else None
    reference = (
        alert.references[0].identifier
        if alert.references
        else (about.identifier if about else None)
    )
    await integration_events.publish(
        session,
        publisher=PUBLISHER,
        event=name,
        data=AlertEvent(
            alert_id=str(alert.id),
            identifier=alert.identifier,
            references_identifier=reference,
            event=source.event if source else None,
            headline=headline,
            severity=source.severity.value if source else None,
            area_desc=area,
            effective=source.effective if source else None,
            expires=source.expires if source else None,
            has_other_parts=bool(other_parts(infos, source, at)),
            note=alert.note,
        ),
        key=f"{alert.id}:{key}",
        occurred_at=alert.sent,
    )
    return True
