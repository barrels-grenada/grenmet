"""Airport access passes in the organisation named by X-Barrels-Organisation."""

import uuid
from collections.abc import Awaitable, Callable
from typing import Any

from fastapi import APIRouter, status

from src import idempotency
from src.dependencies import SessionDep
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND
from src.organisations import grants
from src.organisations.dependencies import OrgContext
from src.pagination import PaginatedResponse, PaginationDep

from . import dependencies as deps
from . import people, schemas, service
from .models import AccessPass, PassStatus

router = APIRouter(prefix="/passes", tags=["passes"])
READ_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}
WRITE_ERRORS = {**READ_ERRORS, **CONFLICT}


async def _committed(session: SessionDep, org: OrgContext, row: AccessPass) -> Any:
    """Commit, and answer with what this caller may see."""
    [answer] = await service.present(session, org, [row])
    await session.commit()
    return answer


async def _create_once(
    session: SessionDep,
    org: OrgContext,
    key: str,
    kind: str,
    payload: schemas.PassApplication | schemas.VisitorPassCreate,
    create: Callable[[], Awaitable[uuid.UUID]],
) -> uuid.UUID:
    async def handler() -> idempotency.HandlerResult:
        return status.HTTP_201_CREATED, {"id": str(await create())}

    saved = await idempotency.run_idempotent(
        session,
        scope=f"passes:{kind}:{org.user.id}",
        organisation_id=org.organisation_id,
        key=key,
        request_body=payload.model_dump(mode="json"),
        handler=handler,
    )
    return uuid.UUID(saved.body["id"])


@router.get(
    "/org/me",
    response_model=schemas.PassMe,
    status_code=status.HTTP_200_OK,
    summary="What the signed-in person may do here",
    description="The pass keys held now, and the name and phone of the account to fill in an application.",
    operation_id="passesGetMe",
    responses=READ_ERRORS,
)
async def read_me(*, session: SessionDep, org: deps.Holder) -> Any:
    return await people.me(session, org)


@router.get(
    "/org/colleagues",
    response_model=PaginatedResponse[schemas.PassColleague],
    status_code=status.HTTP_200_OK,
    summary="List people who can receive or escort a visitor",
    description="Active members of the organisation: account id and name only.",
    operation_id="passesListColleagues",
    responses=READ_ERRORS,
)
async def list_colleagues(
    *, session: SessionDep, org: deps.IssueVisitor, paging: PaginationDep
) -> Any:
    return await people.colleagues(session, org, paging)


@router.get(
    "/org/conditions",
    response_model=schemas.PassConditionsCurrent,
    status_code=status.HTTP_200_OK,
    summary="Read the conditions for a pass",
    description="The text in force. Null until the first one is published.",
    operation_id="passesReadConditions",
    responses=READ_ERRORS,
)
async def read_conditions(*, session: SessionDep, org: deps.ListLevels) -> Any:
    return schemas.PassConditionsCurrent(
        current=await service.conditions(session, org.organisation_id)
    )


@router.post(
    "/org/conditions",
    response_model=schemas.PassConditionsPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Publish the conditions for a pass",
    description="A new version. It names the version it replaces. Earlier applications keep the version they agreed to.",
    operation_id="passesPublishConditions",
    responses=WRITE_ERRORS,
)
async def publish_conditions(
    *, session: SessionDep, org: deps.SaveLevel, payload: schemas.PassConditionsInput
) -> Any:
    row = await service.publish_conditions(session, org.organisation_id, payload)
    await session.commit()
    return row


@router.get(
    "/org/levels",
    response_model=list[schemas.PassLevelInput],
    status_code=status.HTTP_200_OK,
    summary="List access levels",
    description="Includes disabled choices so managers can restore them.",
    operation_id="passesListLevels",
    responses=READ_ERRORS,
)
async def list_levels(*, session: SessionDep, org: deps.ListLevels) -> Any:
    return await service.levels(session, org.organisation_id)


@router.put(
    "/org/levels",
    response_model=schemas.PassLevelInput,
    status_code=status.HTTP_200_OK,
    summary="Save an access level",
    description="Add or override a code in this organisation. Existing passes keep their label.",
    operation_id="passesSaveLevel",
    responses=WRITE_ERRORS,
)
async def save_level(
    *, session: SessionDep, org: deps.SaveLevel, payload: schemas.PassLevelSave
) -> Any:
    row = await service.save_level(session, org.organisation_id, payload)
    await session.commit()
    return row


@router.post(
    "/org/applications",
    response_model=schemas.AccessPassPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Apply for a pass",
    description="The signed-in member accepts the specified conditions version.",
    operation_id="passesSubmit",
    responses=WRITE_ERRORS,
)
async def submit(
    *,
    session: SessionDep,
    org: deps.Submit,
    payload: schemas.PassApplication,
    key: idempotency.OptionalIdempotencyKey,
) -> Any:
    if key is None:
        row = await service.submit(session, org, payload)
        return await _committed(session, org, row)

    async def create() -> uuid.UUID:
        return (await service.submit(session, org, payload)).id

    pass_id = await _create_once(session, org, key, "application", payload, create)
    row = await service.get_pass(session, org.organisation_id, pass_id)
    return await _committed(session, org, row)


@router.get(
    "/org/personal-data",
    response_model=schemas.AccessPassPage,
    status_code=status.HTTP_200_OK,
    summary="Export my applications",
    description="Only the caller’s records in this organisation, one page at a time.",
    operation_id="passesExportOwn",
    responses=READ_ERRORS,
)
async def export_own(
    *,
    session: SessionDep,
    org: deps.ExportOwn,
    paging: PaginationDep,
    waiting: bool = False,
) -> Any:
    return await service.search(
        session, org, schemas.PassSearch(waiting=waiting), paging, own=True
    )


@router.post(
    "/org/search",
    response_model=schemas.AccessPassPage,
    status_code=status.HTTP_200_OK,
    summary="Search pass applications",
    description="Filter by status, work waiting for you, cards that must come back, expiry horizon or literal search text. The desk does not see notes and reasons of refusal.",
    operation_id="passesSearch",
    responses=READ_ERRORS,
)
async def search(
    *,
    session: SessionDep,
    org: deps.Reader,
    payload: schemas.PassSearch,
    paging: PaginationDep,
) -> Any:
    return await service.search(session, org, payload, paging)


@router.get(
    "/org/applications/{pass_id}",
    response_model=schemas.AccessPassPublic,
    status_code=status.HTTP_200_OK,
    summary="Read a pass application",
    description="Read one application in the security team's organisation.",
    operation_id="passesReadApplication",
    responses=READ_ERRORS,
)
async def read_application(
    *, session: SessionDep, org: deps.Reader, pass_id: uuid.UUID
) -> Any:
    held = await grants.effective_keys(session, membership=org.membership)
    row = await service.get_pass(
        session,
        org.organisation_id,
        pass_id,
        include_unlinked_card="passes.cards.return" in held,
    )
    return (await service.present(session, org, [row], show_successors=True))[0]


@router.post(
    "/org/applications/{pass_id}/resubmit",
    response_model=schemas.AccessPassPublic,
    status_code=status.HTTP_200_OK,
    summary="Resubmit a corrected application",
    description="Only the original applicant may correct a returned application.",
    operation_id="passesResubmit",
    responses=WRITE_ERRORS,
)
async def resubmit(
    *,
    session: SessionDep,
    org: deps.Resubmit,
    pass_id: uuid.UUID,
    payload: schemas.PassCorrection,
) -> Any:
    row = await service.submit(session, org, payload, pass_id, version=payload.version)
    return await _committed(session, org, row)


@router.post(
    "/org/applications/{pass_id}/approve",
    response_model=schemas.AccessPassPublic,
    status_code=status.HTTP_200_OK,
    summary="Approve an application",
    description="Another member approves, names the version they read and sets the last day, within the longest period of the level. `allow_second` permits a second valid pass for this person.",
    operation_id="passesApprove",
    responses=WRITE_ERRORS,
)
async def approve(
    *,
    session: SessionDep,
    org: deps.Approve,
    pass_id: uuid.UUID,
    payload: schemas.PassApproval,
) -> Any:
    row = await service.approve(session, org, pass_id, payload)
    return await _committed(session, org, row)


@router.post(
    "/org/applications/{pass_id}/reject",
    response_model=schemas.AccessPassPublic,
    status_code=status.HTTP_200_OK,
    summary="Refuse an application",
    description="Record the reason for a final refusal of the version that was read. An approved application can still be refused until its card is issued.",
    operation_id="passesRefuse",
    responses=WRITE_ERRORS,
)
async def refuse(
    *,
    session: SessionDep,
    org: deps.Refuse,
    pass_id: uuid.UUID,
    payload: schemas.PassReviewReason,
) -> Any:
    row = await service.turn_down(session, org, pass_id, PassStatus.REFUSED, payload)
    return await _committed(session, org, row)


@router.post(
    "/org/applications/{pass_id}/return",
    response_model=schemas.AccessPassPublic,
    status_code=status.HTTP_200_OK,
    summary="Return an application for corrections",
    description="Explain what the applicant must correct in the version that was read.",
    operation_id="passesReturnApplication",
    responses=WRITE_ERRORS,
)
async def return_application(
    *,
    session: SessionDep,
    org: deps.ReturnApplication,
    pass_id: uuid.UUID,
    payload: schemas.PassReviewReason,
) -> Any:
    row = await service.turn_down(
        session, org, pass_id, PassStatus.CHANGES_REQUESTED, payload
    )
    return await _committed(session, org, row)


@router.post(
    "/org/applications/{pass_id}/lost",
    response_model=schemas.AccessPassPublic,
    status_code=status.HTTP_200_OK,
    summary="Report a lost pass",
    description="Invalidate the pass immediately and notify the operations log.",
    operation_id="passesReportLoss",
    responses=WRITE_ERRORS,
)
async def report_loss(
    *,
    session: SessionDep,
    org: deps.ReportLoss,
    pass_id: uuid.UUID,
    payload: schemas.PassReason,
) -> Any:
    row = await service.end(session, org, pass_id, PassStatus.LOST, payload.reason)
    return await _committed(session, org, row)


@router.post(
    "/org/applications/{pass_id}/revoke",
    response_model=schemas.AccessPassPublic,
    status_code=status.HTTP_200_OK,
    summary="Revoke an issued pass or its issued successors",
    description="Invalidate issued passes in the chain and notify the operations log. An expired or replaced predecessor keeps its state.",
    operation_id="passesRevoke",
    responses=WRITE_ERRORS,
)
async def revoke(
    *,
    session: SessionDep,
    org: deps.Revoke,
    pass_id: uuid.UUID,
    payload: schemas.PassReason,
) -> Any:
    row = await service.end(session, org, pass_id, PassStatus.REVOKED, payload.reason)
    return await _committed(session, org, row)


@router.post(
    "/org/cards/{pass_id}/return",
    response_model=schemas.AccessPassPublic,
    status_code=status.HTTP_200_OK,
    summary="Record a returned card",
    description="End access when the physical card is handed back.",
    operation_id="passesReturnCard",
    responses=WRITE_ERRORS,
)
async def return_card(
    *, session: SessionDep, org: deps.ReturnCard, pass_id: uuid.UUID
) -> Any:
    row = await service.end(session, org, pass_id, PassStatus.RETURNED)
    return await _committed(session, org, row)


@router.post(
    "/org/applications/{pass_id}/issue",
    response_model=schemas.AccessPassPublic,
    status_code=status.HTTP_200_OK,
    summary="Issue an approved pass",
    description="The last day is the one that was approved. Both dates are inclusive in Grenada. A replacement or change of details ends the previous card immediately. Never your own pass.",
    operation_id="passesIssue",
    responses=WRITE_ERRORS,
)
async def issue(
    *,
    session: SessionDep,
    org: deps.Issue,
    pass_id: uuid.UUID,
    payload: schemas.PassIssue,
) -> Any:
    row = await service.issue(session, org, pass_id, payload)
    return await _committed(session, org, row)


@router.post(
    "/org/check",
    response_model=schemas.PassCheckPublic,
    status_code=status.HTTP_200_OK,
    summary="Check a pass number",
    description="Return validity, one reason when a pass has ended, the level and the dates only. An unknown number is invalid without a reason.",
    operation_id="passesCheck",
    responses=READ_ERRORS,
)
async def check(
    *, session: SessionDep, org: deps.Check, payload: schemas.PassNumber
) -> Any:
    return await service.check(session, org.organisation_id, payload.number)


@router.post(
    "/org/visitors",
    response_model=schemas.VisitorPassPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Issue a visitor pass",
    description="Validity starts now and lasts for the requested hours.",
    operation_id="passesIssueVisitor",
    responses=WRITE_ERRORS,
)
async def issue_visitor(
    *,
    session: SessionDep,
    org: deps.IssueVisitor,
    payload: schemas.VisitorPassCreate,
    key: idempotency.OptionalIdempotencyKey,
) -> Any:
    async def create() -> uuid.UUID:
        return (await service.visit(session, org.organisation_id, payload)).id

    if key is None:
        row = await service.visit(session, org.organisation_id, payload)
    else:
        visitor_id = await _create_once(session, org, key, "visitor", payload, create)
        row = await service.get_visitor(session, org.organisation_id, visitor_id)
    await session.commit()
    return row


@router.post(
    "/org/visitors/{visitor_id}/return",
    response_model=schemas.VisitorPassPublic,
    status_code=status.HTTP_200_OK,
    summary="Record a visitor pass return",
    description="Record the time of return once.",
    operation_id="passesReturnVisitor",
    responses=WRITE_ERRORS,
)
async def return_visitor(
    *, session: SessionDep, org: deps.ReturnVisitor, visitor_id: uuid.UUID
) -> Any:
    row = await service.return_visitor(session, org.organisation_id, visitor_id)
    await session.commit()
    return row


@router.get(
    "/org/visitors",
    response_model=schemas.VisitorPassPage,
    status_code=status.HTTP_200_OK,
    summary="List visitor passes that are out",
    description="Unreturned visitor passes, the earliest time limit first. `overdue=true` keeps only those past their time.",
    operation_id="passesListVisitors",
    responses=READ_ERRORS,
)
async def list_visitors(
    *,
    session: SessionDep,
    org: deps.ListVisitors,
    paging: PaginationDep,
    overdue: bool = False,
) -> Any:
    return await service.visitors_out(
        session, org.organisation_id, paging, overdue=overdue
    )
