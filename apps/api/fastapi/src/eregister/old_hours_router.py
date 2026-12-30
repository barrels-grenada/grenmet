"""Routes for old hours: type one, load a sheet, approve or refuse (``old_hours``)."""

from datetime import UTC, date, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, File, Query, Response, UploadFile, status
from fastapi.concurrency import run_in_threadpool

from src.dependencies import SessionDep
from src.models import ApiError, ValidationErrorResponse
from src.openapi_responses import AUTHENTICATED, ResponseMap

from . import old_hours, sheet_file, stations
from .dependencies import (
    ObservationAccepter,
    ObservationCorrecter,
    ObservationRejecter,
    RegisterSession,
    RegisterStaff,
)
from .schemas import EregisterValidationError
from .schemas_old_hours import (
    OldHourCorrectionCreate,
    OldHourCreate,
    OldHourRefusal,
    OldHoursApproval,
    OldHoursApproved,
    OldHoursWaiting,
    SheetReport,
)

router = APIRouter(prefix="/org/old-hours")

ACCESS = "Requires `eregister.observe`, `eregister.qc` or `eregister.send`."
RESPONSES: ResponseMap = {
    **AUTHENTICATED,
    403: {
        "model": ApiError,
        "description": "Missing `eregister.observe`, `eregister.qc` or `eregister.send`",
    },
}
SheetRefusedBody = ApiError | ValidationErrorResponse
SHEET_RESPONSES: ResponseMap = {
    **RESPONSES,
    422: {
        "model": SheetRefusedBody,
        "description": "The file cannot be used; `detail` says why and names missing columns",
    },
    503: {"model": ApiError, "description": "Another file is being read; try again"},
}
SheetUpload = Annotated[
    UploadFile,
    File(description="One month of the hourly sheet, as .xlsx or as CSV in UTF-8"),
]
FILE_NAME_LENGTH = 200


async def _checked(
    register: RegisterSession, file: UploadFile
) -> old_hours.CheckedSheet:
    content = await file.read(sheet_file.MAX_FILE_BYTES + 1)
    rows = await old_hours.read_file(content)
    amounts = await stations.pressure_for(register, old_hours.STATION_ID)
    return await run_in_threadpool(old_hours.check_rows, rows, amounts)


@router.get(
    "",
    response_model=OldHoursWaiting,
    summary="Old hours that wait for approval",
    description=(
        "The Grenada local days with old hours that a second person still has to "
        f"approve, and with `day` the hours of that day. {ACCESS}"
    ),
    responses=RESPONSES,
)
async def list_old_hours(
    user: RegisterStaff,
    session: SessionDep,
    register: RegisterSession,
    response: Response,
    day: Annotated[
        date | None,
        Query(
            ge=date(1983, 12, 31),
            le=date(2100, 1, 1),
            description="A day in Grenada local time (UTC-4)",
        ),
    ] = None,
) -> OldHoursWaiting:
    response.headers["Cache-Control"] = "private, no-store"
    return await old_hours.waiting(
        register=register, app_session=session, user=user, day=day
    )


@router.post(
    "",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Enter one old hour",
    description=(
        "Keeps a typed SYNOP of an hour more than 7 days ago, from 1984 on, until a "
        "second person approves it. Refused with 422 when it has errors and with 409 "
        "when the register or the waiting list already holds the hour: nothing is "
        f"overwritten. {ACCESS}"
    ),
    responses={
        **RESPONSES,
        409: {"model": ApiError, "description": "The hour is already held"},
        422: {
            "model": EregisterValidationError | ApiError | ValidationErrorResponse,
            "description": "The workbook has errors, or the request is malformed",
        },
    },
)
async def enter_old_hour(
    body: OldHourCreate,
    user: RegisterStaff,
    session: SessionDep,
    register: RegisterSession,
) -> None:
    await old_hours.add_typed(
        register=register,
        app_session=session,
        user=user,
        observed_at=body.observed_at,
        workbook=body.workbook,
    )


@router.post(
    "/corrections",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Correct an archive record",
    description=(
        "Keeps a correction of a `historical` SYNOP until a second person approves it "
        "with the other old hours. Until then the record stays as it is, and public. "
        "Refused with 409 when it is no archive record, changed since `updated_at`, or "
        "has a correction waiting, and with 422 when the values have errors or change "
        "nothing. Requires `eregister.observations.correct`."
    ),
    responses={
        **AUTHENTICATED,
        403: {
            "model": ApiError,
            "description": "Missing `eregister.observations.correct`",
        },
        404: {"model": ApiError, "description": "Observation not found"},
        409: {"model": ApiError, "description": "The record cannot be corrected here"},
        422: {
            "model": EregisterValidationError | ApiError | ValidationErrorResponse,
            "description": "The workbook has errors or no change, or the request is malformed",
        },
    },
)
async def correct_old_hour(
    body: OldHourCorrectionCreate,
    user: ObservationCorrecter,
    session: SessionDep,
    register: RegisterSession,
) -> None:
    await old_hours.add_correction(
        register=register,
        app_session=session,
        user=user,
        observation_id=body.observation_id,
        seen_updated_at=body.updated_at,
        workbook=body.workbook,
        reason=body.reason,
    )


@router.post(
    "/sheet/check",
    response_model=SheetReport,
    summary="Check a sheet of old hours",
    description=(
        "Reads one month of the hourly sheet (.xlsx or CSV) and says what would happen "
        f"to each row. Saves nothing. {ACCESS}"
    ),
    responses=SHEET_RESPONSES,
)
async def check_old_sheet(
    user: RegisterStaff, register: RegisterSession, file: SheetUpload
) -> SheetReport:
    del user  # checked by the dependency
    sheet = await _checked(register, file)
    return await old_hours.sheet_report(register, sheet, now=datetime.now(UTC))


@router.post(
    "/sheet",
    response_model=SheetReport,
    summary="Load a sheet of old hours",
    description=(
        "Checks the sheet again and keeps every hour that passes until a second person "
        "approves it. An hour that has a problem, or that the register or the waiting "
        f"list already holds, is left out and named. {ACCESS}"
    ),
    responses=SHEET_RESPONSES,
)
async def load_old_sheet(
    user: RegisterStaff,
    session: SessionDep,
    register: RegisterSession,
    file: SheetUpload,
) -> SheetReport:
    sheet = await _checked(register, file)
    name = (file.filename or "").replace("\x00", "").strip() or "unnamed file"
    return await old_hours.add_sheet(
        register=register,
        app_session=session,
        user=user,
        sheet=sheet,
        file_name=name[:FILE_NAME_LENGTH],
    )


@router.post(
    "/approve",
    response_model=OldHoursApproved,
    summary="Approve old hours",
    description=(
        "Saves up to a day of waiting hours in the register as `historical` records, "
        "which are never emailed or sent to WIS2. A correction replaces the record it "
        "corrects, which stays listed as `superseded`. The person who entered an hour cannot "
        "approve it. An hour that cannot be approved is named with the reason and stops "
        "no other. Requires `eregister.observations.accept`."
    ),
    responses={
        **AUTHENTICATED,
        403: {
            "model": ApiError,
            "description": "Missing `eregister.observations.accept`",
        },
    },
)
async def approve_old_hours(
    body: OldHoursApproval,
    user: ObservationAccepter,
    session: SessionDep,
    register: RegisterSession,
) -> OldHoursApproved:
    return await old_hours.approve(
        register=register, app_session=session, user=user, ids=body.ids
    )


@router.post(
    "/{old_hour_id}/refuse",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Refuse an old hour",
    description=(
        "Turns down a waiting hour with a reason, so it can be entered again. Requires "
        "`eregister.observations.reject`."
    ),
    responses={
        **AUTHENTICATED,
        403: {
            "model": ApiError,
            "description": "Missing `eregister.observations.reject`",
        },
        404: {"model": ApiError, "description": "The hour is not waiting any more"},
    },
)
async def refuse_old_hour(
    old_hour_id: UUID,
    body: OldHourRefusal,
    user: ObservationRejecter,
    session: SessionDep,
    register: RegisterSession,
) -> None:
    await old_hours.refuse(
        register=register,
        app_session=session,
        user=user,
        old_hour_id=old_hour_id,
        reason=body.reason,
    )


@router.post(
    "/{old_hour_id}/take-back",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Take back your own old hour",
    description=(
        "Takes a waiting hour that you entered off the list, with a reason, so it can "
        f"be entered again. {ACCESS}"
    ),
    responses={
        **AUTHENTICATED,
        403: {
            "model": ApiError,
            "description": "No register access, or another person entered the hour",
        },
        404: {"model": ApiError, "description": "The hour is not waiting any more"},
    },
)
async def take_back_old_hour(
    old_hour_id: UUID,
    body: OldHourRefusal,
    user: RegisterStaff,
    session: SessionDep,
    register: RegisterSession,
) -> None:
    await old_hours.take_back(
        register=register,
        app_session=session,
        user=user,
        old_hour_id=old_hour_id,
        reason=body.reason,
    )
