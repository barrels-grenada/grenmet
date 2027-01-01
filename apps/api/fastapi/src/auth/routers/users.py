"""
User management endpoints for CRUD operations on users.

This router handles:
- User listing (superuser only)
- User creation (superuser only)
- User registration (public)
- User profile updates
- User deletion
- Password changes
"""

import logging
import uuid
from collections.abc import Sequence
from typing import Annotated, Any

from fastapi import APIRouter, BackgroundTasks, Body, Depends, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import (
    app_service,
    breached_passwords,
    closures,
    cms_access,
    confirm_identity,
    dob,
    email_change,
    password_add,
    personal_export,
    service,
    step_up,
    terms,
    totp_enrolment,
    usernames,
)
from src.auth import superuser_invitation as invitations
from src.auth.account_security import require_recent_sign_in
from src.auth.app_schemas import AccountEmailCodeStart
from src.auth.closed_account_schemas import DeletedAccount, DeletionTerms
from src.auth.config import auth_settings
from src.auth.confirm_identity_schemas import ConfirmIdentity, IdentityConfirmed
from src.auth.constants import (
    ERROR_INSUFFICIENT_PRIVILEGES,
    ERROR_SUPERUSER_DELETE_SELF,
    ERROR_USER_EXISTS,
    ERROR_USER_NOT_FOUND,
    SUCCESS_PASSWORD_UPDATED,
    SUCCESS_USER_DELETED,
)
from src.auth.exceptions import SignalCmsOffError, SuperuserByInvitationError
from src.auth.models import AddressParish, User
from src.auth.modern_schemas import TermsAccept, TermsStatus
from src.auth.policy import require_permission
from src.auth.privileged_mfa import session_id_from_token
from src.auth.schemas import (
    AccountProfilePublic,
    AccountProfileUpdate,
    AddPassword,
    EmailChangeCodeRequest,
    GrenadaAddress,
    PersonalExportFile,
    PersonalExportRequest,
    UpdatePassword,
    UserCreate,
    UserDeleteMe,
    UsernameChoose,
    UsernameStatus,
    UserPublic,
    UserRegister,
    UserUpdate,
    UserUpdateMe,
)
from src.dependencies import (
    ConfirmIdentityUser,
    CurrentUser,
    OwnAccountAnyUser,
    OwnAccountUser,
    RateLimitedConfirmIdentityUser,
    RateLimitedOwnAccountAnyUser,
    RateLimitedOwnAccountUser,
    SessionDep,
    TokenDep,
    get_current_user_manager,
    is_user_manager,
)
from src.email import generate_new_account_email, run_send, send_email
from src.email_config import email_settings
from src.exceptions import AppException, AuthorizationError, NotFoundError
from src.feature_flags import service as feature_flags
from src.feature_flags.releases import ACCOUNT_RESTORE
from src.models import ApiError, Message
from src.openapi_responses import AUTHENTICATED, RateLimitedBody
from src.pagination import PaginatedResponse, PaginationParams, get_pagination_params
from src.rate_limit import account_address, limiter, mail_limit_address
from src.turnstile import auth_turnstile_policy, require_turnstile

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth/users", tags=["users"])


async def _with_closures(
    session: AsyncSession, users: Sequence[User]
) -> list[UserPublic]:
    """Accounts for the people screens, with the closing when the owner closed one."""
    closed = await closures.open_closures(session, [user.id for user in users])
    answers = [UserPublic.model_validate(user, from_attributes=True) for user in users]
    for answer in answers:
        if closure := closed.get(answer.id):
            answer.closed_until = closure.wipe_at
            answer.closure_id = closure.id
    return answers


@router.get(
    "",
    dependencies=[Depends(get_current_user_manager)],
    response_model=PaginatedResponse[UserPublic],
    summary="List users",
    description="Return users and counts within active employer/department user.manage scope. Superusers see all accounts. Uses standard pagination.",
    responses={**AUTHENTICATED, status.HTTP_200_OK: {"description": "Users returned"}},
)
async def read_users(
    session: SessionDep,
    current_user: CurrentUser,
    pagination: Annotated[PaginationParams, Depends(get_pagination_params)],
) -> Any:
    """
    Retrieve users.
    """
    users, count = await service.get_users(
        session=session,
        skip=pagination.skip,
        limit=pagination.limit,
        current_user=current_user,
    )
    return PaginatedResponse(
        data=await _with_closures(session, users),
        count=count,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "",
    response_model=UserPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create user",
    description="Create a global account (superuser only). HR placement and app admission are separate explicit actions. Superuser status is never granted here (403): send a superuser invitation instead (POST /api/v1/auth/superuser-invitations).",
    responses={
        status.HTTP_201_CREATED: {"description": "User created"},
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "User with this email already exists",
        },
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Insufficient privileges, or is_superuser true (invitation only)",
        },
    },
)
async def create_user(
    *,
    session: SessionDep,
    user_in: UserCreate,
    current_user: CurrentUser,
    background_tasks: BackgroundTasks,
) -> Any:
    """
    Create new user.
    """
    # user.accounts.create (split from user.manage, #3424); global creation stays superuser-only.
    require_permission(current_user=current_user, permission_key="user.accounts.create")
    if not current_user.is_superuser:
        raise AuthorizationError(ERROR_INSUFFICIENT_PRIVILEGES)
    if user_in.is_superuser:
        raise SuperuserByInvitationError()
    user = await service.get_user_by_email(session=session, email=user_in.email)
    if user:
        raise AppException(ERROR_USER_EXISTS, 400)
    await breached_passwords.refuse_if_breached(user_in.password, session=session)
    user = await service.create_user(session=session, user_create=user_in)
    if email_settings.EMAILS_ENABLED and user_in.email:
        # Send after the reply: the account is already committed, so a mail
        # provider refusal or outage must not answer 500 for it.
        background_tasks.add_task(_deliver_welcome_email, email_to=user_in.email)
    return user


async def _deliver_welcome_email(*, email_to: str) -> None:
    try:
        email_data = await generate_new_account_email(
            email_to=email_to, username=email_to
        )
        await run_send(
            send_email,
            kind="broadcast",
            email_to=email_to,
            subject=email_data.subject,
            html_content=email_data.html_content,
        )
    except Exception as exc:
        # The reply has already gone out. Only the class: the message or
        # traceback could carry the address.
        logger.warning(
            "Welcome email could not be sent",
            extra={"error_type": type(exc).__name__},
        )


@router.get(
    "/me",
    response_model=UserPublic,
    summary="Get current user",
    description="Return the currently authenticated user.",
    responses={
        **AUTHENTICATED,
        status.HTTP_200_OK: {"description": "Current user returned"},
    },
)
async def read_user_me(current_user: OwnAccountAnyUser) -> Any:
    """
    Get current user.
    """
    return current_user


@router.patch(
    "/me",
    response_model=UserPublic,
    summary="Update current user",
    description=(
        "Update profile fields for the currently authenticated user. Changing the "
        'email needs a recent sign-in or "Confirm it\'s you" from the last 10 minutes '
        "(403 `recent_sign_in_required`); this session stays signed in, every other "
        "session ends, and the new address must be confirmed."
    ),
    responses={
        status.HTTP_200_OK: {"description": "User updated"},
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Changing the email needs a sign-in or confirmation from the last 10 minutes (`code: recent_sign_in_required`)",
        },
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Changing the email needs the code sent to the new address (detail starts email_change_proof_required), or the code is wrong or expired",
        },
        status.HTTP_409_CONFLICT: {
            "model": ApiError,
            "description": "Email already exists, or the account has been deleted",
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": ApiError,
            "description": "Too many email change attempts for this account",
        },
    },
)
async def update_user_me(
    *,
    session: SessionDep,
    user_in: UserUpdateMe,
    current_user: OwnAccountUser,
    token: TokenDep,
) -> Any:
    changes_email = bool(user_in.email) and user_in.email != current_user.email
    if changes_email:
        # "Confirm it's you" or a recent sign-in (#3083); this session stays signed in.
        await require_recent_sign_in(session, current_user, token)
    return await service.update_user_me(
        session=session,
        current_user=current_user,
        user_in=user_in,
        keep_session_id=session_id_from_token(token),
    )


def _own_address(user: User) -> GrenadaAddress | None:
    if not (user.address_line_1 and user.address_town and user.address_parish):
        return None
    return GrenadaAddress(
        line_1=user.address_line_1,
        line_2=user.address_line_2,
        town=user.address_town,
        parish=AddressParish(user.address_parish),
    )


def _account_profile(user: User) -> AccountProfilePublic:
    return AccountProfilePublic(
        email=user.email,
        first_name=user.first_name,
        last_name=user.last_name,
        name_is_placeholder=service.name_is_placeholder(user),
        phone=user.contact_phone,
        title=user.title,
        middle_name=user.middle_name,
        date_of_birth=user.date_of_birth,
        kid_safe_defaults=dob.kid_safe_defaults(user),
        date_of_birth_ever_set=user.date_of_birth_ever_set,
        address=_own_address(user),
        preferred_name=user.preferred_name,
        onboarding_skipped=user.onboarding_skipped_at is not None,
    )


@router.get(
    "/me/profile",
    response_model=AccountProfilePublic,
    summary="Get my profile",
    description=(
        "The signed-in person's own name, email and phone number, for the account "
        "app's profile checklist. Accepts an account token or the account app's "
        "session; other apps' tokens are refused."
    ),
    responses={
        **AUTHENTICATED,
        status.HTTP_200_OK: {"description": "Profile returned"},
    },
)
async def read_my_profile(*, current_user: OwnAccountUser) -> Any:
    return _account_profile(current_user)


@router.patch(
    "/me/profile",
    response_model=AccountProfilePublic,
    summary="Update my profile",
    description=(
        "Save the signed-in person's own title, first name, middle name, last name and "
        "phone number, optional date of birth and optional postal address in Grenada. A field left out is not changed. The title is one of the HR "
        "profile's honorifics (MR, MRS, MS, MISS, DR); the middle name is at most 100 "
        "characters. The phone number is a contact detail: it is "
        "normalised to E.164, nothing is sent, and it is not a sign-in factor; a "
        "blank or null phone removes it. The date of birth is optional: once set it "
        "can only be moved later or removed; an earlier date, or adding one again "
        "after removal, is refused with 403 (Barrels support can do both). Null "
        "removes it. The address (line 1, optional line 2, town or village, parish) "
        "is saved as a whole; null removes it. The preferred name (at most 100 characters; "
        "blank or null removes it) is what the account app greets the person by. "
        "`onboarding_skipped` true records that the profile set-up was skipped, on every device. "
        "Accepts an account token or the account app's session."
    ),
    responses={
        **AUTHENTICATED,
        status.HTTP_200_OK: {"description": "Profile saved"},
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Date of birth moved earlier, or added again after removal",
        },
        status.HTTP_409_CONFLICT: {
            "model": ApiError,
            "description": "The account has been deleted",
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": RateLimitedBody,
            "description": "Too many changes; try again later",
        },
    },
)
@limiter.limit("10/minute", key_func=account_address)
async def update_my_profile(
    *,
    request: Request,
    session: SessionDep,
    profile_in: AccountProfileUpdate,
    current_user: RateLimitedOwnAccountUser,
) -> Any:
    _ = request  # the rate limiter reads it
    user = await service.update_account_profile(
        session=session, user=current_user, profile_in=profile_in
    )
    return _account_profile(user)


async def _username_status(session: SessionDep, user: User) -> UsernameStatus:
    state = usernames.change_state(user)
    return UsernameStatus(
        username=user.username,
        state=state.state,
        can_change=state.state != "locked",
        change_allowed_until=state.change_allowed_until,
        suggestions=(
            await usernames.suggestions(session, user) if state.state == "first" else []
        ),
    )


async def _terms_status(session: SessionDep, user: User) -> TermsStatus:
    row = await terms.latest(session, user.id)
    return TermsStatus(
        terms_version=terms.CURRENT_TERMS_VERSION,
        privacy_version=terms.CURRENT_PRIVACY_VERSION,
        accepted_terms_version=row.terms_version if row else None,
        accepted_privacy_version=row.privacy_version if row else None,
        accepted_at=row.accepted_at if row else None,
        needs_acceptance=terms.needs_acceptance(row),
    )


@router.get(
    "/me/terms",
    response_model=TermsStatus,
    summary="Get the current Terms versions and whether I agreed to them",
    description=(
        "The current Terms and Privacy Notice versions and the versions the "
        "signed-in person last agreed to. `needs_acceptance` is true when either "
        "version is newer than the agreement (or there is none): the sign-in page "
        'then shows one "Agree" screen (#3419). Needs an account sign-in; a '
        "registration awaiting staff approval is fine."
    ),
    responses={
        **AUTHENTICATED,
        status.HTTP_200_OK: {"description": "Terms status returned"},
    },
)
async def read_my_terms(*, session: SessionDep, current_user: OwnAccountAnyUser) -> Any:
    return await _terms_status(session, current_user)


@router.post(
    "/me/terms",
    response_model=TermsStatus,
    summary="Agree to the current Terms and Privacy Notice",
    description=(
        "Record that the signed-in person agrees to the current Terms and Privacy "
        "Notice. The body names the versions the screen showed; they must be the "
        "current ones, otherwise 409 (the page changed while it was open: reload "
        "and agree again). Agreeing again to the versions already agreed to "
        "records nothing new. Needs an account sign-in; a registration awaiting staff approval is fine."
    ),
    responses={
        **AUTHENTICATED,
        status.HTTP_200_OK: {"description": "Agreement recorded"},
        status.HTTP_409_CONFLICT: {
            "model": ApiError,
            "description": "The versions are not the current ones",
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": RateLimitedBody,
            "description": "Too many requests; try again later",
        },
    },
)
@limiter.limit("10/minute", key_func=account_address)
async def accept_my_terms(
    *,
    request: Request,
    session: SessionDep,
    body: TermsAccept,
    current_user: RateLimitedOwnAccountAnyUser,
) -> Any:
    _ = request  # the rate limiter reads it
    if (body.terms_version, body.privacy_version) != (
        terms.CURRENT_TERMS_VERSION,
        terms.CURRENT_PRIVACY_VERSION,
    ):
        raise AppException(terms.STALE_DETAIL, 409)
    await terms.record_if_needed(
        session, current_user.id, source=terms.SOURCE_RE_ACCEPT
    )
    await session.commit()
    return await _terms_status(session, current_user)


@router.get(
    "/me/username",
    response_model=UsernameStatus,
    summary="Get my username and whether I can still change it",
    description=(
        "The signed-in person's own username, where they stand (`first`: the free "
        "first choice is open; `fix`: one change is left until `change_allowed_until`, "
        "14 days after the first choice; `locked`: only Barrels support can change "
        "it) and, for the first choice, up to five free suggestions built from their "
        "name. Accepts an account token or the account app's session."
    ),
    responses={
        **AUTHENTICATED,
        status.HTTP_200_OK: {"description": "Username state returned"},
    },
)
async def read_my_username(*, session: SessionDep, current_user: OwnAccountUser) -> Any:
    return await _username_status(session, current_user)


@router.put(
    "/me/username",
    response_model=UsernameStatus,
    summary="Choose my username",
    description=(
        "Save the signed-in person's own username. The first choice is free; one "
        "change is allowed within 14 days of it; after that only Barrels support can "
        "change it. The name is trimmed and lower-cased, then must be 3 to 30 "
        "characters of letters, numbers, dots and underscores, start with a letter, "
        "have no two dots in a row and not be a reserved word. It must be unique "
        "ignoring case and not held (an old username is held for 90 days). "
        "Accepts an account token or the account app's session."
    ),
    responses={
        **AUTHENTICATED,
        status.HTTP_200_OK: {"description": "Username saved"},
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "The username is locked; contact Barrels support",
        },
        status.HTTP_409_CONFLICT: {
            "model": ApiError,
            "description": "The name is taken or held",
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "model": ApiError,
            "description": "The name breaks the format or is reserved",
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": RateLimitedBody,
            "description": "Too many attempts; try again later",
        },
    },
)
@limiter.limit("10/minute", key_func=account_address)
async def choose_my_username(
    *,
    request: Request,
    session: SessionDep,
    body: UsernameChoose,
    current_user: RateLimitedOwnAccountUser,
) -> Any:
    _ = request  # the rate limiter reads it
    user = await usernames.choose_own(
        session=session, user=current_user, raw=body.username
    )
    return await _username_status(session, user)


@router.post(
    "/me/email-change/code",
    response_model=Message,
    summary="Send a code to change the email address",
    description=(
        "Email a six-digit code to the NEW address (`email`). Needs a recent sign-in or "
        '"Confirm it\'s you" (403 `recent_sign_in_required`). Send the code back as '
        "email_code with PATCH /auth/users/me; the address changes only then. The reply "
        "is the same for an address another account uses or a mailbox that was just sent "
        "a code (nothing is sent). Counts toward 10 email-change attempts an hour (429)."
    ),
    responses={
        status.HTTP_200_OK: {"description": "Code sent, if the address can be used"},
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Sign-in or confirmation older than 10 minutes (`code: recent_sign_in_required`), or a privileged account without two-step",
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": ApiError,
            "description": "A code was sent recently or too many were requested",
        },
    },
)
async def send_email_change_code(
    *,
    session: SessionDep,
    body: EmailChangeCodeRequest,
    current_user: OwnAccountUser,
    token: TokenDep,
) -> Any:
    await require_recent_sign_in(session, current_user, token)
    await totp_enrolment.ensure_email_change_allowed(session=session, user=current_user)
    await email_change.start_code(
        session=session, user=current_user, new_email=str(body.email)
    )
    return Message(message=email_change.CODE_SENT_MESSAGE)


@router.post(
    "/me/password/code",
    response_model=Message,
    summary="Send a code to add a password",
    description=(
        "For an account with no password whose session did not prove the mailbox "
        "in the last AUTH_STEP_UP_MAX_AGE_MINUTES (default 10): email a 6-digit code "
        "to the account address, to enter on the same page. Limited per mailbox like "
        "sign-in codes."
    ),
    responses={
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "The account already has a password",
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": ApiError,
            "description": "A code was sent recently or too many were requested",
        },
    },
)
async def send_add_password_code(
    *, session: SessionDep, current_user: OwnAccountAnyUser
) -> Any:
    await password_add.start_code(session=session, user=current_user)
    return Message(message=password_add.CODE_SENT_MESSAGE)


@router.post(
    "/me/confirm/code",
    response_model=Message,
    summary="Send a code to confirm it's you",
    description=(
        "For an account with no password: email a 6-digit code to the account "
        "address, to enter on the same page and send to `/me/confirm`. Limited per "
        "mailbox like sign-in codes."
    ),
    responses={
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "The account has a password: confirm with it instead",
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": ApiError,
            "description": "A code was sent recently or too many were requested",
        },
    },
)
async def send_confirm_identity_code(
    *, session: SessionDep, current_user: ConfirmIdentityUser
) -> Any:
    await confirm_identity.start_code(session=session, user=current_user)
    return Message(message=confirm_identity.CODE_SENT_MESSAGE)


@router.post(
    "/me/confirm",
    response_model=IdentityConfirmed,
    summary="Confirm it's you before a sensitive action",
    description=(
        "Prove it is the account owner without signing in again: the password, or "
        "the emailed `email_code` when the account has none, plus an authenticator "
        "`code` when two-step is on (recovery codes are not accepted). This session "
        "then counts as confirmed for AUTH_STEP_UP_MAX_AGE_MINUTES (default 10), "
        "which `DELETE /auth/users/me` accepts in place of a recent sign-in. Other "
        "sessions are not changed and this one stays signed in."
    ),
    responses={
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "A proof is missing, wrong or expired",
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": RateLimitedBody,
            "description": "Too many attempts; try again later",
        },
    },
)
# Checks a password, a mailed code and an authenticator code: 5 a minute per account.
@limiter.limit("5/minute", key_func=account_address)
async def confirm_identity_me(
    *,
    request: Request,
    session: SessionDep,
    body: ConfirmIdentity,
    current_user: RateLimitedConfirmIdentityUser,
    token: TokenDep,
) -> IdentityConfirmed:
    _ = request  # the rate limiter reads it
    expires_at = await confirm_identity.confirm(
        session=session,
        user=current_user,
        token=token,
        password=body.password,
        email_code=body.email_code,
        code=body.code,
    )
    return IdentityConfirmed(expires_at=expires_at)


@router.post(
    "/me/password",
    response_model=Message,
    summary="Add a first password",
    description=(
        "Add a password to an account that has none (it signs in with emailed "
        "codes). No current password is needed, only fresh proof of the mailbox: the "
        "session was opened by an emailed code or the person confirmed their identity within "
        "AUTH_STEP_UP_MAX_AGE_MINUTES (default 10), or `email_code` is the 6-digit "
        "code from `/me/password/code`. An older session without a code gets 403 with "
        "`code: password_proof_required`. An account with an authenticator also needs "
        "a session that passed it. This session stays signed in; every other session "
        "ends, and the account is emailed a notice. An account that already has a "
        "password is refused (400): use change password."
    ),
    responses={
        status.HTTP_200_OK: {"description": "Password added"},
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": (
                "The account already has a password, the code is wrong or expired, "
                "or the password is known from a breach"
            ),
        },
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": (
                "Fresh proof needed (`code: password_proof_required`), or the "
                "session has not passed the authenticator"
            ),
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": RateLimitedBody,
            "description": "Too many attempts; try again later",
        },
    },
)
# Checks an emailed code: 5 a minute per account, like change password.
@limiter.limit("5/minute", key_func=account_address)
async def add_password_me(
    *,
    request: Request,
    session: SessionDep,
    body: AddPassword,
    current_user: RateLimitedOwnAccountAnyUser,
    token: TokenDep,
) -> Any:
    _ = request  # the rate limiter reads it
    await password_add.add_password(
        session=session,
        user=current_user,
        token=token,
        new_password=body.new_password,
        email_code=body.email_code,
    )
    return Message(message=password_add.PASSWORD_ADDED_MESSAGE)


@router.patch(
    "/me/password",
    response_model=Message,
    summary="Change current user password",
    description=(
        "Change password for the currently authenticated user. Needs a recent sign-in "
        'or "Confirm it\'s you" from the last 10 minutes (403 `recent_sign_in_required`). '
        "This session stays signed in; every other session ends. A current_password "
        "sent is still checked."
    ),
    responses={
        status.HTTP_200_OK: {"description": "Password updated"},
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Sign-in or confirmation older than 10 minutes (`code: recent_sign_in_required`)",
        },
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Current password incorrect or new password unchanged",
        },
        status.HTTP_409_CONFLICT: {
            "model": ApiError,
            "description": "The password was changed meanwhile (during the breach check); sign in again",
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": RateLimitedBody,
            "description": "Too many attempts; try again later",
        },
    },
)
# Checks the current password: 5 a minute per account, like recover and reset password.
@limiter.limit("5/minute", key_func=account_address)
async def update_password_me(
    *,
    request: Request,
    session: SessionDep,
    body: UpdatePassword,
    current_user: RateLimitedOwnAccountAnyUser,
    token: TokenDep,
) -> Any:
    _ = request  # the rate limiter reads it
    await require_recent_sign_in(session, current_user, token)
    await service.update_password(
        session=session,
        user=current_user,
        current_password=body.current_password,
        new_password=body.new_password,
        keep_session_id=session_id_from_token(token),
    )
    return Message(message=SUCCESS_PASSWORD_UPDATED)


@router.post(
    "/me/staff-access-request",
    response_model=UserPublic,
    status_code=status.HTTP_200_OK,
    summary="Request staff access",
    description=(
        "Ask administrators for GAA/GMS staff access. Adds the account to staff "
        "setup and the approval queue; repeating the request keeps the first date."
    ),
    responses={
        status.HTTP_401_UNAUTHORIZED: {
            "model": ApiError,
            "description": "Not signed in",
        },
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Verify your email first",
        },
    },
)
async def request_staff_access(
    *, session: SessionDep, current_user: OwnAccountAnyUser
) -> Any:
    return await service.request_staff_access(session=session, user=current_user)


@router.delete(
    "/me",
    summary="Delete current user",
    description=(
        "Delete currently authenticated user account. While `GET "
        "/auth/users/me/deletion-terms` says `restore_days` above 0 the account is "
        "closed and signed out everywhere, and wiped after that many days unless its "
        "owner restores it (`/auth/closed-account`); `restorable_until` says until "
        "when. With 0 it is wiped at once. A wiped account is anonymised, not "
        "removed. Refused with 403 while the person is still employed: contact HR first. "
        "Needs a recent sign-in: the session must have been signed in to in the last "
        "10 minutes, otherwise 403 with `code: recent_sign_in_required` in the body. "
        "Businesses keep their own contact records of the person, unlinked; send "
        "`erase_business_contacts: true` to ask that every one be erased now as well."
    ),
    responses={
        status.HTTP_200_OK: {"description": "User deleted"},
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": (
                "Superuser cannot delete own account, the person is still employed "
                "(contact HR first), or the sign-in is more than 10 minutes old "
                "(`code: recent_sign_in_required`: sign in again)"
            ),
        },
        status.HTTP_409_CONFLICT: {
            "model": ApiError,
            "description": "Other days to restore it than the person was shown",
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "model": ApiError,
            "description": (
                "The daily reminders are being written, and nothing was deleted: try "
                "again after `Retry-After` seconds"
            ),
        },
    },
)
async def delete_user_me(
    session: SessionDep,
    current_user: OwnAccountUser,
    token: TokenDep,
    payload: Annotated[UserDeleteMe, Body()] = UserDeleteMe(),
) -> DeletedAccount:
    if current_user.is_superuser:
        raise AuthorizationError(ERROR_SUPERUSER_DELETE_SELF)
    await service.require_no_live_employment(session, current_user)
    await require_recent_sign_in(session, current_user, token)
    days = await _restore_days(session)
    if payload.restore_days is not None and payload.restore_days != days:
        # The page promised something else, either way: ask again.
        raise AppException(
            "What deleting does has changed, and nothing was deleted. Reload the page "
            "and read it again.",
            409,
        )
    if days:
        closure = await closures.close(
            session,
            user_id=current_user.id,
            erase_business_contacts=payload.erase_business_contacts,
        )
        until = closure.wipe_at
        await session.commit()
        return DeletedAccount(message="Your account is closed", restorable_until=until)
    await service.delete_user(
        session=session,
        user=current_user,
        erase_business_contacts=payload.erase_business_contacts,
    )
    return DeletedAccount(message=SUCCESS_USER_DELETED)


@router.get(
    "/me/deletion-terms",
    summary="What deleting your account does",
    description=(
        "How many days a deleted account can be restored. 0: it is wiped at once and "
        "nothing brings it back."
    ),
    responses=AUTHENTICATED,
)
async def read_deletion_terms(
    session: SessionDep, _current_user: OwnAccountUser
) -> DeletionTerms:
    return DeletionTerms(restore_days=await _restore_days(session))


async def _restore_days(session: AsyncSession) -> int:
    """Days to restore an account its owner deletes now; 0 when it is wiped at once."""
    on = await feature_flags.is_enabled(session, ACCOUNT_RESTORE.key)
    return auth_settings.ACCOUNT_RESTORE_DAYS if on else 0


@router.post(
    "/me/export",
    summary="Download your data",
    description=(
        "What the Barrels products hold about the signed-in person, made when "
        "asked and sent as a file to save (`Content-Disposition: attachment`, "
        "`Cache-Control: no-store`). `format` is `json` (the default) or `html` "
        "(one plain page). A token limited to another app is refused; an ordinary "
        "sign-in is not. No copy is stored and no link is made. A security notice by "
        "mail tells the person that a download was made, without its content. The file "
        "names what it does not hold, why, and whom to ask. Rows found through an "
        "email address or a business's contact record are limited: no contact forms, "
        "no text typed with a booking, only confirmed mailing lists, and bookings, "
        "waiting lists and choices only from the time the business's record was linked "
        "to the account, or that were claimed, and only the names of mailing lists. "
        "Needs a recent "
        "sign-in, as deleting the account does: otherwise 403 with "
        "`code: recent_sign_in_required` in the body. At most five downloads in 24 "
        "hours per account; the next gets 429 with `Retry-After`. A deleted account "
        "has no file (404). One audit line records that a download was made and in "
        "which format, never its content."
    ),
    response_class=Response,
    responses={
        status.HTTP_200_OK: {
            "description": "The file",
            "model": PersonalExportFile,
            "content": {"text/html": {"schema": {"type": "string"}}},
        },
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "The sign-in is more than 10 minutes old (`code: recent_sign_in_required`: sign in again)",
        },
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "The account was deleted",
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {
            "model": RateLimitedBody,
            "description": "Five downloads in 24 hours are made; try again later",
        },
    },
)
async def download_my_data(
    *,
    session: SessionDep,
    current_user: OwnAccountUser,
    token: TokenDep,
    payload: Annotated[PersonalExportRequest, Body()] = PersonalExportRequest(),
) -> Response:
    message = (
        "For your safety, confirm it's you before downloading your data. "
        "Downloading needs a sign-in or a confirmation from the last 10 minutes."
    )
    await require_recent_sign_in(session, current_user, token, message=message)

    async def still_signed_in(locked: AsyncSession, user: User) -> None:
        await require_recent_sign_in(
            locked, user, token, message=message, read_again=True
        )

    download = await personal_export.make_download(
        session,
        user=current_user,
        file_format=payload.format,
        still_signed_in=still_signed_in,
    )
    await session.commit()
    return Response(
        content=download.content,
        media_type=download.media_type,
        headers={
            "Content-Disposition": f'attachment; filename="{download.filename}"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.post(
    "/signup",
    response_model=Message,
    status_code=status.HTTP_200_OK,
    summary="Password sign-up (retired)",
    description=(
        "Retired (#958). This never creates a password account. It answers as the "
        "emailed-code start does (the same reply for every address) and sends a "
        "sign-in code. It sends no Terms version, so the code cannot create an "
        "account (the agreement is the button, #3419); an existing account signs "
        "in. Use "
        "/auth/email-code/start and /auth/email-code/verify. It cannot carry a "
        "Turnstile token, so while AUTH_TURNSTILE_SECRET_KEY is set it answers "
        '400 "Verification failed" and sends nothing.'
    ),
    responses={
        400: {"model": ApiError, "description": "Turnstile verification failed"},
        429: {"model": RateLimitedBody, "description": "Rate limit exceeded"},
    },
)
@limiter.limit("5/minute")
async def register_user(
    request: Request, session: SessionDep, user_in: UserRegister
) -> Any:
    # No token field: otherwise this would bypass the code start's bot check.
    await require_turnstile(request, None, auth_turnstile_policy(), session=session)
    # The submitted password, names and username are discarded on purpose.
    return await app_service.account_email_code_start(
        session=session,
        body=AccountEmailCodeStart(email=user_in.email),
        client_ip=mail_limit_address(request),
    )


@router.get(
    "/{user_id}",
    response_model=UserPublic,
    summary="Get user by ID",
    description="Return yourself or a user within active management scope. Scoped managers cannot read platform administrator accounts.",
    responses={
        status.HTTP_200_OK: {"description": "User returned"},
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Insufficient privileges",
        },
    },
)
async def read_user_by_id(
    user_id: uuid.UUID, session: SessionDep, current_user: CurrentUser
) -> Any:
    """
    Get a specific user by id.
    """
    user = await session.get(User, user_id)
    if not user:
        raise NotFoundError(ERROR_USER_NOT_FOUND)
    if user.id == current_user.id:
        return user
    if not is_user_manager(current_user):
        raise AuthorizationError(ERROR_INSUFFICIENT_PRIVILEGES)
    await service.require_user_management(session, current_user, user)
    return (await _with_closures(session, [user]))[0]


#: Fields a GMS portal session may change with its own step-up (``gaa-admin``,
#: #4203); any other field needs the admin console's step-up.
_GMS_PORTAL_USER_FIELDS = frozenset(
    {
        "is_active",
        "restore_closure_id",
        "title",
        "first_name",
        "middle_name",
        "last_name",
    }
    | cms_access.GRANT_FIELDS
)
_NAME_FIELDS = frozenset({"title", "first_name", "middle_name", "last_name"})


def _beyond_delegated_fields(user_in: UserUpdate) -> bool:
    """True when the edit goes past what a delegated manager may do: names and titles
    and CMS access (``cms.access.assign``). Deactivation, reactivation, email, password,
    username and ``is_superuser`` stay superuser-only."""
    return bool(user_in.model_fields_set - _NAME_FIELDS - cms_access.GRANT_FIELDS)


@router.patch(
    "/{user_id}",
    response_model=UserPublic,
    summary="Update user by ID",
    description="Update a user within active management scope. Scoped managers may correct names and titles; a holder of `cms.access.assign` (needs two-step sign-in and a fresh step-up) may set cms_access and cms_signal_access within scope (cms_signal_access only to `none` while Signal's CMS section is switched off, 409 `cms_signal_off`); deactivation, reactivation, email, password, username and is_superuser are superuser-only. Setting is_superuser to true is refused (403): use a superuser invitation. A superuser's change to anything but names and titles, and a superuser's delete, need a fresh step-up (403 `step_up_required`); delegated `user.manage` holders are never asked. A GMS portal session steps up with its own authenticator code for is_active, cms_access, cms_signal_access and names; any other field needs the admin console. Reactivating an account that holds a console role or is a superuser needs the console's step-up. On an account that its owner closed (`closed_until`), `is_active: true` restores it: the old password, passkeys and Google link stop working, the authenticator stays unless `remove_authenticator` is true (admin console only), and `is_active: false` is refused (409). `restore_closure_id` is needed for it and names the closing that the administrator was shown (409 otherwise). Setting is_superuser to false needs a superuser with an authenticator and a two-step sign-in; it is audited, the other superusers are emailed, and the last active superuser cannot be removed (409). Deactivating the last active superuser is refused (409) too.",
    responses={
        status.HTTP_200_OK: {"description": "User updated"},
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Insufficient privileges, is_superuser true (invitation only), or removing superuser status without a superuser authenticator and two-step sign-in",
        },
        status.HTTP_404_NOT_FOUND: {"model": ApiError, "description": "User not found"},
        status.HTTP_409_CONFLICT: {
            "model": ApiError,
            "description": "Email already exists, the account has been deleted, or removing superuser status or deactivating the account would leave no active superuser",
        },
    },
)
async def update_user(
    *,
    session: SessionDep,
    user_id: uuid.UUID,
    user_in: UserUpdate,
    current_user: Annotated[User, Depends(get_current_user_manager)],
    token: TokenDep,
) -> Any:
    """
    Update a user.
    """

    if current_user.is_superuser and (
        user_in.model_fields_set - {"title", "first_name", "middle_name", "last_name"}
    ):
        # ADR-0070 access rule: activation, email, CMS grants, privilege fields and
        # demotion change who can sign in or what they hold. Name and title edits and
        # delegated user.manage holders are not asked (a non-superuser returns early).
        await step_up.require_step_up_on_console(
            session,
            current_user,
            token,
            # The GMS portal only sends is_active or a CMS grant (and names); any
            # other field (password, email, username, is_superuser) needs the console.
            console_only=not (user_in.model_fields_set <= _GMS_PORTAL_USER_FIELDS),
        )
    db_user = await session.get(User, user_id)
    if not db_user:
        raise NotFoundError(ERROR_USER_NOT_FOUND)
    await service.require_user_management(session, current_user, db_user)
    if user_in.is_active is False:
        # user.accounts.deactivate (split from user.manage, #3424); still superuser-only below.
        require_permission(
            current_user=current_user, permission_key="user.accounts.deactivate"
        )
    if user_in.model_fields_set & cms_access.GRANT_FIELDS:
        # cms.access.assign (#3424): elevated. A superuser's step-up was asked above; a
        # holder who is not a superuser needs an MFA session and a fresh step-up here.
        require_permission(
            current_user=current_user, permission_key="cms.access.assign"
        )
        if not current_user.is_superuser:
            await step_up.require_step_up_on_portal(session, current_user, token)
        # Taking the grant away works at any time.
        if user_in.cms_signal_access in cms_access.GRANTED and not (
            await cms_access.is_signal_open(session)
        ):
            raise SignalCmsOffError()
    if user_in.is_active is True:
        # Reactivation revives the console roles a deactivation left in place (#3453).
        # Read-only, before any lock or write, so a refusal changes nothing.
        await step_up.require_step_up_to_reactivate(
            session, current_user, token, db_user
        )
    if not current_user.is_superuser and (
        db_user.is_superuser
        or current_user.id == db_user.id
        or _beyond_delegated_fields(user_in)
        or "is_superuser" in user_in.model_fields_set
    ):
        raise AuthorizationError(ERROR_INSUFFICIENT_PRIVILEGES)
    if user_in.email:
        existing_user = await service.get_user_by_email(
            session=session, email=user_in.email
        )
        if existing_user and existing_user.id != user_id:
            raise AppException(ERROR_USER_EXISTS, 409)
    if "password" in user_in.model_fields_set and user_in.password:
        # Before any change in this request, so a refused password changes nothing.
        await breached_passwords.refuse_if_breached(user_in.password, session=session)
    # A closed account (#5140): on restores it, off is refused.
    await closures.before_admin_change(
        session,
        user=db_user,
        active=user_in.is_active,
        actor=current_user,
        new_email=user_in.email,
        remove_authenticator=user_in.remove_authenticator,
        closure_id=user_in.restore_closure_id,
    )
    if "is_superuser" in user_in.model_fields_set:
        if user_in.is_superuser is None:
            raise AppException("is_superuser must be true or false", 422)
        if user_in.is_superuser:
            raise SuperuserByInvitationError()
        # Removing superuser status: a two-step sign-in, an audit row and notices.
        await invitations.require_superuser_session(session, current_user, token=token)
        await invitations.demote_superuser(session, actor=current_user, target=db_user)
    # Commits the demotion together with the other fields, so it is one transaction.
    saved = await service.update_user(session=session, db_user=db_user, user_in=user_in)
    return (await _with_closures(session, [saved]))[0]


@router.delete(
    "/{user_id}",
    summary="Delete user by ID",
    description="Delete a global account by ID (superuser only, and it needs a recently stepped-up admin console session: a GMS portal session can never satisfy it and gets 403, as does an unstepped console session with `step_up_required`). The account is anonymised, not removed. The last active superuser cannot be deleted (409).",
    responses={
        status.HTTP_200_OK: {"description": "User deleted"},
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Insufficient privileges or self-deletion",
        },
        status.HTTP_404_NOT_FOUND: {"model": ApiError, "description": "User not found"},
        status.HTTP_409_CONFLICT: {
            "model": ApiError,
            "description": "Would leave no active superuser",
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "model": ApiError,
            "description": (
                "The daily reminders are being written, and nothing was deleted: try "
                "again after `Retry-After` seconds"
            ),
        },
    },
)
async def delete_user(
    session: SessionDep,
    current_user: Annotated[User, Depends(get_current_user_manager)],
    user_id: uuid.UUID,
    token: TokenDep,
) -> Message:
    # ADR-0070 access rule: anonymising an account removes its access.
    await step_up.require_step_up_on_console(
        session, current_user, token, console_only=True
    )
    user = await session.get(User, user_id)
    if not user:
        raise NotFoundError(ERROR_USER_NOT_FOUND)
    await service.require_user_management(session, current_user, user)
    if not current_user.is_superuser:
        raise AuthorizationError("Global account deletion requires a superuser")
    if user.id == current_user.id:
        raise AuthorizationError(ERROR_SUPERUSER_DELETE_SELF)
    if user.is_superuser and not current_user.is_superuser:
        raise AuthorizationError(ERROR_INSUFFICIENT_PRIVILEGES)
    await service.delete_user(session=session, user=user, actor=current_user)
    return Message(message=SUCCESS_USER_DELETED)
