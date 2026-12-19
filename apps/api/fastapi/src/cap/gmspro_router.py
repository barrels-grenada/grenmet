"""Warnings in effect for GMS Pro (#4449, epic #4459).

Outside the ``org`` zone like the aviationmet TAF read: gated by
``src.gmspro.access.GmsProReader``, no ``cap.*`` key. Serves the same set the public
``/api/cap/public/latest-active`` feed does (published, public, actual, not expired),
through the same query, as a narrow list; nothing staff-only leaves.
"""

from typing import Any

from fastapi import APIRouter, Response

from src.dependencies import SessionDep
from src.gmspro.access import GmsProReader
from src.openapi_responses import AUTHENTICATED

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


def _row(alert: CapAlertPublic) -> GmsProWarning | None:
    """One list row from the alert's first information block (None: it has none)."""
    if not alert.info:
        return None
    info = alert.info[0]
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
        aviation=any(item.event in _AVIATION_EVENTS for item in alert.info),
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
