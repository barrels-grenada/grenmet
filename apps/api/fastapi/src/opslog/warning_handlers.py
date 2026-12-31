"""One automatic ops log entry per met warning step (#1887 slice 2, ADR-0067, ADR-0079).

Follows ``aviationmet.*_warning_issued``, ``_amended`` and ``_cancelled`` through
``consumes`` in ``register.py`` (no aviationmet import). A handler never commits
and must be safe to repeat, so it does not write the entry itself: it enqueues
the existing ``opslog.entry_post`` message in the same transaction, which already
drops the message when the organisation has no operations log or no log taking
automatic entries and writes at most one entry per message. The dedupe key
``aviationmet.<step>:<warning id>`` makes one entry per warning and per step even
if the event is delivered twice or a catch-up replays it. Expiry is not a step
here: a warning running out is not an action of the duty team.
"""

import logging

from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.integration_events import IntegrationEvent

from .messages import ENTRY_POST_TOPIC

logger = logging.getLogger(__name__)

RECORD_KIND = "aviationmet.warning"
_KINDS = {
    "aerodrome_warning": "Aerodrome warning",
    "wind_shear_warning": "Wind shear warning",
}
_STEPS = {"issued": "issued", "amended": "amended", "cancelled": "cancelled"}


def _parse(name: str) -> tuple[str, str] | None:
    rest = name.removeprefix("aviationmet.")
    if rest == name:
        return None
    for noun, label in _KINDS.items():
        step = rest.removeprefix(f"{noun}_")
        if step != rest and step in _STEPS:
            return label, _STEPS[step]
    return None


def _zulu(value: object) -> str:
    strftime = getattr(value, "strftime", None)
    return strftime("%d %b %H:%MZ") if callable(strftime) else "?"


async def on_aviationmet_warning(
    session: AsyncSession, event: IntegrationEvent
) -> None:
    parsed = _parse(event.name)
    data = event.data.model_dump()
    warning_id = data.get("warning_id")
    if parsed is None or not event.organisation_id or not warning_id:
        logger.info(
            "Ops log ignored a warning event it has no handler for",
            extra={"area": "opslog"},
        )
        return
    label, step = parsed
    phenomenon = str(data.get("phenomenon", "")).replace("_", " ")
    head = f"{label} {data.get('aerodrome', '')} {step}: {phenomenon}"
    window = f"valid {_zulu(data.get('valid_from'))} to {_zulu(data.get('valid_to'))}"
    text = f"{head}, {window}"
    if step == "amended" and data.get("supersedes_id"):
        text += " (replaces an earlier warning)"
    if data.get("text"):
        text += f"\n{data['text']}"
    await outbox.enqueue(
        session,
        topic=ENTRY_POST_TOPIC,
        organisation_id=event.organisation_id,
        dedupe_key=f"aviationmet.{step}:{warning_id}",
        payload={
            "text": text[:5000],
            "occurred_at": event.occurred_at.isoformat(),
            "location": str(data.get("aerodrome", ""))[:200] or None,
            "record": {"kind": RECORD_KIND, "id": str(warning_id)},
        },
    )


#: A CAP warning is national and its events carry no organisation, so this one
#: organisation records them in its ops log: the Grenada Airports Authority (id as
#: seeded by ``baseline``; not imported, opslog follows other modules through events).
CAP_ORGANISATION_ID = "gaa"
_CAP_STEPS = {
    "cap.alert_issued": ("issued", "issue"),
    "cap.alert_updated": ("updated", "update"),
    "cap.alert_cancelled": ("cancelled", "cancel"),
}
#: The CAP events this module follows, for the manifest.
CAP_EVENT_NAMES = tuple(_CAP_STEPS)
CAP_RECORD_KIND = "cap.alert"


async def on_cap_alert(session: AsyncSession, event: IntegrationEvent) -> None:
    """One entry per CAP warning step, like ``on_aviationmet_warning``.

    The dedupe key is ``cap.<step>:<alert id>``: one entry per alert and step even
    if the event arrives twice. Publishing already limits events to status Actual."""
    step = _CAP_STEPS.get(event.name)
    data = event.data.model_dump()
    alert_id = data.get("alert_id")
    if step is None or not alert_id:
        logger.info(
            "Ops log ignored a CAP event it has no handler for",
            extra={"area": "opslog"},
        )
        return
    label, key = step
    subject = (
        data.get("headline")
        or data.get("event")
        or data.get("references_identifier")
        or data.get("identifier")
    )
    text = f"CAP warning {label}: {subject}"
    if data.get("severity"):
        text += f" ({data['severity']})"
    if data.get("area_desc"):
        text += f", {data['area_desc']}"
    if key != "cancel":
        starts = data.get("effective")
        # Both are UTC; only a hand-made event has no zone on its own time.
        if starts and starts.replace(tzinfo=None) > event.occurred_at.replace(
            tzinfo=None
        ):
            text += f", from {_zulu(starts)}"
        if data.get("expires"):
            text += f", until {_zulu(data['expires'])}"
    if data.get("has_other_parts"):
        text += (
            ", and for its other areas"
            if key == "cancel"
            else " (other areas have their own level)"
        )
    if key == "cancel" and data.get("note"):
        text += f". Reason: {data['note']}"
    await outbox.enqueue(
        session,
        topic=ENTRY_POST_TOPIC,
        organisation_id=CAP_ORGANISATION_ID,
        dedupe_key=f"cap.{key}:{alert_id}",
        payload={
            "text": text[:5000],
            "occurred_at": event.occurred_at.isoformat(),
            "record": {"kind": CAP_RECORD_KIND, "id": str(alert_id)},
        },
    )
