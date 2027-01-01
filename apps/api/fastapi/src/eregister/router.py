import asyncio
import logging
from contextlib import suppress
from datetime import UTC, date, datetime, timedelta
from functools import partial
from typing import Annotated, Any
from uuid import UUID, uuid4

from fastapi import APIRouter, Path, Query, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import AwareDatetime
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from src.audit import exports as audit_exports
from src.auth.browser import BrowserUser
from src.auth.policy import require_permission
from src.dependencies import SessionDep
from src.eregister.registry import StationNotFoundError
from src.exceptions import AppException
from src.models import ApiError, ValidationErrorResponse
from src.openapi_responses import AUTHENTICATED, NOT_FOUND, RateLimitedBody, ResponseMap
from src.organisations import push_agents
from src.organisations.push_agents_router import confirm_upload_device
from src.rate_limit import account_address, limiter
from src.streaming import release_before_streaming
from src.utils import export_stream
from src.utils.query_types import SqlDatetime, SqlText

from . import (
    cl1_import,
    climate_cache,
    climate_public,
    crosscheck,
    deliveries,
    derive,
    entries,
    export,
    gate,
    ingest,
    metar,
    missing_hours,
    observation_date,
    public,
    qc,
    qc_limits,
    qms,
    recover,
    registry,
    rules,
    sends,
    station_readings,
    stations,
)
from .dependencies import (
    ClimateBulletinAuthor,
    MissingHoursReader,
    MissingHoursRecoverer,
    PublicRegisterSession,
    QcLimitsReader,
    QcLimitsSetter,
    QmsReader,
    RegisterSession,
    StationDevice,
    require_register_access,
)
from .exceptions import RegisterDatabaseUnavailableError
from .gmspro_router import router as gmspro_router
from .old_hours_router import router as old_hours_router
from .schemas import (
    QC_ELEMENT_PATTERN,
    STATION_ID_PATTERN,
    AwcCrosscheckList,
    AwcCrosscheckRead,
    AwcFailureRead,
    BufrOverrideRequest,
    ClimateIndicesResponse,
    ClimateSeasonSummary,
    EregisterValidationError,
    MissingHour,
    MissingHours,
    MissingHoursCounts,
    ObservationSend,
    ObservationSendList,
    PublicCurrentConditions,
    PublicMonthSummaryResponse,
    QcDecisionBody,
    QcDecisionRequest,
    QcFlaggedList,
    QcLimitsList,
    QcLimitsRead,
    QcLimitsUpdate,
    QmsMetrics,
    RecoverHourRequest,
    RecoverHourResult,
    RegisterObservationCorrection,
    RegisterObservationCreate,
    RegisterObservationList,
    RegisterObservationRead,
    ReviewDayRequest,
    ReviewDayResult,
    ReviewRequest,
    SendObservationBody,
    StationCreate,
    StationReadingReceipt,
    StationRecord,
    StationRecordList,
    StationSendingUpdate,
    StationSettings,
    StationSettingsUpdate,
    StationUpdate,
    SynopValidationRequest,
    SynopValidationResponse,
    WmoDeliveries,
    WmoDeliveryDay,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/eregister", tags=["eregister"])
router.include_router(gmspro_router)
router.include_router(old_hours_router)

# Far inside PostgreSQL's int64 OFFSET range; larger values reached the database and 500ed.
MAX_OFFSET = 10_000_000

REGISTER_RESPONSES = {
    **AUTHENTICATED,
    403: {
        "model": ApiError,
        "description": "Missing `eregister.observe`, `eregister.qc` or `eregister.send`",
    },
}


#: A SYNOP that fails validation answers ``{"detail": {"message", "issues"}}``
#: (EregisterValidationError); a malformed request answers the app's request
#: validation 422. Documented as the union so neither shape is claimed away.
SynopRefusedBody = EregisterValidationError | ValidationErrorResponse
#: A missing reason or note, or a send of an invalid observation, answers
#: ``{"detail": "<string>"}`` (ApiError), beside the request validation 422.
DecisionRefusedBody = ApiError | ValidationErrorResponse

SYNOP_REFUSED: ResponseMap = {
    422: {
        "model": SynopRefusedBody,
        "description": "The SYNOP workbook has errors (see `detail.issues`), "
        "or the request is malformed",
    },
}


def _read(row: dict[str, Any]) -> RegisterObservationRead:
    return RegisterObservationRead.model_validate(row)


STATE_PATTERN = (
    "^(draft|qc_pending|accepted|rejected|superseded|historical)"
    "(,(draft|qc_pending|accepted|rejected|superseded|historical))*$"
)


@router.get(
    "/observations",
    response_model=RegisterObservationList,
    summary="List register observations",
    description="Returns SYNOP, METAR, and SPECI observations, newest first, optionally filtered by station, kind, QC state (comma separated, for example `draft,qc_pending`; `historical` is an imported archive record) and an observation time range (`observed_from` inclusive, `observed_to` exclusive, UTC), with `limit`/`offset` paging and the matching `total`. SYNOP rows carry the coded row, validation findings (each stored row is checked as saved, without the station's current pressure amounts) and who recorded them. Requires `eregister.observe`, `eregister.qc` or `eregister.send`.",
    responses=REGISTER_RESPONSES,
)
async def list_register_observations(
    user: BrowserUser,
    session: RegisterSession,
    app_session: SessionDep,
    response: Response,
    station_id: Annotated[SqlText | None, Query(max_length=64)] = None,
    kind: Annotated[str | None, Query(pattern="^(SYNOP|METAR|SPECI)$")] = None,
    state: Annotated[
        str | None,
        Query(
            pattern=STATE_PATTERN,
            description="Only observations in these QC states, comma separated. Awaiting acceptance: draft,qc_pending.",
        ),
    ] = None,
    reviewed: Annotated[
        bool | None,
        Query(
            description="true: only reviewed observations; false: only unreviewed (the review queue is state=accepted, reviewed=false)."
        ),
    ] = None,
    observed_at: Annotated[
        SqlDatetime | None,
        Query(
            description="Only observations for exactly this UTC time (to find the record occupying an hour)."
        ),
    ] = None,
    observed_from: Annotated[
        SqlDatetime | None,
        Query(
            description="Only observations at or after this UTC time (inclusive start of a range)."
        ),
    ] = None,
    observed_to: Annotated[
        SqlDatetime | None,
        Query(
            description="Only observations before this UTC time (exclusive end of a range)."
        ),
    ] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    offset: Annotated[int, Query(ge=0, le=MAX_OFFSET)] = 0,
) -> RegisterObservationList:
    require_register_access(user)
    response.headers["Cache-Control"] = "private, no-store"
    states = state.split(",") if state else None
    params = {
        "station_id": station_id,
        "kind": kind,
        "states": states,
        "reviewed": reviewed,
        "observed_at": observed_at,
        "observed_from": observed_from,
        "observed_to": observed_to,
    }
    result = await session.execute(
        text(
            """
            SELECT * FROM register_observations
            WHERE (CAST(:station_id AS text) IS NULL OR station_id = :station_id)
              AND (CAST(:kind AS text) IS NULL OR kind = CAST(:kind AS observation_kind))
              AND (CAST(:states AS text[]) IS NULL OR state::text = ANY(CAST(:states AS text[])))
              AND (CAST(:reviewed AS boolean) IS NULL
                   OR (reviewed_at IS NOT NULL) = CAST(:reviewed AS boolean))
              AND (CAST(:observed_at AS timestamptz) IS NULL OR observed_at = :observed_at)
              AND (CAST(:observed_from AS timestamptz) IS NULL OR observed_at >= :observed_from)
              AND (CAST(:observed_to AS timestamptz) IS NULL OR observed_at < :observed_to)
            ORDER BY observed_at DESC, created_at DESC
            LIMIT :limit OFFSET :offset
            """
        ),
        {**params, "limit": limit, "offset": offset},
    )
    rows = [dict(row) for row in result.mappings()]
    total = await session.scalar(
        text(
            """
            SELECT count(*) FROM register_observations
            WHERE (CAST(:station_id AS text) IS NULL OR station_id = :station_id)
              AND (CAST(:kind AS text) IS NULL OR kind = CAST(:kind AS observation_kind))
              AND (CAST(:states AS text[]) IS NULL OR state::text = ANY(CAST(:states AS text[])))
              AND (CAST(:reviewed AS boolean) IS NULL
                   OR (reviewed_at IS NOT NULL) = CAST(:reviewed AS boolean))
              AND (CAST(:observed_at AS timestamptz) IS NULL OR observed_at = :observed_at)
              AND (CAST(:observed_from AS timestamptz) IS NULL OR observed_at >= :observed_from)
              AND (CAST(:observed_to AS timestamptz) IS NULL OR observed_at < :observed_to)
            """
        ),
        params,
    )
    names = await entries.actor_names(app_session, {str(r["actor_id"]) for r in rows})
    return RegisterObservationList(
        observations=[entries.listing_row(row, names) for row in rows],
        total=int(total or 0),
    )


@router.post(
    "/observations/validate-synop",
    response_model=SynopValidationResponse,
    summary="Validate a SYNOP observation",
    description="Validates the coded SYNOP workbook against the FM-12 code tables and WMO B/C1 regulations, returning field-level errors and warnings, the normalized workbook and the SI-decoded values. Warnings advise; only errors make the workbook invalid. With the station's pressure amounts (`/stations/{station_id}/settings`), blank groups 3 and 4 are worked out from `barometer_reading` and returned in `normalized`, `decoded` carries `qfe_pa` and `qnh_pa`, and a keyed group 3 or 4 that differs from the rule warns. With `observed_at`, the station's saved SYNOP of the previous hour and of 3 hours earlier are compared (hour-to-hour warnings), and an hour of about a day ago or more gets a note, except for a correction. Requires `eregister.observe`, `eregister.qc` or `eregister.send`. `expected_metar` is the METAR the observation implies (with the `COR` modifier when `is_correction` is true); a METAR typed in `metar_text` is compared with it (warnings on that field). A typed wind or temperature that is not possible, or a group before any trend or remark that no report can have, is an error on that field.",
    responses={**REGISTER_RESPONSES},
)
async def validate_synop_observation(
    body: SynopValidationRequest,
    user: BrowserUser,
    register: PublicRegisterSession,
) -> SynopValidationResponse:
    require_register_access(user)
    # The station's pressure amounts (78958: owner confirmed); none if unknown.
    station = await stations.pressure_for(register, body.workbook.station_id)
    workbook = derive.apply_to_workbook(body.workbook, station)
    impossible = (
        []
        if body.observed_at is None
        # A correction keeps its date, which may be an archive one (``entries.correct``).
        else observation_date.check(
            body.observed_at, now=datetime.now(UTC), archive=body.is_correction
        )
    )
    # The saved observations of the previous hours, for the hour-to-hour warnings.
    history = (
        {}
        if body.observed_at is None or impossible
        else await entries.history_for(
            register, body.workbook.station_id, body.observed_at
        )
    )
    issues, decoded, want = rules.validate_synop_expected(workbook, station, history)
    if body.observed_at is not None:
        issues = [
            *issues,
            *(impossible or rules.check_observation_time(workbook, body.observed_at)),
        ]
        if not (impossible or body.is_correction):
            issues += observation_date.long_past(
                body.observed_at, now=datetime.now(UTC)
            )
    valid = all(issue.severity != "error" for issue in issues)
    return SynopValidationResponse(
        valid=valid,
        issues=issues,
        normalized=workbook,
        decoded=decoded,
        expected_metar=(
            None
            if want is None
            else metar.text(
                workbook,
                decoded,
                aerodrome=await registry.aerodrome_for(
                    register, body.workbook.station_id
                ),
                want=want,
                correction=body.is_correction,
            )
        ),
    )


@router.post(
    "/observations",
    response_model=RegisterObservationRead,
    status_code=201,
    summary="Create a register observation",
    description=(
        "Stores a structured SYNOP, METAR, or SPECI observation and returns the "
        "canonical saved record. A SYNOP is validated first: errors (including a "
        "keyed day or hour that does not match `observed_at`) are `422` with the "
        "issues in `detail.issues`; warnings are allowed. One live observation "
        "exists per station, time and kind: saving again as the observer of an "
        "unsent draft updates it in place (`200`); any other existing live "
        "observation is `409` (use the correct endpoint), and so is one that is "
        "not what `expect_empty` or `updated_at` says you saw, or that was "
        "rejected since. Requires "
        "`eregister.observe`, `eregister.qc` or `eregister.send`; a saved SYNOP "
        "shows on the public weather site only once it is accepted. A new SYNOP of "
        "before 2027 that is more than 7 days old is `422`: see `/org/old-hours`."
    ),
    responses={
        **REGISTER_RESPONSES,
        200: {
            "model": RegisterObservationRead,
            "description": "The observer's own unsent draft was updated",
        },
        409: {
            "model": ApiError,
            "description": "A live observation for this station and time exists, or the one you saw no longer stands",
        },
        **SYNOP_REFUSED,
    },
)
async def create_register_observation(
    body: RegisterObservationCreate,
    user: BrowserUser,
    session: RegisterSession,
    app_session: SessionDep,
    response: Response,
    expect_empty: Annotated[
        bool,
        Query(
            description="Save only when nothing holds the hour yet: any live observation is refused with 409, also your own draft."
        ),
    ] = False,
    updated_at: Annotated[
        AwareDatetime | None,
        Query(
            description="`updated_at` of your own draft, exactly as you received it. When it changed or was rejected since, the save is refused with 409."
        ),
    ] = None,
) -> RegisterObservationRead:
    require_register_access(user)
    response.headers["Cache-Control"] = "no-store"
    # The import mark is the importer's: a person's save is never taken for its row.
    body.body = cl1_import.without_import_mark(body.body)
    row, created = await entries.create(
        register=session,
        app_session=app_session,
        data=body,
        user=user,
        expect_empty=expect_empty,
        seen_updated_at=updated_at,
        daily=True,
    )
    if not created:
        response.status_code = 200
    return _read(row)


@router.post(
    "/observations/{observation_id}/correct",
    response_model=RegisterObservationRead,
    status_code=201,
    summary="Correct a register observation",
    description=(
        "Saves a replacement that supersedes the observation (`supersedes_id`); "
        "the old one becomes `superseded` and stays listed. Station, kind and "
        "time are kept. `409` when the observation is an archive record "
        "(`historical`, see `/org/old-hours/corrections`), rejected or already "
        "superseded, or changed since the `updated_at` you send; `422` when the "
        "replacement SYNOP has errors. The "
        "replacement starts as a draft; saving it holds any queued WIS2 file of the "
        "replaced observation until the correction is accepted (the old file is "
        "dropped) or rejected (the old file is released and the old observation "
        "returns to the state it had before). When its observer accepts it, a "
        "station-hour already sent to WIS2 is sent again marked as a correction. "
        "Requires `eregister.observations.correct`."
    ),
    responses={
        **AUTHENTICATED,
        403: {
            "model": ApiError,
            "description": "Missing `eregister.observations.correct`",
        },
        404: {"model": ApiError, "description": "Observation not found"},
        409: {
            "model": ApiError,
            "description": "The observation is an archive record, rejected, already superseded or changed since it was opened",
        },
        **SYNOP_REFUSED,
    },
)
async def correct_register_observation(
    observation_id: UUID,
    body: RegisterObservationCorrection,
    user: BrowserUser,
    session: RegisterSession,
    app_session: SessionDep,
    response: Response,
    updated_at: Annotated[
        AwareDatetime | None,
        Query(
            description="`updated_at` of the observation you chose to replace, exactly as you received it. When it changed since, the correction is refused with 409."
        ),
    ] = None,
) -> RegisterObservationRead:
    require_permission(
        current_user=user, permission_key="eregister.observations.correct"
    )
    response.headers["Cache-Control"] = "no-store"
    body.body = cl1_import.without_import_mark(body.body)
    # Before the register changes: a file already on its way to WIS2 finishes first,
    # and the publisher leaves the hour alone until the replaced file is held (#2597).
    await sends.lock_hour_of(app_session, session, observation_id)
    saved = await entries.correct(
        register=session,
        observation_id=observation_id,
        data=body,
        user=user,
        seen_updated_at=updated_at,
    )
    # The replaced reading must not be retried to WIS2 while the correction is pending.
    await sends.hold_after_correction(
        app_session,
        station_id=str(saved["station_id"]),
        observed_at=saved["observed_at"],
        superseded_id=observation_id,
    )
    await qc.audit_correction(
        app_session,
        user=user,
        original_id=observation_id,
        correction=saved,
        reason=body.reason,
        sequence=len(await gate.ancestors(session, UUID(str(saved["id"])))),
    )
    return _read(saved)


SEND_RESPONSES = {
    **AUTHENTICATED,
    404: {"model": ApiError, "description": "Observation not found"},
    409: {
        "model": ApiError,
        "description": "Not configured, not sendable, or already sent (use resend)",
    },
    422: {
        "model": DecisionRefusedBody,
        "description": "Observation does not pass validation, or the request is malformed",
    },
}


@router.post(
    "/observations/{observation_id}/email",
    response_model=ObservationSend,
    status_code=202,
    summary="Email a register observation",
    description=(
        "Queues the SYNOP text and a decoded summary for every address in "
        "EREGISTER_OBS_RECIPIENTS through the email outbox. Requires "
        "`eregister.observations.email`. 409 when no recipients are configured or the "
        "observation was already emailed (send `resend: true` to repeat)."
    ),
    responses=SEND_RESPONSES,
)
async def email_register_observation(
    observation_id: UUID,
    user: BrowserUser,
    register: RegisterSession,
    session: SessionDep,
    body: SendObservationBody = SendObservationBody(None),
) -> ObservationSend:
    require_permission(current_user=user, permission_key="eregister.observations.email")
    item = await sends.load_sendable(register, observation_id)
    return await sends.queue_email(
        session=session,
        register=register,
        item=item,
        observation_id=observation_id,
        user=user,
        resend=bool(body.root and body.root.resend),
    )


@router.post(
    "/observations/{observation_id}/publish",
    response_model=ObservationSend,
    status_code=202,
    summary="Queue a register observation for WIS2",
    description=(
        "Writes the observation as a csv2bufr (Surface-RA-IV-100) CSV into the "
        "wis2box incoming drop through an ARQ job with retries. Requires "
        "`eregister.observations.publish`. Only observations accepted by their observer are published: 409 "
        "otherwise, unless WIS2BOX_* is configured. The station-hour publish gate "
        "(ADR-0032) must give the hour to the manual source: 409 when the "
        "schedule gives it to the automatic source, when another observation "
        "holds the hour, or when this one is already queued (WIS2 is never "
        "repeated; `resend` is ignored). An observation older than 31 days is refused "
        "with 422."
    ),
    responses=SEND_RESPONSES,
)
async def publish_register_observation(
    observation_id: UUID,
    user: BrowserUser,
    register: RegisterSession,
    session: SessionDep,
    body: SendObservationBody = SendObservationBody(None),
) -> ObservationSend:
    require_permission(
        current_user=user, permission_key="eregister.observations.publish"
    )
    item = await sends.load_sendable(register, observation_id, require_accepted=True)
    missing_hours.require_within_window(item.observed_at)
    return await sends.queue_wis2(
        session=session,
        register=register,
        item=item,
        observation_id=observation_id,
        user=user,
        resend=bool(body.root and body.root.resend),
    )


#: Each decision has its own key (#3424); any register key admitted all of them before.
DECISION_KEYS: dict[qc.QcAction, str] = {
    "accept": "eregister.observations.accept",
    "reject": "eregister.observations.reject",
    "reopen": "eregister.observations.reopen",
}

QC_RESPONSES = {
    **AUTHENTICATED,
    403: {
        "model": ApiError,
        "description": "Missing the action's key (`eregister.observations.accept`, "
        "`.reject`, `.reopen` or `.review`)",
    },
    404: {"model": ApiError, "description": "Observation not found"},
    409: {
        "model": ApiError,
        "description": "The observation has changed or its state prevents this action",
    },
    422: {
        "model": DecisionRefusedBody,
        "description": "Missing reason or note, or the request is malformed",
    },
}


async def _decide(
    action: qc.QcAction,
    observation_id: UUID,
    user: BrowserUser,
    register: RegisterSession,
    session: SessionDep,
    body: QcDecisionRequest | None,
) -> RegisterObservationRead:
    require_permission(current_user=user, permission_key=DECISION_KEYS[action])
    saved = await qc.transition(
        register=register,
        app_session=session,
        observation_id=observation_id,
        user=user,
        action=action,
        reason=body.reason if body else None,
        seen_updated_at=body.updated_at if body else None,
    )
    if action == "accept":
        await ingest.record_accepted(register, observation_id)
    if action == "accept" and not await stations.record_only(
        register, saved.station_id, saved.observed_at
    ):
        await sends.dispatch_after_acceptance(
            session=session,
            register=register,
            observation_id=observation_id,
            user=user,
        )
    return saved


@router.post(
    "/observations/{observation_id}/accept",
    response_model=RegisterObservationRead,
    summary="Accept a register observation",
    description=(
        "Moves a draft or qc_pending SYNOP to accepted after validation. The "
        "observer who keyed it may accept it alone; other register staff may "
        "too. Acceptance queues the WIS2 file and the email at once unless the "
        "station's sending switch is off (`PUT /stations/{id}/sending`; a refused "
        "hand-off never undoes the acceptance; see the send history). Requires "
        "`eregister.observations.accept`. Audited."
    ),
    responses={**QC_RESPONSES, **SYNOP_REFUSED},
)
async def accept_register_observation(
    observation_id: UUID,
    user: BrowserUser,
    register: RegisterSession,
    session: SessionDep,
    body: QcDecisionBody = QcDecisionBody(None),
) -> RegisterObservationRead:
    return await _decide("accept", observation_id, user, register, session, body.root)


@router.post(
    "/observations/review-day",
    response_model=ReviewDayResult,
    summary="Record a review of every reviewable SYNOP of one day",
    description=(
        "Marks every reviewable SYNOP of the station on one Grenada local day "
        "(UTC-4) that is not yet reviewed, as `reviewed` or `query` (a note is "
        "required for a query). Historical and accepted records are included; "
        "records you recorded yourself and records already reviewed are skipped "
        "and counted. When `seen` (id and `updated_at` as loaded) is sent, a record "
        "saved or added since is skipped and counted as `skipped_changed`, not marked. Problems in a record do not exclude it. It changes no state "
        "and never holds back sending; each mark is audited. "
        "Requires `eregister.days.review` (held by `eregister.qc` holders; the per-record "
        "review key does not allow it)."
    ),
    responses={
        **AUTHENTICATED,
        403: {
            "model": ApiError,
            "description": "Missing `eregister.days.review`",
        },
        422: {
            "model": DecisionRefusedBody,
            "description": "A note is required for a query, or the request is malformed",
        },
    },
)
async def review_register_day(
    body: ReviewDayRequest,
    user: BrowserUser,
    register: RegisterSession,
    session: SessionDep,
) -> ReviewDayResult:
    require_permission(current_user=user, permission_key="eregister.days.review")
    result = await qc.review_day(
        register=register,
        app_session=session,
        user=user,
        station_id=body.station_id,
        day=body.date,
        outcome=body.outcome,
        note=body.note,
        seen=(
            None
            if body.seen is None
            else {str(item.id): item.updated_at for item in body.seen}
        ),
    )
    return ReviewDayResult(**result._asdict())


@router.post(
    "/observations/{observation_id}/review",
    response_model=RegisterObservationRead,
    summary="Record a review of a register observation",
    description=(
        "Optional second look by register staff other than the observer: "
        "`reviewed` or `query` with a note (required for a query). Shown on the "
        "record and audited; it changes no state and never holds back WIS2 or "
        "email. Send the `updated_at` of the record you opened: if it was saved or "
        "decided since, the review is refused with 409 (a time in whole seconds, as "
        "an older page sends it, is compared to the second). Allowed on draft, "
        "qc_pending and accepted "
        "observations; a new review replaces the previous one on the record (every "
        "one is audited). "
        "Requires `eregister.observations.review`."
    ),
    responses={
        **QC_RESPONSES,
        403: {
            "model": ApiError,
            "description": "Missing `eregister.observations.review`, or the "
            "observer reviewing their own",
        },
    },
)
async def review_register_observation(
    observation_id: UUID,
    body: ReviewRequest,
    user: BrowserUser,
    register: RegisterSession,
    session: SessionDep,
) -> RegisterObservationRead:
    require_permission(
        current_user=user, permission_key="eregister.observations.review"
    )
    return await qc.review(
        register=register,
        app_session=session,
        observation_id=observation_id,
        user=user,
        outcome=body.outcome,
        note=body.note,
        seen_updated_at=body.updated_at,
    )


@router.post(
    "/observations/{observation_id}/reject",
    response_model=RegisterObservationRead,
    summary="Reject a register observation (QC)",
    description=(
        "Moves a draft or qc_pending observation to rejected; a reason is "
        "required. Rejected observations are never sent or shown publicly. "
        "Rejecting a correction releases the held WIS2 file of the observation it "
        "replaced and puts that observation back to the state it had before the "
        "correction (for example `accepted`), live and correctable again. Requires "
        "`eregister.observations.reject`. Audited."
    ),
    responses=QC_RESPONSES,
)
async def reject_register_observation(
    observation_id: UUID,
    user: BrowserUser,
    register: RegisterSession,
    session: SessionDep,
    body: QcDecisionBody = QcDecisionBody(None),
) -> RegisterObservationRead:
    return await _decide("reject", observation_id, user, register, session, body.root)


@router.post(
    "/observations/{observation_id}/bufr-override",
    response_model=RegisterObservationRead,
    summary="Let a failed BUFR check be sent anyway (reviewer override)",
    description=(
        "Records a reviewer override of a failed or mismatched BUFR check on the "
        "observation's current BUFR record: who, when and a required reason (10 to "
        "500 characters after cleaning). With the override, WIS2 and email may send "
        "that record. It never changes the BUFR message or its validity, and a "
        "correction or a re-encoding of the record ends it. Requires "
        "`eregister.bufr.override`; "
        "the observer who recorded the observation, or any observation it "
        "corrects, is refused. 409 when the BUFR "
        "check passed, the observation is rejected or superseded, or it is not a "
        "SYNOP. Audited."
    ),
    responses={
        **QC_RESPONSES,
        403: {
            "model": ApiError,
            "description": (
                "Missing `eregister.bufr.override`, or the observer of this observation "
                "or of an observation it corrects"
            ),
        },
    },
)
async def override_register_observation_bufr(
    observation_id: UUID,
    body: BufrOverrideRequest,
    user: BrowserUser,
    register: RegisterSession,
    session: SessionDep,
) -> RegisterObservationRead:
    require_permission(current_user=user, permission_key="eregister.bufr.override")
    return await qc.override_bufr(
        register=register,
        app_session=session,
        observation_id=observation_id,
        user=user,
        reason=body.reason,
    )


@router.post(
    "/observations/{observation_id}/reopen",
    response_model=RegisterObservationRead,
    summary="Reopen an accepted or rejected observation",
    description=(
        "Moves an accepted or rejected observation back to qc_pending (any "
        "review is cleared); a reason is required. 409 once the observation was "
        "queued or sent to WIS2. Requires `eregister.observations.reopen`. Audited."
    ),
    responses=QC_RESPONSES,
)
async def reopen_register_observation(
    observation_id: UUID,
    user: BrowserUser,
    register: RegisterSession,
    session: SessionDep,
    body: QcDecisionBody = QcDecisionBody(None),
) -> RegisterObservationRead:
    return await _decide("reopen", observation_id, user, register, session, body.root)


@router.get(
    "/observations/{observation_id}/sends",
    response_model=ObservationSendList,
    summary="Send history of a register observation",
    description="Newest first: each email and WIS2 hand-off with its status. Requires `eregister.observe`, `eregister.qc` or `eregister.send`.",
    responses=REGISTER_RESPONSES,
)
async def list_observation_sends(
    observation_id: UUID,
    user: BrowserUser,
    session: SessionDep,
    response: Response,
) -> ObservationSendList:
    require_register_access(user)
    response.headers["Cache-Control"] = "private, no-store"
    return ObservationSendList(sends=await sends.list_sends(session, observation_id))


SOURCE_NOTE = (
    "Counts what eRegister recorded as sent to WIS2 (the eRegister send log). "
    "eRegister is the only publisher of station 78958; a record here is not proof "
    "that the WMO global system received the report."
)


@router.get(
    "/wmo-deliveries",
    response_model=WmoDeliveries,
    summary="Daily WMO delivery figures for a station",
    description=(
        "Per UTC day, how many of the expected hourly SYNOP reports "
        "(00 to 23 UTC) eRegister recorded as sent to WIS2, on time, late "
        "or missing, newest day last. Read from the eRegister send log; it does not "
        "prove the WMO global system received them. Requires `eregister.observe`, "
        "`eregister.qc` or `eregister.send`."
    ),
    responses=REGISTER_RESPONSES,
)
async def get_wmo_deliveries(
    user: BrowserUser,
    session: SessionDep,
    response: Response,
    station_id: Annotated[SqlText, Query(min_length=1, max_length=64)] = "78958",
    days: Annotated[int, Query(ge=1, le=deliveries.MAX_DAYS)] = deliveries.DEFAULT_DAYS,
) -> WmoDeliveries:
    require_register_access(user)
    response.headers["Cache-Control"] = "private, no-store"
    figures = await deliveries.daily_figures(
        session,
        station_id=station_id.strip(),
        now=datetime.now(UTC),
        days=days,
        send_from=await stations.send_from_if_readable(station_id.strip()),
    )
    return WmoDeliveries(
        station_id=station_id.strip(),
        on_time_minutes=deliveries.ON_TIME_MINUTES,
        days=[
            WmoDeliveryDay(
                day=item.day,
                expected=item.expected,
                on_time=item.on_time,
                late=item.late,
                missing=item.missing,
                sending_off=item.sending_off,
            )
            for item in figures
        ],
        source_note=SOURCE_NOTE,
    )


@router.get(
    "/org/qms-metrics",
    response_model=QmsMetrics,
    summary="GMS quality targets measured from the register",
    description=(
        "For a range of UTC days (`start` to `end`, inclusive, at most 366, default "
        "the last 30), the GMS quality targets with their value: SYNOP of station "
        "78958 sent on time, and archive completeness of its hourly SYNOP, and website and CAP feed "
        "availability as the share of passing uptime probes. A target with no record "
        "or no probe in the range has a null value and its reason, never 100%. Read-only; "
        "needs `eregister.qms.read`."
    ),
    responses={
        **AUTHENTICATED,
        403: {"model": ApiError, "description": "Missing `eregister.qms.read`"},
        422: {"model": ApiError, "description": "Invalid range"},
    },
)
async def get_qms_metrics(
    _user: QmsReader,
    session: SessionDep,
    register: RegisterSession,
    response: Response,
    start: Annotated[
        date | None, Query(ge=qms.EARLIEST_DAY, description="First UTC day")
    ] = None,
    end: Annotated[
        date | None,
        Query(ge=qms.EARLIEST_DAY, description="Last UTC day, inclusive"),
    ] = None,
) -> QmsMetrics:
    """GMS quality targets for a UTC day range.

    Under ``/org`` for the audience (ADR-0025) but not organisation-scoped: the key
    is global and there is one GMS register, so there is no ``OrgContext``, like
    every other eRegister route.
    """
    response.headers["Cache-Control"] = "private, no-store"
    now = datetime.now(UTC)
    last = end or now.date()
    first = start or last - timedelta(days=deliveries.DEFAULT_DAYS - 1)
    if first > last or (last - first).days + 1 > qms.MAX_DAYS:
        raise AppException(
            f"Choose a range of 1 to {qms.MAX_DAYS} days, start before end", 422
        )
    if first > now.date():
        raise AppException("The range starts in the future", 422)
    last = min(last, now.date())
    rows = await deliveries.sent_rows(
        session, station_id=qms.STATION_ID, first=first, last=last
    )
    archived = await qms.archived_hours(
        register, station_id=qms.STATION_ID, first=first, last=last
    )
    uptime_figures = await qms.uptime_figures(session, first=first, last=last)
    return QmsMetrics(
        station_id=qms.STATION_ID,
        start=first,
        end=last,
        generated_at=now,
        metrics=[
            qms.products_on_time(rows, now=now, first=first, last=last),
            qms.archive_completeness(archived, now=now, first=first, last=last),
            *qms.uptime_metrics(uptime_figures),
            *qms.unmeasured_targets(),
        ],
    )


@router.get(
    "/org/missing-hours",
    response_model=MissingHours,
    summary="Missing hours of a station",
    description=(
        "For a station and a range of UTC days (`start` to `end`, inclusive, at most "
        "31), each hour the station is expected to report with one status: `sent` to "
        "WIS2 on time, `late`, `recorded` in the register but not sent, `missing` or "
        "`pending`. From the register and the WIS2 send log only; read-only (re-sending "
        "is not part of this view). Needs `eregister.missing_hours.read`."
    ),
    responses={
        **AUTHENTICATED,
        403: {
            "model": ApiError,
            "description": "Missing `eregister.missing_hours.read`",
        },
        404: {"model": ApiError, "description": "Unknown station"},
        422: {"model": ApiError, "description": "Invalid range or no observer hours"},
    },
)
async def get_missing_hours(
    _user: MissingHoursReader,
    session: SessionDep,
    register: RegisterSession,
    response: Response,
    station_id: Annotated[str, Query(pattern=STATION_ID_PATTERN)],
    start: Annotated[
        date, Query(ge=missing_hours.EARLIEST_DAY, description="First UTC day")
    ],
    end: Annotated[
        date,
        Query(ge=missing_hours.EARLIEST_DAY, description="Last UTC day, inclusive"),
    ],
) -> MissingHours:
    """Per-hour recorded, sent, late or missing view of one station.

    Under ``/org`` for the audience (ADR-0025) but not organisation-scoped: the key
    is global and there is one GMS register, like every other eRegister route.
    """
    response.headers["Cache-Control"] = "private, no-store"
    if start > end or (end - start).days + 1 > missing_hours.MAX_DAYS:
        raise AppException(
            f"Choose a range of 1 to {missing_hours.MAX_DAYS} days, start before end",
            422,
        )
    station = await registry.get(register, station_id)
    if station is None:
        raise StationNotFoundError
    if not station.manual_hours_utc:
        raise AppException("This station has no observer hours to check", 422)
    now = datetime.now(UTC)
    sent = await deliveries.sent_rows(
        session, station_id=station_id, first=start, last=end
    )
    recorded = await missing_hours.recorded_rows(
        register, station_id=station_id, first=start, last=end
    )
    figures = missing_hours.hour_figures(
        expected_hours=station.manual_hours_utc,
        sent=sent,
        recorded=recorded,
        now=now,
        first=start,
        last=end,
    )
    counts = {
        key: sum(1 for figure in figures if figure.status == key)
        for key in ("sent", "late", "recorded", "missing", "pending")
    }
    return MissingHours(
        station_id=station_id,
        start=start,
        end=end,
        generated_at=now,
        expected_hours_utc=sorted(set(station.manual_hours_utc)),
        counts=MissingHoursCounts(**counts),
        hours=[
            MissingHour(
                hour=figure.hour,
                status=figure.status,
                sent_at=figure.sent_at,
                observation_state=figure.observation_state,
            )
            for figure in figures
        ],
    )


@router.post(
    "/org/missing-hours/recover",
    response_model=RecoverHourResult,
    summary="Check and recover one missing hour",
    description=(
        "Looks in the register for a SYNOP of one station-hour and, when an accepted "
        "one exists and no WIS2 file of the hour is queued or sent, queues it for WIS2 "
        "through the normal publish path. `outcome` is `queued`, `already_sent` (nothing "
        "repeated), `not_accepted`, `nothing_found` or `too_old` (over 7 days back). One check per station at a time: "
        "409 while another is running. Every attempt is audited, refused and busy ones too (entity "
        "`eregister_missing_hour`). An hour too old answers 200 `too_old`, never 422 "
        "(only publish refuses by age). Needs `eregister.missing_hours.recover`."
    ),
    responses={
        **AUTHENTICATED,
        403: {
            "model": ApiError,
            "description": "Missing `eregister.missing_hours.recover`",
        },
        404: {"model": ApiError, "description": "Unknown station"},
        409: {
            "model": ApiError,
            "description": "A check for this station is running, or WIS2 refused it",
        },
        422: {
            "model": ApiError,
            "description": "Hour not a valid observer hour",
        },
    },
)
async def recover_missing_hour(
    body: RecoverHourRequest,
    user: MissingHoursRecoverer,
    session: SessionDep,
    register: RegisterSession,
    response: Response,
) -> RecoverHourResult:
    response.headers["Cache-Control"] = "private, no-store"
    station = await registry.get(register, body.station_id)
    if station is None:
        raise StationNotFoundError
    hour = body.hour
    if (hour.minute, hour.second, hour.microsecond) != (0, 0, 0):
        raise AppException("The hour must start on the hour", 422)
    if hour.hour not in station.manual_hours_utc:
        raise AppException("This is not an observer hour of the station", 422)
    if hour > datetime.now(UTC):
        raise AppException("This hour has not started yet", 422)
    result = await recover.check_and_recover(
        session=session,
        register=register,
        user=user,
        station_id=body.station_id,
        hour=hour,
    )
    return RecoverHourResult(
        station_id=body.station_id,
        hour=hour,
        outcome=result.outcome,
        message=result.message,
        observation_id=result.observation_id,
        observation_state=result.observation_state,
        send_id=result.send_id,
    )


@router.get(
    "/org/qc-limits",
    response_model=QcLimitsList,
    summary="Automatic value-check limits",
    description=(
        "The thresholds the range, step, stuck and spike checks use, one row per "
        "element and station (`station_id` null is the default for every station; a "
        "station row overrides it). With `station_id`, only the defaults and that "
        "station's rows. A null threshold means that check is off; no row means no "
        "check. Needs `eregister.qc_limits.read`."
    ),
    responses={
        **AUTHENTICATED,
        403: {"model": ApiError, "description": "Missing `eregister.qc_limits.read`"},
    },
)
async def list_qc_limits(
    _user: QcLimitsReader,
    register: RegisterSession,
    response: Response,
    station_id: Annotated[
        str | None, Query(pattern=STATION_ID_PATTERN, description="Only this station")
    ] = None,
) -> QcLimitsList:
    response.headers["Cache-Control"] = "private, no-store"
    return QcLimitsList(
        limits=await qc_limits.list_limits(register, station_id=station_id)
    )


@router.put(
    "/org/qc-limits/{element}",
    response_model=QcLimitsRead,
    summary="Set the value-check limits of an element",
    description=(
        "Replaces all seven thresholds of one element, for one station (`station_id`) "
        "or, when null, as the default for every station; each key is required and an "
        "explicit null switches a check off. Refused with 422 when `range_min` is "
        "above `range_max`, a step or window is not positive or out of bounds, or "
        "`max_step`/`step_window_minutes` or `spike_window`/`spike_sigma` are not set "
        "together, or a limit is given for a check that does not suit the element: "
        "stuck and spike are for temperatures (not the maximum or minimum) and "
        "pressures, step for those and "
        "`wind_direction` (measured round the circle), range for every element. "
        "Checks only warn: they never block saving or sending. Recorded in "
        "the change history (entity `eregister_qc_limits`) with the values before and "
        "after. Needs `eregister.qc_limits.set`."
    ),
    responses={
        **AUTHENTICATED,
        403: {"model": ApiError, "description": "Missing `eregister.qc_limits.set`"},
        404: {"model": ApiError, "description": "Unknown station"},
    },
)
async def put_qc_limits(
    element: Annotated[str, Path(pattern=QC_ELEMENT_PATTERN, max_length=64)],
    body: QcLimitsUpdate,
    user: QcLimitsSetter,
    register: RegisterSession,
    app_session: SessionDep,
    response: Response,
) -> QcLimitsRead:
    response.headers["Cache-Control"] = "no-store"
    if body.station_id is not None and not await qc_limits.station_exists(
        register, body.station_id
    ):
        raise StationNotFoundError()
    qc_limits.refuse_unsuited(element, body)
    before, after = await qc_limits.set_limits(register, element, body)
    await qc_limits.record_change(app_session, user=user, before=before, after=after)
    return after


@router.get(
    "/org/qc-flags",
    response_model=QcFlaggedList,
    summary="Station values flagged by the automatic checks",
    description=(
        "The newest stored station values (`observations.observations`) that carry "
        "`qc_flags` (`out_of_range`, `step`, `stuck`, `spike`), newest first, "
        "optionally for one `station_id` or `element`. Flags only warn. Needs "
        "`eregister.qc_limits.read`."
    ),
    responses={
        **AUTHENTICATED,
        403: {"model": ApiError, "description": "Missing `eregister.qc_limits.read`"},
    },
)
async def list_qc_flags(
    _user: QcLimitsReader,
    register: RegisterSession,
    response: Response,
    station_id: Annotated[
        str | None, Query(pattern=STATION_ID_PATTERN, description="Only this station")
    ] = None,
    element: Annotated[
        str | None, Query(pattern=QC_ELEMENT_PATTERN, description="Only this element")
    ] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> QcFlaggedList:
    response.headers["Cache-Control"] = "private, no-store"
    return QcFlaggedList(
        observations=await qc_limits.flagged(
            register, station_id=station_id, element=element, limit=limit
        )
    )


#: Changing a station or its settings needs ``eregister.stations.manage`` (#3424).
STATION_CHANGE_RESPONSES: ResponseMap = {
    **AUTHENTICATED,
    403: {"model": ApiError, "description": "Missing `eregister.stations.manage`"},
}

STATION_RESPONSES = {
    **STATION_CHANGE_RESPONSES,
    404: {"model": ApiError, "description": "Unknown station"},
    409: {
        "model": ApiError,
        "description": "Station id or WIGOS identifier already registered",
    },
    422: {"description": "Schedule contradicts the source kind, or invalid format"},
}


@router.get(
    "/stations",
    response_model=StationRecordList,
    summary="List stations",
    description=(
        "The observation station registry (ADR-0032): id, name, WIGOS identifier, "
        "source kind (`manual` observer or `automatic`), derived schedule, observer "
        "hours (UTC) and active flag. Inactive stations are included unless "
        "`include_inactive=false`. Requires `eregister.observe`, `eregister.qc` or "
        "`eregister.send`."
    ),
    responses=REGISTER_RESPONSES,
)
async def list_registry_stations(
    user: BrowserUser,
    session: RegisterSession,
    response: Response,
    include_inactive: bool = True,
) -> StationRecordList:
    require_register_access(user)
    response.headers["Cache-Control"] = "private, no-store"
    return StationRecordList(
        stations=await registry.list_stations(
            session, include_inactive=include_inactive
        )
    )


@router.post(
    "/stations",
    response_model=StationRecord,
    status_code=201,
    summary="Add a station",
    description=(
        "Adds a station. `wigos_id` must look like `0-20000-0-78958` and be unique. "
        "A `manual` station needs an explicit, non-empty "
        "`manual_hours_utc`; an `automatic` station has none. Recorded in the change history (entity "
        "`eregister_station`). Requires `eregister.stations.manage`."
    ),
    responses=STATION_RESPONSES,
)
async def add_station(
    body: StationCreate,
    user: BrowserUser,
    session: RegisterSession,
    app_session: SessionDep,
    response: Response,
) -> StationRecord:
    require_permission(current_user=user, permission_key="eregister.stations.manage")
    response.headers["Cache-Control"] = "no-store"
    created = await registry.create(session, body)
    await registry.record_change(
        app_session,
        user=user,
        station_id=created.station_id,
        before=None,
        after=created,
    )
    return created


@router.get(
    "/stations/{station_id}",
    response_model=StationRecord,
    summary="Get a station",
    description=(
        "One registry entry. Requires `eregister.observe`, `eregister.qc` or "
        "`eregister.send`."
    ),
    responses={
        **REGISTER_RESPONSES,
        404: {"model": ApiError, "description": "Unknown station"},
    },
)
async def get_registry_station(
    station_id: SqlText,
    user: BrowserUser,
    session: RegisterSession,
    response: Response,
) -> StationRecord:
    require_register_access(user)
    response.headers["Cache-Control"] = "private, no-store"
    found = await registry.get(session, station_id.strip())
    if found is None:
        raise registry.StationNotFoundError
    return found


@router.patch(
    "/stations/{station_id}",
    response_model=StationRecord,
    summary="Edit a station",
    description=(
        "Changes the keys sent (`station_id` is fixed). An explicit null clears "
        "`name`. A `wigos_id` can be set once, while empty, and never changed or "
        "cleared. Station 78958 can only be renamed (422 otherwise). Switching to "
        "`manual` needs explicit hours; `automatic` has none. An inactive station is "
        "refused by the WIS2 publish gate. Recorded in the change history (entity "
        "`eregister_station`) with the fields before and after. Requires "
        "`eregister.stations.manage`."
    ),
    responses=STATION_RESPONSES,
)
async def edit_station(
    station_id: SqlText,
    body: StationUpdate,
    user: BrowserUser,
    session: RegisterSession,
    app_session: SessionDep,
    response: Response,
) -> StationRecord:
    require_permission(current_user=user, permission_key="eregister.stations.manage")
    response.headers["Cache-Control"] = "no-store"
    station = station_id.strip()
    before, after = await registry.update(session, station, body)
    await registry.record_change(
        app_session, user=user, station_id=station, before=before, after=after
    )
    return after


@router.get(
    "/stations/{station_id}/settings",
    response_model=StationSettings,
    summary="Station pressure amounts",
    description=(
        "The fixed amounts (hPa) the register uses to work out the pressures from "
        "the barometer as read: station pressure = barometer + "
        "`total_correction_hpa`; QFE = station + `qfe_offset_hpa`; mean sea level "
        "pressure = station + `sea_level_offset_hpa`; QNH = sea level + "
        "`qnh_offset_hpa`. 78958 holds the owner-confirmed 0.0, 0.3, 1.0 and 0.1; "
        "an amount not yet supplied is null and listed in `pending`. Requires "
        "`eregister.observe`, `eregister.qc` or `eregister.send`."
    ),
    responses={
        **REGISTER_RESPONSES,
        404: {"model": ApiError, "description": "Unknown station"},
    },
)
async def get_station_settings(
    station_id: SqlText,
    user: BrowserUser,
    session: RegisterSession,
    response: Response,
) -> StationSettings:
    require_register_access(user)
    response.headers["Cache-Control"] = "private, no-store"
    found = await stations.get(session, station_id.strip())
    if found is None:
        raise StationNotFoundError()
    return found


@router.put(
    "/stations/{station_id}/settings",
    response_model=StationSettings,
    summary="Set the station pressure amounts",
    description=(
        "Replaces all four amounts; every key is required and an explicit null "
        "clears one. The change is recorded in the change history (entity "
        "`eregister_station_settings`) with the amounts before and after and the "
        "actor. Requires `eregister.stations.manage`."
    ),
    responses={
        **STATION_CHANGE_RESPONSES,
        404: {"model": ApiError, "description": "Unknown station"},
    },
)
async def put_station_settings(
    station_id: SqlText,
    body: StationSettingsUpdate,
    user: BrowserUser,
    session: RegisterSession,
    app_session: SessionDep,
    response: Response,
) -> StationSettings:
    require_permission(current_user=user, permission_key="eregister.stations.manage")
    response.headers["Cache-Control"] = "no-store"
    station = station_id.strip()
    before, saved = await stations.update(session, station, body, actor=str(user.id))
    if before is None or saved is None:
        await session.rollback()
        raise StationNotFoundError()
    await stations.record_change(
        app_session, user=user, station_id=station, before=before, after=saved
    )
    await session.commit()
    return saved


@router.put(
    "/stations/{station_id}/sending",
    response_model=StationSettings,
    summary="Turn the sends on approval on or off for a station",
    description=(
        "`enabled: false` makes approving an observation record it without "
        "queuing the WIS2 file and the email (used for the 78958 parallel run); "
        "`true` queues them as before. A new station starts off. While off, a hand WIS2 "
        "send (`/publish`) and a hand email send (`/email`) are refused with 409 "
        "and an audit entry. `send_from` is the first UTC hour eRegister may send: "
        "every earlier hour is record only on every send path, as if sending were "
        "off. Turning sending on is refused with 409 while it is not set. It is kept "
        "through a pause, and changes only while sending is off. A caller that sends "
        "`expected_send_from` is refused with 409 when it is no longer stored. "
        "Audited (entity "
        "`eregister_station_settings`). Requires `eregister.stations.sending`."
    ),
    responses={
        **STATION_CHANGE_RESPONSES,
        403: {"model": ApiError, "description": "Missing `eregister.stations.sending`"},
        404: {"model": ApiError, "description": "Unknown station"},
        409: {
            "model": ApiError,
            "description": "No first hour to send from, it was changed while "
            "sending is on, or `expected_send_from` is no longer stored",
        },
    },
)
async def put_station_sending(
    station_id: SqlText,
    body: StationSendingUpdate,
    user: BrowserUser,
    session: RegisterSession,
    app_session: SessionDep,
    response: Response,
) -> StationSettings:
    require_permission(current_user=user, permission_key="eregister.stations.sending")
    actor_id = user.id
    response.headers["Cache-Control"] = "no-store"
    station = station_id.strip()
    before, saved = await stations.set_sending(
        session,
        station,
        enabled=body.enabled,
        actor=str(user.id),
        first_hour=body.send_from,
        check_read="expected_send_from" in body.model_fields_set,
        read_hour=body.expected_send_from,
    )
    if before is None or saved is None:
        await session.rollback()
        raise StationNotFoundError()
    await stations.record_sending_change(
        app_session, user=user, station_id=station, before=before, after=saved
    )
    await session.commit()
    if not body.enabled:
        # The switch is committed: queued files and mail go no further (#4261).
        await sends.retire_for_switch_off(
            app_session, station_id=station, actor_id=actor_id
        )
    return saved


@router.post(
    "/public/station-readings/{binding_id}",
    response_model=StationReadingReceipt,
    status_code=200,
    summary="Store raw readings from a paired station",
    description=(
        "Send up to 500 readings (256 KiB) with the station's device token. "
        "Each station of an organisation, instant and tag keeps its first content. Repeats count as "
        "duplicates and changed content counts as a conflict. No register entry "
        "or message is created. A device may store 32 MiB in a UTC day, about "
        "150,000 readings. The batch that reaches it is stored whole; after it "
        "429 until the next day."
    ),
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/json": {
                    "schema": {"$ref": "#/components/schemas/StationReadingBatch"}
                }
            },
        }
    },
    responses={
        401: {"model": ApiError, "description": "Missing or invalid device token"},
        403: {
            "model": ApiError,
            "description": "Wrong purpose, suspended owner or station out of use",
        },
        404: {"model": ApiError, "description": "Wrong binding or uploads disabled"},
        413: {"model": ApiError, "description": "Too many readings or bytes"},
        422: {
            "model": ValidationErrorResponse,
            "description": "Invalid batch or reading",
        },
        429: {"model": RateLimitedBody, "description": "Wait for Retry-After"},
        503: {"model": ApiError, "description": "Database unavailable, retry later"},
    },
)
async def upload_station_readings(
    *,
    request: Request,
    binding_id: str,
    device: StationDevice,
    register: RegisterSession,
    session: SessionDep,
) -> Any:
    batch = await station_readings.read_batch(request)
    await confirm_upload_device(session, device)
    await station_readings.require_in_use(register, binding_id)
    receipt = await station_readings.store(register, device, binding_id, batch)
    # Decision: devices and readings are in two databases, and no lock is held across
    # them. Storing can wait for another upload, so the device is looked at once more;
    # one removed between this look and the commit still stores this batch.
    await confirm_upload_device(session, device)
    await register.commit()
    # The device list is best effort. Its database cannot undo this receipt.
    try:
        async with session.begin():
            await push_agents.record_upload(session, device.id, receipt.received_at)
    except Exception as exc:
        logger.warning(
            "Could not stamp station upload device_id=%s",
            device.id,
            extra={"error_type": type(exc).__name__},
        )
    return receipt


@router.get(
    "/public/current",
    response_model=PublicCurrentConditions,
    summary="Latest public observation at MBIA",
    description=(
        "Anonymous. The newest accepted SYNOP for station 78958 from the last 7 "
        "days, decoded into public units. A saved hour that is not accepted is "
        "left out, and so is a correction until it is accepted: the approved "
        "version stays. A reopened hour is left out until accepted again. An "
        "hour made by the hourly-sheet import is shown as provisional until "
        "accepted. `observation` is null when there is none. "
        "Returns 503 when the register is unavailable."
    ),
    responses={503: {"description": "Register unavailable"}},
)
async def public_current_conditions(
    session: PublicRegisterSession, response: Response
) -> PublicCurrentConditions | JSONResponse:
    unavailable = JSONResponse(
        {"error": "Current conditions are unavailable"},
        status_code=503,
        headers={"Cache-Control": "no-store"},
    )
    response.headers["Cache-Control"] = "no-store"
    if session is None:
        return unavailable
    try:
        return PublicCurrentConditions(
            observation=await public.latest(session, datetime.now(UTC))
        )
    except SQLAlchemyError, OSError, TimeoutError:
        return unavailable


@router.get(
    "/public/month-summary",
    response_model=PublicMonthSummaryResponse,
    summary="MBIA month-to-date summary",
    description=(
        "Anonymous. Rainfall, rain days (24 h total of at least 0.2 mm, WMO), "
        "heavy rain days (10 mm or more) and dry spells (under 1 mm; Climpact "
        "R10mm and CDD), highest and lowest temperature, mean wind with the "
        "prevailing direction and the top gust, from accepted SYNOPs (and "
        "imported hours not yet accepted) for "
        "station 78958, for one UTC month (default: the current month to date). "
        "Provisional while an imported hour in it is not accepted. `summary` is "
        "null with no readings; individual figures are null when not reported, "
        "never zero. Returns 503 when the register is unavailable."
    ),
    responses={
        429: {"model": RateLimitedBody, "description": "Rate limit exceeded"},
        503: {"description": "Register unavailable"},
    },
)
@limiter.limit("60/minute")
async def public_month_summary(
    request: Request,
    session: PublicRegisterSession,
    response: Response,
    month: Annotated[
        str | None, Query(pattern=r"^\d{4}-(0[1-9]|1[0-2])$", examples=["2026-10"])
    ] = None,
) -> PublicMonthSummaryResponse | JSONResponse:
    _ = request
    unavailable = JSONResponse(
        {"error": "Month summary is unavailable"},
        status_code=503,
        headers={"Cache-Control": "no-store"},
    )
    if session is None:
        return unavailable
    try:
        summary = await public.month_summary(session, month, datetime.now(UTC))
    except SQLAlchemyError, OSError, TimeoutError:
        return unavailable
    response.headers["Cache-Control"] = (
        "public, max-age=300, stale-while-revalidate=600"
    )
    return PublicMonthSummaryResponse(summary=summary)


@router.get(
    "/org/season-summary",
    operation_id="eregisterSeasonSummary",
    response_model=ClimateSeasonSummary,
    status_code=200,
    summary="Observed values for a Climate Bulletin",
    description=(
        "Staff authoring aid for station 78958 over the three UTC months ending "
        "in the review month. Withheld values give their reason and coverage. "
        "Requires Climate Bulletin author access and wxproducts.products.draft."
    ),
    responses={
        **AUTHENTICATED,
        **NOT_FOUND,
        503: {"model": ApiError, "description": "Register unavailable"},
    },
)
async def season_summary(
    *,
    _author: ClimateBulletinAuthor,
    session: RegisterSession,
    response: Response,
    month: Annotated[
        str, Query(pattern=r"^(19[0-9]{2}|20[0-9]{2}|2100)-(0[1-9]|1[0-2])$")
    ],
) -> ClimateSeasonSummary:
    try:
        async with asyncio.timeout(climate_cache.REQUEST_SECONDS):
            result = await climate_public.season_summary(
                session, month, datetime.now(UTC)
            )
    except TimeoutError as exc:
        raise RegisterDatabaseUnavailableError() from exc
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get(
    "/public/climate-indices",
    response_model=ClimateIndicesResponse,
    summary="MBIA climate indices for one year",
    description=(
        "Anonymous. Core ETCCDI / Climpact indices for station 78958 from "
        "accepted SYNOPs (and imported hours not yet accepted), for one UTC year, per month and for the year: TXx "
        "and TNn (highest Tx, lowest Tn keyed in section 3), Rx1day (highest 24 h "
        "rainfall), R10mm (days of 10 mm or more), CDD and CWD (longest runs under "
        "and from 1 mm; a day without a total ends a run; the year counts the runs "
        "ending in it), R20mm, PRCPTOT, SDII, "
        "Rx5day (5-day windows ending in the period, so a window may start in the "
        "previous month or year), TXge30, TXge35 and TMm. Days are UTC dates. "
        "Figures are null when not reported, never zero. The ETCCDI missing-data "
        "rule applies to every index: a month with more than 3 missing days of the "
        "variable, or a year with more than 15 or any such month, is null and the "
        "variable is listed in `incomplete`; `*_days` and `expected_days` give "
        "coverage, so the current year reads incomplete, not low. "
        "Provisional while an imported hour in the period is not accepted. `climate` is "
        "null with no readings for the year; `years` holds the whole-year values "
        "of every year with readings, or is null when they cannot be calculated. "
        "Returns 503 when the register is unavailable."
    ),
    responses={
        429: {"model": RateLimitedBody, "description": "Rate limit exceeded"},
        503: {"description": "Register unavailable"},
    },
)
@limiter.limit("60/minute")
async def public_climate_indices(
    request: Request,
    session: PublicRegisterSession,
    response: Response,
    year: Annotated[int, Query(ge=1900, le=2100, examples=[2026])],
) -> ClimateIndicesResponse | JSONResponse:
    _ = request
    unavailable = JSONResponse(
        {"error": "Climate indices are unavailable"},
        status_code=503,
        headers={"Cache-Control": "no-store"},
    )
    if session is None:
        return unavailable
    if climate_cache.register_down():
        return unavailable
    years = None
    try:
        # The whole answer is in time for the public site's 5 s limit.
        async with asyncio.timeout(climate_cache.REQUEST_SECONDS):
            now = datetime.now(UTC)
            # First: a request waiting on the shared calculation holds no connection.
            with suppress(climate_cache.YearsUnavailableError):
                years = await climate_public.climate_years(now)
            climate = await climate_public.climate_year(session, year, now)
    except SQLAlchemyError, OSError, TimeoutError:
        if years is None:
            climate_cache.remember_register_down()
        return unavailable
    response.headers["Cache-Control"] = (
        "public, max-age=900, stale-while-revalidate=3600"
        if years is not None
        else "public, max-age=15"
    )
    return ClimateIndicesResponse(climate=climate, years=years)


@router.get(
    "/awc-crosscheck",
    response_model=AwcCrosscheckList,
    summary="List METAR cross-check results against the Aviation Weather Center",
    description="Advisory only. For each station and UTC hour, the observer's METAR is compared with the Aviation Weather Center report for that hour (free public data, fetched every 30 minutes by the worker). `match`, `mismatch` (with each element that differs, both values shown), `missing_gms` (no observer METAR) or `missing_awc` (no AWC report yet). Filter by `outcome` and a UTC time range (`observed_from` inclusive, `observed_to` exclusive), newest hours first, with `limit`/`offset` paging. `last_failure` is the latest fetch that produced no payload. Never changes an observation or a send. Requires the register access keys.",
    responses=REGISTER_RESPONSES,
)
async def list_awc_crosscheck(
    user: BrowserUser,
    session: RegisterSession,
    response: Response,
    outcome: Annotated[
        str | None,
        Query(pattern="^(match|mismatch|missing_gms|missing_awc)$"),
    ] = None,
    observed_from: Annotated[
        SqlDatetime | None,
        Query(description="Only hours at or after this UTC time (inclusive)."),
    ] = None,
    observed_to: Annotated[
        SqlDatetime | None,
        Query(description="Only hours before this UTC time (exclusive)."),
    ] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    offset: Annotated[int, Query(ge=0, le=MAX_OFFSET)] = 0,
) -> AwcCrosscheckList:
    require_register_access(user)
    response.headers["Cache-Control"] = "private, no-store"
    rows, total, failure = await crosscheck.list_results(
        session,
        outcome=outcome,
        observed_from=observed_from,
        observed_to=observed_to,
        limit=limit,
        offset=offset,
    )
    return AwcCrosscheckList(
        results=[AwcCrosscheckRead.model_validate(row) for row in rows],
        total=total,
        last_failure=AwcFailureRead.model_validate(failure) if failure else None,
    )


async def _export_finished(export_id: UUID, user_id: UUID, rows: int) -> None:
    await audit_exports.record_done(
        scope="eregister", export_id=export_id, actor_id=user_id, rows=rows
    )


@router.get(
    "/export",
    response_model=None,
    summary="Export register observations",
    description=(
        "Streams every QC-accepted register observation observed in `start` (inclusive) to "
        "`end` (exclusive), at most 366 days, optionally for one station, as CSV or "
        "JSON with the same columns: id, station, name, kind, observation time, "
        "state, review time and the coded fields. Observer initials, user ids and free-text entries "
        "are left out. Read-only; needs `eregister.observations.export`. Each export writes an audit entry when it starts and an "
        "`export_done` entry when it finishes; a file with no finish entry was cut short."
    ),
    responses={
        **AUTHENTICATED,
        403: {
            "model": ApiError,
            "description": "Missing `eregister.observations.export`",
        },
        413: {"model": ApiError, "description": "Too many rows for one export"},
        429: {"model": RateLimitedBody, "description": "Too many exports"},
        422: {"model": ApiError, "description": "Invalid range"},
        200: {
            "description": "The observations",
            "content": {
                "text/csv": {"schema": {"type": "string"}},
                "application/json": {"schema": {"type": "array", "items": {}}},
            },
        },
    },
)
@limiter.limit("5/minute", key_func=account_address)
async def export_register_observations(
    request: Request,
    *,
    user: BrowserUser,
    session: RegisterSession,
    app_session: SessionDep,
    start: Annotated[datetime, Query(description="Inclusive start (with time zone)")],
    end: Annotated[datetime, Query(description="Exclusive end (with time zone)")],
    station_id: Annotated[SqlText | None, Query(max_length=64)] = None,
    export_format: Annotated[
        export_stream.ExportFormat, Query(alias="format")
    ] = export_stream.ExportFormat.CSV,
) -> StreamingResponse:
    _ = request
    require_permission(
        current_user=user, permission_key="eregister.observations.export"
    )
    export_stream.check_range(start, end)
    rows = await export.count(session, start, end, station_id)
    if rows > export_stream.MAX_ROWS:
        raise AppException("Too many rows for one export; choose a shorter range", 413)
    export_id = uuid4()
    await audit_exports.record_start(
        app_session,
        scope="eregister",
        export_id=export_id,
        actor_id=user.id,
        values={
            "format": export_format.value,
            "start": start.isoformat(),
            "end": end.isoformat(),
            "station_id": station_id,
            "rows": rows,
        },
    )
    await app_session.commit()
    await release_before_streaming(app_session, session)
    return StreamingResponse(
        export.stream(
            start,
            end,
            station_id,
            export_format,
            on_complete=partial(_export_finished, export_id, user.id),
        ),
        media_type=export_stream.MEDIA_TYPES[export_format],
        headers={
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": f'attachment; filename="register.{export_format.value}"',
        },
    )
