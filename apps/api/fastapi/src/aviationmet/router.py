"""Aviation met routes (ADR-0079, ADR-0025 zone ``org``).

Acts for the organisation named in ``X-Barrels-Organisation``; the organisation
needs the ``aviationmet`` entitlement and the caller the key each route names:

- ``aviationmet.warnings.read``: list and read warnings and their transmissions;
- ``aviationmet.warnings.write``: draft and edit warnings;
- ``aviationmet.warnings.check``: the second-person check;
- ``aviationmet.warnings.issue``: issue a checked warning;
- ``aviationmet.warnings.write`` also discards a draft (its drafter only);
- ``aviationmet.warnings.amend``: start an amendment of an issued warning (a
  new draft; its check and issue follow the usual rules). Held by every default
  bundle that holds issue;
- ``aviationmet.warnings.cancel``: cancel an issued warning. Every default
  bundle that holds issue also holds cancel, so a false warning can always be
  withdrawn.

Owners and admins hold every key. No superuser bypass. Routers commit; service
functions flush.
"""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, status

from src.dependencies import SessionDep
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND
from src.organisations import grants
from src.organisations.dependencies import OrgContext, require_org_permission
from src.pagination import PaginationDep

from . import (
    gmspro_router,
    rendering,
    service,
    settings_router,
    summary_router,
    taf_router,
)
from .models import AviationWarning, WarningKind, WarningStatus
from .schemas import (
    AviationAccess,
    TransmissionPublic,
    WarningCancel,
    WarningCheck,
    WarningCreate,
    WarningDetail,
    WarningPage,
    WarningPublic,
    WarningUpdate,
)
from .signers import names_of_signers

router = APIRouter(prefix="/aviationmet", tags=["aviationmet"])

Reader = Annotated[
    OrgContext, Depends(require_org_permission("aviationmet.warnings.read"))
]
Writer = Annotated[
    OrgContext, Depends(require_org_permission("aviationmet.warnings.write"))
]
Checker = Annotated[
    OrgContext, Depends(require_org_permission("aviationmet.warnings.check"))
]
Issuer = Annotated[
    OrgContext, Depends(require_org_permission("aviationmet.warnings.issue"))
]
Canceller = Annotated[
    OrgContext, Depends(require_org_permission("aviationmet.warnings.cancel"))
]

Amender = Annotated[
    OrgContext, Depends(require_org_permission("aviationmet.warnings.amend"))
]

NO_REASON = WarningCancel()
READ_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}
WRITE_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND, **CONFLICT}


async def _public(
    session: SessionDep, *warnings: AviationWarning
) -> list[WarningPublic]:
    names = await names_of_signers(
        session, warnings, ("drafted_by", "checked_by", "issued_by", "cancelled_by")
    )
    shown = []
    for warning, signers in zip(warnings, names, strict=True):
        worked_out = {
            "text": warning.issued_text or rendering.render_warning(warning),
            **signers,
        }
        stored = {
            name: getattr(warning, name)
            for name in WarningPublic.model_fields
            if name not in worked_out
        }
        shown.append(WarningPublic.model_validate({**stored, **worked_out}))
    return shown


async def _detailed(session: SessionDep, warning: AviationWarning) -> WarningDetail:
    found = await service.transmissions_of(session, [warning.id])
    [shown] = await _public(session, warning)
    return WarningDetail(
        **shown.model_dump(),
        transmissions=[
            TransmissionPublic.model_validate(row, from_attributes=True)
            for row in found.get(warning.id, [])
        ],
    )


@router.get(
    "/org/access/me",
    response_model=AviationAccess,
    summary="My aviation met keys",
    description=(
        "The `aviationmet.*` keys the caller holds in the organisation named in "
        "`X-Barrels-Organisation` (role bundle plus live grants), for example "
        "issue and cancel. Other modules' "
        "keys are never listed. The desk uses it to show only the actions the "
        "caller may take; the server still checks every call."
    ),
    operation_id="aviationmetGetMyAccess",
    responses=READ_ERRORS,
)
async def my_access(*, session: SessionDep, org: Reader) -> Any:
    held = await grants.effective_keys(session, membership=org.membership)
    return AviationAccess(
        permission_keys=sorted(k for k in held if k.startswith("aviationmet."))
    )


@router.get(
    "/org/warnings",
    response_model=WarningPage,
    summary="List warnings",
    description=(
        "Newest first. `active=true` lists only issued warnings valid now and "
        "ignores `status`."
    ),
    operation_id="aviationmetListWarnings",
    responses=READ_ERRORS,
)
async def list_warnings(
    *,
    session: SessionDep,
    org: Reader,
    pagination: PaginationDep,
    status_filter: Annotated[WarningStatus | None, Query(alias="status")] = None,
    kind: WarningKind | None = None,
    aerodrome: Annotated[str | None, Query(min_length=4, max_length=4)] = None,
    active: bool = False,
) -> Any:
    rows, count = await service.list_warnings(
        session,
        organisation_id=org.organisation_id,
        status=status_filter,
        kind=kind,
        aerodrome=aerodrome,
        active_only=active,
        pagination=pagination,
    )
    size = pagination.size
    return WarningPage(
        data=await _public(session, *rows),
        count=count,
        page=pagination.page,
        size=size,
        total_pages=(count + size - 1) // size if count > 0 else 1,
    )


@router.post(
    "/org/warnings",
    response_model=WarningDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Draft a warning",
    description=(
        "Creates a draft. Aerodrome, phenomenon, thresholds and validity are "
        "validated; remarks and runway use the AFTN character set only."
    ),
    operation_id="aviationmetCreateWarning",
    responses=READ_ERRORS,
)
async def create_warning(
    *, session: SessionDep, org: Writer, payload: WarningCreate
) -> Any:
    warning = await service.create_warning(
        session,
        organisation_id=org.organisation_id,
        author=org.user,
        payload=payload,
    )
    await session.commit()
    return await _detailed(session, warning)


@router.get(
    "/org/warnings/{warning_id}",
    response_model=WarningDetail,
    summary="Read a warning",
    description="The warning with its rendered text and transmission log.",
    operation_id="aviationmetGetWarning",
    responses=READ_ERRORS,
)
async def get_warning(*, session: SessionDep, org: Reader, warning_id: str) -> Any:
    warning = await service.get_warning(
        session, organisation_id=org.organisation_id, warning_id=warning_id
    )
    return await _detailed(session, warning)


@router.put(
    "/org/warnings/{warning_id}",
    response_model=WarningDetail,
    summary="Edit a draft",
    description=(
        "Only a draft is edited, and only by the person who drafted it (403 "
        "otherwise); send the whole warning again."
    ),
    operation_id="aviationmetUpdateWarning",
    responses=WRITE_ERRORS,
)
async def update_warning(
    *, session: SessionDep, org: Writer, warning_id: str, payload: WarningUpdate
) -> Any:
    warning = await service.update_warning(
        session,
        organisation_id=org.organisation_id,
        warning_id=warning_id,
        actor=org.user,
        payload=payload,
    )
    await session.commit()
    return await _detailed(session, warning)


@router.post(
    "/org/warnings/{warning_id}/check",
    response_model=WarningDetail,
    summary="Check a draft",
    description=(
        "Send the `revision` you read; an edit since answers 409. The drafter "
        "cannot check their own warning (403)."
    ),
    operation_id="aviationmetCheckWarning",
    responses=WRITE_ERRORS,
)
async def check_warning(
    *, session: SessionDep, org: Checker, warning_id: str, payload: WarningCheck
) -> Any:
    warning = await service.check_warning(
        session,
        organisation_id=org.organisation_id,
        warning_id=warning_id,
        actor=org.user,
        revision=payload.revision,
    )
    await session.commit()
    return await _detailed(session, warning)


@router.post(
    "/org/warnings/{warning_id}/issue",
    response_model=WarningDetail,
    summary="Issue a checked warning",
    description=(
        "Needs a check by a different person (403 when the issuer is the checker). "
        "Writes one transmission-log row and one outbox event."
    ),
    operation_id="aviationmetIssueWarning",
    responses=WRITE_ERRORS,
)
async def issue_warning(*, session: SessionDep, org: Issuer, warning_id: str) -> Any:
    warning = await service.issue_warning(
        session,
        organisation_id=org.organisation_id,
        warning_id=warning_id,
        actor=org.user,
    )
    await session.commit()
    return await _detailed(session, warning)


@router.post(
    "/org/warnings/{warning_id}/cancel",
    response_model=WarningDetail,
    summary="Cancel an issued warning",
    description="Writes one transmission-log row and one outbox event.",
    operation_id="aviationmetCancelWarning",
    responses=WRITE_ERRORS,
)
async def cancel_warning(
    *,
    session: SessionDep,
    org: Canceller,
    warning_id: str,
    payload: WarningCancel = NO_REASON,
) -> Any:
    warning = await service.cancel_warning(
        session,
        organisation_id=org.organisation_id,
        warning_id=warning_id,
        actor=org.user,
        reason=payload.reason,
    )
    await session.commit()
    return await _detailed(session, warning)


@router.post(
    "/org/warnings/{warning_id}/amend",
    response_model=WarningDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Amend an issued warning",
    description=(
        "Creates a draft copied from the issued warning, owned by the caller, "
        "that supersedes it. Edit, check and issue it as any draft; issuing it "
        "marks this warning superseded and publishes the `amended` event. One "
        "open amendment per warning (409), and only an issued warning that has "
        "not ended can be amended (409)."
    ),
    operation_id="aviationmetAmendWarning",
    responses=WRITE_ERRORS,
)
async def amend_warning(*, session: SessionDep, org: Amender, warning_id: str) -> Any:
    warning = await service.amend_warning(
        session,
        organisation_id=org.organisation_id,
        warning_id=warning_id,
        actor=org.user,
    )
    await session.commit()
    return await _detailed(session, warning)


@router.post(
    "/org/warnings/{warning_id}/discard",
    response_model=WarningDetail,
    summary="Discard a draft",
    description=(
        "Sets a draft aside; the record is kept with status `discarded`. Only the "
        "person who drafted it may (403 otherwise), and only while it is a draft "
        "(409 once checked, issued or ended). Discarding an amendment draft lets "
        "the issued warning be amended again."
    ),
    operation_id="aviationmetDiscardWarning",
    responses=WRITE_ERRORS,
)
async def discard_warning(*, session: SessionDep, org: Writer, warning_id: str) -> Any:
    warning = await service.discard_warning(
        session,
        organisation_id=org.organisation_id,
        warning_id=warning_id,
        actor=org.user,
    )
    await session.commit()
    return await _detailed(session, warning)


router.include_router(taf_router.router)
router.include_router(gmspro_router.router)
router.include_router(summary_router.router)
router.include_router(settings_router.router)
