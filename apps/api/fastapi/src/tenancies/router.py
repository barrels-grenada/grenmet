"""Organisation-only airport tenancies (ADR-0067)."""

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Query, status
from pydantic import AfterValidator

from src.dependencies import SessionDep
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND
from src.pagination import PaginatedResponse, PaginationDep
from src.utils.text import refuse_nul

from . import dependencies as deps
from . import handovers, models, privacy, schemas, service

router = APIRouter(prefix="/tenancies/org", tags=["tenancies"])
READ_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}
WRITE_ERRORS = {**READ_ERRORS, **CONFLICT}
Search = Annotated[
    Annotated[str, AfterValidator(refuse_nul)] | None, Query(max_length=120)
]


def _listing(row: service.LeaseRow) -> schemas.TenancyListing:
    lease, unit_code, unit_name, company_name = row
    return schemas.TenancyListing(
        **schemas.TenancyPublic.model_validate(
            lease, from_attributes=True
        ).model_dump(),
        unit_code=unit_code,
        unit_name=unit_name,
        company_name=company_name,
    )


@router.get(
    "/units",
    response_model=PaginatedResponse[schemas.TenancyUnitListing],
    status_code=status.HTTP_200_OK,
    summary="List units",
    description="Search code, name, location or the company occupying the unit today.",
    operation_id="tenanciesListUnits",
    responses=READ_ERRORS,
)
async def list_units(
    *,
    session: SessionDep,
    org: deps.UnitReader,
    pagination: PaginationDep,
    q: Search = None,
) -> Any:
    rows, count = await service.units(session, org.organisation_id, pagination, q)
    return PaginatedResponse(
        data=[
            schemas.TenancyUnitListing(
                **schemas.TenancyUnitPublic.model_validate(
                    unit, from_attributes=True
                ).model_dump(),
                present_tenant=company,
            )
            for unit, company in rows
        ],
        count=count,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/units",
    response_model=schemas.TenancyUnitPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Register a unit",
    description="Add a record for the airport space.",
    operation_id="tenanciesCreateUnit",
    responses=WRITE_ERRORS,
)
async def create_unit(
    *, session: SessionDep, org: deps.UnitCreator, payload: schemas.TenancyUnitInput
) -> Any:
    row = await service.save_unit(session, org.organisation_id, payload)
    await session.commit()
    return row


@router.put(
    "/units/{unit_id}",
    response_model=schemas.TenancyUnitPublic,
    status_code=status.HTTP_200_OK,
    summary="Update a unit",
    description="Replace the details of the airport space.",
    operation_id="tenanciesUpdateUnit",
    responses=WRITE_ERRORS,
)
async def update_unit(
    *,
    session: SessionDep,
    org: deps.UnitEditor,
    unit_id: uuid.UUID,
    payload: schemas.TenancyUnitInput,
) -> Any:
    row = await service.save_unit(session, org.organisation_id, payload, unit_id)
    await session.commit()
    return row


@router.delete(
    "/units/{unit_id}",
    response_model=None,
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete an unused unit",
    description="A unit with any tenancy history must be retained.",
    operation_id="tenanciesDeleteUnit",
    responses=WRITE_ERRORS,
)
async def delete_unit(
    *, session: SessionDep, org: deps.UnitRemover, unit_id: uuid.UUID
) -> None:
    await service.delete_unit(session, org.organisation_id, unit_id)
    await session.commit()


@router.get(
    "/tenants",
    response_model=PaginatedResponse[schemas.TenancyTenantPublic],
    status_code=status.HTTP_200_OK,
    summary="List tenants",
    description="Search company names and business activities.",
    operation_id="tenanciesListTenants",
    responses=READ_ERRORS,
)
async def list_tenants(
    *,
    session: SessionDep,
    org: deps.TenantReader,
    pagination: PaginationDep,
    q: Search = None,
) -> Any:
    rows, count = await service.tenants(session, org.organisation_id, pagination, q)
    return PaginatedResponse(
        data=[
            schemas.TenancyTenantPublic.model_validate(row, from_attributes=True)
            for row in rows
        ],
        count=count,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/tenants",
    response_model=schemas.TenancyTenantPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Register a tenant",
    description="Add a record for the company renting space.",
    operation_id="tenanciesCreateTenant",
    responses=WRITE_ERRORS,
)
async def create_tenant(
    *, session: SessionDep, org: deps.TenantCreator, payload: schemas.TenancyTenantInput
) -> Any:
    row = await service.save_tenant(session, org.organisation_id, payload)
    await session.commit()
    return row


@router.put(
    "/tenants/{tenant_id}",
    response_model=schemas.TenancyTenantPublic,
    status_code=status.HTTP_200_OK,
    summary="Update a tenant",
    description="Replace the details of the company renting space.",
    operation_id="tenanciesUpdateTenant",
    responses=WRITE_ERRORS,
)
async def update_tenant(
    *,
    session: SessionDep,
    org: deps.TenantEditor,
    tenant_id: uuid.UUID,
    payload: schemas.TenancyTenantInput,
) -> Any:
    row = await service.save_tenant(session, org.organisation_id, payload, tenant_id)
    await session.commit()
    return row


@router.get(
    "/leases",
    response_model=PaginatedResponse[schemas.TenancyListing],
    status_code=status.HTTP_200_OK,
    summary="List tenancies",
    description="Search units and companies. Expiry and insurance filters select active and ending tenancies; the expiry filter includes those past their end date.",
    operation_id="tenanciesListLeases",
    responses=READ_ERRORS,
)
async def list_leases(
    *,
    session: SessionDep,
    org: deps.LeaseReader,
    pagination: PaginationDep,
    q: Search = None,
    state: models.TenancyStatus | None = None,
    ending_in_days: Annotated[int | None, Query(ge=0, le=36500)] = None,
    uninsured: bool = False,
) -> Any:
    rows, count = await service.leases(
        session, org.organisation_id, pagination, q, state, ending_in_days, uninsured
    )
    return PaginatedResponse(
        data=[_listing(row) for row in rows],
        count=count,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/leases",
    response_model=schemas.TenancyPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Draft a tenancy",
    description="The end date is the first day available to another tenancy.",
    operation_id="tenanciesCreateLease",
    responses=WRITE_ERRORS,
)
async def create_lease(
    *, session: SessionDep, org: deps.LeaseCreator, payload: schemas.TenancyCreate
) -> Any:
    row = await service.create_lease(session, org.organisation_id, payload)
    await session.commit()
    return row


@router.get(
    "/leases/{tenancy_id}",
    response_model=schemas.TenancyListing,
    status_code=status.HTTP_200_OK,
    summary="Read a tenancy",
    description="Get dates, parties, notice period and current status.",
    operation_id="tenanciesGetLease",
    responses=READ_ERRORS,
)
async def get_lease(
    *, session: SessionDep, org: deps.LeaseReader, tenancy_id: uuid.UUID
) -> Any:
    return _listing(await service.lease(session, org.organisation_id, tenancy_id))


@router.post(
    "/leases/{tenancy_id}/activate",
    response_model=schemas.TenancyPublic,
    status_code=status.HTTP_200_OK,
    summary="Activate a tenancy",
    description="Reserve the dates of a draft on an available unit.",
    operation_id="tenanciesActivateLease",
    responses=WRITE_ERRORS,
)
async def activate_lease(
    *, session: SessionDep, org: deps.LeaseActivator, tenancy_id: uuid.UUID
) -> Any:
    row = await service.move(
        session, org.organisation_id, tenancy_id, models.TenancyStatus.ACTIVE
    )
    await session.commit()
    return row


@router.post(
    "/leases/{tenancy_id}/notice",
    response_model=schemas.TenancyPublic,
    status_code=status.HTTP_200_OK,
    summary="Give notice",
    description="Mark an active tenancy as ending. Its dates remain reserved.",
    operation_id="tenanciesGiveNoticeLease",
    responses=WRITE_ERRORS,
)
async def give_notice_lease(
    *, session: SessionDep, org: deps.LeaseNotifier, tenancy_id: uuid.UUID
) -> Any:
    row = await service.move(
        session, org.organisation_id, tenancy_id, models.TenancyStatus.ENDING
    )
    await session.commit()
    return row


@router.post(
    "/leases/{tenancy_id}/end",
    response_model=schemas.TenancyPublic,
    status_code=status.HTTP_200_OK,
    summary="End a tenancy",
    description="Close after notice. A reason is required if any items are still out.",
    operation_id="tenanciesEndLease",
    responses=WRITE_ERRORS,
)
async def end_lease(
    *,
    session: SessionDep,
    org: deps.LeaseCloser,
    tenancy_id: uuid.UUID,
    payload: schemas.TenancyEnd | None = None,
) -> Any:
    row = await service.move(
        session,
        org.organisation_id,
        tenancy_id,
        models.TenancyStatus.ENDED,
        payload.reason if payload else None,
    )
    await session.commit()
    return row


@router.get(
    "/leases/{tenancy_id}/attachments",
    response_model=PaginatedResponse[schemas.TenancyDocumentPublic],
    status_code=status.HTTP_200_OK,
    summary="List tenancy documents",
    description="Read private upload references and expiry dates.",
    operation_id="tenanciesListDocuments",
    responses=READ_ERRORS,
)
async def list_documents(
    *,
    session: SessionDep,
    org: deps.DocumentReader,
    tenancy_id: uuid.UUID,
    pagination: PaginationDep,
) -> Any:
    rows, count = await service.documents(
        session, org.organisation_id, tenancy_id, pagination
    )
    return PaginatedResponse(
        data=[
            schemas.TenancyDocumentPublic.model_validate(row, from_attributes=True)
            for row in rows
        ],
        count=count,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/leases/{tenancy_id}/attachments",
    response_model=schemas.TenancyDocumentPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Attach a document",
    description="Use a completed tenancy-document upload from this organisation.",
    operation_id="tenanciesAttachDocument",
    responses=WRITE_ERRORS,
)
async def attach_document(
    *,
    session: SessionDep,
    org: deps.DocumentWriter,
    tenancy_id: uuid.UUID,
    payload: schemas.TenancyDocumentCreate,
) -> Any:
    row = await service.attach(session, org.organisation_id, tenancy_id, payload)
    await session.commit()
    return row


@router.get(
    "/templates",
    response_model=PaginatedResponse[schemas.TenancyTemplatePublic],
    status_code=status.HTTP_200_OK,
    summary="List handover templates",
    description="Choose an area and item list for move-in.",
    operation_id="tenanciesListTemplates",
    responses=READ_ERRORS,
)
async def list_templates(
    *, session: SessionDep, org: deps.TemplateReader, pagination: PaginationDep
) -> Any:
    rows, count = await handovers.templates(session, org.organisation_id, pagination)
    return PaginatedResponse(
        data=[
            schemas.TenancyTemplatePublic.model_validate(row, from_attributes=True)
            for row in rows
        ],
        count=count,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/templates",
    response_model=schemas.TenancyTemplatePublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create a handover template",
    description="Store an ordered list of items per area.",
    operation_id="tenanciesCreateTemplate",
    responses=WRITE_ERRORS,
)
async def create_template(
    *,
    session: SessionDep,
    org: deps.TemplateCreator,
    payload: schemas.TenancyTemplateCreate,
) -> Any:
    row = await handovers.create_template(session, org.organisation_id, payload)
    await session.commit()
    return row


@router.get(
    "/leases/{tenancy_id}/handovers",
    response_model=list[schemas.TenancyHandoverPublic],
    status_code=status.HTTP_200_OK,
    summary="Read handover checks",
    description="Move-out includes each previous condition and note.",
    operation_id="tenanciesListHandovers",
    responses=READ_ERRORS,
)
async def list_handovers(
    *, session: SessionDep, org: deps.CheckReader, tenancy_id: uuid.UUID
) -> Any:
    return await handovers.for_lease(session, org.organisation_id, tenancy_id)


@router.post(
    "/handovers",
    response_model=schemas.TenancyHandoverPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Start a handover",
    description="Move-in uses an organisation template. Move-out follows the signed move-in.",
    operation_id="tenanciesStartHandover",
    responses=WRITE_ERRORS,
)
async def start_handover(
    *,
    session: SessionDep,
    org: deps.CheckCreator,
    payload: schemas.TenancyHandoverCreate,
) -> Any:
    row = await handovers.start(session, org.organisation_id, payload)
    await session.commit()
    return row


@router.put(
    "/handovers/{check_id}",
    response_model=schemas.TenancyHandoverPublic,
    status_code=status.HTTP_200_OK,
    summary="Record handover conditions",
    description="Supply observations in template order before signing.",
    operation_id="tenanciesUpdateHandover",
    responses=WRITE_ERRORS,
)
async def update_handover(
    *,
    session: SessionDep,
    org: deps.CheckEditor,
    check_id: uuid.UUID,
    payload: schemas.TenancyHandoverUpdate,
) -> Any:
    row = await handovers.record(session, org.organisation_id, check_id, payload)
    await session.commit()
    return row


@router.post(
    "/handovers/{check_id}/confirm",
    response_model=schemas.TenancyHandoverPublic,
    status_code=status.HTTP_200_OK,
    summary="Sign a handover",
    description="Record two signatories and lock the completed check.",
    operation_id="tenanciesSignHandover",
    responses=WRITE_ERRORS,
)
async def sign_handover(
    *,
    session: SessionDep,
    org: deps.CheckSigner,
    check_id: uuid.UUID,
    payload: schemas.TenancySignatures,
) -> Any:
    row = await handovers.sign(session, org.organisation_id, check_id, payload)
    await session.commit()
    return row


@router.get(
    "/leases/{tenancy_id}/items",
    response_model=PaginatedResponse[schemas.TenancyItemPublic],
    status_code=status.HTTP_200_OK,
    summary="List keys and equipment",
    description="Use outstanding to see only unreturned items.",
    operation_id="tenanciesListItems",
    responses=READ_ERRORS,
)
async def list_items(
    *,
    session: SessionDep,
    org: deps.ItemReader,
    tenancy_id: uuid.UUID,
    pagination: PaginationDep,
    outstanding: bool = False,
) -> Any:
    rows, count = await service.items(
        session, org.organisation_id, tenancy_id, pagination, outstanding
    )
    return PaginatedResponse(
        data=[
            schemas.TenancyItemPublic.model_validate(row, from_attributes=True)
            for row in rows
        ],
        count=count,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/items",
    response_model=schemas.TenancyItemPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Issue keys or equipment",
    description="Record a handout for an active or ending tenancy. A number that is still out anywhere in the organisation is refused with 409.",
    operation_id="tenanciesIssueItem",
    responses=WRITE_ERRORS,
)
async def issue_item(
    *, session: SessionDep, org: deps.ItemIssuer, payload: schemas.TenancyItemCreate
) -> Any:
    row = await service.issue_item(session, org.organisation_id, payload)
    await session.commit()
    return row


@router.post(
    "/items/{item_id}/return",
    response_model=schemas.TenancyItemPublic,
    status_code=status.HTTP_200_OK,
    summary="Record a return",
    description="Mark the full quantity returned, including after the tenancy ends.",
    operation_id="tenanciesReturnItem",
    responses=WRITE_ERRORS,
)
async def return_item(
    *, session: SessionDep, org: deps.ItemReceiver, item_id: uuid.UUID
) -> Any:
    row = await service.return_item(session, org.organisation_id, item_id)
    await session.commit()
    return row


@router.post(
    "/people/export",
    response_model=schemas.TenancyPersonExport,
    status_code=status.HTTP_200_OK,
    summary="Export what is held about a contact",
    description="Contact entries with the email in the body, and the handovers signed and items held under the same name for that tenant. Check who is asking first. The export is audited without the address.",
    operation_id="tenanciesExportPerson",
    responses=READ_ERRORS,
)
async def export_person(
    *,
    session: SessionDep,
    org: deps.PersonExporter,
    payload: schemas.TenancyPersonLookup,
) -> schemas.TenancyPersonExport:
    found = await privacy.export_person(
        session, org.organisation_id, str(payload.email), actor_id=org.user.id
    )
    await session.commit()
    return found
