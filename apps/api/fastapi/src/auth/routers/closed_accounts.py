"""Restore a closed account, or have it wiped before its final date (#5140).

Public: the person is signed out everywhere. What proves who asks is in
``src/auth/closed_accounts.py``. These routes work whether or not the
``account-restore`` switch is on, so nobody loses an account that is already closed."""

from typing import Any

from fastapi import APIRouter, Response
from starlette.requests import Request

from src.auth import closed_accounts
from src.auth.closed_account_schemas import (
    ClosedAccountCheck,
    ClosedAccountCodeStart,
    ClosedAccountPublic,
    ClosedAccountRestore,
    ClosedAccountWipe,
    PersonalExportWithProof,
)
from src.auth.schemas import PersonalExportFile
from src.dependencies import SessionDep
from src.models import ApiError, Message
from src.openapi_responses import RateLimitedBody
from src.rate_limit import limiter, mail_limit_address

router = APIRouter(prefix="/auth/closed-account", tags=["login"])

_LIMITED = {"model": RateLimitedBody, "description": "Too many attempts"}
_SPENT: dict[int | str, dict[str, Any]] = {
    400: {"model": ApiError, "description": "The proof expired or was used"},
    409: {"model": ApiError, "description": "The account can no longer be restored"},
    429: _LIMITED,
}


@router.post(
    "/code",
    status_code=200,
    summary="Send a code for a closed account",
    description=(
        "Emails a 6-digit code when this address has an account that its owner closed "
        "and can still restore. The reply is the same for every address."
    ),
    responses={429: _LIMITED},
)
@limiter.limit("5/minute")
async def send_closed_account_code(
    request: Request, session: SessionDep, body: ClosedAccountCodeStart
) -> Message:
    return await closed_accounts.start(
        session,
        email=str(body.email).lower(),
        client_ip=mail_limit_address(request),
    )


@router.post(
    "/check",
    status_code=200,
    summary="Prove that a closed account is yours",
    description=(
        "Checks the emailed code and, when the account uses one, the authenticator or "
        "recovery code. Without the second it answers 400 with "
        "`code: second_step_required` and the emailed code stays usable. The reply "
        "holds a ten-minute proof for downloads, spent by restore or wipe. It signs "
        "nobody in."
    ),
    responses={
        400: {
            "model": ApiError,
            "description": "Wrong or expired code, or `second_step_required`",
        },
        409: {
            "model": ApiError,
            "description": "The account can no longer be restored",
        },
        429: _LIMITED,
    },
)
@limiter.limit("10/minute")
async def check_closed_account(
    request: Request, session: SessionDep, body: ClosedAccountCheck
) -> ClosedAccountPublic:
    del request  # read by the limiter
    proof, closure = await closed_accounts.check(
        session,
        email=str(body.email).lower(),
        code=body.code,
        totp_code=body.totp_code,
    )
    until = closure.wipe_at
    await session.commit()
    return ClosedAccountPublic(proof=proof, restorable_until=until)


@router.post(
    "/restore",
    status_code=200,
    summary="Restore a closed account",
    description=(
        "Opens the account again with its details. It signs nobody in, and access that "
        "others had given (staff roles, organisations with another owner) does not "
        "come back. `closed_by_someone_else` also removes the password, passkeys and "
        "Google sign-in, so that only an emailed code opens the account."
    ),
    responses=_SPENT,
)
@limiter.limit("10/minute")
async def restore_closed_account(
    request: Request, session: SessionDep, body: ClosedAccountRestore
) -> Message:
    del request
    await closed_accounts.restore(
        session,
        proof=body.proof,
        closed_by_someone_else=body.closed_by_someone_else,
    )
    await session.commit()
    return Message(message="Your account is open again")


@router.post(
    "/wipe",
    status_code=200,
    summary="Delete a closed account now",
    description=(
        "Deletes the personal details at once instead of on the final date. Nothing "
        "can bring them back."
    ),
    responses={
        **_SPENT,
        403: {"model": ApiError, "description": "The person is employed: ask HR"},
        503: {
            "model": ApiError,
            "description": (
                "The daily reminders are being written, and nothing was deleted: try "
                "again after `Retry-After` seconds"
            ),
        },
    },
)
@limiter.limit("10/minute")
async def wipe_closed_account(
    request: Request, session: SessionDep, body: ClosedAccountWipe
) -> Message:
    del request
    await closed_accounts.wipe(session, proof=body.proof)
    return Message(message="Your account is deleted")


@router.post(
    "/export",
    summary="Download your data while your account is closed",
    description="Checks the proof without spending it. Shares the signed-in limits of 20 requests an hour and five downloads in 24 hours.",
    response_class=Response,
    responses={
        **_SPENT,
        200: {
            "description": "The file",
            "model": PersonalExportFile,
            "content": {"text/html": {"schema": {"type": "string"}}},
        },
    },
)
@limiter.limit("10/minute")
async def download_closed_account_data(
    request: Request, session: SessionDep, body: PersonalExportWithProof
) -> Response:
    download = await closed_accounts.export(
        session, body, is_disconnected=request.is_disconnected
    )
    if download is None:
        return Response(status_code=499)
    await session.commit()
    return download.response()
