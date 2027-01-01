"""Closing an account that its owner can still restore (#5140).

``DELETE /auth/users/me`` closes the account while ``releases.ACCOUNT_RESTORE`` is on:
nobody is signed in to it any more and it takes part in nothing, but its data stays for
``ACCOUNT_RESTORE_DAYS``. Until ``wipe_at`` the owner can restore it or have it wiped
at once (``closed_accounts.py``); after it the hourly job wipes it with the ordinary
``service.delete_user``. An administrator's deletion does not wait: it wipes at once.

What ends at the closing for good, because it is access somebody else gave: staff
roles, content access, and memberships of organisations that have another owner. A
restore does not bring those back; an administrator gives them again. What the person
set up alone stays and is only paused: their own sign-in methods, the apps they joined,
and an organisation they are the only owner of.

States: open (``ended_at`` empty), then ``restored`` or ``wiped``. Lock order is that of
account deletion: account, rosters in id order, rows. Everything here flushes; the
route or the job commits.
"""

import hashlib
import hmac
import logging
import secrets
import uuid
from collections.abc import Iterable
from datetime import datetime, timedelta
from typing import Final

from sqlalchemy import delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import email_layout as layout
from src.auth import account_notices, closure_emails, service, totp, usernames
from src.auth.account_security import record_security
from src.auth.closure_models import AccountClosure
from src.auth.config import auth_settings
from src.auth.constants import ERROR_SUPERUSER_DELETE_SELF
from src.auth.models import (
    Role,
    User,
    UserRoleAssignment,
    UserRoleLink,
)
from src.auth.models import Session as LoginSession
from src.auth.modern_models import AuthChallenge
from src.exceptions import AppException, AuthorizationError
from src.utils.datetime import utc_now
from src.utils.email_hash import get_pepper

logger = logging.getLogger(__name__)

RESTORED: Final = "restored"
WIPED: Final = "wiped"

#: The reminder goes out this long before the wipe.
REMINDER_BEFORE = timedelta(days=3)
REMINDER_PREFIX = "account-closure-reminder:"
#: A restore is worth hearing of at least this long.
RESTORED_MAIL_LASTS = timedelta(days=7)


class ClosedAccountError(AppException):
    """403 to somebody who proved the account is theirs: it is closed, not gone."""

    CODE = "account_closed"

    def __init__(self, closure: AccountClosure) -> None:
        super().__init__(
            "This account is closed. You can restore it until "
            f"{closure_emails.final_date(closure.wipe_at)} at "
            f"{closure_emails.restore_url()}.",
            403,
        )
        self.extra = {
            "code": self.CODE,
            "restorable_until": closure.wipe_at.isoformat() + "Z",
        }


class NotRestorableError(AppException):
    """409: restored or wiped meanwhile, or the final date has passed."""

    def __init__(self) -> None:
        super().__init__("This account can no longer be restored.", 409)


class ClosedByOwnerError(AppException):
    """409 to an administrator: switching a closed account off would not hold."""

    def __init__(self) -> None:
        super().__init__(
            "The owner closed this account and can still restore it. Delete the "
            "account to stop that.",
            409,
        )


class DeletedByOwnerError(AppException):
    """409 to an administrator who switches a closed account on without naming the
    closing: their screen was read before the owner closed it."""

    def __init__(self) -> None:
        super().__init__(
            "The owner deleted this account. Reload the page to see it, then restore it.",
            409,
        )


class AuthenticatorNotRemovableError(AppException):
    """409: only the restore of a closed account can remove an authenticator."""

    def __init__(self) -> None:
        super().__init__(
            "An authenticator can only be removed while restoring an account that "
            "its owner closed.",
            409,
        )


async def pending(session: AsyncSession, user_id: uuid.UUID) -> AccountClosure | None:
    """The open closure of an account, also when its final date has passed."""
    closure: AccountClosure | None = await session.scalar(
        select(AccountClosure)
        .where(AccountClosure.user_id == user_id, AccountClosure.ended_at.is_(None))
        .execution_options(populate_existing=True)
    )
    return closure


async def restorable(session: AsyncSession, user: User | None) -> AccountClosure | None:
    """The open closure of an account whose final date has not passed."""
    if user is None or user.is_active:
        return None
    closure = await pending(session, user.id)
    return closure if closure and utc_now() < closure.wipe_at else None


async def open_closures(
    session: AsyncSession, user_ids: Iterable[uuid.UUID]
) -> dict[uuid.UUID, AccountClosure]:
    """Of these accounts, those that their owner closed, for the people screens."""
    rows = await session.scalars(
        select(AccountClosure).where(
            AccountClosure.user_id.in_(set(user_ids)), AccountClosure.ended_at.is_(None)
        )
    )
    return {closure.user_id: closure for closure in rows}


async def refuse_if_closed(session: AsyncSession, user: User | None) -> None:
    """Tell a person at sign-in that the account is closed and how it comes back. Only
    after a password, code or Google proved who asks: a stranger learns nothing."""
    if closure := await restorable(session, user):
        raise ClosedAccountError(closure)


async def close(
    session: AsyncSession, *, user_id: uuid.UUID, erase_business_contacts: bool
) -> AccountClosure:
    """Close the account now and set the date of its wipe."""
    from src.domains import account_closure_steps
    from src.organisations import grants as organisation_grants
    from src.rewards import service as rewards_service

    user = await organisation_grants.lock_user(session, user_id)
    earlier = await pending(session, user_id)
    if earlier and not user.is_active:
        # A second click, or two devices: one closure and one mail.
        return earlier
    if not user.is_active:
        raise AuthorizationError("This account is switched off")
    # Asked again after the lock: both can change while a request waits.
    if user.is_superuser:
        raise AuthorizationError(ERROR_SUPERUSER_DELETE_SELF)
    await service.require_no_live_employment(session, user)
    await organisation_grants.lock_affected_rosters(session, user_id)
    await usernames.lock_for_deletion(session, user)
    # And under the row lock: an accepted superuser invitation or an offboarding takes
    # only that one.
    await session.refresh(user, ["is_active", "is_superuser"])
    if not user.is_active:
        raise AuthorizationError("This account is switched off")
    if user.is_superuser:
        raise AuthorizationError(ERROR_SUPERUSER_DELETE_SELF)

    now = utc_now()
    if earlier:
        # The owner deletes it again: the mail of the new closure says all there is to say.
        await end_if_active(session, user, earlier, now, tell_owner=False)
    closure = AccountClosure(
        user_id=user_id,
        closed_at=now,
        wipe_at=now + timedelta(days=auth_settings.ACCOUNT_RESTORE_DAYS),
        erase_business_contacts=erase_business_contacts,
        paused={},
    )
    session.add(closure)
    paused = {}
    for domain, (pause, _resume) in account_closure_steps().items():
        if state := await pause(session, user_id):
            paused[domain] = state
    closure.paused = paused
    roles_ended = await _end_given_roles(session, user_id, now)
    memberships_ended = await _leave_shared_organisations(session, user_id)
    await rewards_service.cancel_open_redemptions(session, account=user)
    await _sign_out_everywhere(session, user, now)
    user.is_active = False
    user.cms_access = "none"
    user.cms_signal_access = "none"
    # The approval for staff apps ends too; an administrator gives it again. An approved
    # person whose address was never proved keeps the authenticator all the same.
    if not user.registration_pending and user.email_verified_at is None:
        closure.kept_authenticator = _authenticator_mark(user, user.email)
    user.registration_pending = True
    user.staff_access_requested_at = None
    user.updated_at = now
    await session.flush()
    await _audit(
        session,
        closure,
        action="account_closed",
        actor_id=user_id,
        changes={
            "account": ("open", "closed"),
            "wipe_at": (None, closure.wipe_at.isoformat()),
            "roles_ended": (None, roles_ended),
            "memberships_ended": (None, memberships_ended),
        },
    )
    await _mail(
        session, user, closure, closure_emails.closed(closure.wipe_at), "closed"
    )
    return closure


async def restore(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    closure_id: uuid.UUID | None = None,
    actor_id: uuid.UUID | None = None,
    not_me: bool = False,
    remove_authenticator: bool = False,
    new_email: str | None = None,
) -> AccountClosure:
    """Open the account again; the caller has checked who asks. Signs nobody in.

    ``not_me``: somebody else closed it. That person knew a way in, so the password,
    passkeys and Google sign-in go too and the owner sets new ones after an emailed
    code. The authenticator stays: without it the mailbox alone would be enough. Only an
    administrator can ask for its removal. ``new_email`` is told too: the caller moves
    the account there."""
    from src.auth import app_service
    from src.organisations import grants as organisation_grants

    user = await organisation_grants.lock_user(session, user_id, refuse_deleted=False)
    closure = await pending(session, user_id)
    now = utc_now()
    if (
        closure is None
        or (closure_id is not None and closure.id != closure_id)
        or service.is_anonymised(user)
        # An administrator still can: the wipe may be waiting for HR.
        or (now >= closure.wipe_at and actor_id is None)
    ):
        raise NotRestorableError()
    await usernames.lock_for_deletion(session, user)
    user.is_active = True
    user.updated_at = now
    if actor_id is None:
        if await app_service.drops_authenticator(session, user):
            app_service.clear_authenticator(user)
        # The emailed code that led here is the first proof of the mailbox: whoever set
        # the ways in before it may be somebody else.
        not_me = not_me or user.email_verified_at is None
        user.email_verified_at = user.email_verified_at or now
        user.registration_pending = True
    if not_me:
        await _retire_sign_in_methods(session, user, actor_id=actor_id or user_id)
    addresses = [user.email]
    if new_email is not None and new_email.lower() != user.email.lower():
        addresses.append(new_email)
    if remove_authenticator and user.totp_enabled and actor_id is not None:
        await _remove_authenticator(
            session, user, actor_id=actor_id, addresses=addresses
        )
    if actor_id is None:
        # The code that led here proved the address: marks of earlier closings end too.
        await forget_kept_authenticator(session, user_id)
    elif len(addresses) > 1:
        await _keep_authenticator_at(session, closure, user, addresses[-1])
    await _resume(session, closure)
    _end(closure, RESTORED, now)
    # A sign-in that was under way while the account closed must not wake up now.
    await session.execute(delete(LoginSession).where(LoginSession.user_id == user_id))
    # Outstanding codes and proofs were for the closed account.
    await session.execute(delete(AuthChallenge).where(AuthChallenge.user_id == user_id))
    await session.flush()
    await _audit(
        session,
        closure,
        action="account_restored",
        actor_id=actor_id or user_id,
        changes={"account": ("closed", "open"), "not_me": (None, not_me)},
    )
    for address in addresses:
        await _mail(
            session, user, closure, closure_emails.restored(), "restored", address
        )
    return closure


async def end_if_active(
    session: AsyncSession,
    user: User,
    closure: AccountClosure,
    now: datetime,
    *,
    tell_owner: bool = True,
) -> bool:
    """End the open closure of an account that is active: something other than
    ``restore`` opened it, such as an API server on an older release. What was paused
    goes on; the ways in and the sessions stay, because somebody is using them. The
    caller holds the account lock."""
    # The row too: switching an account off (HR, an administrator) takes only that one.
    await session.refresh(user, ["is_active"], with_for_update=True)
    if not user.is_active:
        return False
    await _resume(session, closure)
    _end(closure, RESTORED, now)
    await session.flush()
    await _audit(
        session,
        closure,
        action="account_restored",
        actor_id=None,
        changes={
            "account": ("closed", "open"),
            "reason": (None, "The account was active already"),
        },
    )
    logger.error(
        "A closed account was active without a restore; its closure is ended",
        extra={"user_id": str(user.id)},
    )
    if tell_owner:
        # They were promised a wipe on a date, and it will not come.
        await _mail(session, user, closure, closure_emails.restored(), "restored")
    return True


async def _resume(session: AsyncSession, closure: AccountClosure) -> None:
    from src.domains import account_closure_steps

    steps = account_closure_steps()
    for domain, state in closure.paused.items():
        if domain in steps:
            await steps[domain][1](session, closure.user_id, state)


async def lock_pending(
    session: AsyncSession, user_id: uuid.UUID
) -> AccountClosure | None:
    """The open closure, read under the locks a deletion takes first, in its order. A
    restore holds the account lock too, so what is read here stays true until the end of
    the transaction."""
    from src.notifications import named_people
    from src.organisations import grants as organisation_grants

    await named_people.wait_for_sweeps(session)
    await organisation_grants.lock_user(session, user_id, refuse_deleted=False)
    return await pending(session, user_id)


async def mark_wiped(
    session: AsyncSession, user_id: uuid.UUID, now: datetime
) -> AccountClosure | None:
    """Part of ``service.delete_user``: whichever way an account is wiped, its open
    closure ends in the same transaction. Returns it: what its owner chose at the
    closing counts for the wipe."""
    closure = await pending(session, user_id)
    if closure is not None:
        _end(closure, WIPED, now)
        await session.flush()
    return closure


async def before_admin_change(
    session: AsyncSession,
    *,
    user: User,
    active: bool | None,
    actor: User,
    new_email: str | None = None,
    remove_authenticator: bool = False,
    closure_id: uuid.UUID | None = None,
) -> None:
    """An administrator sets ``is_active`` or the address. On is a restore, the way
    back for an owner who lost the mailbox to a thief; off is refused on a closed account, because its
    owner could undo it. The old password, passkeys and Google link go: whoever closed
    the account may hold them. What is left is a code to the account's address, plus the
    authenticator unless the administrator asks for its removal. An address that a
    thief reads is changed in the same request. ``closure_id`` is the closing that the
    administrator was shown: without it, or when another administrator has restored it
    meanwhile, nothing changes."""
    from src.organisations import grants as organisation_grants

    if remove_authenticator and not active:
        raise AuthenticatorNotRemovableError()
    if closure_id is not None and not active:
        raise NotRestorableError()
    if active is None and new_email is None:
        return
    # The lock of a closing: one that is under way is seen, and a later one waits. For a
    # new address too: a restore under way holds a proof for the old mailbox.
    await organisation_grants.lock_user(session, user.id)
    if active is None:
        return
    if await pending(session, user.id) is None:
        if closure_id is not None:
            raise NotRestorableError()
        if remove_authenticator:
            raise AuthenticatorNotRemovableError()
        return
    if not active:
        raise ClosedByOwnerError()
    if closure_id is None:
        raise DeletedByOwnerError()
    await restore(
        session,
        user_id=user.id,
        closure_id=closure_id,
        actor_id=actor.id,
        not_me=True,
        remove_authenticator=remove_authenticator,
        new_email=new_email,
    )


def _authenticator_mark(user: User, address: str) -> str | None:
    """Names one authenticator at one address, and tells neither: keyed, and made from
    the secret itself, because its stored form changes when it is encrypted again."""
    if not user.totp_enabled or not user.totp_secret:
        return None
    secret = user.totp_secret
    if totp.is_encrypted(secret):
        secret = totp.decrypt_secret(secret)
    named = f"kept-authenticator:{user.id}:{address.lower()}:{secret}"
    return hmac.new(get_pepper().encode(), named.encode(), hashlib.sha256).hexdigest()


async def authenticator_kept(session: AsyncSession, user: User) -> bool:
    """Whether the first code sent to this never proved address leaves the authenticator
    on: its owner had proved an address before the closing, and an administrator moved
    the closed account here. Another address or authenticator is not covered, nor is an
    account that was open when it moved: there the code clears it, so that the owner
    gets in when somebody else had set it."""
    marks = await _marks(session, user.id)
    return bool(marks) and _authenticator_mark(user, user.email) in marks


async def _marks(session: AsyncSession, user_id: uuid.UUID) -> set[str | None]:
    """Read first, so that an account without one never needs its secret read."""
    rows = await session.scalars(
        select(AccountClosure.kept_authenticator).where(
            AccountClosure.user_id == user_id,
            AccountClosure.kept_authenticator.is_not(None),
        )
    )
    return set(rows.all())


async def forget_kept_authenticator(session: AsyncSession, user_id: uuid.UUID) -> None:
    """Part of the step that proves the address, never of one that can still refuse."""
    await session.execute(
        update(AccountClosure)
        .where(
            AccountClosure.user_id == user_id,
            AccountClosure.kept_authenticator.is_not(None),
        )
        .values(kept_authenticator=None)
    )


async def before_address_change(
    session: AsyncSession, user: User, new_email: str
) -> None:
    """An administrator is about to give the account an address that nobody proved."""
    if closure := await pending(session, user.id):
        await _keep_authenticator_at(session, closure, user, new_email)
        await session.flush()
        return
    # Open: only the move that was part of its restore counts, once.
    marks = await _marks(session, user.id)
    if marks and _authenticator_mark(user, new_email) not in marks:
        await forget_kept_authenticator(session, user.id)


async def _keep_authenticator_at(
    session: AsyncSession, closure: AccountClosure, user: User, address: str
) -> None:
    """Only one that is the owner's: the present address was proved, or it was kept
    here already (a mistyped address is corrected)."""
    owners = user.email_verified_at is not None or await authenticator_kept(
        session, user
    )
    closure.kept_authenticator = _authenticator_mark(user, address) if owners else None


def _end(closure: AccountClosure, outcome: str, now: datetime) -> None:
    closure.ended_at = now
    closure.outcome = outcome
    closure.paused = {}
    if outcome == WIPED:
        closure.kept_authenticator = None


async def _end_given_roles(
    session: AsyncSession, user_id: uuid.UUID, now: datetime
) -> int:
    """End every role but those a person takes for themselves: the account app's and
    the member role of an app with open sign-up."""
    from src.auth.apps import all_apps
    from src.auth.policy import ACCOUNT_APP_ROLE

    own = {ACCOUNT_APP_ROLE} | {
        app.default_role for app in all_apps() if app.self_signup and app.default_role
    }
    given = select(Role.id).where(Role.name.not_in(own))
    links = await session.scalars(
        delete(UserRoleLink)
        .where(UserRoleLink.user_id == user_id, UserRoleLink.role_id.in_(given))
        .returning(UserRoleLink.role_id)
    )
    assignments = await session.scalars(
        update(UserRoleAssignment)
        .where(
            UserRoleAssignment.user_id == user_id,
            or_(
                UserRoleAssignment.effective_to.is_(None),
                UserRoleAssignment.effective_to > now,
            ),
        )
        .values(effective_to=now)
        .returning(UserRoleAssignment.id)
    )
    return len(links.all()) + len(assignments.all())


async def _leave_shared_organisations(session: AsyncSession, user_id: uuid.UUID) -> int:
    """Leave every organisation, except one that would have no owner left who can sign
    in: that one waits for the person, as it does today when they stop using it."""
    from src.organisations import members
    from src.organisations.models import Membership, MembershipRole, MembershipStatus

    active = MembershipStatus.ACTIVE.value
    rows = await session.scalars(
        select(Membership)
        .where(Membership.user_id == user_id, Membership.status == active)
        .order_by(Membership.organisation_id)
    )
    left = 0
    for membership in rows.all():
        if membership.role == MembershipRole.OWNER.value:
            other_owner = await session.scalar(
                select(Membership.id)
                .join(User, User.id == Membership.user_id)
                .where(
                    Membership.organisation_id == membership.organisation_id,
                    Membership.user_id != user_id,
                    Membership.role == MembershipRole.OWNER.value,
                    Membership.status == active,
                    User.is_active.is_(True),
                )
                .limit(1)
            )
            if other_owner is None:
                continue
        await members.apply_removal(
            session,
            membership.organisation_id,
            membership.id,
            actor_id=user_id,
            actor_may_grant_owner=True,
        )
        left += 1
    return left


async def _sign_out_everywhere(
    session: AsyncSession, user: User, now: datetime
) -> None:
    """End what works without signing in again. The password, passkeys, Google link and
    authenticator stay: they are of no use on a closed account and are the owner's."""
    from src.organisations.models import ApiKey
    from src.staff.models import StaffCredential

    await session.execute(delete(LoginSession).where(LoginSession.user_id == user.id))
    await session.execute(delete(AuthChallenge).where(AuthChallenge.user_id == user.id))
    user.known_device_keys = []
    await session.execute(
        update(ApiKey)
        .where(ApiKey.created_by_user_id == user.id, ApiKey.revoked_at.is_(None))
        .values(revoked_at=now)
    )
    await session.execute(
        update(StaffCredential)
        .where(StaffCredential.user_id == user.id, StaffCredential.revoked_at.is_(None))
        .values(revoked_at=now)
    )


async def _retire_sign_in_methods(
    session: AsyncSession, user: User, *, actor_id: uuid.UUID
) -> None:
    from src.auth.app_service import revoke_access_material
    from src.auth.utils import get_password_hash_async

    user.hashed_password = await get_password_hash_async(secrets.token_urlsafe(32))
    user.password_setup_pending = True
    # A number that somebody else may have added would sign them in.
    user.phone_e164 = None
    user.phone_verified_at = None
    await revoke_access_material(session, user)
    await record_security(session, user, "pw_retired", actor_id=actor_id)


async def _remove_authenticator(
    session: AsyncSession, user: User, *, actor_id: uuid.UUID, addresses: list[str]
) -> None:
    user.totp_enabled = False
    user.totp_secret = None
    user.totp_last_step = None
    user.mfa_recovery_hashes = []
    await record_security(session, user, "totp_disabled", actor_id=actor_id)
    for address in addresses:
        account_notices.notify(
            session,
            email=address,
            change=account_notices.Change.TWO_STEP_OFF,
            kind="broadcast",
        )


async def _audit(
    session: AsyncSession,
    closure: AccountClosure,
    *,
    action: str,
    actor_id: uuid.UUID | None,
    changes: dict[str, tuple[object, object]],
) -> None:
    """``actor_id`` None: nobody did it, also in the request of a signed-in person."""
    from src.audit import service as audit
    from src.audit.listener import ACTOR_KEY

    before = session.info.get(ACTOR_KEY)
    audit.set_actor(session, actor_id)
    await audit.record_change(
        session,
        entity_type="account",
        entity_id=str(closure.user_id),
        record_type="account_closure",
        record_id=str(closure.id),
        action=action,
        changes=changes,
    )
    if actor_id is None:
        audit.set_actor(session, before)


async def _mail(
    session: AsyncSession,
    user: User,
    closure: AccountClosure,
    card: layout.EmailCard,
    step: str,
    address: str | None = None,
) -> None:
    from src.notifications import outbox_handlers

    await outbox_handlers.enqueue_email(
        session,
        to_email=address or user.email,
        subject=card.subject,
        dedupe_key=f"account-closure-{step}:{closure.id}"
        + (":new" if address not in (None, user.email) else ""),
        # Worth reading late: it holds the way back, or tells of a restore. That one can
        # come after the final date, while the wipe still waits.
        useless_after=max(closure.wipe_at, utc_now() + RESTORED_MAIL_LASTS)
        if step == "restored"
        else closure.wipe_at,
        kind="requested",
        transactional=True,
        template=layout.CARD_TEMPLATE,
        props=layout.to_props(card),
    )


async def queue_reminder(session: AsyncSession, closure: AccountClosure) -> None:
    """Once per closure. The job locked the row; a restore before the mail leaves
    drops it (``outbox_handlers.py``)."""
    from src.notifications import outbox_handlers

    user = await session.get(User, closure.user_id)
    if user is None or user.is_active:
        # Active without a restore: the next run ends the closure, so no date to announce.
        return
    card = closure_emails.reminder(closure.wipe_at)
    await outbox_handlers.enqueue_email(
        session,
        to_email=user.email,
        subject=card.subject,
        dedupe_key=f"{REMINDER_PREFIX}{closure.id}",
        useless_after=closure.wipe_at,
        kind="broadcast",
        transactional=True,
        template=layout.CARD_TEMPLATE,
        props=layout.to_props(card),
    )
    closure.reminder_sent_at = utc_now()
    await session.flush()
