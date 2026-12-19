"""Administrator-mediated activation; never asserts ownership of an email inbox.

Challenges reuse the shared hashed, expiring, transaction-locked token store.
App readiness is calculated by the same policy functions used at sign-in.
"""

import secrets
import uuid
from datetime import timedelta
from urllib.parse import urlencode

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import Request

from src.audit import registry
from src.audit import service as audit
from src.auth import (
    account_notices,
    breached_passwords,
    email_verification,
    modern_service,
    placeholders,
    service,
    sign_in_setup,
    totp,
    usernames,
)
from src.auth.access import load_effective_roles
from src.auth.config import auth_settings
from src.auth.models import Session as LoginSession
from src.auth.models import User
from src.auth.modern_models import AuthChallenge
from src.auth.modern_schemas import EmailRequest
from src.auth.onboarding_schemas import (
    AccessBlocker,
    ActivationAccountCreate,
    ActivationConfirm,
    ActivationLink,
    AppAccessStatus,
    OnboardingStatus,
    VerificationResend,
)
from src.auth.policy import has_permission, require_permission
from src.auth.utils import get_password_hash_async
from src.exceptions import AppException
from src.utils.datetime import utc_now

PURPOSE = "staff_activation"
LIFETIME_MINUTES = 30


#: One global key per onboarding action (#3424). A superuser holds every one; no default
#: role does. The routes check the key (and MFA or step-up) first; the service checks
#: again so no other caller can skip it.
KEY_CREATE = "user.onboarding_accounts.create"
KEY_READ = "user.onboarding.read"
KEY_ISSUE = "user.activation.issue"
KEY_REVOKE = "user.activation.revoke"
KEY_VOUCH = "user.activation.vouch"
KEY_RESEND = "user.verification.resend"


def require_key(actor: User, key: str) -> None:
    require_permission(current_user=actor, permission_key=key)


async def target_user(session: AsyncSession, user_id: uuid.UUID) -> User:
    user = await session.scalar(
        select(User).where(User.id == user_id).with_for_update()
    )
    if user is None:
        raise AppException("Account not found", 404)
    return user


def can_activate(user: User) -> bool:
    # This is onboarding, not a bypass for recovery of established or privileged accounts.
    return bool(
        user.is_active
        and not user.is_superuser
        and (user.password_setup_pending or user.email_verified_at is None)
    )


async def record(
    session: AsyncSession, actor_id: uuid.UUID, user_id: uuid.UUID, action: str
) -> None:
    audit.set_actor(session, actor_id)
    await audit.record_change(
        session,
        entity_type="account",
        entity_id=str(user_id),
        record_type="account_activation",
        record_id=str(user_id),
        action=action,
        changes={"activation": (None, action)},
    )


async def create_account(
    session: AsyncSession, actor: User, body: ActivationAccountCreate
) -> User:
    require_key(actor, KEY_CREATE)
    placeholders.require_usable_identity(email=body.email, username=body.username)
    username = await usernames.require_creatable(session, body.username)
    if await session.scalar(
        select(User.id).where(func.lower(User.email) == str(body.email).lower())
    ):
        raise AppException("An account already uses that email or username", 409)
    user = User(
        **{**body.model_dump(), "username": username},
        hashed_password=await get_password_hash_async(secrets.token_urlsafe(48)),
        password_setup_pending=True,
        email_verification_required=True,
        registration_pending=False,
        is_active=True,
        is_superuser=False,
    )
    session.add(user)
    try:
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        raise AppException(
            "An account already uses that email or username", 409
        ) from error
    await record(session, actor.id, user.id, "created")
    await session.commit()
    await session.refresh(user)
    return user


async def _issuer_may_still_issue(
    session: AsyncSession, issuer: User, target: User
) -> bool:
    """The issuer still holds the issue key (a superuser always does) and, unless a
    superuser, the account is still within their ceiling. Checked when the link is used."""
    if not issuer.is_active:
        return False
    if not issuer.is_superuser:
        await load_effective_roles(session, issuer)
    if not has_permission(current_user=issuer, permission_key=KEY_ISSUE):
        return False
    try:
        await sign_in_setup.require_within_ceiling(session, issuer, target)
    except AppException:
        return False
    return True


async def issue_activation(
    session: AsyncSession, actor: User, user_id: uuid.UUID, confirmed: bool
) -> ActivationLink:
    require_key(actor, KEY_ISSUE)
    if not confirmed:
        raise AppException("Confirm the person's identity before issuing a link", 400)
    user = await target_user(session, user_id)
    if not can_activate(user):
        raise AppException(
            "Use account recovery for established accounts; inactive and superuser accounts cannot be activated here",
            409,
        )
    # A holder who is not a superuser never reaches an owner or an account above their own
    # access: the link would let them set that account's password.
    await sign_in_setup.require_within_ceiling(session, actor, user)
    await session.execute(
        delete(AuthChallenge).where(
            AuthChallenge.user_id == user.id, AuthChallenge.purpose == PURPOSE
        )
    )
    token = await modern_service.issue(
        session,
        PURPOSE,
        user_id=user.id,
        data={
            "email": user.email,
            "credential": modern_service.digest(user.hashed_password),
            "actor_id": str(actor.id),
        },
        minutes=LIFETIME_MINUTES,
    )
    expires = await session.scalar(
        select(AuthChallenge.expires_at).where(
            AuthChallenge.token_hash == modern_service.digest(token)
        )
    )
    await record(session, actor.id, user.id, "issued")
    await session.commit()
    return ActivationLink(
        activation_url=f"{auth_settings.AUTH_FRONTEND_URL.rstrip('/')}/activate#{urlencode({'token': token})}",
        expires_at=expires or utc_now() + timedelta(minutes=LIFETIME_MINUTES),
    )


async def revoke_activation(
    session: AsyncSession, actor: User, user_id: uuid.UUID
) -> None:
    require_key(actor, KEY_REVOKE)
    await target_user(session, user_id)
    await session.execute(
        delete(AuthChallenge).where(
            AuthChallenge.user_id == user_id, AuthChallenge.purpose == PURPOSE
        )
    )
    await record(session, actor.id, user_id, "revoked")
    await session.commit()


def _can_admin_activate(user: User) -> bool:
    # Like can_activate, but the account may already have a password and a pending
    # email-verification flag (the person cannot receive the link).
    return bool(user.is_active and not user.is_superuser)


async def admin_activate(
    session: AsyncSession,
    actor: User,
    user_id: uuid.UUID,
    reason: str,
    expected_email: str,
) -> OnboardingStatus:
    """Vouch for an existing account so it may receive roles and memberships.

    Owner decision 2026-10-21: satisfies ``require_verified_or_admin_activated`` only.
    It never sets ``email_verified_at`` and never clears the strict deposit gate
    (``require_verified_email``). Idempotent: an account that is already verified
    or already administrator-activated is left untouched and not re-audited."""
    require_key(actor, KEY_VOUCH)
    user = await target_user(session, user_id)
    if not _can_admin_activate(user):
        raise AppException(
            "Inactive and superuser accounts cannot be activated here", 409
        )
    if user.email.strip().lower() != expected_email.strip().lower():
        raise AppException(
            "The account's email address is not the one you confirmed", 409
        )
    audit.set_actor(session, actor.id)
    if (
        user.email_verified_at is not None
        or await email_verification.is_admin_activated(session, user)
    ):
        # Nothing to change, but every use of the power is on the record.
        await audit.record_change(
            session,
            entity_type="account",
            entity_id=str(user.id),
            record_type="account_activation",
            record_id=str(user.id),
            action="admin_activate_noop",
            changes={"reason": (None, reason), "email": (None, user.email)},
        )
        await session.commit()
    else:
        user.email_verification_required = False
        session.add(user)
        await audit.record_change(
            session,
            entity_type="account",
            entity_id=str(user.id),
            record_type="account_activation",
            record_id=str(user.id),
            action="activated",
            changes={
                "activation": (None, "activated"),
                "admin_override": (False, True),
                "reason": (None, reason),
                "email": (None, user.email),
            },
        )
        await session.commit()
    return await _status(session, user_id)


async def resend_verification(
    request: Request,
    session: AsyncSession,
    actor: User,
    user_id: uuid.UUID,
    reason: str,
) -> VerificationResend:
    """Send the existing-account verification email again and report the outcome."""
    require_key(actor, KEY_RESEND)
    user = await target_user(session, user_id)
    if not user.is_active:
        raise AppException("Inactive accounts cannot be sent a link", 409)
    audit.set_actor(session, actor.id)
    try:
        await modern_service.email_request(
            request, session, EmailRequest(email=user.email), await_delivery=True
        )
    except modern_service.VerificationDeliveryError:
        await session.rollback()
        delivered = False
    else:
        delivered = True
    await audit.record_change(
        session,
        entity_type="account",
        entity_id=str(user_id),
        record_type="account_activation",
        record_id=str(user_id),
        action="resend_sent" if delivered else "resend_failed",
        changes={"reason": (None, reason), "admin_override": (False, True)},
    )
    await session.commit()
    return VerificationResend(
        delivered=delivered,
        message=(
            "A verification link has been sent."
            if delivered
            else "Delivery is unavailable; the link was not sent."
        ),
    )


async def confirm_activation(session: AsyncSession, body: ActivationConfirm) -> None:
    # Administrator-issued sign-in setup links share this endpoint (see sign_in_setup).
    link_purpose = await session.scalar(
        select(AuthChallenge.purpose).where(
            AuthChallenge.token_hash == modern_service.digest(body.token),
            AuthChallenge.purpose.in_((PURPOSE, sign_in_setup.PURPOSE)),
        )
    )
    if link_purpose == sign_in_setup.PURPOSE:
        await sign_in_setup.confirm(session, body)
        return
    # Lock the account before its challenge, matching issuance/revocation lock order.
    user_id = await session.scalar(
        select(AuthChallenge.user_id).where(
            AuthChallenge.token_hash == modern_service.digest(body.token),
            AuthChallenge.purpose == PURPOSE,
        )
    )
    if user_id is None:
        raise AppException(
            "Activation link expired or already used. Ask your administrator for a new link.",
            400,
        )
    # After the token lookup (no outbound call for a made-up link), before the link is spent.
    await breached_passwords.refuse_if_breached(body.new_password)
    user = await target_user(session, user_id)
    challenge = await modern_service.consume(session, body.token, PURPOSE)
    issuer = await session.get(User, uuid.UUID(challenge.data["actor_id"]))
    if (
        not can_activate(user)
        or not issuer
        or not await _issuer_may_still_issue(session, issuer, user)
        or user.email != challenge.data.get("email")
        or modern_service.digest(user.hashed_password)
        != challenge.data.get("credential")
    ):
        raise AppException(
            "This activation is no longer valid. Ask your administrator for a new link.",
            400,
        )
    first_password = user.password_setup_pending
    user.hashed_password = await get_password_hash_async(body.new_password)
    user.password_changed_at = utc_now()
    user.password_setup_pending = False
    user.email_verification_required = False
    # No change to email_verified_at, staff approval, app grants, roles, or MFA.
    await session.execute(delete(AuthChallenge).where(AuthChallenge.user_id == user.id))
    await session.execute(delete(LoginSession).where(LoginSession.user_id == user.id))
    await record(session, user.id, user.id, "activated")
    session.add(user)
    account_notices.notify(
        session,
        email=user.email,
        change=account_notices.password_change(was_pending=first_password),
    )
    await session.commit()


async def status(
    session: AsyncSession, actor: User, user_id: uuid.UUID
) -> OnboardingStatus:
    require_key(actor, KEY_READ)
    return await _status(session, user_id)


async def _status(session: AsyncSession, user_id: uuid.UUID) -> OnboardingStatus:
    user = await target_user(session, user_id)
    common: list[AccessBlocker] = []
    if not user.is_active:
        common.append(AccessBlocker.INACTIVE)
    if user.password_setup_pending and user.email_verified_at is None:
        common.append(AccessBlocker.PASSWORD_SETUP)
    requires_mfa = auth_settings.AUTH_PRIVILEGED_MFA_MODE == "enforce" and (
        await service.holds_user_admin_key(session, user)
    )
    if requires_mfa and not (user.totp_enabled and totp.is_encrypted(user.totp_secret)):
        common.append(AccessBlocker.MFA_ENROLMENT)
    staff = [*common]
    if user.registration_pending:
        staff.append(AccessBlocker.STAFF_APPROVAL)
    cms = [*common]
    if not user.is_superuser and user.cms_access not in {"writer", "publisher"}:
        cms.append(AccessBlocker.CMS_GRANT)
    pending = await session.scalar(
        select(AuthChallenge.token_hash).where(
            AuthChallenge.user_id == user_id,
            AuthChallenge.purpose == PURPOSE,
            AuthChallenge.expires_at > utc_now(),
        )
    )
    return OnboardingStatus(
        user_id=user_id,
        email_verified=user.email_verified_at is not None,
        password_setup_pending=user.password_setup_pending,
        activation_pending=pending is not None,
        can_issue_activation=can_activate(user),
        admin_activated=await email_verification.is_admin_activated(session, user),
        apps=[
            AppAccessStatus(
                app="gaa-admin",
                label="GMS Admin",
                available=service.is_staff_eligible(user)
                and AccessBlocker.MFA_ENROLMENT not in staff,
                requires_mfa_sign_in=requires_mfa,
                blockers=staff,
            ),
            AppAccessStatus(
                app="cms",
                label="GMS content",
                available=await service.is_eligible_for_app(
                    session=session, user=user, app_key="cms"
                )
                and AccessBlocker.MFA_ENROLMENT not in cms,
                requires_mfa_sign_in=requires_mfa,
                blockers=cms,
            ),
        ],
    )


async def _can_read_history(session: AsyncSession, actor: User, entity_id: str) -> bool:
    _ = session
    return actor.is_superuser or str(actor.id) == entity_id


registry.register_entity("account", _can_read_history)
