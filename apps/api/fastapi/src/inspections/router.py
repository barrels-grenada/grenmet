"""Inspection routes (#1881, ADR-0025 zone ``org``). Routers commit; services flush."""

import uuid
from collections.abc import Awaitable, Callable
from datetime import date
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Query, status

from src import idempotency
from src.dependencies import SessionDep
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, NOT_FOUND
from src.organisations import grants
from src.organisations.dependencies import (
    OrgContext,
    require_org_any_permission,
    require_org_permission,
)
from src.pagination import PaginationDep
from src.utils.query_types import SqlText

from . import execution, findings, service, starter
from .models import Finding, FindingStatus, InspectionStatus, Severity, SubjectKind
from .people import fill_names
from .readers import shows_person
from .register import DOMAIN
from .schemas import (
    MAX_DATE,
    AnswerPublic,
    AnswerSend,
    CorrectionCreate,
    CorrectionPublic,
    CriterionResults,
    FindingAccept,
    FindingCreate,
    FindingNotSolved,
    FindingPage,
    FindingPublic,
    FindingSolve,
    FindingUpdate,
    FinishInspection,
    InspectionConflict,
    InspectionDetail,
    InspectionMe,
    InspectionPage,
    InspectionStart,
    OccurrenceList,
    OccurrenceState,
    PauseChange,
    PlaceList,
    PlanAssigneeList,
    PlanCreate,
    PlanList,
    PlanPublic,
    PlanUpdate,
    TemplateCreate,
    TemplateDetail,
    TemplateDraftUpdate,
    TemplateList,
    TemplatePublish,
    Today,
)

router = APIRouter(prefix="/inspections/org", tags=["inspections"])

TemplateReader = Annotated[
    OrgContext, Depends(require_org_permission("inspections.templates.read"))
]
TemplateWriter = Annotated[
    OrgContext, Depends(require_org_permission("inspections.templates.write"))
]
TemplatePublisher = Annotated[
    OrgContext, Depends(require_org_permission("inspections.templates.publish"))
]
PlanReader = Annotated[
    OrgContext, Depends(require_org_permission("inspections.plans.read"))
]
PlanWriter = Annotated[
    OrgContext, Depends(require_org_permission("inspections.plans.write"))
]
Reader = Annotated[
    OrgContext, Depends(require_org_permission("inspections.inspections.read"))
]
Inspector = Annotated[
    OrgContext, Depends(require_org_permission("inspections.inspections.write"))
]
Signer = Annotated[
    OrgContext, Depends(require_org_permission("inspections.inspections.finish"))
]
Corrector = Annotated[
    OrgContext, Depends(require_org_permission("inspections.inspections.correct"))
]
FindingReader = Annotated[
    OrgContext, Depends(require_org_permission("inspections.findings.read"))
]
FindingWriter = Annotated[
    OrgContext, Depends(require_org_permission("inspections.findings.write"))
]
WorkOrderer = Annotated[
    OrgContext, Depends(require_org_permission("inspections.findings.order"))
]
Checker = Annotated[
    OrgContext, Depends(require_org_permission("inspections.findings.verify"))
]
Accepter = Annotated[
    OrgContext, Depends(require_org_permission("inspections.findings.accept"))
]
ResultReader = Annotated[
    OrgContext, Depends(require_org_permission("inspections.results.read"))
]

#: Anyone who holds at least one key of this product.
Holder = Annotated[
    OrgContext,
    Depends(require_org_any_permission(tuple(p.key for p in DOMAIN.permissions))),
]

RecordId = Annotated[str, Path(max_length=40, pattern=r"^[a-z]{3}_[0-9a-f]{16}$")]

ListDate = Annotated[date, Query(ge=date(1900, 1, 1), le=MAX_DATE)]

READ_ERRORS: dict[int | str, dict[str, Any]] = {**AUTHENTICATED, **BAD_REQUEST}
ITEM_ERRORS: dict[int | str, dict[str, Any]] = {**READ_ERRORS, **NOT_FOUND}
WRITE_ERRORS: dict[int | str, dict[str, Any]] = {
    **ITEM_ERRORS,
    409: {"model": InspectionConflict, "description": "The record's state refuses"},
}


async def _persons_visible(session: SessionDep, context: OrgContext) -> bool:
    """A reading right: it decides what an answer shows. What may change has keys of its
    own. Without this one a finding about a person's work answers 404, unless the caller
    raised it or started that inspection, so it cannot be changed either."""
    return await grants.has_org_permission(
        session,
        membership=context.membership,
        permission_key="inspections.persons.read",
    )


async def _may_read_orders(session: SessionDep, context: OrgContext) -> bool:
    """Asked only where a finding is read: the answer to a change does not name who has
    the work."""
    return await grants.has_org_permission(
        session,
        membership=context.membership,
        permission_key="workorders.orders.read",
    )


async def _read_check_right(session: SessionDep, context: OrgContext) -> bool:
    """Asked only where a finding is read, to say which checks the page may offer. The
    check itself asks for the key on its own route."""
    return await grants.has_org_permission(
        session,
        membership=context.membership,
        permission_key="inspections.findings.verify",
    )


async def _readable(
    session: SessionDep, context: OrgContext, finding_id: str
) -> Finding:
    """404 unless the caller may read it; a change answers with the finding too."""
    return await findings.get_readable(
        session,
        context.organisation_id,
        finding_id,
        viewer_id=context.user.id,
        sees_persons=await _persons_visible(session, context),
    )


async def _detail(
    session: SessionDep,
    context: OrgContext,
    inspection_id: str,
    *,
    sees_orders: bool = False,
    may_check: bool = False,
) -> InspectionDetail:
    found = await execution.detail(
        session,
        context.organisation_id,
        inspection_id,
        viewer_id=context.user.id,
        sees_persons=await _persons_visible(session, context),
        sees_orders=sees_orders,
        may_check=may_check,
    )
    await fill_names(
        session,
        (
            found,
            *found.answers,
            *found.replaced_answers,
            *found.findings,
            *found.corrections,
        ),
    )
    return found


async def _finding(
    session: SessionDep,
    context: OrgContext,
    finding: Finding,
    *,
    sees_orders: bool = False,
    may_check: bool = False,
) -> FindingPublic:
    (found,) = await findings.shown(
        session,
        [finding],
        viewer_id=context.user.id,
        sees_persons=await _persons_visible(session, context),
        sees_orders=sees_orders,
        may_check=may_check,
    )
    await fill_names(session, (found,))
    return found


@router.get(
    "/me",
    response_model=InspectionMe,
    status_code=status.HTTP_200_OK,
    summary="What the signed-in person may do here",
    description="The account id and the inspection keys held now. Needs at least one key.",
    responses=READ_ERRORS,
)
async def read_me(*, session: SessionDep, context: Holder) -> InspectionMe:
    keys = await grants.effective_keys(session, membership=context.membership)
    return InspectionMe(
        user_id=context.user.id,
        can=sorted(key for key in keys if key.startswith("inspections.")),
    )


@router.get(
    "/places",
    response_model=PlaceList,
    status_code=status.HTTP_200_OK,
    summary="Places to suggest",
    description="Places of the plans, then those inspected most often; at most 100.",
    responses=READ_ERRORS,
)
async def list_places(*, session: SessionDep, context: Reader) -> PlaceList:
    return PlaceList(data=await service.places(session, context.organisation_id))


@router.get(
    "/templates",
    response_model=TemplateList,
    status_code=status.HTTP_200_OK,
    summary="List checklist templates",
    description="The organisation's templates by name.",
    responses=READ_ERRORS,
)
async def list_templates(
    *, session: SessionDep, context: TemplateReader, page: PaginationDep
) -> TemplateList:
    data, count = await service.list_templates(
        session, context.organisation_id, skip=page.skip, limit=page.size
    )
    return TemplateList(data=data, count=count)


async def _create_once(
    session: SessionDep,
    context: OrgContext,
    key: str | None,
    kind: str,
    request: object,
    create: Callable[[], Awaitable[str]],
) -> str:
    if key is None:
        return await create()

    async def handler() -> idempotency.HandlerResult:
        return status.HTTP_201_CREATED, {"id": await create()}

    saved = await idempotency.run_idempotent(
        session,
        scope=f"inspections:{kind}:{context.user.id}",
        organisation_id=context.organisation_id,
        key=key,
        request_body=request,
        handler=handler,
    )
    return str(saved.body["id"])


async def _new_template(
    session: SessionDep,
    context: OrgContext,
    body: TemplateCreate,
    key: str | None,
    *,
    airfield_starter: bool = False,
) -> TemplateDetail:
    async def create() -> str:
        return await service.create_template(
            session, context.organisation_id, context.user.id, body
        )

    template_id = await _create_once(
        session,
        context,
        key,
        "template",
        {
            "airfield_starter": airfield_starter,
            "body": None if airfield_starter else body.model_dump(mode="json"),
        },
        create,
    )
    await session.commit()
    return await service.template_detail(session, context.organisation_id, template_id)


@router.post(
    "/templates",
    response_model=TemplateDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Create a checklist template",
    description="The new template is a draft until it is published.",
    responses=WRITE_ERRORS,
)
async def create_template(
    *,
    session: SessionDep,
    context: TemplateWriter,
    body: TemplateCreate,
    key: idempotency.OptionalIdempotencyKey,
) -> TemplateDetail:
    return await _new_template(session, context, body, key)


@router.post(
    "/templates/starters/daily-airfield",
    response_model=TemplateDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Add the draft daily airfield inspection",
    description="A starting draft the authority must check and approve before use.",
    responses=WRITE_ERRORS,
)
async def create_airfield_starter(
    *,
    session: SessionDep,
    context: TemplateWriter,
    key: idempotency.OptionalIdempotencyKey,
) -> TemplateDetail:
    return await _new_template(
        session,
        context,
        starter.daily_airfield_inspection(),
        key,
        airfield_starter=True,
    )


@router.get(
    "/templates/{template_id}",
    response_model=TemplateDetail,
    status_code=status.HTTP_200_OK,
    summary="Read a template",
    description="The published checklist and the draft, when there is one.",
    responses=ITEM_ERRORS,
)
async def read_template(
    *, session: SessionDep, context: TemplateReader, template_id: RecordId
) -> TemplateDetail:
    return await service.template_detail(session, context.organisation_id, template_id)


@router.put(
    "/templates/{template_id}/draft",
    response_model=TemplateDetail,
    status_code=status.HTTP_200_OK,
    summary="Save a template's draft",
    description=(
        "Replaces the draft checklist; running inspections keep their version. With "
        "`based_on` a save over somebody else's is refused (409 `draft_changed`)."
    ),
    responses=WRITE_ERRORS,
)
async def save_template_draft(
    *,
    session: SessionDep,
    context: TemplateWriter,
    template_id: RecordId,
    body: TemplateDraftUpdate,
) -> TemplateDetail:
    await service.save_draft(session, context.organisation_id, template_id, body)
    await session.commit()
    return await service.template_detail(session, context.organisation_id, template_id)


@router.post(
    "/templates/{template_id}/publish",
    response_model=TemplateDetail,
    status_code=status.HTTP_200_OK,
    summary="Publish a template's draft",
    description="New inspections use this version; the one before is retired.",
    responses=WRITE_ERRORS,
)
async def publish_template(
    *,
    session: SessionDep,
    context: TemplatePublisher,
    template_id: RecordId,
    body: TemplatePublish,
) -> TemplateDetail:
    await service.publish(
        session, context.organisation_id, template_id, context.user.id, body
    )
    await session.commit()
    return await service.template_detail(session, context.organisation_id, template_id)


@router.get(
    "/plans",
    response_model=PlanList,
    status_code=status.HTTP_200_OK,
    summary="List inspection plans",
    description="The organisation's plans by name, paused ones included.",
    responses=READ_ERRORS,
)
async def list_plans(
    *, session: SessionDep, context: PlanReader, page: PaginationDep
) -> PlanList:
    plans, count = await service.list_plans(
        session, context.organisation_id, skip=page.skip, limit=page.size
    )
    return PlanList(data=[service.plan_public(p) for p in plans], count=count)


@router.get(
    "/plans/assignees",
    response_model=PlanAssigneeList,
    status_code=status.HTTP_200_OK,
    summary="Who may be named on a plan",
    description="The members who may do an inspection, with name and role only.",
    responses=READ_ERRORS,
)
async def list_plan_assignees(
    *, session: SessionDep, context: PlanWriter
) -> PlanAssigneeList:
    return PlanAssigneeList(
        data=await service.plan_assignees(session, context.organisation_id)
    )


@router.post(
    "/plans",
    response_model=PlanPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create an inspection plan",
    description="Times are Grenada time. Nothing before now counts as due.",
    responses=WRITE_ERRORS,
)
async def create_plan(
    *,
    session: SessionDep,
    context: PlanWriter,
    body: PlanCreate,
    key: idempotency.OptionalIdempotencyKey,
) -> PlanPublic:
    async def create() -> str:
        return (await service.create_plan(session, context.organisation_id, body)).id

    plan_id = await _create_once(
        session, context, key, "plan", body.model_dump(mode="json"), create
    )
    plan = await service.get_plan(session, context.organisation_id, plan_id)
    await session.commit()
    return service.plan_public(plan)


@router.patch(
    "/plans/{plan_id}",
    response_model=PlanPublic,
    status_code=status.HTTP_200_OK,
    summary="Change or pause a plan",
    description="Past due and missed times stay; a paused plan adds none.",
    responses=WRITE_ERRORS,
)
async def update_plan(
    *, session: SessionDep, context: PlanWriter, plan_id: RecordId, body: PlanUpdate
) -> PlanPublic:
    plan = await service.update_plan(session, context.organisation_id, plan_id, body)
    await session.commit()
    return service.plan_public(plan)


@router.get(
    "/today",
    response_model=Today,
    status_code=status.HTTP_200_OK,
    summary="Today's inspections",
    description="Planned and ad hoc inspections for today in Grenada, with their state.",
    responses=READ_ERRORS,
)
async def read_today(*, session: SessionDep, context: Reader) -> Today:
    found = await service.today(
        session,
        context.organisation_id,
        viewer_id=context.user.id,
        sees_persons=await _persons_visible(session, context),
    )
    await fill_names(session, (*found.occurrences, *found.ad_hoc))
    return found


@router.get(
    "/occurrences",
    response_model=OccurrenceList,
    status_code=status.HTTP_200_OK,
    summary="Planned inspections by date",
    description="Up to 62 days of due times, for example the missed ones.",
    responses=READ_ERRORS,
)
async def list_occurrences(
    *,
    session: SessionDep,
    context: Reader,
    date_from: ListDate,
    date_to: ListDate,
    state: OccurrenceState | None = None,
    unfinished: bool | None = None,
) -> OccurrenceList:
    found = await service.occurrence_list(
        session, context.organisation_id, date_from, date_to, state, unfinished
    )
    await fill_names(session, found)
    return OccurrenceList(occurrences=list(found))


@router.get(
    "/inspections",
    response_model=InspectionPage,
    status_code=status.HTTP_200_OK,
    summary="Inspection history",
    description="Newest first, by template, place, status or what was inspected.",
    responses=READ_ERRORS,
)
async def list_inspections(
    *,
    session: SessionDep,
    context: Reader,
    page: PaginationDep,
    template_id: Annotated[str | None, Query(max_length=40)] = None,
    location: Annotated[SqlText | None, Query(max_length=200)] = None,
    status_filter: Annotated[InspectionStatus | None, Query(alias="status")] = None,
    subject_kind: SubjectKind | None = None,
    subject_reference: Annotated[str | None, Query(max_length=80)] = None,
    date_from: ListDate | None = None,
    date_to: ListDate | None = None,
    started_by: uuid.UUID | None = None,
) -> InspectionPage:
    data, count = await execution.history(
        session,
        context.organisation_id,
        template_id=template_id,
        location=location,
        status=status_filter,
        subject_kind=subject_kind,
        subject_reference=subject_reference,
        date_from=date_from,
        date_to=date_to,
        started_by=started_by,
        viewer_id=context.user.id,
        sees_persons=await _persons_visible(session, context),
        skip=page.skip,
        limit=page.size,
    )
    await fill_names(session, data)
    return InspectionPage(data=data, count=count)


@router.post(
    "/inspections",
    response_model=InspectionDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Start an inspection",
    description="Planned or ad hoc. The same client_key returns the same inspection.",
    responses=WRITE_ERRORS,
)
async def start_inspection(
    *, session: SessionDep, context: Inspector, body: InspectionStart
) -> InspectionDetail:
    inspection = await execution.start(
        session, context.organisation_id, context.user.id, body
    )
    await session.commit()
    return await _detail(session, context, inspection.id)


@router.get(
    "/inspections/{inspection_id}",
    response_model=InspectionDetail,
    status_code=status.HTTP_200_OK,
    summary="Read an inspection",
    description="Its checklist version, current answers, findings and corrections.",
    responses=ITEM_ERRORS,
)
async def read_inspection(
    *, session: SessionDep, context: Reader, inspection_id: RecordId
) -> InspectionDetail:
    return await _detail(
        session,
        context,
        inspection_id,
        sees_orders=await _may_read_orders(session, context),
        may_check=await _read_check_right(session, context),
    )


@router.post(
    "/inspections/{inspection_id}/answers",
    response_model=AnswerPublic,
    status_code=status.HTTP_200_OK,
    summary="Send one answer",
    description=(
        "Safe to send again with the same client_key. The newest client_time wins; one "
        "more than 5 minutes in the future counts as its time of arrival. "
        "With `seen_key` it is refused when the sender did not see the answer that "
        "counts now (409 `newer_answer`). A finished inspection takes nothing new."
    ),
    responses=WRITE_ERRORS,
)
async def send_answer(
    *,
    session: SessionDep,
    context: Inspector,
    inspection_id: RecordId,
    body: AnswerSend,
) -> AnswerPublic:
    row = await execution.answer(
        session, context.organisation_id, inspection_id, context.user.id, body
    )
    await session.commit()
    words = True
    if row.answered_by != context.user.id:
        inspection = await execution.get_inspection(
            session, context.organisation_id, inspection_id
        )
        words = shows_person(
            inspection,
            viewer_id=context.user.id,
            sees_persons=await _persons_visible(session, context),
        )
    sent = execution.answer_public(
        row, replaced=await execution.is_replaced(session, row), words=words
    )
    await fill_names(session, (sent,))
    return sent


@router.put(
    "/inspections/{inspection_id}/paused",
    response_model=InspectionDetail,
    status_code=status.HTTP_200_OK,
    summary="Pause or go on",
    description="Sets whether the inspection is paused.",
    responses=WRITE_ERRORS,
)
async def set_inspection_paused(
    *,
    session: SessionDep,
    context: Inspector,
    inspection_id: RecordId,
    body: PauseChange,
) -> InspectionDetail:
    await execution.set_paused(
        session, context.organisation_id, inspection_id, body.paused
    )
    await session.commit()
    return await _detail(session, context, inspection_id)


@router.post(
    "/inspections/{inspection_id}/finish",
    response_model=InspectionDetail,
    status_code=status.HTTP_200_OK,
    summary="Finish and sign",
    description="Locks the inspection and raises a finding for each failed criterion.",
    responses=WRITE_ERRORS,
)
async def finish_inspection(
    *,
    session: SessionDep,
    context: Signer,
    inspection_id: RecordId,
    body: FinishInspection,
) -> InspectionDetail:
    await execution.finish(
        session,
        context.organisation_id,
        inspection_id,
        context.user.id,
        body.signature_name,
        body.answer_keys,
        body.client_finished_at,
    )
    await session.commit()
    return await _detail(session, context, inspection_id)


@router.post(
    "/inspections/{inspection_id}/corrections",
    response_model=CorrectionPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Add a correction",
    description="A new audited entry on a finished inspection; answers do not change.",
    responses=WRITE_ERRORS,
)
async def add_correction(
    *,
    session: SessionDep,
    context: Corrector,
    inspection_id: RecordId,
    body: CorrectionCreate,
) -> CorrectionPublic:
    row = await execution.add_correction(
        session, context.organisation_id, inspection_id, context.user.id, body
    )
    await session.commit()
    added = execution.correction_public(row)
    await fill_names(session, (added,))
    return added


@router.get(
    "/findings",
    response_model=FindingPage,
    status_code=status.HTTP_200_OK,
    summary="List findings",
    description=(
        "Worst first, then oldest; with unsolved counts by severity and by place. "
        "`location` keeps one place, `no_location` the findings without one. "
        "`awaiting_check` keeps those whose repair is reported done."
    ),
    responses=READ_ERRORS,
)
async def list_findings(
    *,
    session: SessionDep,
    context: FindingReader,
    page: PaginationDep,
    status_filter: Annotated[FindingStatus | None, Query(alias="status")] = None,
    severity: Severity | None = None,
    open_only: bool = False,
    awaiting_check: bool = False,
    location: Annotated[SqlText | None, Query(max_length=200)] = None,
    no_location: bool = False,
) -> FindingPage:
    found = await findings.page(
        session,
        context.organisation_id,
        status=status_filter,
        severity=severity,
        open_only=open_only,
        awaiting_check=awaiting_check,
        location=location,
        no_location=no_location,
        viewer_id=context.user.id,
        sees_persons=await _persons_visible(session, context),
        sees_orders=await _may_read_orders(session, context),
        may_check=await _read_check_right(session, context),
        skip=page.skip,
        limit=page.size,
    )
    await fill_names(session, found.data)
    return found


@router.post(
    "/findings",
    response_model=FindingPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Raise a finding by hand",
    description="With or without an inspection.",
    responses=ITEM_ERRORS,
)
async def create_finding(
    *, session: SessionDep, context: FindingWriter, body: FindingCreate
) -> FindingPublic:
    finding = await findings.create(
        session, context.organisation_id, context.user.id, body
    )
    await session.commit()
    return await _finding(session, context, finding)


@router.get(
    "/findings/{finding_id}",
    response_model=FindingPublic,
    status_code=status.HTTP_200_OK,
    summary="Read a finding",
    description="With what is known of its work order.",
    responses=ITEM_ERRORS,
)
async def read_finding(
    *, session: SessionDep, context: FindingReader, finding_id: RecordId
) -> FindingPublic:
    return await _finding(
        session,
        context,
        await _readable(session, context, finding_id),
        sees_orders=await _may_read_orders(session, context),
        may_check=await _read_check_right(session, context),
    )


@router.patch(
    "/findings/{finding_id}",
    response_model=FindingPublic,
    status_code=status.HTTP_200_OK,
    summary="Edit an unsolved finding",
    description="Title, description, severity, place and immediate action.",
    responses=WRITE_ERRORS,
)
async def update_finding(
    *,
    session: SessionDep,
    context: FindingWriter,
    finding_id: RecordId,
    body: FindingUpdate,
) -> FindingPublic:
    await _readable(session, context, finding_id)
    finding = await findings.update(
        session, context.organisation_id, finding_id, context.user.id, body
    )
    await session.commit()
    return await _finding(session, context, finding)


@router.post(
    "/findings/{finding_id}/work-order",
    response_model=FindingPublic,
    status_code=status.HTTP_200_OK,
    summary="Ask for a work order",
    description="Sends one message to work orders; asking again sends nothing.",
    responses=WRITE_ERRORS,
)
async def order_work(
    *, session: SessionDep, context: WorkOrderer, finding_id: RecordId
) -> FindingPublic:
    await _readable(session, context, finding_id)
    finding = await findings.order_work(session, context.organisation_id, finding_id)
    await session.commit()
    return await _finding(session, context, finding)


@router.post(
    "/findings/{finding_id}/solve",
    response_model=FindingPublic,
    status_code=status.HTTP_200_OK,
    summary="Record that a finding was checked and is solved",
    description="A person's check; a done work order never does this itself.",
    responses=WRITE_ERRORS,
)
async def solve_finding(
    *, session: SessionDep, context: Checker, finding_id: RecordId, body: FindingSolve
) -> FindingPublic:
    await _readable(session, context, finding_id)
    finding = await findings.close(
        session,
        context.organisation_id,
        finding_id,
        context.user.id,
        FindingStatus.SOLVED,
        body.note,
        body.state_key,
    )
    await session.commit()
    return await _finding(session, context, finding)


@router.post(
    "/findings/{finding_id}/not-solved",
    response_model=FindingPublic,
    status_code=status.HTTP_200_OK,
    summary="Record that a repair did not solve the fault",
    description="The finding is open again and work can be asked for anew.",
    responses=WRITE_ERRORS,
)
async def reopen_finding(
    *,
    session: SessionDep,
    context: Checker,
    finding_id: RecordId,
    body: FindingNotSolved,
) -> FindingPublic:
    await _readable(session, context, finding_id)
    finding = await findings.not_solved(
        session, context.organisation_id, finding_id, body.note, body.state_key
    )
    await session.commit()
    return await _finding(session, context, finding)


@router.post(
    "/findings/{finding_id}/accept",
    response_model=FindingPublic,
    status_code=status.HTTP_200_OK,
    summary="Accept a finding as it is",
    description="Closes the finding with a reason.",
    responses=WRITE_ERRORS,
)
async def accept_finding(
    *, session: SessionDep, context: Accepter, finding_id: RecordId, body: FindingAccept
) -> FindingPublic:
    await _readable(session, context, finding_id)
    finding = await findings.close(
        session,
        context.organisation_id,
        finding_id,
        context.user.id,
        FindingStatus.ACCEPTED,
        body.reason,
    )
    await session.commit()
    return await _finding(session, context, finding)


@router.get(
    "/results/by-criterion",
    response_model=CriterionResults,
    status_code=status.HTTP_200_OK,
    summary="Failed of answered, by criterion and month",
    description="Finished inspections; not applicable and not checked are left out.",
    responses=ITEM_ERRORS,
)
async def results_by_criterion(
    *,
    session: SessionDep,
    context: ResultReader,
    template_id: Annotated[str, Query(max_length=40)],
    date_from: ListDate,
    date_to: ListDate,
) -> CriterionResults:
    data = await execution.results_by_criterion(
        session, context.organisation_id, template_id, date_from, date_to
    )
    return CriterionResults(template_id=template_id, data=data)
