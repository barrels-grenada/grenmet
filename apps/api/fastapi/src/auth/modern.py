import uuid

from fastapi import APIRouter, Response
from starlette.requests import Request

from src.auth import app_service, step_up, terms
from src.auth import modern_service as service
from src.auth import superuser_invitation as invitations
from src.auth.account_security import (
    new_recovery_codes,
    require_confirmation,
    revoke_owned_session,
)
from src.auth.app_schemas import (
    AccountEmailCodeLink,
    AccountEmailCodeStart,
    AppEmailCodeVerify,
    NewsletterConfirm,
    NewsletterConfirmed,
    NewsletterSubscribe,
)
from src.auth.code_risk import code_request_risk
from src.auth.lockout import normalised_address
from src.auth.modern_schemas import (
    AccountGoogleStart,
    AccountSecurityPublic,
    EmailConfirm,
    EmailRequest,
    GoogleChallengePublic,
    GoogleComplete,
    GoogleFinish,
    GoogleStartPublic,
    RecoveryCodesPublic,
    SecurityProof,
    TermsVersions,
)
from src.auth.newsletter_choice import choose as choose_newsletter
from src.auth.newsletter_choice import status as newsletter_status
from src.auth.newsletter_schemas import NewsletterChoice, NewsletterStatus
from src.auth.schemas import SessionLoginResponse
from src.auth.superuser_invitation_schemas import (
    SuperuserInvitationAccept,
    SuperuserInvitationCodeVerify,
    SuperuserInvitationCreate,
    SuperuserInvitationPublic,
)
from src.dependencies import (
    AccountUser,
    ConfirmIdentityUser,
    OwnAccountAnyUser,
    RateLimitedOwnAccountAnyUser,
    SessionDep,
    TokenDep,
    token_app_claim,
)
from src.models import ApiError, Message
from src.openapi_responses import RateLimitedBody
from src.rate_limit import account_address, limiter, mail_limit_address
from src.turnstile import (
    auth_turnstile_policy,
    require_turnstile,
    turnstile_settings,
)

router = APIRouter(prefix="/auth", tags=["modern-auth"])


@router.post(
    "/password/setup",
    response_model=Message,
    summary="Request verified password setup",
    status_code=200,
    description="Request verified password setup. Intentionally public; proof of account ownership is required to establish a session.",
    responses={
        400: {"model": ApiError, "description": "Invalid or expired proof"},
        403: {"model": ApiError, "description": "Account is not eligible"},
    },
)
@limiter.limit("5/minute")
async def email_request(
    *, request: Request, session: SessionDep, body: EmailRequest
) -> Message:
    return await service.email_request(request=request, session=session, body=body)


@router.post(
    "/password/setup/confirm",
    response_model=Message,
    summary="Verify email and establish password",
    status_code=200,
    description="Verify email and establish password. Intentionally public; proof of account ownership is required to establish a session.",
    responses={
        400: {"model": ApiError, "description": "Invalid or expired proof"},
        403: {"model": ApiError, "description": "Account is not eligible"},
    },
)
@limiter.limit("10/minute")
async def email_confirm(
    *, request: Request, session: SessionDep, body: EmailConfirm
) -> Message:
    return await service.email_confirm(request=request, session=session, body=body)


@router.get(
    "/terms/current",
    response_model=TermsVersions,
    summary="Current Terms and Privacy Notice versions",
    status_code=200,
    description=(
        "The versions of the Terms and Privacy Notice in force. Public and the same "
        "for everyone: the sign-in page reads it when a visitor asks for a code or "
        "starts Google, and sends the versions back, so the API is the one source of "
        "the current versions (#3419)."
    ),
    responses={429: {"model": RateLimitedBody, "description": "Rate limit exceeded"}},
)
@limiter.limit("60/minute")
async def current_terms(*, request: Request, response: Response) -> TermsVersions:
    _ = request  # the rate limiter reads it
    response.headers["Cache-Control"] = "no-store"
    return TermsVersions(
        terms_version=terms.CURRENT_TERMS_VERSION,
        privacy_version=terms.CURRENT_PRIVACY_VERSION,
    )


@router.post(
    "/google/start",
    response_model=GoogleStartPublic,
    summary="Start Google sign-in",
    status_code=200,
    description="Start Google sign-in. Intentionally public; proof of account ownership is required to establish a session.",
    responses={
        400: {"model": ApiError, "description": "Invalid or expired proof"},
        403: {"model": ApiError, "description": "Account is not eligible"},
    },
)
@limiter.limit("10/minute")
async def google_start(
    *, request: Request, session: SessionDep, body: AccountGoogleStart
) -> GoogleStartPublic:
    return await service.google_start(request=request, session=session, body=body)


@router.post(
    "/google/complete",
    response_model=GoogleChallengePublic,
    summary="Verify Google callback",
    status_code=200,
    description="Verify Google callback. Intentionally public; proof of account ownership is required to establish a session.",
    responses={
        400: {"model": ApiError, "description": "Invalid or expired proof"},
        403: {"model": ApiError, "description": "Account is not eligible"},
    },
)
@limiter.limit("10/minute")
async def google_complete(
    *, request: Request, session: SessionDep, body: GoogleComplete
) -> GoogleChallengePublic:
    return await service.google_complete(request=request, session=session, body=body)


@router.post(
    "/google/finish",
    response_model=SessionLoginResponse,
    summary="Finish Google sign-in with MFA",
    status_code=200,
    description="Finish Google sign-in with MFA. Intentionally public; proof of account ownership is required to establish a session.",
    responses={
        400: {"model": ApiError, "description": "Invalid or expired proof"},
        403: {"model": ApiError, "description": "Account is not eligible"},
    },
)
@limiter.limit("5/minute")
async def google_finish(
    *, request: Request, session: SessionDep, body: GoogleFinish
) -> SessionLoginResponse:
    return await service.google_finish(request=request, session=session, body=body)


#: Sessions that see the whole ``GET /users/me/security`` answer: the account app's and
#: an unscoped one. Any other app (on ``CONFIRM_IDENTITY_APPS`` now or later) gets the
#: minimal answer (#3673).
FULL_SECURITY_VIEW_APPS: frozenset[str | None] = frozenset({None, "account"})


def gets_full_security_view(app: str | None) -> bool:
    """True only for the account app's session or a session with no ``app`` claim."""
    return app in FULL_SECURITY_VIEW_APPS


@router.get(
    "/users/me/security",
    response_model=AccountSecurityPublic,
    status_code=200,
    summary="Read account security",
    description='Show verified sign-in methods and active sessions for the current account, without exposing session secrets. A Bookings Studio session gets only whether the account has a password and two-step (the proof "Confirm it\'s you" asks for): no sessions, addresses or counts.',
    responses={
        401: {"model": ApiError, "description": "Authentication required"},
        403: {"model": ApiError, "description": "Verify account email first"},
    },
)
async def read_account_security(
    *, session: SessionDep, current_user: ConfirmIdentityUser, token: TokenDep
) -> AccountSecurityPublic:
    result = await service.account_security(
        session=session, user=current_user, token=token
    )
    if not gets_full_security_view(token_app_claim(token)):
        # Another app's dialog (Bookings Studio) needs only these: which proof to ask
        # for. Session addresses, recovery-code counts and role flags stay with the
        # account app.
        return AccountSecurityPublic(
            email_verified=result.email_verified,
            google_configured=False,
            google_linked=False,
            totp_enabled=result.totp_enabled,
            has_password=result.has_password,
            sessions=[],
        )
    return result


@router.post(
    "/users/me/security/recovery-codes",
    response_model=RecoveryCodesPublic,
    status_code=200,
    summary="Replace MFA recovery codes",
    description='Returns eight recovery codes once. Needs "Confirm it\'s you" (POST /auth/users/me/confirm) from the last 10 minutes (403 `recent_sign_in_required`; a recent sign-in alone is not enough), or the proof in the body instead: an authenticator code or an unused recovery code, and the password when the account has one (an account with no password sends `email_code` from POST /auth/users/me/security/2fa/code), so a lost authenticator can be replaced. Only hashes are stored.',
    responses={
        403: {
            "model": ApiError,
            "description": "Sign-in or confirmation older than 10 minutes (`code: recent_sign_in_required`)",
        },
        400: {"model": ApiError, "description": "Confirmation failed"},
        429: {
            "model": RateLimitedBody,
            "description": "Too many attempts; try again later",
        },
    },
)
# Checks an authenticator code and the password: 5 a minute per account.
@limiter.limit("5/minute", key_func=account_address)
async def replace_recovery_codes(
    *,
    request: Request,
    session: SessionDep,
    current_user: RateLimitedOwnAccountAnyUser,
    token: TokenDep,
    body: SecurityProof,
) -> RecoveryCodesPublic:
    _ = request
    if body.code is None:
        await require_confirmation(session, current_user, token)
    # Else the password and an authenticator or recovery code in the body stand in for
    # the confirm stamp (a lost authenticator, #3083) and are checked below.
    return RecoveryCodesPublic(
        codes=await new_recovery_codes(
            session, current_user, body.password, body.code, body.email_code
        )
    )


@router.delete(
    "/users/me/security/sessions/{session_id}",
    response_model=Message,
    status_code=200,
    summary="Revoke one of your sessions",
    description=(
        "Revokes only a session owned by the authenticated user. A staff app ends with "
        "the whole sign-in of its browser (its account session and its other staff "
        "apps), an account session with its staff apps; any other app ends alone."
    ),
    responses={404: {"model": ApiError, "description": "Session not found"}},
)
async def revoke_security_session(
    *, session: SessionDep, current_user: OwnAccountAnyUser, session_id: uuid.UUID
) -> Message:
    await revoke_owned_session(session, current_user, session_id)
    return Message(message="Session revoked")


@router.post(
    "/email-code/start",
    response_model=Message,
    status_code=200,
    summary="Send a Barrels account sign-in code",
    description='Email a 6-digit code for signing in at auth.barrels.gd. The reply is the same for every address and never waits on mail. A request past the limits (one code per mailbox per minute, five per mailbox per hour, twenty per client per hour) gets the same reply and sends nothing. While the API has AUTH_TURNSTILE_SECRET_KEY set, a Cloudflare Turnstile token (turnstile_token) is needed only on a risk signal the server decides (repeated requests, a flagged network, or no Redis, which always needs it); then a missing or rejected token is 400 "Verification failed" for every address, before any lookup.',
    responses={
        400: {"model": ApiError, "description": "Turnstile verification failed"},
        429: {"model": RateLimitedBody, "description": "Rate limit exceeded"},
    },
)
@limiter.limit("5/minute")
async def account_email_code_start(
    *, request: Request, session: SessionDep, body: AccountEmailCodeStart
) -> Message:
    client_ip = mail_limit_address(request)
    policy = auth_turnstile_policy()
    # Turnstile only on a risk signal, decided here and failing closed (#3086).
    # Every request is counted, so skipping the widget only raises the count.
    if policy.mode == "enforce" and await code_request_risk.requires_check(
        address=client_ip,
        mailbox=normalised_address(str(body.email)),
        flagged_networks=turnstile_settings.AUTH_TURNSTILE_FLAGGED_NETWORKS,
    ):
        await require_turnstile(request, body.turnstile_token, policy, session=session)
    return await app_service.account_email_code_start(
        session=session, body=body, client_ip=client_ip
    )


@router.post(
    "/email-code/link",
    response_model=SessionLoginResponse,
    status_code=200,
    summary="Sign in with the Continue link of a code email",
    description="Finish the sign-in the code email started, with its one-use Continue link (10 minutes, the same challenge as the code: using either spends both). A sign-in started in a browser is finished only by that browser (`browser_nonce`); another device gets 403 `other_device` and nothing is spent.",
    responses={
        400: {"model": ApiError, "description": "Wrong, used or expired link"},
        403: {
            "model": ApiError,
            "description": "Another device (`other_device`), or registration closed",
        },
        429: {"model": RateLimitedBody, "description": "Rate limit exceeded"},
    },
)
@limiter.limit("10/minute")
async def account_email_code_link(
    *, request: Request, session: SessionDep, body: AccountEmailCodeLink
) -> SessionLoginResponse:
    return await app_service.account_email_code_link_verify(
        request=request, session=session, body=body
    )


@router.post(
    "/newsletter/subscribe",
    response_model=Message,
    status_code=200,
    summary="Subscribe to the Barrels newsletter from a website box",
    description="Takes an email. The reply is the same for every address and says to check the email: the mail is a newsletter confirmation (it says so), and its link only confirms the `barrels` subscription: it never signs in, makes an account or records Terms. Turnstile is required on every call while AUTH_TURNSTILE_SECRET_KEY is set; the code limits apply (one mail per mailbox per minute, five per hour, twenty per client per hour).",
    responses={
        400: {
            "model": ApiError,
            "description": "Turnstile failed",
        },
        429: {"model": RateLimitedBody, "description": "Rate limit exceeded"},
    },
)
@limiter.limit("5/minute")
async def newsletter_subscribe(
    *, request: Request, session: SessionDep, body: NewsletterSubscribe
) -> Message:
    policy = auth_turnstile_policy()
    # A public box on other sites: a token every time, not only on a risk signal.
    if policy.mode == "enforce":
        await require_turnstile(request, body.turnstile_token, policy, session=session)
    return await app_service.newsletter_subscribe(
        session=session, body=body, client_ip=mail_limit_address(request)
    )


@router.post(
    "/newsletter/confirm/preview",
    response_model=NewsletterConfirmed,
    status_code=200,
    summary="Which address a newsletter confirmation link is for",
    description="Read-only: returns the address so the page can show it before the person presses Confirm. Subscribes nobody and spends nothing, so a mail scanner that opens the link changes nothing.",
    responses={
        400: {"model": ApiError, "description": "Wrong, used or expired link"},
        429: {"model": RateLimitedBody, "description": "Rate limit exceeded"},
    },
)
@limiter.limit("20/minute")
async def newsletter_preview(
    *, request: Request, session: SessionDep, body: NewsletterConfirm
) -> NewsletterConfirmed:
    del request  # the rate limiter reads it
    return await app_service.newsletter_preview(session=session, body=body)


@router.post(
    "/newsletter/confirm",
    response_model=NewsletterConfirmed,
    status_code=200,
    summary="Confirm the newsletter from its confirmation email",
    description="Subscribes the address in the confirmation email to the `barrels` newsletter. One use, 24 hours. It opens no session and makes no account.",
    responses={
        400: {"model": ApiError, "description": "Wrong, used or expired link"},
        429: {"model": RateLimitedBody, "description": "Rate limit exceeded"},
    },
)
@limiter.limit("10/minute")
async def newsletter_confirm(
    *, request: Request, session: SessionDep, body: NewsletterConfirm
) -> NewsletterConfirmed:
    del request  # the rate limiter reads it
    return await app_service.newsletter_confirm(session=session, body=body)


@router.get(
    "/users/me/newsletter",
    response_model=NewsletterStatus,
    summary="Get my newsletter choice",
    description="Where the account's own address stands on the Barrels newsletter. Accepts an account token or the account app's session.",
)
async def read_newsletter(
    *, session: SessionDep, current_user: OwnAccountAnyUser
) -> NewsletterStatus:
    return await newsletter_status(session, current_user)


@router.put(
    "/users/me/newsletter",
    response_model=NewsletterStatus,
    summary="Switch the newsletter on or off",
    description="For an account with a verified email: `opt_in: true` confirms the Barrels newsletter at once (the mailbox is already proven); `false` stops a confirmed subscription and never touches a pending one. 403 `email_verification_required` for an unverified email.",
    responses={429: {"model": RateLimitedBody, "description": "Rate limit exceeded"}},
)
@limiter.limit("10/minute", key_func=account_address)
async def switch_newsletter(
    *,
    request: Request,
    session: SessionDep,
    body: NewsletterChoice,
    current_user: RateLimitedOwnAccountAnyUser,
) -> NewsletterStatus:
    _ = request  # the rate limiter reads it
    return await choose_newsletter(session, current_user, opt_in=body.opt_in)


@router.post(
    "/email-code/verify",
    response_model=SessionLoginResponse,
    status_code=200,
    summary="Sign in to the Barrels account with an email code",
    description="Verify the code and open an account session (ADR-0017); the first verified code creates the account when sign-up is open.",
    responses={
        400: {"model": ApiError, "description": "Wrong or expired code"},
        403: {"model": ApiError, "description": "Registration closed"},
        429: {"model": RateLimitedBody, "description": "Rate limit exceeded"},
    },
)
@limiter.limit("10/minute")
async def account_email_code_verify(
    *, request: Request, session: SessionDep, body: AppEmailCodeVerify
) -> SessionLoginResponse:
    return await app_service.account_email_code_verify(
        request=request, session=session, body=body
    )


@router.post(
    "/superuser-invitations",
    response_model=SuperuserInvitationPublic,
    status_code=201,
    summary="Invite a Barrels superuser",
    description="Superuser only, with an authenticator and a two-step sign-in. Emails a single-use link that works for 24 hours. The invitee must prove the address with an emailed code. The reason (10 to 500 characters) is written to the audit log. The token is never returned.",
    responses={
        400: {"model": ApiError, "description": "Address cannot be invited"},
        403: {"model": ApiError, "description": "Superuser two-step sign-in required"},
        422: {"model": ApiError, "description": "Reason missing or too short or long"},
        429: {"model": ApiError, "description": "Too many invitations"},
    },
)
async def create_superuser_invitation(
    *,
    session: SessionDep,
    current_user: AccountUser,
    token: TokenDep,
    body: SuperuserInvitationCreate,
) -> SuperuserInvitationPublic:
    await invitations.require_superuser_session(session, current_user, token=token)
    await step_up.require_step_up(session, current_user, token)
    invitation = await invitations.create_invitation(
        session,
        inviter=current_user,
        email=str(body.email),
        reason=body.reason,
    )
    await session.commit()
    return SuperuserInvitationPublic.model_validate(invitation, from_attributes=True)


@router.get(
    "/superuser-invitations",
    response_model=list[SuperuserInvitationPublic],
    status_code=200,
    summary="List open superuser invitations",
    description="Superuser only, with a two-step sign-in. Lists invitations that are neither accepted, revoked nor expired (at most 100). Tokens are never listed.",
    responses={
        403: {"model": ApiError, "description": "Superuser two-step sign-in required"}
    },
)
async def list_superuser_invitations(
    *, session: SessionDep, current_user: AccountUser, token: TokenDep
) -> list[SuperuserInvitationPublic]:
    await invitations.require_superuser_session(session, current_user, token=token)
    rows = await invitations.list_pending(session)
    return [
        SuperuserInvitationPublic.model_validate(row, from_attributes=True)
        for row in rows
    ]


@router.post(
    "/superuser-invitations/{invitation_id}/revoke",
    response_model=SuperuserInvitationPublic,
    status_code=200,
    summary="Revoke a superuser invitation",
    description="Superuser only, with a two-step sign-in. An open invitation stops working at once. Accepted, revoked and unknown invitations are refused.",
    responses={
        403: {"model": ApiError, "description": "Superuser two-step sign-in required"},
        404: {"model": ApiError, "description": "Invitation not found"},
        409: {"model": ApiError, "description": "Invitation already closed"},
    },
)
async def revoke_superuser_invitation(
    *,
    session: SessionDep,
    current_user: AccountUser,
    token: TokenDep,
    invitation_id: uuid.UUID,
) -> SuperuserInvitationPublic:
    await invitations.require_superuser_session(session, current_user, token=token)
    await step_up.require_step_up(session, current_user, token)
    row = await invitations.revoke_invitation(
        session, actor=current_user, invitation_id=invitation_id
    )
    await session.commit()
    return SuperuserInvitationPublic.model_validate(row, from_attributes=True)


@router.post(
    "/superuser-invitations/code",
    response_model=Message,
    status_code=200,
    summary="Email the invitee a sign-in code",
    description="Intentionally public: the token proves the invitation. Emails a six-digit code to the invited address, subject to the same limits as sign-in. The reply is the same whether or not the token is valid.",
    responses={429: {"model": RateLimitedBody, "description": "Rate limit exceeded"}},
)
@limiter.limit("5/minute")
async def superuser_invitation_code(
    *, request: Request, session: SessionDep, body: SuperuserInvitationAccept
) -> Message:
    message = await invitations.request_code(
        session, token=body.token, client_ip=mail_limit_address(request)
    )
    return Message(message=message)


@router.post(
    "/superuser-invitations/accept",
    response_model=SessionLoginResponse,
    status_code=200,
    summary="Accept a superuser invitation",
    description="Intentionally public: the token and the code emailed to the invited address are the proof. Grants superuser, clears the pending approval, audits the grant once and opens an account session. Single use; a wrong, expired, replayed or revoked invitation is refused with the same message.",
    responses={
        400: {"model": ApiError, "description": "Invitation or code not accepted"},
        429: {"model": RateLimitedBody, "description": "Rate limit exceeded"},
    },
)
@limiter.limit("10/minute")
async def accept_superuser_invitation(
    *, request: Request, session: SessionDep, body: SuperuserInvitationCodeVerify
) -> SessionLoginResponse:
    return await invitations.accept_invitation(
        session,
        request,
        token=body.token,
        code=body.code,
        totp_code=body.totp_code,
    )
