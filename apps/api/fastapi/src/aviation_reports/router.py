from fastapi import APIRouter, Response

from src.models import AuthoringError

from . import aviation_rules
from .dependencies import AviationAuthorDep
from .schemas import AviationValidationRequest, AviationValidationResponse

router = APIRouter()
NO_STORE = {"Cache-Control": "no-store"}


@router.post(
    "/wxproducts/aviation/drafts/validate",
    response_model=AviationValidationResponse,
    tags=["wxproducts"],
    responses={403: {"model": AuthoringError}},
    summary="Validate a coded METAR, SPECI or TAF",
    description=(
        "Checks the coded text against WMO-No. 306 FM 15/16/51 and ICAO Annex 3 "
        "coding rules. Findings are advisory: errors are code violations, warnings "
        "are reporting practice. Nothing is saved, issued or transmitted."
    ),
)
async def validate_aviation_message(
    *,
    _author: AviationAuthorDep,
    response: Response,
    body: AviationValidationRequest,
) -> AviationValidationResponse:
    response.headers.update(NO_STORE)
    issues = aviation_rules.validate_aviation(
        body.kind,
        body.station,
        body.message,
        observed_at=body.observed_at,
        issued_at=body.issued_at,
        valid_from=body.valid_from,
        valid_to=body.valid_to,
        previous_message=body.previous_message,
    )
    return AviationValidationResponse(
        valid=not any(issue.severity == "error" for issue in issues), issues=issues
    )
