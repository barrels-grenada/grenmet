"""What the owner of a closed account can do without being signed in (#5140).

The proof is that of an ordinary sign-in with an emailed code, second step included. It
gives no session: a token for downloads, spent by ``restore`` or ``wipe``. A stranger who types
an address gets the same reply whether it has a closed account, an open one or none.
"""

import asyncio
import logging
from collections.abc import Awaitable, Callable
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from src import email_layout as layout
from src.auth import (
    app_service,
    closure_emails,
    closures,
    modern_service,
    personal_export,
    service,
)
from src.auth.closed_account_schemas import PersonalExportWithProof
from src.auth.closure_models import AccountClosure
from src.auth.config import auth_settings
from src.auth.lockout import (
    closed_account_cooldown,
    closed_account_ip_limit,
    closed_account_send_limit,
)
from src.auth.models import User
from src.auth.modern_service import digest
from src.email import run_send, send_email
from src.email_config import email_settings
from src.exceptions import AppException
from src.models import Message
from src.organisations import grants

logger = logging.getLogger(__name__)

CODE_PURPOSE = "closed-account-code"
PROOF_PURPOSE = "closed-account-proof"
PROOF_MINUTES = 10

_pending: set[asyncio.Task[None]] = set()


class SecondStepNeededError(AppException):
    """400 after a right emailed code: the account also uses an authenticator."""

    CODE = "second_step_required"

    def __init__(self) -> None:
        super().__init__("Enter the code from your authenticator app.", 400)
        self.extra = {"code": self.CODE}


async def start(session: AsyncSession, *, email: str, client_ip: str | None) -> Message:
    reply = Message(message=app_service.GENERIC_SENT)
    if not await _request_allowed(client_ip, email):
        return reply
    user = await app_service._account_by_email(session, email)
    closed = user is not None and await closures.restorable(session, user) is not None
    # The same work for every address, so the time of the reply tells nothing. A code
    # for an address without a closed account is mailed to nobody and opens nothing.
    code = await app_service._issue_code(
        session,
        purpose=CODE_PURPOSE,
        target=email,
        user_id=user.id if user is not None and closed else None,
    )
    await session.commit()  # commit: the code must be stored before it is mailed
    if user is None or not closed:
        return reply
    if email_settings.EMAILS_ENABLED:
        app_service._schedule_code_email(
            email=user.email,
            app_label="closed Barrels account",
            code=code,
            subject=f"{code} is your Barrels code",
        )
    elif auth_settings.ENVIRONMENT == "local":
        logger.warning("Closed account code for %s: %s", email, code)
    return reply


async def _request_allowed(client_ip: str | None, email: str) -> bool:
    """As for sign-in codes, with counts of their own (``lockout.py``). They count the
    address as typed: asking for ``ann+x@`` must not use up what ``ann@`` may ask for,
    and mails nobody."""
    if client_ip is not None and not await closed_account_ip_limit.allow(client_ip):
        return False
    if not await closed_account_cooldown.allow(email):
        return False
    return await closed_account_send_limit.allow(email)


async def check(
    session: AsyncSession, *, email: str, code: str, totp_code: str | None
) -> tuple[str, AccountClosure]:
    """The proof token and the closure. A missing or wrong authenticator code does not
    spend the emailed one, so the person can type it again."""
    challenge = await app_service._verify_code(
        session, purpose=CODE_PURPOSE, target=email, code=code, consume=False
    )
    user = await session.get(User, challenge.user_id) if challenge.user_id else None
    closure = await closures.restorable(session, user)
    # The address too: an administrator may have moved the account to another mailbox.
    if user is None or closure is None or user.email.lower() != email:
        raise closures.NotRestorableError()
    # As at a sign-in with a code: an authenticator that a stranger may have set on an
    # address that was never proved is not asked for. The restore takes it away.
    if not await app_service.drops_authenticator(session, user):
        if user.totp_enabled and not totp_code:
            raise SecondStepNeededError()
        # Not the lock of wrong passwords: any stranger can set that one.
        await app_service._require_totp(session, user, totp_code, password_lock=False)
    await session.delete(challenge)
    proof = await modern_service.issue(
        session,
        PROOF_PURPOSE,
        user_id=user.id,
        data={"closure": str(closure.id), "email": digest(email)},
        minutes=PROOF_MINUTES,
    )
    return proof, closure


async def export(
    session: AsyncSession,
    body: PersonalExportWithProof,
    *,
    is_disconnected: Callable[[], Awaitable[bool]],
) -> personal_export.Download | None:
    """A download leaves the proof usable until its original deadline."""
    user_id = await _owner(session, body.proof)

    async def check_owner(locked: AsyncSession, user: User) -> None:
        challenge = await modern_service.peek(locked, body.proof, PROOF_PURPOSE)
        closure = await closures.restorable(locked, user)
        if (
            service.is_anonymised(user)
            or challenge.user_id != user.id
            or challenge.data.get("email") != digest(user.email.lower())
            or closure is None
            or challenge.data.get("closure") != str(closure.id)
        ):
            raise closures.NotRestorableError()

    owner = await session.get(User, user_id)
    if owner is None:
        raise closures.NotRestorableError()
    await check_owner(session, owner)
    await personal_export.start_download(user_id)
    user = await grants.lock_user(session, user_id, refuse_deleted=False)
    try:
        return await personal_export.make_download(
            session,
            user=user,
            file_format=body.format,
            still_authorized=check_owner,
            is_disconnected=is_disconnected,
        )
    except personal_export.NoExportForDeletedAccountError as exc:
        raise closures.NotRestorableError() from exc


async def restore(
    session: AsyncSession, *, proof: str, closed_by_someone_else: bool
) -> None:
    user_id = await _owner(session, proof)
    await grants.lock_user(session, user_id, refuse_deleted=False)
    closure_id = await _spend(session, proof)
    await closures.restore(
        session,
        user_id=user_id,
        closure_id=closure_id,
        not_me=closed_by_someone_else,
    )


async def wipe(session: AsyncSession, *, proof: str) -> None:
    """Delete now instead of on the final date. Commits, as every deletion does."""
    user_id = await _owner(session, proof)
    closure = await closures.lock_pending(session, user_id)
    await grants.lock_affected_rosters(session, user_id)
    closure_id = await _spend(session, proof)
    if closure is None or closure.id != closure_id:
        raise closures.NotRestorableError()
    user = await session.get_one(User, user_id)
    await service.require_no_live_employment(session, user)
    await service.delete_user(
        session=session,
        user=user,
        erase_business_contacts=closure.erase_business_contacts,
    )


async def _owner(session: AsyncSession, proof: str) -> UUID:
    """Whose proof this is, read before any lock: the account lock comes first, as in a
    deletion, and only then the proof is spent."""
    challenge = await modern_service.peek(session, proof, PROOF_PURPOSE)
    if challenge.user_id is None:
        raise closures.NotRestorableError()
    return challenge.user_id


async def _spend(session: AsyncSession, proof: str) -> UUID:
    """Use the proof up. Returns its closure. It no longer counts when the account has
    moved to another mailbox since. The caller holds the account lock, which a change of
    address by an administrator takes too; the address is read again under it."""
    challenge = await modern_service.consume(session, proof, PROOF_PURPOSE)
    user = await session.get(User, challenge.user_id, populate_existing=True)
    if user is None or challenge.data.get("email") != digest(user.email.lower()):
        raise closures.NotRestorableError()
    return UUID(str(challenge.data["closure"]))


async def answer_sign_in_request(
    session: AsyncSession, user: User, *, new_password: bool = False
) -> None:
    """Somebody asked for a sign-in code or a password link for a closed account. The
    reply on the page stays the usual one; the mailbox gets the way back instead."""
    closure = await closures.restorable(session, user)
    if closure is None or not email_settings.EMAILS_ENABLED:
        return
    card = closure_emails.sign_in_attempt(closure.wipe_at, new_password=new_password)
    # In the background, like the code it replaces, so the reply takes as long.
    task = asyncio.get_running_loop().create_task(_deliver(user.email, card))
    _pending.add(task)
    task.add_done_callback(_pending.discard)


async def _deliver(email: str, card: layout.EmailCard) -> None:
    try:
        rendered = await layout.render_card(card)
        await run_send(
            send_email,
            kind="requested",
            email_to=email,
            subject=rendered.subject,
            html_content=rendered.html,
        )
    except Exception as exc:
        # Only the class: the message or traceback could carry the address.
        logger.warning(
            "Closed account email could not be sent",
            extra={"error_type": type(exc).__name__},
        )
