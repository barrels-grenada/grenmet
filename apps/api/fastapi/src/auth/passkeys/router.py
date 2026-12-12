"""Passkey routes under ``/auth/passkeys`` (ADR-0082). Behind the ``passkeys`` flag:
off, every route answers 404 as if it did not exist. Signed-in routes check the session
first (a logged-out request is 401 whatever the flag says), then the flag."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends
from starlette.requests import Request

from src.auth.passkeys import service, two_step
from src.auth.passkeys.schemas import (
    PasskeyCeremonyVerify,
    PasskeyEligibility,
    PasskeyOptionsPublic,
    PasskeyPublic,
    PasskeyRegistered,
    PasskeyRegisterVerify,
    PasskeyRename,
    PasskeySignInVerify,
    SecondStepRecovery,
    StepUpCeremonyVerify,
    StepUpCompleted,
    StepUpRequestCreate,
    StepUpRequestCreated,
    StepUpRequestInfo,
    StepUpRequestRef,
    TwoStepPassed,
)
from src.auth.schemas import SessionLoginResponse, StepUpPublic
from src.dependencies import CurrentUser, OwnAccountAnyUser, SessionDep, TokenDep
from src.feature_flags.dependencies import require_flag
from src.feature_flags.keys import PASSKEYS
from src.models import ApiError, Message
from src.openapi_responses import RateLimitedBody
from src.rate_limit import limiter

router = APIRouter(prefix="/auth/passkeys", tags=["passkeys"])

_passkeys_on = Depends(require_flag(PASSKEYS))
# Declared after the user parameter so authentication answers first.
PasskeysOn = Annotated[None, _passkeys_on]

_FLAG_OFF = {"model": ApiError, "description": "Passkeys are not switched on"}
_RATE_LIMITED = {"model": RateLimitedBody, "description": "Too many attempts"}
_LOCKED = {
    "model": RateLimitedBody,
    "description": "Account temporarily locked after repeated wrong answers",
}
_GENERIC = {
    "model": ApiError,
    "description": "The passkey could not be used (one answer for every reason)",
}


@router.post(
    "/sign-in/options",
    dependencies=[_passkeys_on],
    response_model=PasskeyOptionsPublic,
    status_code=200,
    summary="Start a passkey sign-in",
    description="Intentionally public: no account is known before the assertion verifies. Returns the options for navigator.credentials.get (discoverable credentials, user verification required) and a ceremony token the auth site keeps in a __Host- cookie (Secure, HttpOnly, SameSite=Lax) for five minutes. The challenge is single use.",
    responses={404: _FLAG_OFF, 429: _RATE_LIMITED},
)
@limiter.limit("30/minute")
async def sign_in_options(
    *, request: Request, session: SessionDep
) -> PasskeyOptionsPublic:
    _ = request
    return await service.authentication_options(session)


@router.post(
    "/sign-in/verify",
    dependencies=[_passkeys_on],
    response_model=SessionLoginResponse,
    status_code=200,
    summary="Sign in with a passkey",
    description="Intentionally public: the signed assertion is the proof. Opens the same account session as an emailed-code sign-in. A wrong origin, wrong relying party, replayed or expired challenge, another browser's token, missing user verification, a passkey that is unknown, disabled or outside the pilot, and a sign count going backwards all give the same 400. An account with two-step verification on whose passkey does not stand in for it also sends totp_code.",
    responses={
        400: _GENERIC,
        404: _FLAG_OFF,
        429: _RATE_LIMITED,
    },
)
@limiter.limit("30/minute")
async def sign_in_verify(
    *, request: Request, session: SessionDep, body: PasskeySignInVerify
) -> SessionLoginResponse:
    return await service.authentication_verify(session, request, body)


@router.post(
    "/register/options",
    response_model=PasskeyOptionsPublic,
    status_code=200,
    summary="Start adding a passkey",
    description="Returns the options for navigator.credentials.create (discoverable credential and user verification required, attestation none, existing passkeys excluded) and a ceremony token bound to this session. Needs a sign-in from the last 10 minutes (403 recent_sign_in_required). Where two-step is required and the account has a second factor, the session must have passed it (403 two_step_session_required). The first passkey of a privileged account needs a session opened by an emailed code (403 mailbox_proof_required).",
    responses={
        400: _GENERIC,
        401: {"model": ApiError, "description": "Authentication required"},
        403: {"model": ApiError, "description": "Fresh proof required"},
        404: _FLAG_OFF,
        429: _RATE_LIMITED,
    },
)
@limiter.limit("30/minute")
async def register_options(
    *,
    request: Request,
    session: SessionDep,
    current_user: OwnAccountAnyUser,
    _flag: PasskeysOn,
    token: TokenDep,
) -> PasskeyOptionsPublic:
    _ = request
    return await service.registration_options(session, current_user, token)


@router.post(
    "/register/verify",
    response_model=PasskeyRegistered,
    status_code=201,
    summary="Finish adding a passkey",
    description="Checks the challenge, origin, relying party, user verification and attestation, then stores the passkey, audits it and emails one notice to the account holder. The first passkey of a privileged account that is not a superuser also returns eight recovery codes, once, and ends the account's other sessions.",
    responses={
        400: _GENERIC,
        401: {"model": ApiError, "description": "Authentication required"},
        403: {"model": ApiError, "description": "Fresh proof required"},
        404: _FLAG_OFF,
        429: _RATE_LIMITED,
    },
)
@limiter.limit("30/minute")
async def register_verify(
    *,
    request: Request,
    session: SessionDep,
    current_user: OwnAccountAnyUser,
    _flag: PasskeysOn,
    token: TokenDep,
    body: PasskeyRegisterVerify,
) -> PasskeyRegistered:
    _ = request
    return await service.registration_verify(session, current_user, token, body)


@router.post(
    "/second-step/options",
    response_model=PasskeyOptionsPublic,
    status_code=200,
    summary="Start the passkey second step",
    description="For privileged staff who are not superusers, on an account session opened by an emailed code, Google or a password that has not passed two-step. Returns the options for navigator.credentials.get (user verification required, only this person's passkeys) and a ceremony token bound to this person and session. 429 while the account is locked by repeated wrong answers (the budget of authenticator codes).",
    responses={
        401: {"model": ApiError, "description": "Authentication required"},
        403: {
            "model": ApiError,
            "description": "No passkey second step for this account",
        },
        404: _FLAG_OFF,
        409: {"model": ApiError, "description": "This sign-in already passed two-step"},
        429: _LOCKED,
    },
)
@limiter.limit("30/minute")
async def second_step_options(
    *,
    request: Request,
    session: SessionDep,
    current_user: OwnAccountAnyUser,
    _flag: PasskeysOn,
    token: TokenDep,
) -> PasskeyOptionsPublic:
    _ = request
    return await two_step.second_step_options(session, current_user, token)


@router.post(
    "/second-step/verify",
    response_model=TwoStepPassed,
    status_code=200,
    summary="Finish the passkey second step",
    description="A passkey assertion with user verification gives this session its two-step stamp (method passkey). Another account's passkey, another session's ceremony, a replayed challenge, a wrong origin and missing user verification all give the same 400 and count on the factor lockout (429 when locked). An emailed code or password never gives the stamp.",
    responses={
        400: _GENERIC,
        401: {"model": ApiError, "description": "Authentication required"},
        403: {
            "model": ApiError,
            "description": "No passkey second step for this account",
        },
        404: _FLAG_OFF,
        409: {"model": ApiError, "description": "This sign-in already passed two-step"},
        429: _LOCKED,
    },
)
@limiter.limit("30/minute")
async def second_step_verify(
    *,
    request: Request,
    session: SessionDep,
    current_user: OwnAccountAnyUser,
    _flag: PasskeysOn,
    token: TokenDep,
    body: PasskeyCeremonyVerify,
) -> TwoStepPassed:
    _ = request
    return await two_step.second_step_verify(session, current_user, token, body)


@router.post(
    "/second-step/recovery",
    response_model=TwoStepPassed,
    status_code=200,
    summary="Pass the second step with a recovery code",
    description="For a passkey account whose passkey is lost: one unused recovery code gives this session its two-step stamp. The code is used up. A wrong code counts on the factor lockout (429 when locked).",
    responses={
        400: {"model": ApiError, "description": "Recovery code was not accepted"},
        401: {"model": ApiError, "description": "Authentication required"},
        403: {
            "model": ApiError,
            "description": "No passkey second step for this account",
        },
        404: _FLAG_OFF,
        409: {"model": ApiError, "description": "This sign-in already passed two-step"},
        429: _LOCKED,
    },
)
@limiter.limit("10/minute")
async def second_step_recovery(
    *,
    request: Request,
    session: SessionDep,
    current_user: OwnAccountAnyUser,
    _flag: PasskeysOn,
    token: TokenDep,
    body: SecondStepRecovery,
) -> TwoStepPassed:
    _ = request
    return await two_step.second_step_recovery(session, current_user, token, body.code)


@router.post(
    "/step-up/requests",
    response_model=StepUpRequestCreated,
    status_code=201,
    summary="Ask for a passkey step-up of this admin session",
    description="Called by the admin app on a barrels-admin session that passed two-step, for privileged staff who are not superusers (superusers step up with the authenticator app). Returns a single-use request id valid for five minutes, bound to this session and person, and the auth page that runs the ceremony. The return address is stored here, never taken from a query. A new request replaces this session's open one.",
    responses={
        401: {"model": ApiError, "description": "Authentication required"},
        403: {
            "model": ApiError,
            "description": "Not available for this session or account",
        },
        404: _FLAG_OFF,
        429: _RATE_LIMITED,
    },
)
@limiter.limit("30/minute")
async def create_step_up_request(
    *,
    request: Request,
    session: SessionDep,
    current_user: CurrentUser,
    _flag: PasskeysOn,
    token: TokenDep,
    body: StepUpRequestCreate,
) -> StepUpRequestCreated:
    _ = request
    return await two_step.create_step_up_request(session, current_user, token, body)


@router.post(
    "/step-up/describe",
    response_model=StepUpRequestInfo,
    status_code=200,
    summary="Name the app and action of a step-up request",
    description="For the auth page, which must show what is being approved. The signed-in account must be the request's person; another account gets 400 and the request is not used up by reading it.",
    responses={
        400: {"model": ApiError, "description": "Expired, used or not yours"},
        401: {"model": ApiError, "description": "Authentication required"},
        404: _FLAG_OFF,
        429: _RATE_LIMITED,
    },
)
@limiter.limit("30/minute")
async def describe_step_up(
    *,
    request: Request,
    session: SessionDep,
    current_user: OwnAccountAnyUser,
    _flag: PasskeysOn,
    body: StepUpRequestRef,
) -> StepUpRequestInfo:
    _ = request
    return await two_step.describe_step_up(session, current_user, body.request_id)


@router.post(
    "/step-up/options",
    response_model=PasskeyOptionsPublic,
    status_code=200,
    summary="Start the passkey ceremony for a step-up request",
    description="The signed-in auth-site account must be the request's person, else 400 and the request is used up. A signed-out browser is 401. Returns the options for navigator.credentials.get and a ceremony token bound to this request.",
    responses={
        400: {"model": ApiError, "description": "Expired, used or not yours"},
        401: {"model": ApiError, "description": "Authentication required"},
        404: _FLAG_OFF,
        429: _LOCKED,
    },
)
@limiter.limit("30/minute")
async def step_up_options(
    *,
    request: Request,
    session: SessionDep,
    current_user: OwnAccountAnyUser,
    _flag: PasskeysOn,
    body: StepUpRequestRef,
) -> PasskeyOptionsPublic:
    _ = request
    return await two_step.step_up_options(session, current_user, body.request_id)


@router.post(
    "/step-up/verify",
    response_model=StepUpCompleted,
    status_code=200,
    summary="Finish the passkey ceremony for a step-up request",
    description="Checks the assertion (user verification required) against a passkey of the request's person and marks the request verified. Any failure, including another account's passkey or session, uses the request up. Returns the stored return address.",
    responses={
        400: _GENERIC,
        401: {"model": ApiError, "description": "Authentication required"},
        404: _FLAG_OFF,
        429: _LOCKED,
    },
)
@limiter.limit("30/minute")
async def step_up_verify(
    *,
    request: Request,
    session: SessionDep,
    current_user: OwnAccountAnyUser,
    _flag: PasskeysOn,
    body: StepUpCeremonyVerify,
) -> StepUpCompleted:
    _ = request
    return await two_step.step_up_verify(session, current_user, body)


@router.post(
    "/step-up/redeem",
    response_model=StepUpPublic,
    status_code=200,
    summary="Redeem a verified step-up request",
    description="Called by the admin app on the session that made the request. Works once, within five minutes, only for the same session and person, and only while the passkey that verified it is still active. Stamps the session's step-up for AUTH_STEP_UP_MAX_AGE_MINUTES. Every refusal uses the request up.",
    responses={
        400: {
            "model": ApiError,
            "description": "Expired, used, not verified or not yours",
        },
        401: {"model": ApiError, "description": "Authentication required"},
        403: {"model": ApiError, "description": "Not a two-step admin session"},
        404: _FLAG_OFF,
        429: _RATE_LIMITED,
    },
)
@limiter.limit("30/minute")
async def redeem_step_up(
    *,
    request: Request,
    session: SessionDep,
    current_user: CurrentUser,
    _flag: PasskeysOn,
    token: TokenDep,
    body: StepUpRequestRef,
) -> StepUpPublic:
    _ = request
    return await two_step.redeem_step_up(session, current_user, token, body.request_id)


@router.get(
    "/eligibility",
    response_model=PasskeyEligibility,
    status_code=200,
    summary="Whether you may add a passkey",
    description="True when this account is in the passkey pilot, the check registration makes. The auth site asks before it offers the upgrade prompt.",
    responses={
        401: {"model": ApiError, "description": "Authentication required"},
        404: _FLAG_OFF,
    },
)
async def passkey_eligibility(
    *, session: SessionDep, current_user: OwnAccountAnyUser, _flag: PasskeysOn
) -> PasskeyEligibility:
    return await service.registration_eligibility(session, current_user)


@router.get(
    "",
    response_model=list[PasskeyPublic],
    status_code=200,
    summary="List your passkeys",
    description="Your own passkeys only; no key material is returned.",
    responses={
        401: {"model": ApiError, "description": "Authentication required"},
        404: _FLAG_OFF,
    },
)
async def list_passkeys(
    *, session: SessionDep, current_user: OwnAccountAnyUser, _flag: PasskeysOn
) -> list[PasskeyPublic]:
    return await service.list_passkeys(session, current_user)


@router.patch(
    "/{passkey_id}",
    response_model=PasskeyPublic,
    status_code=200,
    summary="Rename a passkey",
    description="Needs only the session. Someone else's passkey is 404.",
    responses={
        401: {"model": ApiError, "description": "Authentication required"},
        404: _FLAG_OFF,
    },
)
async def rename_passkey(
    *,
    session: SessionDep,
    current_user: OwnAccountAnyUser,
    _flag: PasskeysOn,
    passkey_id: uuid.UUID,
    body: PasskeyRename,
) -> PasskeyPublic:
    return await service.rename(session, current_user, passkey_id, body.nickname)


@router.delete(
    "/{passkey_id}",
    response_model=Message,
    status_code=200,
    summary="Remove a passkey",
    description="Needs a sign-in from the last 10 minutes (403 recent_sign_in_required), and where two-step is required a session that passed it. Takes back the two-step and step-up stamps the passkey gave to sessions, audits, and emails one notice. A privileged account cannot remove its last second factor (409). Someone else's passkey is 404.",
    responses={
        401: {"model": ApiError, "description": "Authentication required"},
        403: {"model": ApiError, "description": "Fresh proof required"},
        404: _FLAG_OFF,
        409: {
            "model": ApiError,
            "description": "Last second factor of a privileged account",
        },
    },
)
async def remove_passkey(
    *,
    session: SessionDep,
    current_user: OwnAccountAnyUser,
    _flag: PasskeysOn,
    token: TokenDep,
    passkey_id: uuid.UUID,
) -> Message:
    await service.remove(session, current_user, token, passkey_id)
    return Message(message="Passkey removed")
