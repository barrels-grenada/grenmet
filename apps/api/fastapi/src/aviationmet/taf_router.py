"""TAF routes (#4101, ADR-0025 zone ``org``), included in the aviationmet router.

Each route needs one organisation key: ``aviationmet.tafs.read`` (list, read),
``.write`` (draft, edit, discard), ``.check`` (second-person check), ``.issue``,
``.amend`` (start an AMD) and ``.cancel`` (CNL). No superuser bypass.
"""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from src.dependencies import SessionDep
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND
from src.organisations.dependencies import OrgContext, require_org_permission
from src.pagination import PaginationDep
from src.utils.datetime import utc_now

from . import service, service_taf, service_taf_watch, taf_in_force, taf_schedule
from .models import Taf, TafMessageType, TafStatus
from .schemas_taf import (
    TafAmend,
    TafCancel,
    TafCheck,
    TafCreate,
    TafDetail,
    TafIwxxm,
    TafNextWindow,
    TafPage,
    TafPublic,
    TafUpdate,
)
from .signers import names_of_signers
from .taf_schedule import TafIssueTime

router = APIRouter()

Reader = Annotated[OrgContext, Depends(require_org_permission("aviationmet.tafs.read"))]
Writer = Annotated[
    OrgContext, Depends(require_org_permission("aviationmet.tafs.write"))
]
Checker = Annotated[
    OrgContext, Depends(require_org_permission("aviationmet.tafs.check"))
]
Issuer = Annotated[
    OrgContext, Depends(require_org_permission("aviationmet.tafs.issue"))
]
Amender = Annotated[
    OrgContext, Depends(require_org_permission("aviationmet.tafs.amend"))
]
Canceller = Annotated[
    OrgContext, Depends(require_org_permission("aviationmet.tafs.cancel"))
]

READ_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}
WRITE_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND, **CONFLICT}


async def _public(
    session: AsyncSession, org: OrgContext, *tafs: Taf, watch: bool = False
) -> list[TafPublic]:
    """With ``watch``, on reads, the TAF in force is held against the newest report."""
    places = await taf_in_force.places(
        session, organisation_id=org.organisation_id, tafs=tafs
    )
    running = [
        taf for taf in tafs if places.get(taf.id) is taf_in_force.TafPlace.IN_FORCE
    ]
    checks = await service_taf_watch.checks(running) if watch else {}
    rules = await service_taf.code_rules_on(session)
    issue_time = await service.taf_issue_time(session, org.organisation_id)
    names = await names_of_signers(
        session, tafs, ("drafted_by", "checked_by", "issued_by")
    )
    shown = []
    for taf, signers in zip(tafs, names, strict=True):
        text = service_taf.text_of(taf)
        findings = service_taf.findings_of(taf, text)
        worked_out = {
            "forecast": taf.forecast or None,
            "text": text,
            "findings": findings,
            "stopped": rules and bool(service_taf.errors_of(findings)),
            "issue_from": service_taf.opens_at(taf, issue_time) if rules else None,
            "report_check": checks.get(taf.id),
            "place": places.get(taf.id),
            **signers,
        }
        stored = {
            name: getattr(taf, name)
            for name in TafPublic.model_fields
            if name not in worked_out
        }
        shown.append(TafPublic.model_validate({**stored, **worked_out}))
    return shown


async def _one(session: AsyncSession, org: OrgContext, taf: Taf) -> TafPublic:
    [shown] = await _public(session, org, taf)
    return shown


@router.get(
    "/org/tafs",
    response_model=TafPage,
    summary="List TAFs",
    description=(
        "Newest first, every message (TAF, AMD, CNL) of the archive, each with its "
        "`place` among the TAFs of its aerodrome."
    ),
    operation_id="aviationmetListTafs",
    responses=READ_ERRORS,
)
async def list_tafs(
    *,
    session: SessionDep,
    org: Reader,
    pagination: PaginationDep,
    status_filter: Annotated[TafStatus | None, Query(alias="status")] = None,
    message_type: TafMessageType | None = None,
    aerodrome: Annotated[str | None, Query(min_length=4, max_length=4)] = None,
    current: Annotated[
        bool,
        Query(
            description="Only the TAFs whose `place` is `in_force`, `next` or "
            "`cancelled`, whenever they were drafted."
        ),
    ] = False,
) -> Any:
    rows, count = await service_taf.list_tafs(
        session,
        organisation_id=org.organisation_id,
        status=status_filter,
        message_type=message_type,
        aerodrome=aerodrome,
        current=current,
        pagination=pagination,
    )
    size = pagination.size
    return TafPage(
        data=await _public(session, org, *rows, watch=True),
        count=count,
        page=pagination.page,
        size=size,
        total_pages=(count + size - 1) // size if count > 0 else 1,
    )


@router.get(
    "/org/tafs/next-window",
    response_model=TafNextWindow,
    summary="Next routine TAF window",
    description=(
        "The next routine TAF to issue: valid 24 hours from 00, 06, 12 or 18Z, "
        "issued from `issue_from` and by `issue_at`, which follow the organisation's "
        "`taf_issue_time`."
    ),
    operation_id="aviationmetNextTafWindow",
    responses=READ_ERRORS,
)
async def next_taf_window(*, session: SessionDep, org: Reader) -> Any:
    issue_time = (
        await service.taf_issue_time(session, org.organisation_id)
        if await service_taf.code_rules_on(session)
        else TafIssueTime.TWO_HOURS
    )
    return TafNextWindow.model_validate(taf_schedule.next_window(utc_now(), issue_time))


@router.post(
    "/org/tafs",
    response_model=TafPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Draft a TAF",
    description=(
        "Creates a draft from a structured forecast (base group and change "
        "groups), starting at most 24 hours ahead. A routine TAF is valid for 24 hours "
        "from 00, 06, 12 or 18Z; the check refuses any other period."
    ),
    operation_id="aviationmetCreateTaf",
    responses=READ_ERRORS,
)
async def create_taf(*, session: SessionDep, org: Writer, payload: TafCreate) -> Any:
    taf = await service_taf.create_taf(
        session, organisation_id=org.organisation_id, author=org.user, payload=payload
    )
    await session.commit()
    return await _one(session, org, taf)


@router.get(
    "/org/tafs/{taf_id}",
    response_model=TafDetail,
    summary="Read a TAF",
    description=(
        "The TAF with its rendered text, authorship and lead time. The TAF in force "
        "also carries `report_check`: how it compares with the newest METAR or SPECI, "
        "by the limits at which ICAO amends a TAF."
    ),
    operation_id="aviationmetGetTaf",
    responses=READ_ERRORS,
)
async def get_taf(*, session: SessionDep, org: Reader, taf_id: str) -> Any:
    taf = await service_taf.get_taf(
        session, organisation_id=org.organisation_id, taf_id=taf_id
    )
    [shown] = await _public(session, org, taf, watch=True)
    return TafDetail.model_validate(
        {
            **shown.model_dump(),
            "overtaken": await service_taf.overtaken(session, taf),
            "changes_taken_in_at": await service_taf.changes_taken_in_at(session, taf),
        }
    )


@router.get(
    "/org/tafs/{taf_id}/iwxxm",
    response_model=TafIwxxm,
    summary="IWXXM document of an issued TAF",
    description=(
        "The IWXXM 2025-2 XML of an issued TAF, AMD or CNL, built from the text as "
        "issued and checked against the XSD and Schematron rules. `valid` says whether "
        "it passed (null when the schemas are not installed). A draft or checked TAF "
        "has none (409). Nothing is sent."
    ),
    operation_id="aviationmetGetTafIwxxm",
    responses=WRITE_ERRORS,
)
async def get_taf_iwxxm(*, session: SessionDep, org: Reader, taf_id: str) -> Any:
    taf, record = await service_taf.iwxxm_record(
        session, organisation_id=org.organisation_id, taf_id=taf_id
    )
    return TafIwxxm.model_validate(
        {"taf_id": taf.id, "message_type": taf.message_type, **record}
    )


@router.put(
    "/org/tafs/{taf_id}",
    response_model=TafPublic,
    summary="Edit a draft TAF",
    description=(
        "Only a draft is edited, and only by its drafter (403 otherwise); send "
        "the whole TAF again."
    ),
    operation_id="aviationmetUpdateTaf",
    responses=WRITE_ERRORS,
)
async def update_taf(
    *, session: SessionDep, org: Writer, taf_id: str, payload: TafUpdate
) -> Any:
    taf = await service_taf.update_taf(
        session,
        organisation_id=org.organisation_id,
        taf_id=taf_id,
        actor=org.user,
        payload=payload,
    )
    await session.commit()
    return await _one(session, org, taf)


@router.post(
    "/org/tafs/{taf_id}/check",
    response_model=TafPublic,
    summary="Check a draft TAF",
    description=(
        "Send the `revision` you read; an edit since answers 409. The drafter "
        "cannot check their own TAF (403). A TAF with a coding error is refused (422) "
        "and the answer names it."
    ),
    operation_id="aviationmetCheckTaf",
    responses=WRITE_ERRORS,
)
async def check_taf(
    *, session: SessionDep, org: Checker, taf_id: str, payload: TafCheck
) -> Any:
    taf = await service_taf.check_taf(
        session,
        organisation_id=org.organisation_id,
        taf_id=taf_id,
        actor=org.user,
        revision=payload.revision,
    )
    await session.commit()
    return await _one(session, org, taf)


@router.post(
    "/org/tafs/{taf_id}/issue",
    response_model=TafPublic,
    summary="Issue a checked TAF",
    description=(
        "Needs a check by a different person (403 when the issuer is the "
        "checker). Records the issue time and the lead time; issuing an AMD "
        "supersedes the TAF it amends and records the delta. An AMD is refused "
        "(409) once a newer TAF was issued for the same aerodrome and period, or the "
        "next TAF has begun. A coding error, or a routine TAF before `issue_from`, is "
        "refused (422)."
    ),
    operation_id="aviationmetIssueTaf",
    responses=WRITE_ERRORS,
)
async def issue_taf(*, session: SessionDep, org: Issuer, taf_id: str) -> Any:
    taf = await service_taf.issue_taf(
        session, organisation_id=org.organisation_id, taf_id=taf_id, actor=org.user
    )
    await session.commit()
    return await _one(session, org, taf)


@router.post(
    "/org/tafs/{taf_id}/amend",
    response_model=TafPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Amend an issued TAF (AMD)",
    description=(
        "Creates an AMD draft from the issued TAF for the hours that are left, "
        "owned by the caller, with the reason: a TEMPO or PROB that is over is "
        "left out, a BECMG or FM that is complete is part of the base forecast, "
        "and a group under way begins with the amendment. Edit, check and issue "
        "it as any draft. One open amendment per TAF (409); only an issued or "
        "cancelled TAF that has not ended and that no newer TAF for the same "
        "period or begun next TAF has replaced. The amendment of a cancelled TAF "
        "replaces the cancellation, and needs `amends_cancelled` (409 without it)."
    ),
    operation_id="aviationmetAmendTaf",
    responses=WRITE_ERRORS,
)
async def amend_taf(
    *, session: SessionDep, org: Amender, taf_id: str, payload: TafAmend
) -> Any:
    taf = await service_taf.amend_taf(
        session,
        organisation_id=org.organisation_id,
        taf_id=taf_id,
        actor=org.user,
        reason=payload.reason,
        amends_cancelled=payload.amends_cancelled,
    )
    await session.commit()
    return await _one(session, org, taf)


@router.post(
    "/org/tafs/{taf_id}/cancel",
    response_model=TafPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Cancel an issued TAF (CNL)",
    description=(
        "Withdraws an issued TAF that has not ended and that no newer TAF for the "
        "same period or begun next TAF has replaced (409). Returns the CNL message, "
        "issued at once and archived; the TAF becomes `cancelled`."
    ),
    operation_id="aviationmetCancelTaf",
    responses=WRITE_ERRORS,
)
async def cancel_taf(
    *, session: SessionDep, org: Canceller, taf_id: str, payload: TafCancel
) -> Any:
    cnl = await service_taf.cancel_taf(
        session,
        organisation_id=org.organisation_id,
        taf_id=taf_id,
        actor=org.user,
        reason=payload.reason,
    )
    await session.commit()
    return await _one(session, org, cnl)


@router.post(
    "/org/tafs/{taf_id}/discard",
    response_model=TafPublic,
    summary="Discard a draft TAF",
    description=(
        "Sets a draft aside; the record is kept as `discarded`. Only its "
        "drafter may (403), and only while it is a draft (409), or a checked "
        "TAF that cannot be issued (`stopped`, or an amendment that is `overtaken`)."
    ),
    operation_id="aviationmetDiscardTaf",
    responses=WRITE_ERRORS,
)
async def discard_taf(*, session: SessionDep, org: Writer, taf_id: str) -> Any:
    taf = await service_taf.discard_taf(
        session, organisation_id=org.organisation_id, taf_id=taf_id, actor=org.user
    )
    await session.commit()
    return await _one(session, org, taf)
