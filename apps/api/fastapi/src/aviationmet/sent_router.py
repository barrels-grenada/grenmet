"""Which METARs, SPECIs and TAFs left the office (ADR-0025 zone ``org``).

Read with the handover's key, which every shift worker holds; recording that a report
was sent has a key of its own. Nothing here sends a report.
"""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Response, status

from src.dependencies import SessionDep
from src.feature_flags.dependencies import require_flag
from src.feature_flags.releases import MET_SHIFT_PAGE
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND
from src.organisations import grants
from src.organisations.dependencies import OrgContext, require_org_permission

from . import service_sent as service
from .schemas_sent import SentReportCreate, SentReportPublic, ShiftReportsPage

router = APIRouter(prefix="/aviationmet", tags=["aviationmet"])

RECORD_KEY = "aviationmet.sent_reports.record"
Reader = Annotated[
    OrgContext, Depends(require_org_permission("aviationmet.handovers.read"))
]
Recorder = Annotated[OrgContext, Depends(require_org_permission(RECORD_KEY))]

#: Off until the shift page is complete; last in a route, as in ``handover_router``.
ShiftPageOn = Annotated[None, Depends(require_flag(MET_SHIFT_PAGE.key))]


@router.get(
    "/org/sent-reports",
    response_model=ShiftReportsPage,
    summary="Which METARs, SPECIs and TAFs left the office",
    description=(
        "The last two days: what aviationweather.gov showed of our aerodrome, and what "
        "staff recorded as sent. Not found means something only where the site answered: "
        "a METAR or SPECI in the day before a time in `metar_answered`, a TAF inside "
        "one in `taf_answered`."
    ),
    operation_id="aviationmetListSentReports",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def list_sent_reports(
    *, session: SessionDep, org: Reader, response: Response, _on: ShiftPageOn
) -> Any:
    response.headers["Cache-Control"] = "private, no-store"
    found = await service.shift_reports(session, organisation_id=org.organisation_id)
    held = await grants.effective_keys(session, membership=org.membership)
    return ShiftReportsPage(**dict(found), can_record=RECORD_KEY in held)


@router.post(
    "/org/sent-reports",
    response_model=SentReportPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Record that a report was sent",
    description=(
        "Says when a METAR, SPECI or TAF was sent, and how. It sends nothing. A wrong "
        "entry is not edited: a new one names it in `replaces_id`, with the right time "
        "or with none when the report was not sent after all."
    ),
    operation_id="aviationmetRecordSentReport",
    responses={**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND, **CONFLICT},
)
async def record_sent_report(
    *, session: SessionDep, org: Recorder, payload: SentReportCreate, _on: ShiftPageOn
) -> Any:
    made = await service.record_sent(
        session, organisation_id=org.organisation_id, author=org.user, payload=payload
    )
    await session.commit()
    return made
