"""Organisation-only airport tenancies (ADR-0067)."""

import uuid
from collections.abc import Awaitable, Callable
from typing import Annotated, Any

from fastapi import APIRouter, Query, Response, status
from pydantic import AfterValidator

from src import idempotency
from src.dependencies import SessionDep
from src.idempotency import OptionalIdempotencyKey
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND
from src.organisations import grants
from src.organisations.dependencies import OrgContext
from src.pagination import PaginatedResponse, PaginationDep
from src.utils.text import refuse_nul

from . import dependencies as deps
from . import handovers, models, people, privacy, schemas, service

router = APIRouter(prefix="/tenancies/org", tags=["tenancies"])
READ_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}
WRITE_ERRORS = {**READ_ERRORS, **CONFLICT}
Search = Annotated[
    Annotated[str, AfterValidator(refuse_nul)] | None, Query(max_length=120)
]


async def _may_read_leases(session: SessionDep, org: OrgContext) -> bool:
    return await grants.has_org_permission(
        session, membership=org.membership, permission_key="tenancies.leases.read"
    )


async def _once[Record: (models.Tenancy, models.IssuedItem)](
    session: SessionDep,
    response: Response,
    org: OrgContext,
    key: str | None,
    payload: schemas.TenancyInput,
    model: type[Record],
    make: Callable[[], Awaitable[Record]],
) -> Record | schemas.TenancyPublic:
    """Make the record once per person and key. Keep only its id for a replay."""
    if key is None:
        row = await make()
        await session.commit()
        return row

    async def handler() -> idempotency.HandlerResult:
        return status.HTTP_201_CREATED, {"id": str((await make()).id)}

    result = await idempotency.run_idempotent(
        session,
        scope=f"tenancies.{model.__tablename__}:{org.user.id}",
        organisation_id=org.organisation_id,
        key=key,
        request_body=payload.model_dump(mode="json"),
        handler=handler,
    )
    if result.replayed:
        response.headers["Idempotency-Replayed"] = "true"
    row = await service.get(
        session, model, org.organisation_id, uuid.UUID(result.body["id"])
    )
    answer: Record | schemas.TenancyPublic = row
    if (
        result.replayed
        and isinstance(payload, schemas.TenancyCreate)
        and not await _may_read_leases(session, org)
    ):
        answer = schemas.TenancyPublic(
            **payload.model_dump(),
            id=row.id,
            status=models.TenancyStatus.DRAFT,
            end_reason=None,
            ended_on=None,
        )
    await session.commit()
    return answer


def _contacts(row: models.Tenant) -> schemas.TenancyContacts:
    return schemas.TenancyContacts(
        revision=row.contact_revision,
        contacts=[schemas.TenancyContact.model_validate(c) for c in row.contacts],
    )


def _listing(row: service.LeaseRow) -> schemas.TenancyListing:
    lease, unit_code, unit_name, company_name, insured = row
    return schemas.TenancyListing(
        **schemas.TenancyPublic.model_validate(
            lease, from_attributes=True
        ).model_dump(),
        unit_code=unit_code,
        unit_name=unit_name,
        company_name=company_name,
        insured=insured,
    )


@router.get(
    "/me",
    response_model=schemas.TenancyMe,
    status_code=status.HTTP_200_OK,
    summary="What the signed-in person may do here",
    description="The tenancy keys held now, and the name on the account to fill in a confirmation.",
    operation_id="tenanciesGetMe",
    responses=READ_ERRORS,
)
async def read_me(*, session: SessionDep, org: deps.Holder) -> Any:
    return await people.me(session, org)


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
    unit_id: uuid.UUID | None = None,
) -> Any:
    rows, count = await service.units(
        session, org.organisation_id, pagination, q, unit_id=unit_id
    )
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
    description="Replaces the unit, or changes only the edited fields when seen is supplied. A stale edit returns 409.",
    operation_id="tenanciesUpdateUnit",
    responses=WRITE_ERRORS,
)
async def update_unit(
    *,
    session: SessionDep,
    org: deps.UnitEditor,
    unit_id: uuid.UUID,
    payload: schemas.TenancyUnitUpdate,
) -> Any:
    row = await service.update_unit(session, org.organisation_id, unit_id, payload)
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
    tenant_id: uuid.UUID | None = None,
) -> Any:
    rows, count = await service.tenants(
        session, org.organisation_id, pagination, q, tenant_id=tenant_id
    )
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
    description="Replaces the company, or changes only the edited fields when seen is supplied. A stale edit returns 409.",
    operation_id="tenanciesUpdateTenant",
    responses=WRITE_ERRORS,
)
async def update_tenant(
    *,
    session: SessionDep,
    org: deps.TenantEditor,
    tenant_id: uuid.UUID,
    payload: schemas.TenancyTenantUpdate,
) -> Any:
    row = await service.update_tenant(session, org.organisation_id, tenant_id, payload)
    await session.commit()
    return row


@router.get(
    "/tenants/{tenant_id}/contacts",
    response_model=schemas.TenancyContacts,
    status_code=status.HTTP_200_OK,
    summary="Read a company's contacts",
    description="The contact people and the revision to send back when you change them.",
    operation_id="tenanciesGetContacts",
    responses=READ_ERRORS,
)
async def get_contacts(
    *, session: SessionDep, org: deps.ContactReader, tenant_id: uuid.UUID
) -> Any:
    return _contacts(
        await service.get(session, models.Tenant, org.organisation_id, tenant_id)
    )


@router.put(
    "/tenants/{tenant_id}/contacts",
    response_model=schemas.TenancyContacts,
    status_code=status.HTTP_200_OK,
    summary="Replace a company's contacts",
    description="Send the whole list with the revision you read. 409 when it changed since, also because a person deleted their account.",
    operation_id="tenanciesUpdateContacts",
    responses=WRITE_ERRORS,
)
async def update_contacts(
    *,
    session: SessionDep,
    org: deps.ContactEditor,
    tenant_id: uuid.UUID,
    payload: schemas.TenancyContacts,
) -> Any:
    row = await service.save_contacts(session, org.organisation_id, tenant_id, payload)
    await session.commit()
    return _contacts(row)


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
    description="The end date is the first day available to another tenancy. The same draft sent again with the same Idempotency-Key answers the first one.",
    operation_id="tenanciesCreateLease",
    responses=WRITE_ERRORS,
)
async def create_lease(
    *,
    session: SessionDep,
    response: Response,
    org: deps.LeaseCreator,
    payload: schemas.TenancyCreate,
    idempotency_key: OptionalIdempotencyKey,
) -> Any:
    async def draft() -> models.Tenancy:
        return await service.create_lease(session, org.organisation_id, payload)

    return await _once(
        session, response, org, idempotency_key, payload, models.Tenancy, draft
    )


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
    description="Close after notice. A reason is required if any items are still out; otherwise send an empty object.",
    operation_id="tenanciesEndLease",
    responses=WRITE_ERRORS,
)
async def end_lease(
    *,
    session: SessionDep,
    org: deps.LeaseCloser,
    tenancy_id: uuid.UUID,
    payload: schemas.TenancyEnd,
) -> Any:
    row = await service.move(
        session,
        org.organisation_id,
        tenancy_id,
        models.TenancyStatus.ENDED,
        payload.reason,
    )
    await session.commit()
    return row


@router.get(
    "/leases/{tenancy_id}/attachments",
    response_model=PaginatedResponse[schemas.TenancyDocumentPublic],
    status_code=status.HTTP_200_OK,
    summary="List tenancy documents",
    description="Private upload references and end dates. A withdrawn document stays on the list with its reason.",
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
    description="Use a completed tenancy-document upload from this organisation. An insurance end more than five years ahead is refused.",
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


@router.post(
    "/leases/{tenancy_id}/attachments/{document_id}/withdraw",
    response_model=schemas.TenancyDocumentPublic,
    status_code=status.HTTP_200_OK,
    summary="Withdraw a document",
    description="Mark a wrong document as withdrawn, with a reason. It stays visible and no longer counts as insurance.",
    operation_id="tenanciesWithdrawDocument",
    responses=WRITE_ERRORS,
)
async def withdraw_document(
    *,
    session: SessionDep,
    org: deps.DocumentWithdrawer,
    tenancy_id: uuid.UUID,
    document_id: uuid.UUID,
    payload: schemas.TenancyReason,
) -> Any:
    row = await service.withdraw(
        session, org.organisation_id, tenancy_id, document_id, payload.reason
    )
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
    rows = await handovers.for_lease(session, org.organisation_id, tenancy_id)
    return await handovers.shown(session, rows)


@router.post(
    "/handovers",
    response_model=schemas.TenancyHandoverPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Start a handover",
    description="Move-in uses an organisation template. Move-out follows the confirmed move-in.",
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
    return (await handovers.shown(session, [row]))[0]


@router.put(
    "/handovers/{check_id}",
    response_model=schemas.TenancyHandoverPublic,
    status_code=status.HTTP_200_OK,
    summary="Record handover conditions",
    description="Supply observations in template order. If you send the revision, a newer check returns 409. Each save raises the revision.",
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
    row = await handovers.record(
        session, org.organisation_id, check_id, payload, org.user.id
    )
    await session.commit()
    return (await handovers.shown(session, [row]))[0]


@router.post(
    "/handovers/{check_id}/confirm",
    response_model=schemas.TenancyHandoverPublic,
    status_code=status.HTTP_200_OK,
    summary="Confirm a handover",
    description="Records the names of both sides and your account, and locks the check. Send the revision you read. 409 when it changed since, or when you recorded the conditions last.",
    operation_id="tenanciesConfirmHandover",
    responses=WRITE_ERRORS,
)
async def confirm_handover(
    *,
    session: SessionDep,
    org: deps.CheckConfirmer,
    check_id: uuid.UUID,
    payload: schemas.TenancyHandoverConfirm,
) -> Any:
    row = await handovers.confirm(
        session, org.organisation_id, check_id, payload, org.user.id
    )
    await session.commit()
    return (await handovers.shown(session, [row]))[0]


@router.get(
    "/leases/{tenancy_id}/items",
    response_model=PaginatedResponse[schemas.TenancyItemPublic],
    status_code=status.HTTP_200_OK,
    summary="List keys and equipment",
    description="Use outstanding to see only what is out: neither returned nor lost.",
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
    description="Record a handout for an active or ending tenancy. A number that is still out or lost anywhere in the organisation is refused with 409. The same handout sent again with the same Idempotency-Key answers the first one.",
    operation_id="tenanciesIssueItem",
    responses=WRITE_ERRORS,
)
async def issue_item(
    *,
    session: SessionDep,
    response: Response,
    org: deps.ItemIssuer,
    payload: schemas.TenancyItemCreate,
    idempotency_key: OptionalIdempotencyKey,
) -> Any:
    async def issue() -> models.IssuedItem:
        return await service.issue_item(session, org.organisation_id, payload)

    return await _once(
        session, response, org, idempotency_key, payload, models.IssuedItem, issue
    )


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
    "/items/{item_id}/lost",
    response_model=schemas.TenancyItemPublic,
    status_code=status.HTTP_200_OK,
    summary="Record a loss",
    description="Needs a reason. The number stays taken. An item that is found later is returned as usual.",
    operation_id="tenanciesLoseItem",
    responses=WRITE_ERRORS,
)
async def lose_item(
    *,
    session: SessionDep,
    org: deps.ItemLossReporter,
    item_id: uuid.UUID,
    payload: schemas.TenancyReason,
) -> Any:
    row = await service.lose_item(session, org.organisation_id, item_id, payload.reason)
    await session.commit()
    return row


@router.post(
    "/people/export",
    response_model=schemas.TenancyPersonExport,
    status_code=status.HTTP_200_OK,
    summary="Export what is held about a contact",
    description="Contact entries with the email in the body, and the handovers and items recorded under the same name for that company. Add the name to find a person who is no longer a contact. Needs a session that passed two-step sign-in. Check who is asking first. The export is audited without the address or the name.",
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
        session, org.organisation_id, payload, actor_id=org.user.id
    )
    await session.commit()
    return found
