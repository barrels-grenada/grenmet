"""Actions, projects and the daily report (#1873, ADR-0025 zone ``org``).

Same rules as ``router``: the organisation named in ``X-Barrels-Organisation``, its
``opslog`` entitlement, one key for each route, no superuser bypass:

- ``opslog.entries.read``: read the action list;
- ``opslog.entries.write``: say that an action is started (done and open again are
  ``PUT /opslog/org/entries/{entry_id}/follow-up``);
- ``opslog.people.read``: the members an action can be given to;
- ``opslog.actions.assign``: write an action, say who does it and by when;
- ``opslog.actions.drop``: drop one with a reason;
- ``opslog.reports.read``: read sent daily reports and the projects;
- ``opslog.reports.write``: prepare a report; ``opslog.reports.submit``: send it;
- ``opslog.projects.manage``: the list of projects;
- ``opslog.projects.write``: the weekly note of a project.
"""

from collections.abc import Awaitable, Callable
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Response, status
from fastapi.concurrency import run_in_threadpool

from src import idempotency
from src.db_io import end_transaction
from src.dependencies import SessionDep
from src.models import BaseModel
from src.organisations.dependencies import OrgContext, require_org_permission
from src.utils.pdf_response import pdf_response

from . import actions, daily_report, daily_report_pdf, projects, service
from .exceptions import OpsLogConflictError
from .report_schemas import (
    ActionFilter,
    Airport,
    OpsLogActionCreate,
    OpsLogActionDrop,
    OpsLogActionPage,
    OpsLogActionPublic,
    OpsLogActionStart,
    OpsLogActionUpdate,
    OpsLogPeople,
    OpsLogProjectCreate,
    OpsLogProjectList,
    OpsLogProjectNoteCreate,
    OpsLogProjectPublic,
    OpsLogProjectUpdate,
    OpsLogReportCreate,
    OpsLogReportDraft,
    OpsLogReportList,
    OpsLogReportPublic,
    OpsLogReportSubmit,
    OpsLogReportUpdate,
)
from .router import (
    ACTION_ERRORS,
    READ_ERRORS,
    WRITE_ERRORS,
    OpsLogReader,
    OpsLogWriter,
    _can_private,
)

router = APIRouter(prefix="/opslog", tags=["opslog"])

PeopleReader = Annotated[
    OrgContext, Depends(require_org_permission("opslog.people.read"))
]
ActionAssigner = Annotated[
    OrgContext, Depends(require_org_permission("opslog.actions.assign"))
]
ActionDropper = Annotated[
    OrgContext, Depends(require_org_permission("opslog.actions.drop"))
]
ReportReader = Annotated[
    OrgContext, Depends(require_org_permission("opslog.reports.read"))
]
ReportWriter = Annotated[
    OrgContext, Depends(require_org_permission("opslog.reports.write"))
]
ReportSubmitter = Annotated[
    OrgContext, Depends(require_org_permission("opslog.reports.submit"))
]
ProjectManager = Annotated[
    OrgContext, Depends(require_org_permission("opslog.projects.manage"))
]
ProjectWriter = Annotated[
    OrgContext, Depends(require_org_permission("opslog.projects.write"))
]

AirportQuery = Annotated[Airport | None, Query()]
VersionQuery = Annotated[int | None, Query(ge=1, le=100_000)]
Skip = Annotated[int, Query(ge=0, le=10_000)]
Limit = Annotated[int, Query(ge=1, le=service.MAX_PAGE)]


async def _once(
    session: SessionDep,
    response: Response,
    org: OrgContext,
    *,
    key: str | None,
    what: str,
    body: BaseModel,
    make: Callable[[], Awaitable[str]],
) -> str:
    """Make a record once for each person and ``Idempotency-Key``, and give its id. The
    caller answers the record as it is now, so no text lives on in a stored answer."""
    if key is None:
        return await make()

    async def handler() -> idempotency.HandlerResult:
        return status.HTTP_201_CREATED, {"id": await make()}

    result = await idempotency.run_idempotent(
        session,
        scope=f"opslog:{org.user.id}",
        organisation_id=org.organisation_id,
        key=key,
        request_body={
            "user": str(org.user.id),
            "what": what,
            **body.model_dump(mode="json"),
        },
        handler=handler,
    )
    if result.replayed:
        response.headers["Idempotency-Replayed"] = "true"
    return str(result.body["id"])


# --- actions ------------------------------------------------------------------------


@router.get(
    "/org/actions",
    response_model=OpsLogActionPage,
    summary="List my organisation's actions",
    description=(
        "An action is a log entry marked as an open item, with who does it and by "
        "when. Late ones first, then the next due. `show=finished` lists those done "
        "or dropped, the latest first. `mine` keeps yours. Private ones need "
        "`opslog.entries.private`."
    ),
    operation_id="opslogListActions",
    responses=READ_ERRORS,
)
async def list_actions(
    *,
    session: SessionDep,
    org: OpsLogReader,
    show: ActionFilter = ActionFilter.UNFINISHED,
    airport: AirportQuery = None,
    mine: bool = False,
    skip: Skip = 0,
    limit: Limit = 50,
) -> Any:
    return await actions.list_actions(
        session,
        membership=org.membership,
        can_read_private=await _can_private(session, org),
        show=show,
        airport=airport,
        owner_id=org.user.id if mine else None,
        skip=skip,
        limit=limit,
    )


@router.get(
    "/org/people",
    response_model=OpsLogPeople,
    summary="List who an action can be given to",
    description=(
        "Active members who may read the log. Names only, no addresses. A private "
        "action can only be given to one with `sees_private`."
    ),
    operation_id="opslogListPeople",
    responses=READ_ERRORS,
)
async def list_people(*, session: SessionDep, org: PeopleReader) -> Any:
    return await actions.list_people(session, organisation_id=org.organisation_id)


@router.post(
    "/org/logs/{log_id}/actions",
    response_model=OpsLogActionPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Write an action",
    description=(
        "Writes an entry in the log and marks it as an open item, so it stands in "
        "every shift handover and daily report until it is closed. `source` names "
        "the record it comes from; you must be able to read that record."
    ),
    operation_id="opslogCreateAction",
    responses=WRITE_ERRORS,
)
async def create_action(
    *,
    session: SessionDep,
    org: ActionAssigner,
    response: Response,
    key: idempotency.OptionalIdempotencyKey,
    log_id: str,
    payload: OpsLogActionCreate,
) -> Any:
    async def make() -> str:
        made = await actions.create_action(
            session,
            membership=org.membership,
            log_id=log_id,
            author=org.user,
            payload=payload,
        )
        return made.id

    entry_id = await _once(
        session,
        response,
        org,
        key=key,
        what=f"action:{log_id}",
        body=payload,
        make=make,
    )
    action = await actions.get_action(
        session, membership=org.membership, entry_id=entry_id
    )
    await session.commit()
    return action


@router.patch(
    "/org/actions/{entry_id}",
    response_model=OpsLogActionPublic,
    summary="Say who does an action and by when",
    description=(
        "Only the fields sent change. An entry that is not an open item yet becomes "
        "one. A closed action is refused with 409."
    ),
    operation_id="opslogUpdateAction",
    responses=ACTION_ERRORS,
)
async def update_action(
    *,
    session: SessionDep,
    org: ActionAssigner,
    entry_id: str,
    payload: OpsLogActionUpdate,
) -> Any:
    action = await actions.update_action(
        session,
        membership=org.membership,
        entry_id=entry_id,
        user=org.user,
        can_read_private=await _can_private(session, org),
        payload=payload,
    )
    await session.commit()
    return action


@router.post(
    "/org/actions/{entry_id}/start",
    response_model=OpsLogActionPublic,
    summary="Say that an action is started",
    description=(
        "Repeating the call changes nothing. With `expected_updated_at` an action "
        "that changed in between is refused with 409."
    ),
    operation_id="opslogStartAction",
    responses=WRITE_ERRORS,
)
async def set_action_started(
    *,
    session: SessionDep,
    org: OpsLogWriter,
    entry_id: str,
    payload: OpsLogActionStart = OpsLogActionStart(),
) -> Any:
    action = await actions.set_started(
        session,
        membership=org.membership,
        entry_id=entry_id,
        can_read_private=await _can_private(session, org),
        expected_updated_at=payload.expected_updated_at,
    )
    await session.commit()
    return action


@router.post(
    "/org/actions/{entry_id}/drop",
    response_model=OpsLogActionPublic,
    summary="Drop an action with a reason",
    description=(
        "It will not be done. The reason is shown with it; opening it again clears "
        "the reason and keeps it in the organisation's history."
    ),
    operation_id="opslogDropAction",
    responses=ACTION_ERRORS,
)
async def set_action_dropped(
    *,
    session: SessionDep,
    org: ActionDropper,
    entry_id: str,
    payload: OpsLogActionDrop,
) -> Any:
    action = await actions.set_dropped(
        session,
        membership=org.membership,
        entry_id=entry_id,
        user=org.user,
        can_read_private=await _can_private(session, org),
        reason=payload.reason,
        expected_updated_at=payload.expected_updated_at,
    )
    await session.commit()
    return action


# --- projects -----------------------------------------------------------------------


@router.get(
    "/org/projects",
    response_model=OpsLogProjectList,
    summary="List my organisation's projects",
    description="With the newest weekly note. Archived projects are left out.",
    operation_id="opslogListProjects",
    responses=READ_ERRORS,
)
async def list_projects(*, session: SessionDep, org: ReportReader) -> Any:
    return OpsLogProjectList(
        data=await projects.list_projects(session, organisation_id=org.organisation_id)
    )


@router.post(
    "/org/projects",
    response_model=OpsLogProjectPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Add a project to the report",
    description="It appears in the daily reports of its airport from now on until it is archived.",
    operation_id="opslogCreateProject",
    responses=WRITE_ERRORS,
)
async def create_project(
    *,
    session: SessionDep,
    org: ProjectManager,
    response: Response,
    key: idempotency.OptionalIdempotencyKey,
    payload: OpsLogProjectCreate,
) -> Any:
    async def make() -> str:
        made = await projects.create_project(
            session,
            organisation_id=org.organisation_id,
            author=org.user,
            payload=payload,
        )
        return made.id

    project_id = await _once(
        session, response, org, key=key, what="project", body=payload, make=make
    )
    project = await projects.get_project(
        session, organisation_id=org.organisation_id, project_id=project_id
    )
    await session.commit()
    return project


@router.patch(
    "/org/projects/{project_id}",
    response_model=OpsLogProjectPublic,
    summary="Rename or archive a project",
    description="An archived project leaves the report. Sent reports keep it.",
    operation_id="opslogUpdateProject",
    responses=WRITE_ERRORS,
)
async def update_project(
    *,
    session: SessionDep,
    org: ProjectManager,
    project_id: str,
    payload: OpsLogProjectUpdate,
) -> Any:
    project = await projects.update_project(
        session,
        organisation_id=org.organisation_id,
        project_id=project_id,
        payload=payload,
    )
    await session.commit()
    return project


@router.post(
    "/org/projects/{project_id}/notes",
    response_model=OpsLogProjectPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Say how a project stands this week",
    description=(
        "State, percent, next step and risk. A second note for the same week "
        "replaces the first in the report; both stay on record. With "
        "`expected_latest_id` a note that is not written over the latest one is 409."
    ),
    operation_id="opslogCreateProjectNote",
    responses=WRITE_ERRORS,
)
async def create_project_note(
    *,
    session: SessionDep,
    org: ProjectWriter,
    response: Response,
    key: idempotency.OptionalIdempotencyKey,
    project_id: str,
    payload: OpsLogProjectNoteCreate,
) -> Any:
    async def make() -> str:
        made = await projects.add_note(
            session,
            organisation_id=org.organisation_id,
            project_id=project_id,
            author=org.user,
            payload=payload,
        )
        return made.id

    made_id = await _once(
        session,
        response,
        org,
        key=key,
        what=f"note:{project_id}",
        body=payload,
        make=make,
    )
    project = await projects.get_project(
        session, organisation_id=org.organisation_id, project_id=made_id
    )
    await session.commit()
    return project


# --- the daily report ---------------------------------------------------------------


@router.get(
    "/org/daily-reports",
    response_model=OpsLogReportList,
    summary="List my organisation's daily reports",
    description=(
        "The latest day first. `airports` names those a report can be made for: "
        "the ones your logs and projects are set to."
    ),
    operation_id="opslogListDailyReports",
    responses=READ_ERRORS,
)
async def list_daily_reports(
    *,
    session: SessionDep,
    org: ReportReader,
    airport: AirportQuery = None,
    skip: Skip = 0,
    limit: Limit = 31,
) -> Any:
    return await daily_report.list_reports(
        session,
        organisation_id=org.organisation_id,
        airport=airport,
        skip=skip,
        limit=limit,
    )


@router.post(
    "/org/daily-reports",
    response_model=OpsLogReportDraft,
    summary="Start or open the report of a day",
    description=(
        "One report for each airport and Grenada day: a second call gives the one a "
        "colleague started. A day in the future is refused."
    ),
    operation_id="opslogCreateDailyReport",
    responses=WRITE_ERRORS,
)
async def create_daily_report(
    *, session: SessionDep, org: ReportWriter, payload: OpsLogReportCreate
) -> Any:
    report = await daily_report.create_report(
        session,
        membership=org.membership,
        author=org.user,
        day=payload.day,
        airport=payload.airport,
    )
    await session.commit()
    return report


@router.get(
    "/org/daily-reports/{report_id}",
    response_model=OpsLogReportPublic,
    summary="Read a daily report as it was sent",
    description=(
        "The newest version, or `version`. `content` is null while the report is "
        "not sent. A part with nothing in it is `not_reported`, never empty; a part "
        "your role does not include is `hidden`."
    ),
    operation_id="opslogGetDailyReport",
    responses=READ_ERRORS,
)
async def get_daily_report(
    *,
    session: SessionDep,
    org: ReportReader,
    report_id: str,
    version: VersionQuery = None,
) -> Any:
    return await daily_report.get_report(
        session, membership=org.membership, report_id=report_id, number=version
    )


@router.get(
    "/org/daily-reports/{report_id}/draft",
    response_model=OpsLogReportDraft,
    summary="Read a daily report as it would be sent now",
    description="Gathered live from the system, with the fields written so far.",
    operation_id="opslogGetDailyReportDraft",
    responses=READ_ERRORS,
)
async def get_daily_report_draft(
    *, session: SessionDep, org: ReportWriter, report_id: str
) -> Any:
    return await daily_report.get_draft(
        session, membership=org.membership, report_id=report_id
    )


@router.patch(
    "/org/daily-reports/{report_id}",
    response_model=OpsLogReportDraft,
    summary="Write the duty manager's part of a daily report",
    description=(
        "Only the fields sent change; an empty one reads as not reported. "
        "`revision` is the one you read: 409 when someone else saved in between. "
        "A sent version stays as it is until the report is sent again."
    ),
    operation_id="opslogUpdateDailyReport",
    responses=WRITE_ERRORS,
)
async def update_daily_report(
    *,
    session: SessionDep,
    org: ReportWriter,
    report_id: str,
    payload: OpsLogReportUpdate,
) -> Any:
    report = await daily_report.update_report(
        session,
        membership=org.membership,
        report_id=report_id,
        author=org.user,
        payload=payload,
    )
    await session.commit()
    return report


@router.post(
    "/org/daily-reports/{report_id}/submit",
    response_model=OpsLogReportPublic,
    summary="Send a daily report",
    description=(
        "Keeps the report as it stands now. The first time is version 1; after that "
        "every send is a new version and needs a `reason`. No version is ever "
        "changed or removed. With `seen_key` it is 409 when the gathered parts "
        "changed since you read the draft."
    ),
    operation_id="opslogSubmitDailyReport",
    responses=WRITE_ERRORS,
)
async def submit_daily_report(
    *,
    session: SessionDep,
    org: ReportSubmitter,
    report_id: str,
    payload: OpsLogReportSubmit,
) -> Any:
    report = await daily_report.submit_report(
        session,
        membership=org.membership,
        report_id=report_id,
        author=org.user,
        revision=payload.revision,
        reason=payload.reason,
        seen_key=payload.seen_key,
    )
    await session.commit()
    return report


@router.get(
    "/org/daily-reports/{report_id}/pdf",
    summary="Download a sent daily report as PDF",
    description="The same content as the version you can read. 409 until it is sent.",
    operation_id="opslogGetDailyReportPdf",
    response_class=Response,
    responses={
        **WRITE_ERRORS,
        200: {"content": {"application/pdf": {}}, "description": "The PDF"},
    },
)
async def get_daily_report_pdf(
    *,
    session: SessionDep,
    org: ReportReader,
    report_id: str,
    version: VersionQuery = None,
) -> Any:
    report = await daily_report.get_report(
        session, membership=org.membership, report_id=report_id, number=version
    )
    if report.version is None:
        raise OpsLogConflictError("This report was not sent yet")
    organisation = org.organisation.name
    await end_transaction(session)
    content = await run_in_threadpool(
        daily_report_pdf.render_report_pdf, report, organisation
    )
    place = f"{report.airport.lower()}-" if report.airport else ""
    filename = f"daily-report-{place}{report.day:%Y-%m-%d}-v{report.version.number}.pdf"
    return pdf_response(content, filename, disposition="attachment")
