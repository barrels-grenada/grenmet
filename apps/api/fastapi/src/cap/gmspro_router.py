"""Warnings in effect for GMS Pro (#4449, epic #4459).

Outside the ``org`` zone like the aviationmet TAF read: gated by
``src.gmspro.access.GmsProReader``, no ``cap.*`` key. Serves the same set the public
``/api/cap/public/latest-active`` feed does (published, public, actual, not expired),
through the same query, as a narrow list; nothing staff-only leaves.
"""

from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Response

from src.dependencies import SessionDep
from src.gmspro.access import GmsProReader
from src.openapi_responses import AUTHENTICATED
from src.utils.datetime import utc_now

from . import service
from .catalogue import HAZARD_GROUPS
from .schemas import CapAlertPublic
from .schemas_gmspro import GmsProWarning, GmsProWarningList

router = APIRouter()

AVIATION_GROUP_LABEL = "Aviation emergency"
_AVIATION_EVENTS = frozenset(
    event
    for group in HAZARD_GROUPS
    if group.label == AVIATION_GROUP_LABEL
    for event in group.events
)


def _naive(value: datetime) -> datetime:
    """Stored times are naive UTC; compare aware ones on the same footing."""
    return value.astimezone(UTC).replace(tzinfo=None) if value.tzinfo else value


def _row(alert: CapAlertPublic) -> GmsProWarning | None:
    """One list row from the alert's first unexpired information block.

    None when it has no unexpired block (the public query keeps an alert while any
    block is unexpired, so a first block may be over while a later one is active)."""
    now = utc_now()
    active = [i for i in alert.info if i.expires is None or _naive(i.expires) > now]
    if not active:
        return None
    info = active[0]
    return GmsProWarning(
        identifier=alert.identifier,
        sent=alert.sent,
        event=info.event,
        headline=info.headline,
        description=info.description,
        instruction=info.instruction,
        severity=info.severity,
        urgency=info.urgency,
        certainty=info.certainty,
        categories=info.categories,
        aviation=any(item.event in _AVIATION_EVENTS for item in active),
        effective=info.effective,
        onset=info.onset,
        expires=info.expires,
        areas=[area.area_desc for area in info.areas],
    )


@router.get(
    "/gmspro/warnings",
    response_model=GmsProWarningList,
    summary="Warnings in effect (GMS Pro)",
    description=(
        "Published public CAP alerts that have not expired, newest first, each with "
        "the fields a list needs. `aviation` marks the aviation events of the hazard "
        "catalogue. Requires GMS Pro access (`X-Barrels-Organisation` of an entitled "
        "organisation, or GMS staff with `gmsdash.guidance.view`)."
    ),
    operation_id="capGmsProWarnings",
    responses={**AUTHENTICATED},
)
async def gmspro_warnings(
    *, session: SessionDep, caller: GmsProReader, response: Response
) -> Any:
    del caller
    response.headers["Cache-Control"] = "private, no-store"
    result = await service.public_latest_active(session=session)
    rows = (_row(alert) for alert in result.data)
    return GmsProWarningList(data=[row for row in rows if row is not None])
