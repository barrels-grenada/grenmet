"""App-scoped sign-in routes: /api/v1/auth/apps/{app}/... (ADR-0016).

Each self-service app (Barrels Events first) signs people in on its own pages
and keeps its own session cookie. Every route here is intentionally public
and rate-limited; proof of ownership (a code, Google, or a live
auth.barrels.gd account session for the ADR-0017 handoff) is required to
establish a session.
"""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, status
from starlette.requests import Request

from src.auth import (
    app_consent,
    app_service,
    cms_access,
    deleted_accounts,
    shown_names,
    terms,
)
from src.auth.app_dependencies import OptionalBearer, unauthorized, user_for_app
from src.auth.app_schemas import (
    AccountAppPublic,
    AccountSessionRequest,
    AppConsentPublic,
    AppEmailCodeStart,
    AppEmailCodeVerify,
    AppHandoffCode,
    AppHandoffRedeem,
    AppHandoffStart,
    AppIdentityPublic,
    AppJoinResult,
    AppLeaveResult,
    AppPasswordLogin,
    AppPhoneCodeStart,
    AppPhoneCodeVerify,
    AppPublic,
    AppShelfPublic,
    DeletedAccountsPublic,
    DeletedAccountsRequest,
)
from src.auth.apps import AppDefinition, get_app
from src.auth.models import User
from src.auth.modern_schemas import (
    GoogleChallengePublic,
    GoogleComplete,
    GoogleFinish,
    GoogleStart,
    GoogleStartPublic,
)
from src.auth.schemas import SessionLoginResponse
from src.dependencies import SessionDep
from src.models import ApiError, Message
from src.openapi_responses import RateLimitedBody
from src.rate_limit import handoff_redeem_address, limiter, mail_limit_address

router = APIRouter(prefix="/auth/apps/{app}", tags=["auth"])
account_router = APIRouter(prefix="/auth/account/apps", tags=["auth"])


def _app(app: Annotated[str, Path(pattern="^[a-z][a-z0-9-]{1,30}$")]) -> AppDefinition:
    return get_app(app)


AppDep = Annotated[AppDefinition, Depends(_app)]


async def _member(
    session: SessionDep, app: AppDep, credentials: OptionalBearer
) -> User:
    """Signed in to the app named in the path."""
    if credentials is None:
        raise unauthorized()
    return await user_for_app(session, credentials, app.key)


AppMember = Annotated[User, Depends(_member)]

_PUBLIC: dict[int | str, dict[str, Any]] = {
    404: {"model": ApiError, "description": "Unknown app"},
    429: {"model": RateLimitedBody, "description": "Rate limit exceeded"},
}
_SIGN_IN: dict[int | str, dict[str, Any]] = {
    **_PUBLIC,
    400: {
        "model": ApiError,
        "description": "Wrong or expired code, or bad credentials",
    },
    403: {"model": ApiError, "description": "Account cannot use this app"},
    503: {"description": "Sign-in method not available"},
}

# A phone app's own email-code routes can be switched off (ADR-0086 step 5, #3777).
_EMAIL_CODE: dict[int | str, dict[str, Any]] = {
    **_SIGN_IN,
    410: {
        "model": ApiError,
        "description": "A phone app's own email-code sign-in was removed; sign in at auth.barrels.gd",
    },
}


@router.get(
    "",
    response_model=AppPublic,
    status_code=status.HTTP_200_OK,
    summary="Describe an app's sign-in options",
    description="Public: which sign-in methods the app offers and whether anyone may sign up.",
    responses={404: {"model": ApiError, "description": "Unknown app"}},
)
async def get_app_sign_in_options(*, app: AppDep) -> AppPublic:
    return AppPublic(
        key=app.key,
        label=app.label,
        self_signup=app.self_signup,
        methods=sorted(app.methods),
    )


@router.post(
    "/email-code/start",
    response_model=Message,
    status_code=status.HTTP_200_OK,
    summary="Send an email sign-in code",
    description="Send a 6-digit code. The reply is the same for every address and never waits on mail. A request past the limits gets the same reply and sends nothing.",
    responses=_EMAIL_CODE,
)
@limiter.limit("5/minute")
async def app_email_code_start(
    *, request: Request, session: SessionDep, app: AppDep, body: AppEmailCodeStart
) -> Message:
    return await app_service.email_code_start(
        session=session,
        app=app,
        body=body,
        client_ip=mail_limit_address(request),
        # Only a form that shows the agreement line can send versions (#3695).
        agreement=terms.Agreement(body.terms_version, body.privacy_version)
        if app.shows_agreement
        else None,
    )


@router.post(
    "/email-code/verify",
    response_model=SessionLoginResponse,
    status_code=status.HTTP_200_OK,
    summary="Sign in with an email code",
    description="Verify the code and create an app-scoped session; creates the account on first sign-in when the app allows sign-up.",
    responses=_EMAIL_CODE,
)
@limiter.limit("10/minute")
async def app_email_code_verify(
    *, request: Request, session: SessionDep, app: AppDep, body: AppEmailCodeVerify
) -> SessionLoginResponse:
    return await app_service.email_code_verify(
        request=request, session=session, app=app, body=body
    )


@router.post(
    "/login",
    response_model=SessionLoginResponse,
    status_code=status.HTTP_200_OK,
    summary="Sign in with email and password",
    description="Create an app-scoped session with an email and password.",
    responses=_SIGN_IN,
)
@limiter.limit("10/minute")
async def app_password_login(
    *, request: Request, session: SessionDep, app: AppDep, body: AppPasswordLogin
) -> SessionLoginResponse:
    return await app_service.password_login(
        request=request, session=session, app=app, body=body
    )


@router.post(
    "/google/start",
    response_model=GoogleStartPublic,
    status_code=status.HTTP_200_OK,
    summary="Start Google sign-in for an app",
    description="Return the Google authorisation URL using this app's redirect URI.",
    responses=_SIGN_IN,
)
@limiter.limit("10/minute")
async def app_google_start(
    *, request: Request, session: SessionDep, app: AppDep, body: GoogleStart
) -> GoogleStartPublic:
    _ = request
    return await app_service.google_start(session=session, app=app, body=body)


@router.post(
    "/google/complete",
    response_model=GoogleChallengePublic,
    status_code=status.HTTP_200_OK,
    summary="Verify the Google callback for an app",
    description="Verify Google's callback and return a short-lived challenge to finish sign-in.",
    responses=_SIGN_IN,
)
@limiter.limit("10/minute")
async def app_google_complete(
    *, request: Request, session: SessionDep, app: AppDep, body: GoogleComplete
) -> GoogleChallengePublic:
    _ = request
    return await app_service.google_complete(session=session, app=app, body=body)


@router.post(
    "/google/finish",
    response_model=SessionLoginResponse,
    status_code=status.HTTP_200_OK,
    summary="Finish Google sign-in for an app",
    description="Exchange the challenge (plus an authenticator code if enabled) for an app-scoped session.",
    responses=_SIGN_IN,
)
@limiter.limit("5/minute")
async def app_google_finish(
    *, request: Request, session: SessionDep, app: AppDep, body: GoogleFinish
) -> SessionLoginResponse:
    return await app_service.google_finish(
        request=request, session=session, app=app, body=body
    )


@router.post(
    "/phone-code/start",
    response_model=Message,
    status_code=status.HTTP_200_OK,
    summary="Send a phone or WhatsApp sign-in code",
    description="Send a code to a phone number already linked to an account. Disabled until a provider is configured.",
    responses=_SIGN_IN,
)
@limiter.limit("3/minute")
async def app_phone_code_start(
    *, request: Request, session: SessionDep, app: AppDep, body: AppPhoneCodeStart
) -> Message:
    _ = request
    return await app_service.phone_code_start(session=session, app=app, body=body)


@router.post(
    "/phone-code/verify",
    response_model=SessionLoginResponse,
    status_code=status.HTTP_200_OK,
    summary="Sign in with a phone or WhatsApp code",
    description="Verify a phone code and create an app-scoped session.",
    responses=_SIGN_IN,
)
@limiter.limit("10/minute")
async def app_phone_code_verify(
    *, request: Request, session: SessionDep, app: AppDep, body: AppPhoneCodeVerify
) -> SessionLoginResponse:
    return await app_service.phone_code_verify(
        request=request, session=session, app=app, body=body
    )


@router.post(
    "/phone/link/start",
    response_model=Message,
    status_code=status.HTTP_200_OK,
    summary="Send a code to link a phone number",
    description="Signed-in members link a phone number for code sign-in.",
    responses={
        **_SIGN_IN,
        401: {"model": ApiError, "description": "Not signed in to this app"},
    },
)
@limiter.limit("3/minute")
async def app_phone_link_start(
    *,
    request: Request,
    session: SessionDep,
    app: AppDep,
    user: AppMember,
    body: AppPhoneCodeStart,
) -> Message:
    _ = request
    return await app_service.phone_link_start(
        session=session, app=app, user=user, body=body
    )


@router.post(
    "/phone/link/verify",
    response_model=Message,
    status_code=status.HTTP_200_OK,
    summary="Confirm a phone number link",
    description="Verify the code and attach the phone number to the signed-in account.",
    responses={
        **_SIGN_IN,
        401: {"model": ApiError, "description": "Not signed in to this app"},
        409: {"model": ApiError, "description": "Number linked elsewhere"},
    },
)
@limiter.limit("10/minute")
async def app_phone_link_verify(
    *,
    request: Request,
    session: SessionDep,
    app: AppDep,
    user: AppMember,
    body: AppPhoneCodeVerify,
) -> Message:
    _ = request
    return await app_service.phone_link_verify(
        session=session, app=app, user=user, body=body
    )


# Called server-to-server by the auth and app web servers, so the per-IP limit
# is shared by every user of that server; keep it well above sign-in limits.
@router.post(
    "/handoff",
    response_model=AppHandoffCode,
    status_code=status.HTTP_200_OK,
    summary="Start single sign-on into an app",
    description="Exchange the auth.barrels.gd account session for a one-use, 60-second code bound to this app and the caller's state (ADR-0017). An app that asks for profile fields gets no code until the person answered its consent screen (ADR-0072, 409 code=app_consent_required); the answer is recorded when the app redeems the code. A public client (a phone app, ADR-0086) also sends an S256 `code_challenge` and a registered `redirect_uri`, and gets that URI back as `callback_url`.",
    responses={
        **_PUBLIC,
        401: {
            "model": ApiError,
            "description": "Account session missing, expired or app-scoped",
        },
        403: {"model": ApiError, "description": "Account cannot use this app"},
        409: {
            "model": ApiError,
            "description": "Join required: retry with join=true after the user agrees; or code=app_consent_required: show what the app reads (POST /auth/account/apps/{app}/consent) and retry with consent_fields and consent_version",
        },
        503: {"model": ApiError, "description": "Single sign-on is not configured"},
    },
)
@limiter.limit("60/minute")
async def app_handoff_start(
    *, request: Request, session: SessionDep, app: AppDep, body: AppHandoffStart
) -> AppHandoffCode:
    _ = request
    return await app_service.handoff_start(session=session, app=app, body=body)


@router.post(
    "/handoff/redeem",
    response_model=SessionLoginResponse,
    status_code=status.HTTP_200_OK,
    summary="Redeem a single sign-on code",
    description="Exchange a handoff code and its state for a new session in this app only. A confidential app presents its client secret; a public client (ADR-0086) presents the PKCE `code_verifier` and the same `redirect_uri` instead.",
    responses={
        **_PUBLIC,
        400: {
            "model": ApiError,
            "description": "Code expired, already used, or for another app or state",
        },
        401: {"model": ApiError, "description": "Wrong or missing app client secret"},
        403: {"model": ApiError, "description": "Account cannot use this app"},
        503: {"model": ApiError, "description": "Single sign-on is not configured"},
    },
)
@limiter.limit("60/minute", key_func=handoff_redeem_address)
async def app_handoff_redeem(
    *, request: Request, session: SessionDep, app: AppDep, body: AppHandoffRedeem
) -> SessionLoginResponse:
    return await app_service.handoff_redeem(
        request=request, session=session, app=app, body=body
    )


@router.post(
    "/deleted-accounts/check",
    response_model=DeletedAccountsPublic,
    status_code=status.HTTP_200_OK,
    summary="Which of an app's accounts are deleted",
    description="For the web server of a staff app that keeps its own copy of the people who opened it (the CMS). It presents its client secret and the account ids it has, and gets back the ids of those who deleted their account, so that it can clear its copy. An id this server does not know is left out.",
    operation_id="authCheckDeletedAccounts",
    responses={
        **_PUBLIC,
        401: {"model": ApiError, "description": "Wrong app client secret"},
        403: {"model": ApiError, "description": "This app keeps no copy of accounts"},
    },
)
@limiter.limit("10/minute")
async def app_deleted_accounts(
    *, request: Request, session: SessionDep, app: AppDep, body: DeletedAccountsRequest
) -> DeletedAccountsPublic:
    _ = request
    deleted = await deleted_accounts.among(
        session,
        app=app,
        client_secret=body.client_secret,
        account_ids=body.account_ids,
    )
    return DeletedAccountsPublic(deleted=deleted)


@router.get(
    "/me",
    response_model=AppIdentityPublic,
    status_code=status.HTTP_200_OK,
    summary="Read app-scoped identity",
    description="Read live identity and CMS editorial permissions using this app's bearer token. A self-service app always reads is_superuser as false (ADR-0072).",
    responses={
        401: {"model": ApiError, "description": "Invalid token or app access revoked"}
    },
)
async def get_app_identity(
    *, session: SessionDep, app: AppDep, user: AppMember
) -> AppIdentityPublic:
    is_cms = app.key == "cms"
    return AppIdentityPublic(
        id=str(user.id),
        username=user.username,
        email=user.email,
        is_superuser=user.is_superuser and not app_consent.applies(app),
        permission_keys=await cms_access.permission_keys(session, user)
        if is_cms
        else [],
        shown_name=shown_names.name_of(user),
    )


@router.get(
    "/me/apps",
    response_model=AppShelfPublic,
    status_code=status.HTTP_200_OK,
    summary="List the person's apps for the Apps sheet",
    description="The signed-in person's app keys for the shared Apps sheet (ADR-0072 decision 5): self-service apps they are connected to, plus staff or admin-granted apps they can use now. Needs this app's own bearer token; another app's token or an account session is refused. Keys only, never labels, sessions or other people's apps.",
    responses={
        **_PUBLIC,
        401: {"model": ApiError, "description": "Invalid token or app access revoked"},
    },
)
# Each call checks access to every app, so it is limited like its account-page twin.
@limiter.limit("60/minute")
async def list_app_shelf(
    *, request: Request, session: SessionDep, user: AppMember
) -> AppShelfPublic:
    _ = request
    return await app_service.list_shelf_apps(session=session, user=user)


_ACCOUNT: dict[int | str, dict[str, Any]] = {
    401: {"model": ApiError, "description": "Not signed in to the Barrels account"},
    403: {
        "model": ApiError,
        "description": "This app cannot be joined or left from here",
    },
    404: {"model": ApiError, "description": "Unknown app"},
}


@account_router.post(
    "",
    response_model=list[AccountAppPublic],
    status_code=status.HTTP_200_OK,
    summary="List the apps on this account",
    description="The single sign-on apps this account uses, is waiting for, or can join by itself, and which it may leave. Staff and admin tools appear only once an administrator gives access or while an access request waits. Needs the auth.barrels.gd account session, not an app session.",
    responses={401: _ACCOUNT[401]},
)
@limiter.limit("60/minute")
async def list_account_apps(
    *, request: Request, session: SessionDep, body: AccountSessionRequest
) -> list[AccountAppPublic]:
    _ = request
    return await app_service.list_account_apps(
        session=session, session_token=body.session_token
    )


@account_router.post(
    "/{app}/join",
    response_model=AppJoinResult,
    status_code=status.HTTP_200_OK,
    summary="Join an app",
    description="Grant the app's default role. Harmless if already a member.",
    responses=_ACCOUNT,
)
@limiter.limit("30/minute")
async def join_account_app(
    *, request: Request, session: SessionDep, app: AppDep, body: AccountSessionRequest
) -> AppJoinResult:
    _ = request
    return await app_service.join_account_app(
        session=session, app=app, session_token=body.session_token
    )


@account_router.post(
    "/{app}/leave",
    response_model=AppLeaveResult,
    status_code=status.HTTP_200_OK,
    summary="Leave an app",
    description="Remove the app's default role and end this account's sessions in that app only. The account and other apps are unaffected.",
    responses=_ACCOUNT,
)
@limiter.limit("30/minute")
async def leave_account_app(
    *, request: Request, session: SessionDep, app: AppDep, body: AccountSessionRequest
) -> AppLeaveResult:
    _ = request
    return await app_service.leave_account_app(
        session=session, app=app, session_token=body.session_token
    )


@account_router.post(
    "/{app}/consent",
    response_model=AppConsentPublic,
    status_code=status.HTTP_200_OK,
    summary="Show what an app reads about you",
    description="The fields this app reads about the signed-in person (from the server's app registry), the version to send back with the handoff, whether the person must agree first, and what they granted. Needs the auth.barrels.gd account session or the account app's own; a person only ever sees their own answer.",
    responses={401: _ACCOUNT[401], 404: _ACCOUNT[404]},
)
@limiter.limit("60/minute")
async def get_account_app_consent(
    *, request: Request, session: SessionDep, app: AppDep, body: AccountSessionRequest
) -> AppConsentPublic:
    _ = request
    return await app_service.account_app_consent(
        session=session, app=app, session_token=body.session_token
    )
