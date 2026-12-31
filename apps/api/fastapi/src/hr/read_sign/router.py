import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import date
from typing import Annotated, Any

from fastapi import APIRouter, File, Form, Query, UploadFile, status
from fastapi.responses import RedirectResponse
from pydantic import StringConstraints

from src.dependencies import CurrentUser, SessionDep
from src.exceptions import AppException
from src.hr.documents import service as documents_service
from src.hr.documents.models import EmployeeDocument
from src.hr.documents.schemas import DocumentUpload
from src.models import ApiError
from src.openapi_responses import AUTHENTICATED, NOT_FOUND, ResponseMap
from src.pagination import PaginationDep
from src.storage.service import StorageNotConfiguredError

from . import service
from .schemas import (
    MyReadSignList,
    MyReadSignPublic,
    ReadSignConfirmationList,
    ReadSignDocumentList,
    ReadSignDocumentPublic,
    ReadSignPublish,
    ReadSignReaderList,
    ReadSignRemindersPublic,
)

router = APIRouter(prefix="/hr", tags=["hr-read-sign"])

OrganisationId = Annotated[str, Query(min_length=1, max_length=100)]
DepartmentIds = Annotated[
    list[Annotated[str, StringConstraints(min_length=1, max_length=100)]],
    Form(
        default_factory=list,
        max_length=100,
        description="Departments whose staff must read it",
    ),
]
DocumentFile = Annotated[
    UploadFile,
    File(
        description="PDF or image, up to 25 MB",
        json_schema_extra={"maxLength": documents_service.MAX_DOCUMENT_BYTES},
    ),
]

REFUSED: ResponseMap = {
    400: {"model": ApiError, "description": "Rejected file, date or audience"},
    403: {"model": ApiError, "description": "Not allowed for this audience"},
    503: {"model": ApiError, "description": "Document storage is not configured"},
}
STALE: ResponseMap = {
    409: {"model": ApiError, "description": "Withdrawn, or replaced by a new version"}
}
REDIRECT: ResponseMap = {
    307: {"description": "Redirect to a short-lived download link"},
    503: {"model": ApiError, "description": "Document storage is not configured"},
}


async def _upload(file: UploadFile) -> DocumentUpload:
    return DocumentUpload(
        filename=file.filename or "document",
        content_type=file.content_type or "application/octet-stream",
        data=await file.read(documents_service.MAX_DOCUMENT_BYTES + 1),
    )


@asynccontextmanager
async def _stored_files() -> AsyncIterator[list[EmployeeDocument]]:
    try:
        async with documents_service.organisation_files() as files:
            yield files
    except StorageNotConfiguredError:
        raise AppException(
            "Document storage is not configured", status.HTTP_503_SERVICE_UNAVAILABLE
        ) from None


def _redirect(url: str) -> RedirectResponse:
    return RedirectResponse(
        url,
        status_code=status.HTTP_307_TEMPORARY_REDIRECT,
        headers={
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get(
    "/read-sign-documents",
    response_model=ReadSignDocumentList,
    status_code=status.HTTP_200_OK,
    summary="List documents staff must read and confirm",
    description="Newest version of each document that reaches a department in the caller's scope, with how many people there must read it and have confirmed.",
    responses={403: {"model": ApiError, "description": "Read and sign access denied"}},
)
async def read_read_sign_documents(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    pagination: PaginationDep,
    organisation_id: OrganisationId,
    include_withdrawn: bool = False,
) -> Any:
    return await service.list_documents(
        session=session,
        actor=current_user,
        organisation_id=organisation_id,
        include_withdrawn=include_withdrawn,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/read-sign-documents",
    response_model=ReadSignDocumentPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Put a document out to read and sign",
    description="Requires hr.read_sign.publish for every department asked, or organisation-wide for everyone. The staff concerned are told at once.",
    responses=REFUSED,
)
async def create_read_sign_document(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    file: DocumentFile,
    organisation_id: Annotated[str, Form(min_length=1, max_length=100)],
    title: Annotated[str, Form(min_length=1, max_length=255)],
    due_on: Annotated[date, Form()],
    everyone: Annotated[bool, Form()] = False,
    department_ids: DepartmentIds,
    change_note: Annotated[str | None, Form(max_length=1000)] = None,
) -> Any:
    async with _stored_files() as files:
        document = await service.create_document(
            session=session,
            actor=current_user,
            organisation_id=organisation_id,
            title=title,
            payload=ReadSignPublish(
                due_on=due_on,
                everyone=everyone,
                department_ids=department_ids,
                change_note=change_note,
            ),
            upload=await _upload(file),
            files=files,
        )
        await session.commit()
    return document


@router.post(
    "/read-sign-documents/{document_id}/versions",
    response_model=ReadSignDocumentPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Put out a new version",
    description="Requires hr.read_sign.publish for the whole audience, before and after. Everybody is asked again; earlier confirmations stay with the earlier version.",
    responses={**REFUSED, **NOT_FOUND, **STALE},
)
async def create_read_sign_version(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    document_id: uuid.UUID,
    file: DocumentFile,
    due_on: Annotated[date, Form()],
    everyone: Annotated[bool, Form()] = False,
    department_ids: DepartmentIds,
    change_note: Annotated[str | None, Form(max_length=1000)] = None,
) -> Any:
    async with _stored_files() as files:
        document = await service.create_version(
            session=session,
            actor=current_user,
            document_id=document_id,
            payload=ReadSignPublish(
                due_on=due_on,
                everyone=everyone,
                department_ids=department_ids,
                change_note=change_note,
            ),
            upload=await _upload(file),
            files=files,
        )
        await session.commit()
    return document


@router.post(
    "/read-sign-documents/{document_id}/withdraw",
    response_model=ReadSignDocumentPublic,
    status_code=status.HTTP_200_OK,
    summary="Withdraw a document",
    description="Requires hr.read_sign.withdraw for the whole audience. Nobody is asked any more; the confirmations stay.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def withdraw_read_sign_document(
    *, session: SessionDep, current_user: CurrentUser, document_id: uuid.UUID
) -> Any:
    document = await service.withdraw_document(
        session=session, actor=current_user, document_id=document_id
    )
    await session.commit()
    return document


@router.post(
    "/read-sign-documents/{document_id}/reminders",
    response_model=ReadSignRemindersPublic,
    status_code=status.HTTP_200_OK,
    summary="Remind the people who have not confirmed",
    description="Requires hr.read_sign.remind; reaches only people in the caller's scope. Nobody is told twice in 20 hours about one version.",
    responses={**AUTHENTICATED, **NOT_FOUND, **STALE},
)
async def create_read_sign_reminders(
    *, session: SessionDep, current_user: CurrentUser, document_id: uuid.UUID
) -> Any:
    reminders = await service.create_reminders(
        session=session, actor=current_user, document_id=document_id
    )
    await session.commit()
    return reminders


@router.get(
    "/read-sign-documents/{document_id}",
    response_model=ReadSignDocumentPublic,
    status_code=status.HTTP_200_OK,
    summary="Read one document with its newest version",
    description="For a holder of any read and sign key whose scope the newest version reaches. The counts need hr.read_sign.read, as in the list.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def read_read_sign_document(
    *, session: SessionDep, current_user: CurrentUser, document_id: uuid.UUID
) -> Any:
    return await service.read_document(
        session=session, actor=current_user, document_id=document_id
    )


@router.get(
    "/read-sign-documents/{document_id}/readers",
    response_model=ReadSignReaderList,
    status_code=status.HTTP_200_OK,
    summary="See who has confirmed the newest version",
    description="Requires hr.read_sign.read. People now employed in the audience and the caller's scope; those who have not confirmed come first.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def read_read_sign_readers(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    pagination: PaginationDep,
    document_id: uuid.UUID,
    waiting_only: bool = False,
) -> Any:
    return await service.list_readers(
        session=session,
        actor=current_user,
        document_id=document_id,
        waiting_only=waiting_only,
        page=pagination.page,
        size=pagination.size,
    )


@router.get(
    "/read-sign-documents/{document_id}/confirmations",
    response_model=ReadSignConfirmationList,
    status_code=status.HTTP_200_OK,
    summary="Read the confirmations of any version",
    description="Requires hr.read_sign.read. Name, time and the department at that time, of the newest version or of version_number, also of people who moved or left. Bounded by the departments in the caller's scope.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def read_read_sign_confirmations(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    pagination: PaginationDep,
    document_id: uuid.UUID,
    version_number: Annotated[int | None, Query(ge=1, le=1_000_000)] = None,
) -> Any:
    return await service.list_confirmations(
        session=session,
        actor=current_user,
        document_id=document_id,
        version_number=version_number,
        page=pagination.page,
        size=pagination.size,
    )


@router.get(
    "/read-sign-documents/{document_id}/download",
    response_class=RedirectResponse,
    status_code=status.HTTP_307_TEMPORARY_REDIRECT,
    summary="Download the newest version to follow up on it",
    description="For people who may see the document's follow-up. Does not count as opening it to confirm. Each download is audited.",
    responses={**REDIRECT, **NOT_FOUND},
)
async def download_read_sign_document(
    *, session: SessionDep, current_user: CurrentUser, document_id: uuid.UUID
) -> RedirectResponse:
    async with _stored_files():
        url = await service.read_file_url(
            session=session, actor=current_user, document_id=document_id
        )
    await session.commit()
    return _redirect(url)


@router.get(
    "/me/read-sign",
    response_model=MyReadSignList,
    status_code=status.HTTP_200_OK,
    summary="List the documents I must read and confirm",
    description="Newest versions meant for the caller's own department or for everyone; those waiting come first.",
    responses={403: {"model": ApiError, "description": "Organisation access denied"}},
)
async def read_my_read_sign_documents(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    pagination: PaginationDep,
    organisation_id: OrganisationId,
) -> Any:
    return await service.list_my_documents(
        session=session,
        actor=current_user,
        organisation_id=organisation_id,
        page=pagination.page,
        size=pagination.size,
    )


@router.get(
    "/me/read-sign/{version_id}/download",
    response_class=RedirectResponse,
    status_code=status.HTTP_307_TEMPORARY_REDIRECT,
    summary="Open a document I must read",
    description="Redirects to a short-lived download link and records the first time the caller opened this version.",
    responses={**REDIRECT, **NOT_FOUND, **STALE},
)
async def download_my_read_sign_document(
    *, session: SessionDep, current_user: CurrentUser, version_id: uuid.UUID
) -> RedirectResponse:
    async with _stored_files():
        url = await service.open_my_file(
            session=session, actor=current_user, version_id=version_id
        )
    await session.commit()
    return _redirect(url)


@router.post(
    "/me/read-sign/{version_id}/confirm",
    response_model=MyReadSignPublic,
    status_code=status.HTTP_200_OK,
    summary="Confirm that I have read and understood a document",
    description="Records the caller's account name and the time. The document must have been opened first; confirming again changes nothing.",
    responses={
        **AUTHENTICATED,
        **NOT_FOUND,
        409: {
            "model": ApiError,
            "description": "Not opened yet, no name on the account, or a newer version exists",
        },
    },
)
async def confirm_my_read_sign_document(
    *, session: SessionDep, current_user: CurrentUser, version_id: uuid.UUID
) -> Any:
    confirmed = await service.confirm_my_document(
        session=session, actor=current_user, version_id=version_id
    )
    await session.commit()
    return confirmed
