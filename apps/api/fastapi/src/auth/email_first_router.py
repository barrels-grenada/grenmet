"""Email-first sign-up and the limited account's routes (#3976, ``email_first.py``).

``POST /auth/email-first/start`` is public. The rest are the routes a limited account
(email-first, email not yet verified) may call; they accept an account token or the
account app's session and nothing else.
"""

from fastapi import APIRouter
from starlette.requests import Request

from src.auth import email_first
from src.auth.email_first_schemas import (
    EmailFirstResult,
    EmailFirstStart,
    EmailVerificationConfirm,
    NewsletterChoice,
    NewsletterStatus,
)
from src.auth.privileged_mfa import session_id_from_token
from src.auth.schemas import UserPublic
from src.dependencies import (
    RateLimitedOwnAccountLimitedOkUser,
    SessionDep,
    TokenDep,
)
from src.models import ApiError, Message
from src.openapi_responses import RateLimitedBody
from src.rate_limit import account_address, limiter, mail_limit_address
from src.turnstile import auth_turnstile_policy, require_turnstile

router = APIRouter(prefix="/auth", tags=["email-first"])


@router.post(
    "/email-first/start",
    response_model=EmailFirstResult,
    status_code=200,
    summary="Enter an email to open a Barrels account",
    description=(
        "Email-first sign-up (#3976). A new address creates an unverified account at "
        "once and signs the person in (`status: signed_in`, with the session); the "
        "account is limited until the email is verified. A known address is never "
        "signed in here: it gets the ordinary emailed sign-in code (`status: "
        "code_sent`, the same reply as a limit or a refused address). The Terms and "
        "Privacy versions are needed whatever the address. `newsletter_opt_in` is an "
        "unticked choice that only sends the double opt-in mail. Turnstile is "
        "required on every call while AUTH_TURNSTILE_SECRET_KEY is set. 404 while "
        "EMAIL_FIRST_SIGNUP_ENABLED is off."
    ),
    responses={
        400: {
            "model": ApiError,
            "description": "Not agreed to the Terms, or Turnstile failed",
        },
        404: {"model": ApiError, "description": "Email-first sign-up is switched off"},
        429: {"model": RateLimitedBody, "description": "Rate limit exceeded"},
    },
)
@limiter.limit("5/minute")
async def email_first_start(
    *, request: Request, session: SessionDep, body: EmailFirstStart
) -> EmailFirstResult:
    email_first.require_enabled()
    client_ip = mail_limit_address(request)
    policy = auth_turnstile_policy()
    # Creating accounts is the high-value step: no risk signal, a token every time.
    if policy.mode == "enforce":
        await require_turnstile(request, body.turnstile_token, policy, session=session)
    return await email_first.start(
        request=request, session=session, body=body, client_ip=client_ip
    )


users_router = APIRouter(prefix="/auth/users/me", tags=["email-first"])


@users_router.post(
    "/email-verification/code",
    response_model=Message,
    summary="Send a code to verify my email",
    description=(
        "Mail a 6-digit code to the account's own address. The same reply whether or "
        "not one was sent (already verified, a limit). Open to a limited account."
    ),
    responses={429: {"model": RateLimitedBody, "description": "Rate limit exceeded"}},
)
@limiter.limit("5/minute", key_func=account_address)
async def request_email_verification(
    *,
    request: Request,
    session: SessionDep,
    current_user: RateLimitedOwnAccountLimitedOkUser,
) -> Message:
    return await email_first.request_verification_code(
        session, current_user, client_ip=mail_limit_address(request)
    )


@users_router.post(
    "/email-verification/confirm",
    response_model=UserPublic,
    summary="Verify my email with the emailed code",
    description=(
        "Check the emailed code and verify the address; the account's limit ends. "
        "Five wrong guesses lock the code. Open to a limited account."
    ),
    responses={
        400: {"model": ApiError, "description": "Wrong or expired code"},
        429: {"model": RateLimitedBody, "description": "Rate limit exceeded"},
    },
)
@limiter.limit("10/minute", key_func=account_address)
async def confirm_email_verification(
    *,
    request: Request,
    session: SessionDep,
    body: EmailVerificationConfirm,
    current_user: RateLimitedOwnAccountLimitedOkUser,
    token: TokenDep,
) -> UserPublic:
    _ = request  # the rate limiter reads it
    user = await email_first.confirm_verification(
        session, current_user, body.code, keep_session_id=session_id_from_token(token)
    )
    return UserPublic.model_validate(user, from_attributes=True)


@users_router.get(
    "/newsletter",
    response_model=NewsletterStatus,
    summary="Get my newsletter choice",
    description="Where the account's own address stands on the Barrels newsletter: none, pending (confirmation mail sent) or confirmed. Open to a limited account.",
)
async def read_newsletter(
    *, session: SessionDep, current_user: RateLimitedOwnAccountLimitedOkUser
) -> NewsletterStatus:
    return await email_first.newsletter_status(session, current_user)


@users_router.put(
    "/newsletter",
    response_model=NewsletterStatus,
    summary="Choose the newsletter",
    description=(
        "`opt_in: true` sends a confirmation mail to the account's own address; the "
        "newsletter goes only once it is confirmed (double opt-in). `false` stops a "
        "confirmed subscription and never resets the resend guard. Choosing `true` is "
        "refused (403 `email_verification_required`) until the email is verified."
    ),
    responses={429: {"model": RateLimitedBody, "description": "Rate limit exceeded"}},
)
@limiter.limit("10/minute", key_func=account_address)
async def choose_newsletter(
    *,
    request: Request,
    session: SessionDep,
    body: NewsletterChoice,
    current_user: RateLimitedOwnAccountLimitedOkUser,
) -> NewsletterStatus:
    _ = request  # the rate limiter reads it
    return await email_first.set_newsletter(session, current_user, opt_in=body.opt_in)
