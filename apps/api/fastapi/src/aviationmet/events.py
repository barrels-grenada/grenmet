"""The integration events aviationmet publishes (#2887, ADR-0078, ADR-0079).

One event per warning kind and step: ``aviationmet.<kind>_warning_<step>`` with
step ``issued``, ``cancelled`` or ``expired``. All six carry ``WarningEvent``.
The occurrence key is ``<warning id>:<issue|cancel|expire>``, so publishing a
step twice adds nothing. Payloads hold the warning's identity, validity and
message text only: no names of people.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events
from src.models import BaseModel, UtcDateTime

from .models import AviationWarning, TransmissionAction
from .register import EVENT_NAMES, PUBLISHER


class WarningEvent(BaseModel):
    """What a consumer learns about a warning step (valid times are UTC)."""

    warning_id: str
    transmission_id: str | None = None
    kind: str
    aerodrome: str
    phenomenon: str
    valid_from: UtcDateTime
    valid_to: UtcDateTime
    sequence: int | None = None
    text: str | None = None


async def publish_warning(
    session: AsyncSession,
    warning: AviationWarning,
    step: TransmissionAction | str,
    *,
    transmission_id: str | None = None,
) -> None:
    """Publish the event for ``step`` in the caller's transaction (no commit)."""
    key = step.value if isinstance(step, TransmissionAction) else step
    if key == TransmissionAction.CANCEL.value:
        sequence, text = warning.cancel_sequence, warning.cancel_text
    else:
        sequence, text = warning.sequence, warning.issued_text
    await integration_events.publish(
        session,
        publisher=PUBLISHER,
        event=EVENT_NAMES[(warning.kind, key)],
        data=WarningEvent(
            warning_id=warning.id,
            transmission_id=transmission_id,
            kind=warning.kind,
            aerodrome=warning.aerodrome,
            phenomenon=warning.phenomenon,
            valid_from=warning.valid_from,
            valid_to=warning.valid_to,
            sequence=sequence,
            text=text,
        ),
        key=f"{warning.id}:{key}",
        organisation_id=warning.organisation_id,
    )
