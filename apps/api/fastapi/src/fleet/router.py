"""Member routes. Only write handlers commit."""

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Query

from src.dependencies import SessionDep
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND
from src.pagination import PaginatedResponse, PaginationDep

from . import checks, defects, keys, people, vehicles
from . import dependencies as deps
from . import schemas as s

router = APIRouter(prefix="/fleet", tags=["fleet"])
READ_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}
WRITE_ERRORS = {**READ_ERRORS, **CONFLICT}


@router.get(
    "/org/me",
    response_model=s.FleetMe,
    status_code=200,
    summary="What the signed-in person may do here",
    description="The account id and the fleet keys held now; none for a member without a role.",
    operation_id="fleetGetMe",
    responses=READ_ERRORS,
)
async def read_me(*, session: SessionDep, org: deps.Mine) -> Any:
    return await people.me(session, org)


@router.get(
    "/org/colleagues",
    response_model=PaginatedResponse[s.Colleague],
    status_code=200,
    summary="List people who can receive a key",
    description="Active members of the organisation: account id and name only.",
    operation_id="fleetListColleagues",
    responses=READ_ERRORS,
)
async def list_colleagues(
    *, session: SessionDep, org: deps.HandOver, paging: PaginationDep
) -> Any:
    return await people.colleagues(session, org, paging)


@router.get(
    "/org/keys",
    response_model=PaginatedResponse[s.KeyPublic],
    status_code=200,
    summary="List keys",
    description="Search numbers or filter by custody and vehicle. Use the search body for places.",
    operation_id="fleetListKeys",
    responses=READ_ERRORS,
)
async def list_keys(
    *,
    session: SessionDep,
    org: deps.ReadKeys,
    paging: PaginationDep,
    q: Annotated[str | None, Query(max_length=160)] = None,
    status: s.KeyStatus | None = None,
    vehicle_id: UUID | None = None,
    overdue: bool = False,
    left: bool = False,
) -> Any:
    return await keys.search(
        session,
        org,
        paging,
        status=status,
        q=q,
        vehicle_id=vehicle_id,
        overdue=overdue,
        left=left,
    )


@router.get(
    "/org/keys/mine",
    response_model=PaginatedResponse[s.KeyPublic],
    status_code=200,
    summary="List my keys",
    description="Keys held by or offered to the signed-in member. Incoming offers have offered_to_me set.",
    operation_id="fleetMyKeys",
    responses=READ_ERRORS,
)
async def my_keys(*, session: SessionDep, org: deps.Mine, paging: PaginationDep) -> Any:
    return await keys.search(session, org, paging, mine=True)


@router.post(
    "/org/keys/search",
    response_model=PaginatedResponse[s.KeyPublic],
    status_code=200,
    summary="Search what keys open",
    description="Requires permission to read places in addition to reading keys.",
    operation_id="fleetSearchPlaces",
    responses=READ_ERRORS,
)
async def search_places(
    *,
    session: SessionDep,
    org: deps.ReadKeys,
    paging: PaginationDep,
    body: s.PlaceSearch,
) -> Any:
    return await keys.search(session, org, paging, opens=body.opens)


@router.post(
    "/org/keys",
    response_model=s.KeyPublic,
    status_code=201,
    summary="Register a key",
    description="Give every copy its own number.",
    operation_id="fleetCreateKey",
    responses=WRITE_ERRORS,
)
async def create_key(
    *, session: SessionDep, org: deps.WriteKeys, body: s.KeyCreate
) -> Any:
    result = await keys.save(session, org, body)
    await session.commit()
    return result


@router.get(
    "/org/keys/{key_id}",
    response_model=s.KeyPublic,
    status_code=200,
    summary="Read a key",
    description="Includes whether a tenant has this number.",
    operation_id="fleetGetKey",
    responses=READ_ERRORS,
)
async def get_key(*, session: SessionDep, org: deps.ReadKeys, key_id: UUID) -> Any:
    return await keys.detail(session, org, key_id)


@router.patch(
    "/org/keys/{key_id}",
    response_model=s.KeyPublic,
    status_code=200,
    summary="Update a key",
    description="Only supplied fields change. The number stays reserved.",
    operation_id="fleetUpdateKey",
    responses=WRITE_ERRORS,
)
async def update_key(
    *, session: SessionDep, org: deps.WriteKeys, key_id: UUID, body: s.KeyChange
) -> Any:
    result = await keys.save(session, org, body, key_id)
    await session.commit()
    return result


@router.get(
    "/org/keys/{key_id}/history",
    response_model=PaginatedResponse[s.KeyEventPublic],
    status_code=200,
    summary="Read key history",
    description="Key movements and changes. Names and remarks are always empty, and what a key opens is never repeated.",
    operation_id="fleetKeyHistory",
    responses=READ_ERRORS,
)
async def key_history(
    *, session: SessionDep, org: deps.ReadKeys, key_id: UUID, paging: PaginationDep
) -> Any:
    return await keys.history(session, org, key_id, paging)


@router.post(
    "/org/keys/{key_id}/sign-out",
    response_model=s.KeyEventPublic,
    status_code=200,
    summary="Sign out a key",
    description="Returns the custody event recorded by this action.",
    operation_id="fleetSignedOutKey",
    responses=WRITE_ERRORS,
)
async def signed_out_key(
    *, session: SessionDep, org: deps.SignOut, key_id: UUID, body: s.Issue
) -> Any:
    result = await keys.move(session, org, key_id, "signed_out", body)
    await session.commit()
    return result


@router.post(
    "/org/keys/{key_id}/hand-over",
    response_model=s.KeyEventPublic,
    status_code=200,
    summary="Hand over a key",
    description="A holder offers their key to an active member. Officers send custody_id, as the key showed it, to transfer it directly for another holder or to a contractor.",
    operation_id="fleetHandedOverKey",
    responses=WRITE_ERRORS,
)
async def handed_over_key(
    *, session: SessionDep, org: deps.HandOver, key_id: UUID, body: s.HandOver
) -> Any:
    result = await keys.move(session, org, key_id, "handed_over", body)
    await session.commit()
    return result


@router.post(
    "/org/keys/{key_id}/accept",
    response_model=s.KeyEventPublic,
    status_code=200,
    summary="Accept a key offer",
    description="Only the recipient can take over the current loan and deadline.",
    operation_id="fleetAcceptKeyOffer",
    responses=WRITE_ERRORS,
)
async def accept_key_offer(
    *, session: SessionDep, org: deps.Mine, key_id: UUID, body: s.OfferReply
) -> Any:
    result = await keys.move(session, org, key_id, "accepted", body)
    await session.commit()
    return result


@router.post(
    "/org/keys/{key_id}/decline",
    response_model=s.KeyEventPublic,
    status_code=200,
    summary="Decline a key offer",
    description="Only the recipient can decline. The original holder keeps the key.",
    operation_id="fleetDeclineKeyOffer",
    responses=WRITE_ERRORS,
)
async def decline_key_offer(
    *, session: SessionDep, org: deps.Mine, key_id: UUID, body: s.OfferReply
) -> Any:
    result = await keys.move(session, org, key_id, "declined", body)
    await session.commit()
    return result


@router.post(
    "/org/keys/{key_id}/withdraw",
    response_model=s.KeyEventPublic,
    status_code=200,
    summary="Withdraw a key offer",
    description="Only the current holder can withdraw an offer.",
    operation_id="fleetWithdrawKeyOffer",
    responses=WRITE_ERRORS,
)
async def withdraw_key_offer(
    *, session: SessionDep, org: deps.Withdraw, key_id: UUID, body: s.OfferReply
) -> Any:
    result = await keys.move(session, org, key_id, "withdrawn", body)
    await session.commit()
    return result


@router.post(
    "/org/keys/{key_id}/take-back",
    response_model=s.KeyEventPublic,
    status_code=200,
    summary="Take back a key",
    description="Returns the custody event recorded by this action.",
    operation_id="fleetTakenBackKey",
    responses=WRITE_ERRORS,
)
async def taken_back_key(
    *, session: SessionDep, org: deps.TakeBack, key_id: UUID, body: s.TakeBack
) -> Any:
    result = await keys.move(session, org, key_id, "taken_back", body)
    await session.commit()
    return result


@router.post(
    "/org/keys/{key_id}/lost",
    response_model=s.KeyEventPublic,
    status_code=200,
    summary="Report a missing key",
    description="Send custody_id as the key showed it, including in storage.",
    operation_id="fleetReportedLostKey",
    responses=WRITE_ERRORS,
)
async def reported_lost_key(
    *, session: SessionDep, org: deps.Lost, key_id: UUID, body: s.Loss
) -> Any:
    result = await keys.move(session, org, key_id, "reported_lost", body)
    await session.commit()
    return result


@router.post(
    "/org/keys/{key_id}/found",
    response_model=s.KeyEventPublic,
    status_code=200,
    summary="Record a found key",
    description="Returns the custody event recorded by this action.",
    operation_id="fleetFoundKey",
    responses=WRITE_ERRORS,
)
async def found_key(
    *, session: SessionDep, org: deps.Lost, key_id: UUID, body: s.Custody
) -> Any:
    result = await keys.move(session, org, key_id, "found", body)
    await session.commit()
    return result


@router.post(
    "/org/keys/{key_id}/retire",
    response_model=s.KeyEventPublic,
    status_code=200,
    summary="Retire a key",
    description="Returns the custody event recorded by this action.",
    operation_id="fleetRetiredKey",
    responses=WRITE_ERRORS,
)
async def retired_key(
    *, session: SessionDep, org: deps.RetireKey, key_id: UUID, body: s.Reason
) -> Any:
    result = await keys.move(session, org, key_id, "retired", body)
    await session.commit()
    return result


@router.get(
    "/org/vehicles",
    response_model=PaginatedResponse[s.VehiclePublic],
    status_code=200,
    summary="List vehicles",
    description="Includes retired vehicles unless filtered.",
    operation_id="fleetListVehicles",
    responses=READ_ERRORS,
)
async def list_vehicles(
    *,
    session: SessionDep,
    org: deps.ReadVehicles,
    paging: PaginationDep,
    q: Annotated[str | None, Query(max_length=160)] = None,
    kind: s.Kind | None = None,
    status: s.VehicleStatus | None = None,
    drive: s.Drive | None = None,
) -> Any:
    return await vehicles.search(
        session, org, paging, kind=kind, status=status, q=q, drive=drive
    )


@router.get(
    "/org/vehicles/today",
    response_model=PaginatedResponse[s.VehiclePublic],
    status_code=200,
    summary="Read today's vehicle checks",
    description="All current vehicles, including blocked vehicles and those awaiting checks.",
    operation_id="fleetToday",
    responses=READ_ERRORS,
)
async def today(
    *, session: SessionDep, org: deps.ReadVehicles, paging: PaginationDep
) -> Any:
    return await vehicles.search(session, org, paging, today=True)


@router.post(
    "/org/vehicles",
    response_model=s.VehiclePublic,
    status_code=201,
    summary="Register a vehicle",
    description="Dates are local to Grenada.",
    operation_id="fleetCreateVehicle",
    responses=WRITE_ERRORS,
)
async def create_vehicle(
    *, session: SessionDep, org: deps.WriteVehicles, body: s.VehicleCreate
) -> Any:
    result = await vehicles.create(session, org, body)
    await session.commit()
    return result


@router.get(
    "/org/vehicles/{vehicle_id}",
    response_model=s.VehiclePublic,
    status_code=200,
    summary="Read a vehicle",
    description="Includes current driving advice.",
    operation_id="fleetGetVehicle",
    responses=READ_ERRORS,
)
async def get_vehicle(
    *, session: SessionDep, org: deps.ReadVehicles, vehicle_id: UUID
) -> Any:
    return await vehicles.detail(session, org, vehicle_id)


@router.patch(
    "/org/vehicles/{vehicle_id}",
    response_model=s.VehiclePublic,
    status_code=200,
    summary="Update vehicle details and dates",
    description="The number and kind stay fixed. Use null to clear a date, registration or asset code.",
    operation_id="fleetUpdateVehicle",
    responses=WRITE_ERRORS,
)
async def update_vehicle(
    *,
    session: SessionDep,
    org: deps.WriteVehicles,
    vehicle_id: UUID,
    body: s.VehicleChange,
) -> Any:
    result = await vehicles.update(session, org, vehicle_id, body)
    await session.commit()
    return result


@router.get(
    "/org/vehicles/{vehicle_id}/history",
    response_model=PaginatedResponse[s.VehicleEventPublic],
    status_code=200,
    summary="Read vehicle history",
    description="Lists changes to details and dates, blocks, releases and retirement.",
    operation_id="fleetVehicleHistory",
    responses=READ_ERRORS,
)
async def vehicle_history(
    *,
    session: SessionDep,
    org: deps.ReadVehicles,
    vehicle_id: UUID,
    paging: PaginationDep,
) -> Any:
    return await vehicles.history(session, org, vehicle_id, paging)


@router.get(
    "/org/vehicles/{vehicle_id}/check-list",
    response_model=s.CheckList,
    status_code=200,
    summary="Read the check list",
    description="Returns the current points for this kind of vehicle.",
    operation_id="fleetCheckList",
    responses=READ_ERRORS,
)
async def check_list(
    *, session: SessionDep, org: deps.ReadVehicles, vehicle_id: UUID
) -> Any:
    return await checks.checklist(session, org, vehicle_id)


@router.get(
    "/org/vehicles/{vehicle_id}/checks",
    response_model=PaginatedResponse[s.CheckPublic],
    status_code=200,
    summary="List vehicle checks",
    description="Includes late and failed checks.",
    operation_id="fleetListChecks",
    responses=READ_ERRORS,
)
async def list_checks(
    *,
    session: SessionDep,
    org: deps.ReadVehicles,
    vehicle_id: UUID,
    paging: PaginationDep,
) -> Any:
    return await checks.history(session, org, vehicle_id, paging)


@router.post(
    "/org/vehicles/{vehicle_id}/checks",
    response_model=s.CheckPublic,
    status_code=201,
    summary="Record a vehicle check",
    description="Answer every point on the current or previous list.",
    operation_id="fleetSubmitCheck",
    responses=WRITE_ERRORS,
)
async def submit_check(
    *, session: SessionDep, org: deps.Check, vehicle_id: UUID, body: s.CheckSend
) -> Any:
    result = await checks.submit(session, org, vehicle_id, body)
    await session.commit()
    return result


@router.post(
    "/org/vehicles/{vehicle_id}/block",
    response_model=s.VehicleEventPublic,
    status_code=200,
    summary="Block a vehicle",
    description="Returns the recorded vehicle event.",
    operation_id="fleetBlockVehicle",
    responses=WRITE_ERRORS,
)
async def block_vehicle(
    *, session: SessionDep, org: deps.Block, vehicle_id: UUID, body: s.PhoneReason
) -> Any:
    result = await vehicles.move(session, org, vehicle_id, "blocked", body)
    await session.commit()
    return result


@router.post(
    "/org/vehicles/{vehicle_id}/release",
    response_model=s.VehicleEventPublic,
    status_code=200,
    summary="Release a vehicle",
    description="Send the current block_id. Repairers since the last release must leave this step to someone else.",
    operation_id="fleetReleaseVehicle",
    responses=WRITE_ERRORS,
)
async def release_vehicle(
    *, session: SessionDep, org: deps.Release, vehicle_id: UUID, body: s.Release
) -> Any:
    result = await vehicles.move(session, org, vehicle_id, "released", body)
    await session.commit()
    return result


@router.post(
    "/org/vehicles/{vehicle_id}/retire",
    response_model=s.VehicleEventPublic,
    status_code=200,
    summary="Retire a vehicle",
    description="Returns the recorded vehicle event.",
    operation_id="fleetRetireVehicle",
    responses=WRITE_ERRORS,
)
async def retire_vehicle(
    *, session: SessionDep, org: deps.RetireVehicle, vehicle_id: UUID, body: s.Reason
) -> Any:
    result = await vehicles.move(session, org, vehicle_id, "retired", body)
    await session.commit()
    return result


@router.post(
    "/org/vehicles/{vehicle_id}/defects",
    response_model=s.DefectReportPublic,
    status_code=201,
    summary="Report a defect",
    description="Returns the original report. A safety defect blocks the vehicle.",
    operation_id="fleetReportDefect",
    responses=WRITE_ERRORS,
)
async def report_defect(
    *, session: SessionDep, org: deps.Report, vehicle_id: UUID, body: s.Report
) -> Any:
    result = await defects.report(session, org, vehicle_id, body)
    await session.commit()
    return result


@router.get(
    "/org/defects",
    response_model=PaginatedResponse[s.DefectPublic],
    status_code=200,
    summary="List defects",
    description="Includes repairs and work order replies.",
    operation_id="fleetListDefects",
    responses=READ_ERRORS,
)
async def list_defects(
    *,
    session: SessionDep,
    org: deps.ReadDefects,
    paging: PaginationDep,
    is_open: Annotated[bool | None, Query(alias="open")] = None,
    safety: bool | None = None,
    vehicle_id: UUID | None = None,
) -> Any:
    return await defects.search(
        session, org, paging, is_open=is_open, safety=safety, vehicle_id=vehicle_id
    )


@router.post(
    "/org/defects/{defect_id}/repair",
    response_model=s.DefectPublic,
    status_code=200,
    summary="Record a repair",
    description="This leaves any block in place.",
    operation_id="fleetRepairDefect",
    responses=WRITE_ERRORS,
)
async def repair_defect(
    *, session: SessionDep, org: deps.Repair, defect_id: UUID, body: s.Repair
) -> Any:
    result = await defects.repair(session, org, defect_id, body)
    await session.commit()
    return result


@router.post(
    "/org/defects/{defect_id}/work-order",
    response_model=s.DefectPublic,
    status_code=200,
    summary="Request a work order",
    description="An open defect may be submitted again after a refusal. Unavailable work orders return 409.",
    operation_id="fleetRequestOrder",
    responses=WRITE_ERRORS,
)
async def request_order(
    *, session: SessionDep, org: deps.Order, defect_id: UUID
) -> Any:
    result = await defects.order(session, org, defect_id)
    await session.commit()
    return result
