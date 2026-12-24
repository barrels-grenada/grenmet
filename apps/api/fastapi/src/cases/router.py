"""Case engine routes (ADR-0069, ADR-0025 zone ``org``).

``/cases/org/{programme}/...`` acts for the organisation named in
``X-Barrels-Organisation``. Each programme is its own product: the organisation
needs that programme's entitlement and the caller that programme's key
(``<programme>.cases.read``, ``.cases.write``, ``.risk.accept``,
``.investigation.approve``, ``.cases.close``, ``.actions.verify``,
``<programme>.settings.manage``). Owners and admins hold them. No superuser
bypass. Only ``safety`` exists today. Routers commit; service functions flush.
"""

import uuid
from collections.abc import Awaitable, Callable
from typing import Annotated, Any

from fastapi import APIRouter, Body, Depends, Path, Query, Response, status

from src import idempotency
from src.dependencies import SessionDep
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, NOT_FOUND
from src.organisations import grants, record_links
from src.pagination import PaginationDep
from src.utils.timezones import local_today

from . import (
    hazard_control_router,
    hazard_link_router,
    hazard_links,
    hazard_router,
    register,
    report_place_router,
    report_sort_router,
    service,
    work,
)
from .dependencies import CaseContext, has_key, require_case_permission
from .exceptions import CaseNotFoundError
from .hazard_models import HazardStatus
from .hazard_schemas import LinkedHazardPublic
from .models import (
    Case,
    CaseAction,
    CaseActionStatus,
    CaseRiskAssessment,
    CaseRiskBand,
    CaseRiskKind,
    CaseStatus,
    ContributingFactor,
    FactorCategory,
    InvestigationStatus,
)
from .risk import Grid
from .schemas import (
    CaseAccess,
    CaseActionCreate,
    CaseActionPublic,
    CaseActionStatusChange,
    CaseActionUpdate,
    CaseConflictPublic,
    CaseCreate,
    CaseCurrentRisk,
    CaseDecisionVersion,
    CaseDetail,
    CaseEarlierOwner,
    CaseMemberListPublic,
    CaseMemberPublic,
    CaseOrder,
    CaseOwnerCorrection,
    CaseOwnerCorrectionCreate,
    CasePage,
    CasePublic,
    CaseRiskAcceptance,
    CaseRiskAssessmentCreate,
    CaseRiskAssessmentPublic,
    CaseRiskFilter,
    CaseRiskGridPublic,
    CaseRiskGridUpdate,
    CaseRiskLikelihood,
    CaseRiskSeverity,
    CaseSourcePublic,
    CaseStatusChange,
    CaseUpdate,
    CaseWaitingGroup,
    CaseWaitingItem,
    CaseWaitingKind,
    CaseWorkPublic,
    ContributingFactorCreate,
    ContributingFactorPublic,
    ContributingFactorUpdate,
    InvestigationFactorPublic,
    InvestigationPublic,
    InvestigationReturn,
    InvestigationUpdate,
    InvestigationWaiver,
    WhyStep,
)

router = APIRouter(prefix="/cases/org/{programme}", tags=["cases"])

CaseReader = Annotated[CaseContext, Depends(require_case_permission("cases.read"))]
CaseWriter = Annotated[CaseContext, Depends(require_case_permission("cases.write"))]
CaseRiskAcceptor = Annotated[
    CaseContext, Depends(require_case_permission("risk.accept"))
]
CaseInvestigationApprover = Annotated[
    CaseContext, Depends(require_case_permission("investigation.approve"))
]
CaseSettings = Annotated[
    CaseContext, Depends(require_case_permission("settings.manage"))
]

#: Submit and approve took no body before, so an empty request still passes.
OptionalVersion = Annotated[
    CaseDecisionVersion, Body(default_factory=CaseDecisionVersion)
]

READ_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}
WRITE_ERRORS = {
    **READ_ERRORS,
    409: {
        "model": CaseConflictPublic,
        "description": (
            "State conflict. A stale version includes the current updated_at, a stale "
            "expected_band the current_band."
        ),
    },
}


async def _create_once[Row: (Case, CaseAction, CaseRiskAssessment)](
    session: SessionDep,
    context: CaseContext,
    response: Response,
    *,
    key: str | None,
    kind: type[Row],
    payload: CaseCreate | CaseActionCreate | CaseRiskAssessmentCreate,
    case_id: str | None = None,
    create: Callable[[], Awaitable[Row]],
) -> Row:
    """One record for one ``Idempotency-Key`` (ADR-0026), however often it is sent.

    Only the record's id is kept with the key, never what the person wrote. The
    caller is part of the request, so a key never answers for somebody else.
    """
    if key is None:
        row = await create()
        await session.commit()
        return row

    async def handler() -> idempotency.HandlerResult:
        return status.HTTP_201_CREATED, {"id": (await create()).id}

    result = await idempotency.run_idempotent(
        session,
        scope=f"cases.{kind.__tablename__}-create",
        organisation_id=context.organisation_id,
        key=key,
        request_body={
            "actor_id": str(context.org.user.id),
            "programme": context.programme.value,
            "case_id": case_id,
            "payload": payload.model_dump(mode="json"),
        },
        handler=handler,
    )
    await session.commit()
    if result.replayed:
        response.headers["Idempotency-Replayed"] = "true"
    found: Row | None = await session.get(kind, result.body["id"])
    if found is None:
        raise CaseNotFoundError()
    return found


def _grid(grid: Grid) -> CaseRiskGridPublic:
    return CaseRiskGridPublic(
        likelihoods=[CaseRiskLikelihood(**item) for item in grid.likelihoods],
        severities=[CaseRiskSeverity(**item) for item in grid.severities],
        cells={index: CaseRiskBand(band) for index, band in grid.cells.items()},
        custom=grid.custom,
        updated_at=grid.updated_at,
    )


type Names = dict[uuid.UUID, str | None]


async def _viewer(session: SessionDep, context: CaseContext) -> service.Viewer:
    held = await grants.effective_keys(session, membership=context.org.membership)
    prefix = context.key("")
    return service.Viewer(
        user_id=context.org.user.id,
        keys=frozenset(k.removeprefix(prefix) for k in held if k.startswith(prefix)),
    )


def _assessment(row: CaseRiskAssessment, names: Names) -> CaseRiskAssessmentPublic:
    return CaseRiskAssessmentPublic(
        id=row.id,
        kind=CaseRiskKind(row.kind),
        likelihood=row.likelihood,
        likelihood_label=row.likelihood_label,
        severity=row.severity,
        severity_label=row.severity_label,
        index=f"{row.likelihood}{row.severity}",
        band=CaseRiskBand(row.band),
        rationale=row.rationale,
        assessed_by=row.assessed_by,
        assessed_by_name=names.get(row.assessed_by),
        accepted_by=row.accepted_by,
        accepted_by_name=names.get(row.accepted_by) if row.accepted_by else None,
        accepted_at=row.accepted_at,
        acceptance_note=row.acceptance_note,
        updated_at=row.accepted_at or row.created_at,
        created_at=row.created_at,
    )


def _owner_correction(said: dict[str, str], names: Names) -> CaseOwnerCorrection:
    found = CaseOwnerCorrection.model_validate(said)
    found.name = names.get(found.user_id)
    found.corrected_by_name = names.get(found.corrected_by)
    return found


def _action(row: CaseAction, names: Names, viewer: service.Viewer) -> CaseActionPublic:
    return CaseActionPublic(
        id=row.id,
        case_id=row.case_id,
        title=row.title,
        description=row.description,
        owner_user_id=row.owner_user_id,
        owner_name=names.get(row.owner_user_id),
        due_date=row.due_date,
        overdue=service.is_overdue(row, local_today()),
        status=CaseActionStatus(row.status),
        progress_note=row.progress_note,
        done_at=row.done_at,
        done_by=row.done_by,
        done_by_name=names.get(row.done_by) if row.done_by else None,
        verified_by=row.verified_by,
        verified_by_name=names.get(row.verified_by) if row.verified_by else None,
        verified_at=row.verified_at,
        can_verify=service.may_verify(row, viewer),
        correctable_owners=[
            CaseEarlierOwner(user_id=user_id, name=names.get(user_id))
            for user_id in service.correctable_owners(row, viewer)
        ],
        owner_corrections=[
            _owner_correction(said, names) for said in row.owner_corrections
        ],
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def _case(
    case: Case,
    summary: service.CaseSummary,
    reporter_name: str | None,
    links: dict[tuple[str, str], record_links.RecordLink],
) -> CasePublic:
    source = None
    if case.source_kind is not None and case.source_id is not None:
        link = links.get((case.source_kind, case.source_id))
        source = CaseSourcePublic(
            kind=case.source_kind,
            id=case.source_id,
            title=link.title if link else None,
            available=link is not None,
        )
    return CasePublic(
        current_risk=CaseCurrentRisk(
            band=CaseRiskBand(summary.band), index=summary.index
        )
        if summary.band and summary.index
        else None,
        overdue_actions=summary.overdue,
        next_due_date=summary.next_due,
        investigation_status=InvestigationStatus(summary.investigation_status)
        if summary.investigation_status
        else None,
        id=case.id,
        programme=case.programme,
        reference=case.reference,
        title=case.title,
        description=case.description,
        location=case.location,
        occurred_at=case.occurred_at,
        status=CaseStatus(case.status),
        source=source,
        reported_by=case.reported_by,
        reported_by_name=reporter_name,
        reopened_at=case.reopened_at,
        closed_at=case.closed_at,
        closed_by=case.closed_by,
        closed_no_risk=case.closed_no_risk,
        close_reason=case.close_reason,
        created_at=case.created_at,
        updated_at=case.updated_at,
    )


async def _links(
    session: SessionDep, context: CaseContext, cases: list[Case]
) -> dict[tuple[str, str], record_links.RecordLink]:
    refs = [
        (c.source_kind, c.source_id)
        for c in cases
        if c.source_kind is not None and c.source_id is not None
    ]
    if not refs:
        return {}
    return await record_links.resolve(
        session,
        organisation_id=context.organisation_id,
        membership=context.org.membership,
        refs=refs,
    )


#: A factor id as the service issues it: ``cfa_`` and 16 hex characters.
FactorId = Annotated[
    str,
    Path(pattern=r"^cfa_[0-9a-f]{16}$", max_length=20, description="A factor id."),
]


def _factor(row: ContributingFactor) -> ContributingFactorPublic:
    return ContributingFactorPublic(
        id=row.id,
        category=FactorCategory(row.category),
        name=row.name,
        is_active=row.is_active,
        updated_at=row.updated_at,
    )


def _suggestion(category: FactorCategory, name: str) -> ContributingFactorPublic:
    return ContributingFactorPublic(
        id=None,
        category=category,
        name=name,
        is_active=True,
        is_default_suggestion=True,
        updated_at=None,
    )


def _investigation(
    view: service.InvestigationView, names: Names, viewer: service.Viewer
) -> InvestigationPublic:
    row = view.investigation
    return InvestigationPublic(
        id=row.id,
        case_id=row.case_id,
        status=InvestigationStatus(row.status),
        what_happened=row.what_happened,
        unsafe_acts=row.unsafe_acts,
        unsafe_conditions=row.unsafe_conditions,
        why_steps=[WhyStep(**step) for step in row.why_steps],
        root_cause=row.root_cause,
        contributing_factors=[
            InvestigationFactorPublic(
                id=f.factor_id,
                category=FactorCategory(f.category),
                name=f.name,
                is_active=f.is_active,
            )
            for f in view.factors
        ],
        no_investigation_reason=row.no_investigation_reason,
        return_reason=row.return_reason,
        returned_by=row.returned_by,
        returned_by_name=names.get(row.returned_by) if row.returned_by else None,
        returned_at=row.returned_at,
        submitted_by=row.submitted_by,
        submitted_by_name=names.get(row.submitted_by) if row.submitted_by else None,
        submitted_at=row.submitted_at,
        decided_by=row.decided_by,
        decided_by_name=names.get(row.decided_by) if row.decided_by else None,
        decided_at=row.decided_at,
        can_decide=service.may_decide(view, viewer),
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


async def _investigation_answer(
    session: SessionDep, context: CaseContext, view: service.InvestigationView
) -> InvestigationPublic:
    names = await service.actor_names(session, investigation=view)
    return _investigation(view, names, await _viewer(session, context))


async def _action_answer(
    session: SessionDep, context: CaseContext, action: CaseAction
) -> CaseActionPublic:
    names = await service.actor_names(session, actions=[action])
    return _action(action, names, await _viewer(session, context))


async def _detail(session: SessionDep, context: CaseContext, case: Case) -> CaseDetail:
    view = await service.detail_of(session, case)
    viewer = await _viewer(session, context)
    links = await _links(session, context, [case])
    base = _case(case, view.summary(), view.names.get(case.reported_by), links)
    linked = None
    if await has_key(session, context, "hazards.read"):
        linked = [
            LinkedHazardPublic(
                id=h.id,
                reference=h.reference,
                title=h.title,
                status=HazardStatus(h.status),
            )
            for h in await hazard_links.hazards_of_case(session, case)
        ]
    return CaseDetail(
        **base.model_dump(),
        risk_assessments=[_assessment(a, view.names) for a in view.assessments],
        actions=[_action(a, view.names, viewer) for a in view.actions],
        investigation=(
            _investigation(view.investigation, view.names, viewer)
            if view.investigation
            else None
        ),
        hazards=linked,
    )


@router.get(
    "/me",
    response_model=CaseAccess,
    summary="My programme keys",
    description="The caller's effective keys for this programme in this organisation.",
    operation_id="casesGetMyAccess",
    responses=READ_ERRORS,
)
async def my_access(*, session: SessionDep, context: CaseReader) -> Any:
    held = await grants.effective_keys(session, membership=context.org.membership)
    return CaseAccess(
        permission_keys=sorted(
            item.key
            for item in register.DOMAIN.permissions
            if item.entitlement_key == context.programme.value and item.key in held
        )
    )


@router.get(
    "/members",
    response_model=CaseMemberListPublic,
    summary="List possible action owners",
    description=(
        "Active members of this organisation, searched by display name with `q`. A "
        "member who cannot open cases can still own an action (`can_open_issues`)."
    ),
    operation_id="casesListMembers",
    responses=READ_ERRORS,
)
async def list_members(
    *,
    session: SessionDep,
    context: CaseWriter,
    pagination: PaginationDep,
    q: Annotated[str | None, Query(min_length=1, max_length=200)] = None,
) -> Any:
    members, count = await service.list_members(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        q=q,
        pagination=pagination,
    )
    return CaseMemberListPublic(
        data=[
            CaseMemberPublic(
                user_id=m.user_id, name=m.name, can_open_issues=m.can_open_issues
            )
            for m in members
        ],
        count=count,
        page=pagination.page,
        size=pagination.size,
    )


@router.get(
    "/work",
    response_model=CaseWorkPublic,
    summary="Count open cases, late actions and what waits for me",
    description=(
        "Over all open cases. What waits for the caller: their own open actions, "
        "their investigation sent back, and decisions that their keys allow and that "
        "are not on their own work. Each group shows its first 20."
    ),
    operation_id="casesGetMyWork",
    responses=READ_ERRORS,
)
async def my_work(*, session: SessionDep, context: CaseReader) -> Any:
    found = await work.my_work(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        viewer=await _viewer(session, context),
    )
    return CaseWorkPublic(
        open_cases=found.open_cases,
        late_actions=found.late_actions,
        waiting=sum(group.count for group in found.groups),
        waiting_groups=[
            CaseWaitingGroup(
                kind=CaseWaitingKind(group.kind),
                count=group.count,
                items=[
                    CaseWaitingItem(
                        case_id=row.case_id,
                        reference=row.reference,
                        title=row.title,
                        action_id=row.action_id,
                        action_title=row.action_title,
                        due_date=row.due_date,
                    )
                    for row in group.rows
                ],
            )
            for group in found.groups
        ],
    )


# --- risk grid ----------------------------------------------------------------------


@router.get(
    "/risk-grid",
    response_model=CaseRiskGridPublic,
    summary="Read the programme's risk grid",
    description=(
        "Likelihood against severity, and the band of every cell. Until the "
        "organisation sets its own, this is the ICAO Doc 9859 example grid."
    ),
    operation_id="casesGetRiskGrid",
    responses=READ_ERRORS,
)
async def get_risk_grid(*, session: SessionDep, context: CaseReader) -> Any:
    grid = await service.get_grid(
        session, organisation_id=context.organisation_id, programme=context.programme
    )
    return _grid(grid)


@router.put(
    "/risk-grid",
    response_model=CaseRiskGridPublic,
    summary="Set the organisation's own risk grid",
    description=(
        "Two to seven levels each way and exactly one band (`acceptable`, "
        "`tolerable`, `intolerable`) per cell. Past assessments keep the labels and "
        "band they were made with."
    ),
    operation_id="casesSetRiskGrid",
    responses=WRITE_ERRORS,
)
async def set_risk_grid(
    *, session: SessionDep, context: CaseSettings, payload: CaseRiskGridUpdate
) -> Any:
    grid = await service.set_grid(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        actor=context.org.user,
        payload=payload,
    )
    await session.commit()
    return _grid(grid)


# --- cases --------------------------------------------------------------------------


@router.get(
    "/cases",
    response_model=CasePage,
    summary="List cases",
    description=(
        "Newest first, or `order=urgent`: late actions first, then the highest risk "
        "now, then the oldest. `open_only` leaves closed cases out, `risk` keeps one "
        "level (`none`: not rated). `q` searches the title and reference."
    ),
    operation_id="casesListCases",
    responses=READ_ERRORS,
)
async def list_cases(
    *,
    session: SessionDep,
    context: CaseReader,
    pagination: PaginationDep,
    source_kind: Annotated[
        str | None, Query(pattern=r"^[a-z_]+\.[a-z_]+$", max_length=60)
    ] = None,
    source_id: Annotated[str | None, Query(min_length=1, max_length=100)] = None,
    status_filter: Annotated[CaseStatus | None, Query(alias="status")] = None,
    q: Annotated[str | None, Query(max_length=200)] = None,
    open_only: Annotated[bool, Query()] = False,
    risk: Annotated[CaseRiskFilter | None, Query()] = None,
    order: Annotated[CaseOrder, Query()] = CaseOrder.NEWEST,
) -> Any:
    rows, count = await service.list_cases(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        source_kind=source_kind,
        source_id=source_id,
        status=status_filter,
        q=q,
        open_only=open_only,
        risk_now=risk,
        order=order,
        pagination=pagination,
    )
    cases = [case for case, _ in rows]
    reporters = await service.names(session, {c.reported_by for c in cases})
    links = await _links(session, context, cases)
    size = pagination.size
    return CasePage(
        data=[
            _case(c, summary, reporters.get(c.reported_by), links)
            for c, summary in rows
        ],
        count=count,
        page=pagination.page,
        size=size,
        total_pages=(count + size - 1) // size if count > 0 else 1,
    )


@router.post(
    "/cases",
    response_model=CaseDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Report a case",
    description=(
        "A concern, or a case raised from another record (`source`, for example "
        "an incident the caller may see). References run per programme and year, "
        "such as `SAF-2026-0001`. A repeat with the same `Idempotency-Key` answers "
        "with the case of the first request."
    ),
    operation_id="casesCreateCase",
    responses=WRITE_ERRORS,
)
async def create_case(
    *,
    session: SessionDep,
    response: Response,
    context: CaseWriter,
    idempotency_key: idempotency.OptionalIdempotencyKey,
    payload: CaseCreate,
) -> Any:
    case = await _create_once(
        session,
        context,
        response,
        key=idempotency_key,
        kind=Case,
        payload=payload,
        create=lambda: service.create_case(
            session,
            organisation_id=context.organisation_id,
            programme=context.programme,
            membership=context.org.membership,
            reporter=context.org.user,
            payload=payload,
        ),
    )
    return await _detail(session, context, case)


@router.get(
    "/cases/{case_id}",
    response_model=CaseDetail,
    summary="Read a case",
    description="With its risk assessments and corrective actions.",
    operation_id="casesGetCase",
    responses=READ_ERRORS,
)
async def get_case(*, session: SessionDep, context: CaseReader, case_id: str) -> Any:
    case = await service.get_case(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        case_id=case_id,
    )
    return await _detail(session, context, case)


@router.patch(
    "/cases/{case_id}",
    response_model=CaseDetail,
    summary="Change a case",
    description="Only the fields sent change. A closed case is locked (409).",
    operation_id="casesUpdateCase",
    responses=WRITE_ERRORS,
)
async def update_case(
    *, session: SessionDep, context: CaseWriter, case_id: str, payload: CaseUpdate
) -> Any:
    case = await service.update_case(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        case_id=case_id,
        payload=payload,
    )
    await session.commit()
    return await _detail(session, context, case)


@router.post(
    "/cases/{case_id}/status",
    response_model=CaseDetail,
    summary="Move a case to another stage",
    description=(
        "Reported, assessing, investigating, actions, monitoring, closed. Closing "
        "and reopening need the close key. A case closes only when every "
        "corrective action is verified and its latest residual risk is acceptable, "
        "or tolerable and accepted; an intolerable risk blocks closing. `no_risk` "
        "with a `reason` closes a report in which no hazard was found. "
        "`expected_latest_id` refuses (409) when another assessment is the newest "
        "by now."
    ),
    operation_id="casesChangeCaseStatus",
    responses=WRITE_ERRORS,
)
async def change_case_status(
    *,
    session: SessionDep,
    context: CaseWriter,
    case_id: str,
    payload: CaseStatusChange,
) -> Any:
    case = await service.change_status(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        case_id=case_id,
        actor=context.org.user,
        version=payload,
        can_close=await has_key(session, context, "cases.close"),
        target=payload.status,
        no_risk=payload.no_risk,
        reason=payload.reason,
    )
    await session.commit()
    return await _detail(session, context, case)


# --- risk ---------------------------------------------------------------------------


@router.post(
    "/cases/{case_id}/risk-assessments",
    response_model=CaseRiskAssessmentPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Assess the risk of a case",
    description=(
        "`initial` before controls, `residual` after them. The band comes from the "
        "programme's grid; `expected_band` refuses (409) when the grid changed since "
        "the page showed it, and so does `expected_grid_updated_at` when only its "
        "words changed. `expected_latest_id` refuses (409) when somebody assessed the "
        "risk since. A repeat with the same `Idempotency-Key` answers with the "
        "assessment of the first request. Assessments are never changed; assess again instead."
    ),
    operation_id="casesCreateRiskAssessment",
    responses=WRITE_ERRORS,
)
async def create_risk_assessment(
    *,
    session: SessionDep,
    response: Response,
    context: CaseWriter,
    idempotency_key: idempotency.OptionalIdempotencyKey,
    case_id: str,
    payload: CaseRiskAssessmentCreate,
) -> Any:
    assessment = await _create_once(
        session,
        context,
        response,
        key=idempotency_key,
        kind=CaseRiskAssessment,
        payload=payload,
        case_id=case_id,
        create=lambda: service.add_assessment(
            session,
            organisation_id=context.organisation_id,
            programme=context.programme,
            case_id=case_id,
            actor=context.org.user,
            payload=payload,
        ),
    )
    return _assessment(
        assessment, await service.actor_names(session, assessments=[assessment])
    )


@router.post(
    "/cases/{case_id}/risk-assessments/{assessment_id}/acceptance",
    response_model=CaseRiskAssessmentPublic,
    summary="Accept a tolerable residual risk",
    description=(
        "Management's acceptance, with a note. Only the latest residual assessment, "
        "and only when its band is `tolerable`: an intolerable risk can never be "
        "accepted (ICAO Doc 9859)."
    ),
    operation_id="casesAcceptRisk",
    responses=WRITE_ERRORS,
)
async def accept_risk(
    *,
    session: SessionDep,
    context: CaseRiskAcceptor,
    case_id: str,
    assessment_id: str,
    payload: CaseRiskAcceptance,
) -> Any:
    assessment = await service.accept_risk(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        case_id=case_id,
        assessment_id=assessment_id,
        actor=context.org.user,
        version=payload,
        note=payload.note,
    )
    await session.commit()
    return _assessment(
        assessment, await service.actor_names(session, assessments=[assessment])
    )


# --- corrective actions -------------------------------------------------------------


@router.post(
    "/cases/{case_id}/actions",
    response_model=CaseActionPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Add a corrective action",
    description=(
        "Every action has an owner (an active member) and a due date. The owner "
        "is told by bell and email. A repeat with the same `Idempotency-Key` answers "
        "with the action of the first request and tells nobody again."
    ),
    operation_id="casesCreateAction",
    responses=WRITE_ERRORS,
)
async def create_action(
    *,
    session: SessionDep,
    response: Response,
    context: CaseWriter,
    idempotency_key: idempotency.OptionalIdempotencyKey,
    case_id: str,
    payload: CaseActionCreate,
) -> Any:
    action = await _create_once(
        session,
        context,
        response,
        key=idempotency_key,
        kind=CaseAction,
        payload=payload,
        case_id=case_id,
        create=lambda: service.add_action(
            session,
            organisation_id=context.organisation_id,
            programme=context.programme,
            case_id=case_id,
            actor=context.org.user,
            payload=payload,
        ),
    )
    return await _action_answer(session, context, action)


@router.patch(
    "/cases/{case_id}/actions/{action_id}",
    response_model=CaseActionPublic,
    summary="Change a corrective action",
    description=(
        "Only the fields sent change. A new owner is told. Once the action is done, "
        "its title, description, owner and due date are fixed until it is opened "
        "again (409)."
    ),
    operation_id="casesUpdateAction",
    responses=WRITE_ERRORS,
)
async def update_action(
    *,
    session: SessionDep,
    context: CaseWriter,
    case_id: str,
    action_id: str,
    payload: CaseActionUpdate,
) -> Any:
    action = await service.update_action(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        case_id=case_id,
        action_id=action_id,
        actor=context.org.user,
        payload=payload,
    )
    await session.commit()
    return await _action_answer(session, context, action)


@router.post(
    "/cases/{case_id}/actions/{action_id}/status",
    response_model=CaseActionPublic,
    summary="Mark a corrective action done, verified or open again",
    description=(
        "Open, done, verified. Verifying needs the verify key and is done by "
        "someone who is not the owner and never marked the action done or owned it "
        "when it was, also before it was opened again (403)."
    ),
    operation_id="casesChangeActionStatus",
    responses=WRITE_ERRORS,
)
async def change_action_status(
    *,
    session: SessionDep,
    context: CaseWriter,
    case_id: str,
    action_id: str,
    payload: CaseActionStatusChange,
) -> Any:
    action = await service.change_action_status(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        case_id=case_id,
        action_id=action_id,
        actor=context.org.user,
        version=payload,
        can_verify=await has_key(session, context, "actions.verify"),
        target=payload.status,
    )
    await session.commit()
    return await _action_answer(session, context, action)


@router.post(
    "/cases/{case_id}/actions/{action_id}/owner-corrections",
    response_model=CaseActionPublic,
    summary="Record that an earlier owner had the action by mistake",
    description=(
        "With a reason, while the action is open. Whoever ever owned the action or "
        "marked it done can't say it (403); an administrator without a part in it can. "
        "The person may then verify it. Refused for the present owner and for "
        "whoever marked the action done or owned it when it was (409)."
    ),
    operation_id="casesCorrectActionOwner",
    responses=WRITE_ERRORS,
)
async def correct_action_owner(
    *,
    session: SessionDep,
    context: CaseWriter,
    case_id: str,
    action_id: str,
    payload: CaseOwnerCorrectionCreate,
) -> Any:
    action = await service.correct_owner(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        case_id=case_id,
        action_id=action_id,
        actor=context.org.user,
        payload=payload,
    )
    await session.commit()
    return await _action_answer(session, context, action)


# --- contributing factors -----------------------------------------------------------


@router.get(
    "/contributing-factors",
    response_model=list[ContributingFactorPublic],
    summary="List the contributing factors",
    description=(
        "The programme's list, retired entries included (`is_active` false). Until the "
        "organisation first writes a factor or an investigation, the list is the "
        "starting suggestions: items with `is_default_suggestion` true and no `id`. "
        "They cannot be chosen. This route never writes."
    ),
    operation_id="casesListContributingFactors",
    responses=READ_ERRORS,
)
async def list_contributing_factors(*, session: SessionDep, context: CaseReader) -> Any:
    seeded = await service.is_seeded(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
    )
    if not seeded:
        return [
            _suggestion(category, name)
            for category, name in service.DEFAULT_CONTRIBUTING_FACTORS
        ]
    rows = await service.list_factors(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
    )
    return [_factor(row) for row in rows]


@router.post(
    "/contributing-factors",
    response_model=ContributingFactorPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Add a contributing factor",
    description=(
        "Names are unique within the programme, ignoring case. The first write seeds "
        "the starting list before this factor is added."
    ),
    operation_id="casesCreateContributingFactor",
    responses=WRITE_ERRORS,
)
async def create_contributing_factor(
    *, session: SessionDep, context: CaseSettings, payload: ContributingFactorCreate
) -> Any:
    factor = await service.create_factor(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        actor=context.org.user,
        payload=payload,
    )
    await session.commit()
    return _factor(factor)


@router.patch(
    "/contributing-factors/{factor_id}",
    response_model=ContributingFactorPublic,
    summary="Change a contributing factor",
    description=(
        "Rename, recategorise or retire (`is_active` false). A retired factor stays "
        "on the investigations that chose it but cannot be newly chosen. Decided "
        "investigations keep the name they had at approval."
    ),
    operation_id="casesUpdateContributingFactor",
    responses=WRITE_ERRORS,
)
async def update_contributing_factor(
    *,
    session: SessionDep,
    context: CaseSettings,
    factor_id: FactorId,
    payload: ContributingFactorUpdate,
) -> Any:
    factor = await service.update_factor(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        factor_id=factor_id,
        payload=payload,
    )
    await session.commit()
    return _factor(factor)


# --- investigation ------------------------------------------------------------------


@router.get(
    "/cases/{case_id}/investigation",
    response_model=InvestigationPublic,
    summary="Read the investigation of a case",
    description="One per case. 404 until it is first written.",
    operation_id="casesGetInvestigation",
    responses=READ_ERRORS,
)
async def get_investigation(
    *, session: SessionDep, context: CaseReader, case_id: str
) -> Any:
    view = await service.get_investigation(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        case_id=case_id,
    )
    return await _investigation_answer(session, context, view)


@router.patch(
    "/cases/{case_id}/investigation",
    response_model=InvestigationPublic,
    summary="Write the investigation of a case",
    description=(
        "Creates it on first use and changes only the fields sent. The case must be "
        "investigating; the investigation must be a draft. `why_steps` (up to five) "
        "and `contributing_factor_ids` (factors of this programme; a factor already "
        "chosen stays valid if since retired) replace their lists. The first write "
        "seeds the starting factor list."
    ),
    operation_id="casesUpdateInvestigation",
    responses=WRITE_ERRORS,
)
async def update_investigation(
    *,
    session: SessionDep,
    context: CaseWriter,
    case_id: str,
    payload: InvestigationUpdate,
) -> Any:
    view = await service.update_investigation(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        case_id=case_id,
        actor=context.org.user,
        payload=payload,
    )
    await session.commit()
    return await _investigation_answer(session, context, view)


@router.post(
    "/cases/{case_id}/investigation/submit",
    response_model=InvestigationPublic,
    summary="Submit the investigation for approval",
    description=(
        "Needs what happened, at least one why with every answer, and a root cause. "
        "Whoever submits cannot approve or return it."
    ),
    operation_id="casesSubmitInvestigation",
    responses=WRITE_ERRORS,
)
async def submit_investigation(
    *,
    session: SessionDep,
    context: CaseWriter,
    case_id: str,
    payload: OptionalVersion,
) -> Any:
    view = await service.submit_investigation(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        case_id=case_id,
        actor=context.org.user,
        version=payload,
    )
    await session.commit()
    return await _investigation_answer(session, context, view)


@router.post(
    "/cases/{case_id}/investigation/approve",
    response_model=InvestigationPublic,
    summary="Approve the investigation",
    description=(
        "Needs the investigation approval key. Refused to anyone who created, edited or "
        "submitted the investigation. An approved investigation is read-only until "
        "the case is reopened."
    ),
    operation_id="casesApproveInvestigation",
    responses=WRITE_ERRORS,
)
async def approve_investigation(
    *,
    session: SessionDep,
    context: CaseInvestigationApprover,
    case_id: str,
    payload: OptionalVersion,
) -> Any:
    view = await service.approve_investigation(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        case_id=case_id,
        actor=context.org.user,
        version=payload,
    )
    await session.commit()
    return await _investigation_answer(session, context, view)


@router.post(
    "/cases/{case_id}/investigation/return",
    response_model=InvestigationPublic,
    summary="Return the investigation to draft, with a reason",
    description=(
        "Needs the investigation approval key, and the same separation as approval. The reason is "
        "kept on the investigation and in its audit history."
    ),
    operation_id="casesReturnInvestigation",
    responses=WRITE_ERRORS,
)
async def return_investigation(
    *,
    session: SessionDep,
    context: CaseInvestigationApprover,
    case_id: str,
    payload: InvestigationReturn,
) -> Any:
    view = await service.return_investigation(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        case_id=case_id,
        actor=context.org.user,
        version=payload,
        reason=payload.reason,
    )
    await session.commit()
    return await _investigation_answer(session, context, view)


@router.post(
    "/cases/{case_id}/investigation/waiver",
    response_model=InvestigationPublic,
    summary="Record that no investigation is needed (waiver)",
    description=(
        "Needs the investigation approval key and a reason, and a case assessing or investigating. "
        "Refused when the caller created, edited or submitted the investigation, or "
        "when the draft already has content: it is for a case that needs none. Lets "
        "the case move on to actions, as an approved investigation does."
    ),
    operation_id="casesWaiveInvestigation",
    responses=WRITE_ERRORS,
)
async def waive_investigation(
    *,
    session: SessionDep,
    context: CaseInvestigationApprover,
    case_id: str,
    payload: InvestigationWaiver,
) -> Any:
    view = await service.waive_investigation(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        case_id=case_id,
        actor=context.org.user,
        version=payload,
        reason=payload.reason,
    )
    await session.commit()
    return await _investigation_answer(session, context, view)


router.include_router(hazard_link_router.router)
router.include_router(hazard_router.router)
router.include_router(hazard_control_router.router)
router.include_router(report_place_router.router)
router.include_router(report_sort_router.router)
