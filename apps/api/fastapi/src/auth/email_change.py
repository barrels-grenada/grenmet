"""Changing the account email (issues #1535, #3083).

``User.email`` is the sign-in and reset identity, so a new address is never used until
it is proven. The person first passes "Confirm it's you" (``require_recent_sign_in``),
then ``POST /auth/users/me/email-change/code`` mails a six-digit code to the NEW
address, and ``PATCH /auth/users/me`` with that ``email_code`` switches to it. Until
then the old address stays the sign-in and reset identity; the pending address lives
only in the code's challenge row. The code proves the mailbox, so the new address is
marked verified.

Wrong guesses count against the sign-in lockout (``lockout.record_sign_in_failure``
with the ``SIGNED_IN`` address). Every send and every change counts against
``ATTEMPT_LIMIT`` for the account, so a taken address (409) cannot be probed without
limit. Once the change is saved, the old address is told through the notifications
outbox (``notify_old_address``), in the same transaction.
"""

import logging

from fastapi.concurrency import run_in_threadpool
from limits import parse
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import app_service
from src.auth.exceptions import (
    AccountLockedError,
    EmailChangeProofRequiredError,
    EmailChangeRateLimitedError,
)
from src.auth.lockout import (
    SIGNED_IN,
    email_code_cooldown,
    email_code_send_limit,
    normalised_address,
    record_sign_in_failure,
    reset_sign_in,
    sign_in_locked,
)
from src.auth.models import User
from src.auth.modern_models import AuthChallenge
from src.auth.user_queries import get_user_by_email
from src.email_colour import DEFAULT_ACCENT
from src.email_config import email_settings
from src.exceptions import AppException
from src.notifications import service as notification_service
from src.rate_limit import limiter

logger = logging.getLogger(__name__)

CODE_PURPOSE = "email-change"
CODE_APP_LABEL = "account"


#: Generic on purpose: this code can move a passwordless account to a new
#: mailbox, so it never appears in a lock-screen preview (docs/security.md).
CODE_SUBJECT = "Your email change code"
CODE_SENT_MESSAGE = "If that address can be used, we sent a 6-digit code to it."
# Attempts to change the email, per account. Counted before the proof is checked.
ATTEMPT_LIMIT = "10/hour"
ATTEMPT_BUCKET = "email-change"
NOTICE_SUBJECT = "Your email address was changed"
NOTICE_TEMPLATE = "notification"
NOTICE_BODY = (
    "The email address on your account was changed. If you made this change, there is "
    "nothing to do. If you did not, contact a Barrels administrator straight away."
)


async def _within_attempt_limit(user: User) -> bool:
    """Count one attempt for this account; False once the limit is used up.

    Fails open when the limiter's store is down, like the other limits here."""
    if not limiter.enabled:
        return True
    try:
        return bool(
            await run_in_threadpool(
                limiter.limiter.hit,
                parse(ATTEMPT_LIMIT),
                ATTEMPT_BUCKET,
                str(user.id),
            )
        )
    except Exception:  # the limiter's store (Redis) is down: serve, but say so
        logger.warning("Email change limiter unavailable; allowing the attempt")
        return True


async def require_attempt(user: User) -> None:
    """Count one attempt to change this account's email; 429 once the limit is used
    up. Called for every send of a code and every change, so the 409 on a taken
    address cannot be asked without limit."""
    if not await _within_attempt_limit(user):
        raise EmailChangeRateLimitedError()


async def start_code(*, session: AsyncSession, user: User, new_email: str) -> None:
    """Email a code to the NEW address; the address changes only once it is proven.

    The reply is the same whether or not another account already uses the address, so
    it is not a way to find registered addresses: for a taken address nothing is sent
    and the change later fails as a wrong code. Counted against ``ATTEMPT_LIMIT``
    (429, it is the account's own limit) and limited per mailbox by the same cooldown
    and hourly cap as sign-in codes, which answer 200 and send nothing."""
    await require_attempt(user)
    key = normalised_address(new_email)
    # A mailbox that is cooling down or capped gets the same 200 as success and no
    # mail, so the reply says nothing about a code recently sent to it.
    if not await email_code_cooldown.allow(key):
        return
    if not await email_code_send_limit.allow(key):
        return
    if new_email.casefold() == user.email.casefold():
        return
    if await get_user_by_email(session=session, email=new_email) is not None:
        return
    code = await app_service._issue_code(
        session, purpose=CODE_PURPOSE, target=new_email, user_id=user.id
    )
    await session.commit()
    # Sent after the commit, in the background, like the sign-in code: the code is
    # held only in memory and in its hash, never in the outbox.
    app_service._schedule_code_email(
        email=new_email,
        app_label=CODE_APP_LABEL,
        code=code,
        subject=CODE_SUBJECT,
    )


async def require_new_address_code(
    *, session: AsyncSession, user: User, new_email: str, email_code: str | None
) -> None:
    """Raise unless ``email_code`` is the live code sent to ``new_email`` for this
    account. Single use, expiring, locked after repeated wrong guesses; the code is
    used up here, so the caller must commit. Counts one attempt first."""
    await require_attempt(user)
    if await sign_in_locked(user.email, SIGNED_IN):
        raise AccountLockedError()
    if not email_code or not email_code.strip():
        raise EmailChangeProofRequiredError()
    try:
        challenge = await app_service._verify_code(
            session,
            purpose=CODE_PURPOSE,
            target=new_email,
            code=email_code.strip(),
            consume=False,
        )
    except AppException:
        await record_sign_in_failure(user.email, SIGNED_IN)
        raise
    if challenge.user_id != user.id:
        # Someone else asked for a code to this address: not this account's proof.
        await record_sign_in_failure(user.email, SIGNED_IN)
        raise AppException("That code is wrong or has expired. Request a new one.", 400)
    await session.delete(challenge)
    await reset_sign_in(user.email, SIGNED_IN)


async def forget_pending_codes(session: AsyncSession, user: User) -> None:
    """Delete every email-change code this account still has outstanding, so a code
    sent to another address cannot finish a later change. Called when a change
    completes, in the caller's transaction."""
    await session.execute(
        delete(AuthChallenge).where(
            AuthChallenge.user_id == user.id, AuthChallenge.purpose == CODE_PURPOSE
        )
    )


def notify_old_address(session: AsyncSession, *, old_email: str) -> None:
    """Queue the notice to the address the account has just left.

    Written in the caller's transaction; the worker sends it. Transactional, so it is
    not held back by marketing preferences or suppression of the address."""
    notification_service.enqueue_email(
        session=session,
        to_email=old_email,
        kind="requested",
        subject=NOTICE_SUBJECT,
        transactional=True,
        template=NOTICE_TEMPLATE,
        props={
            "projectName": email_settings.PROJECT_NAME,
            "accent": DEFAULT_ACCENT,
            "project_name": email_settings.PROJECT_NAME,
            "title": NOTICE_SUBJECT,
            "body": NOTICE_BODY,
            "linkUrl": None,
            "link_url": None,
        },
    )
