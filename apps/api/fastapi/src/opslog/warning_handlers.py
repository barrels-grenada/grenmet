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
