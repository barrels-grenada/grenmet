"""One stored form for one opened form, however often it is sent (ADR-0026)."""

import uuid
from collections.abc import Awaitable, Callable
from typing import Protocol

from fastapi import status
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import idempotency
from src.auth.models import User
from src.auth.policy import require_permission
from src.exceptions import AppException
from src.staff.models import Department

ERROR_FORM_ALREADY_SENT = (
    "This form was already sent, with other answers. Look at what you sent, "
    "or open the form again to send a new one"
)
ERROR_FORM_BEING_SAVED = "This form is still being saved. Wait a moment and send again"


class FormAlreadySentError(AppException):
    def __init__(self) -> None:
        super().__init__(ERROR_FORM_ALREADY_SENT, status.HTTP_409_CONFLICT)


class FormBeingSavedError(AppException):
    def __init__(self) -> None:
        super().__init__(ERROR_FORM_BEING_SAVED, status.HTTP_409_CONFLICT)


class FiledForm(Protocol):
    id: uuid.UUID


async def file_once[T: FiledForm](
    session: AsyncSession,
    *,
    model: type[T],
    actor: User,
    permission_key: str,
    department_id: str,
    key: str | None,
    payload: BaseModel,
    create: Callable[[], Awaitable[T]],
) -> T:
    """Create the form, or return the one that this key already created.

    ``create`` must not commit: the caller does, so that the form and the key are
    stored together. The key belongs to the actor: from somebody else, or with
    other answers, it is refused and shows nothing. Only the form's id is kept with
    the key, never its answers. ``permission_key`` is also asked for a form that was
    stored before, when ``create`` does not run.
    """
    require_permission(current_user=actor, permission_key=permission_key)
    organisation_id = (
        await session.scalar(
            select(Department.organisation_id).where(Department.id == department_id)
        )
        if key
        else None
    )
    if key is None or organisation_id is None:
        return await create()

    async def handler() -> idempotency.HandlerResult:
        form = await create()
        return status.HTTP_201_CREATED, {"id": str(form.id)}

    try:
        result = await idempotency.run_idempotent(
            session,
            scope=f"hr.{model.__name__}",
            organisation_id=organisation_id,
            key=key,
            request_body={
                "actor": str(actor.id),
                "form": payload.model_dump(mode="json"),
            },
            handler=handler,
        )
    except idempotency.IdempotencyKeyReuseError as error:
        raise FormAlreadySentError from error
    except idempotency.IdempotencyInProgressError as error:
        raise FormBeingSavedError from error
    form = await session.get(model, uuid.UUID(result.body["id"]))
    if form is None:  # Sent, then removed.
        raise FormAlreadySentError
    return form
