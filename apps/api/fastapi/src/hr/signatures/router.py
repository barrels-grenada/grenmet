import uuid
from typing import Annotated

from fastapi import APIRouter, Query, Response

from src.dependencies import CurrentUser, SessionDep
from src.hr.filenames import blank_filename, signed_document_filename
from src.models import ApiError
from src.pagination import PaginationDep
from src.utils.pdf_response import PDF_HEADERS_DOC, pdf_response

from . import service
from .models import SavedSignature
from .schemas import (
    BlankFormType,
    SignatureInput,
    SignaturePublic,
    SignedDocumentList,
    SignedDocumentPublic,
)

router = APIRouter(prefix="/hr", tags=["hr-signatures"])


@router.get(
    "/signature/me",
    response_model=SignaturePublic | None,
    status_code=200,
    summary="Read my saved signature",
    description="Returns only the authenticated user's saved signature.",
    responses={
        401: {"model": ApiError, "description": "Authentication required"},
        400: {"model": ApiError, "description": "Invalid signature"},
    },
)
async def read_my_signature(
    *, session: SessionDep, current_user: CurrentUser, response: Response
) -> SignaturePublic | None:
    response.headers["Cache-Control"] = "private, no-store"
    saved = await session.get(SavedSignature, current_user.id)
    return service.public_signature(saved) if saved else None


@router.put(
    "/signature/me",
    response_model=SignaturePublic,
    status_code=200,
    summary="Save my signature",
    description="Creates or replaces your private PNG signature. Previously signed documents remain unchanged.",
    responses={
        401: {"model": ApiError, "description": "Authentication required"},
        400: {"model": ApiError, "description": "Invalid signature"},
    },
)
async def save_my_signature(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    payload: SignatureInput,
    response: Response,
) -> SignaturePublic:
    response.headers["Cache-Control"] = "private, no-store"
    return service.public_signature(
        await service.save_signature(session, current_user, payload.image_data_url)
    )


@router.delete(
    "/signature/me",
    response_model=None,
    status_code=204,
    summary="Delete my saved signature",
    description="Deletes the reusable signature, retaining existing signed documents.",
    responses={
        401: {"model": ApiError, "description": "Authentication required"},
        400: {"model": ApiError, "description": "Invalid signature"},
    },
)
async def delete_my_signature(
    *, session: SessionDep, current_user: CurrentUser
) -> None:
    await service.delete_signature(session, current_user)


@router.get(
    "/signed-documents/me",
    response_model=SignedDocumentList,
    status_code=200,
    summary="List my signed documents",
    description="Lists permanent signed submissions you signed or that concern you.",
    responses={
        401: {"model": ApiError, "description": "Authentication required"},
        400: {"model": ApiError, "description": "Invalid signature"},
    },
)
async def read_my_signed_documents(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    pagination: PaginationDep,
    response: Response,
    entity_type: Annotated[
        str | None,
        Query(
            max_length=60,
            description="Only documents for this form type, e.g. leave_request or timesheet.",
        ),
    ] = None,
) -> SignedDocumentList:
    response.headers["Cache-Control"] = "private, no-store"
    rows, count = await service.list_documents(
        session,
        current_user,
        pagination.skip,
        pagination.limit,
        entity_type=entity_type,
    )
    return SignedDocumentList(
        data=[
            SignedDocumentPublic.model_validate(row, from_attributes=True)
            for row in rows
        ],
        count=count,
    )


@router.get(
    "/signed-documents/{document_id}/pdf",
    response_model=None,
    status_code=200,
    summary="Download a signed HR document",
    description="Returns the original PDF to its signer, subject, or an HR document reader with scope over the subject. The download file name is human and dated, for example 'Leave Application - Ana Smith - 2026-10-23.pdf'.",
    responses={
        200: {
            "content": {"application/pdf": {}},
            "description": "Original signed PDF",
            "headers": {
                "Content-Disposition": {
                    "description": "Attachment with a human, dated file name (ASCII filename plus RFC 6266 filename*).",
                    "schema": {"type": "string"},
                }
            },
        },
        403: {"model": ApiError, "description": "Not allowed"},
        404: {"model": ApiError, "description": "Not found"},
    },
)
async def download_signed_document(
    *, session: SessionDep, current_user: CurrentUser, document_id: uuid.UUID
) -> Response:
    record = await service.get_document(session, current_user, document_id)
    return pdf_response(
        record.pdf,
        signed_document_filename(
            record.entity_type,
            record.signer_name,
            record.signed_at,
            record.revision,
        ),
        "attachment",
    )


@router.get(
    "/forms/{form_type}/blank-pdf",
    operation_id="hrGetBlankFormPdf",
    response_model=None,
    response_class=Response,
    status_code=200,
    summary="Download a blank form for printing",
    description="The empty GAA sheet for a form, to fill in by hand. Requires the permission that files that form, and department_id must be the department you work in. Stores nothing.",
    responses={
        200: {
            "content": {"application/pdf": {}},
            "description": "Blank PDF form",
            "headers": PDF_HEADERS_DOC,
        },
        401: {"model": ApiError, "description": "Authentication required"},
        403: {"model": ApiError, "description": "Permission or department mismatch"},
        404: {"model": ApiError, "description": "Department not found"},
    },
)
async def download_blank_form(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    form_type: BlankFormType,
    department_id: Annotated[str, Query(max_length=100)],
) -> Response:
    pdf = await service.blank_form_pdf(session, current_user, form_type, department_id)
    return pdf_response(pdf, blank_filename(form_type.value))
