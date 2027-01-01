import logging
import uuid
from collections.abc import Callable, Collection, Sequence
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import (
    JSON,
    and_,
    delete,
    exists,
    func,
    literal,
    or_,
    select,
    update,
)
from sqlalchemy import (
    column as sql_column,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session as SQLAlchemySession

from src.auth import (
    account_notices,
    breached_passwords,
    cms_access,
    dob,
    placeholders,
    profile_completed,
    sessions,
    shown_names,
    usernames,
)
from src.auth.account_deletion import AccountDeletion
from src.auth.account_security import (
    has_usable_password,
    record_factor_failure,
    verify_factor,
)
from src.auth.assignments import (
    audit_assignment,
    create_user_role_assignment,
    delegation_authority,
    delete_user_role_assignment,
    get_user_role_assignment,
    get_user_role_assignments,
    require_assignment_management,
    require_user_management,
    update_user_role_assignment,
)
from src.auth.audit_events import PASSWORD_CHANGED, record_auth_event
from src.auth.config import auth_settings
from src.auth.eligibility import (
    has_effective_permission,
    holds_user_admin_key,
    is_eligible_for_app,
    is_staff_eligible,
    request_staff_access,
    require_approved_account,
)
from src.auth.exceptions import AccountLockedError
from src.auth.lockout import (
    SIGNED_IN,
    factor_lockout,
    record_sign_in_failure,
    reset_sign_in,
    sign_in_locked,
)
from src.auth.models import Session as AuthSession
from src.auth.models import User, UsernameRename
from src.auth.roles import (
    count_role_assignments_for_role,
    create_permission,
    create_role,
    delete_role,
    get_permission,
    get_permissions_with_count,
    get_role,
    get_roles_with_count,
    update_permission,
    update_role,
)
from src.auth.schemas import (
    AccountProfileUpdate,
    UserCreate,
    UserUpdate,
    UserUpdateMe,
)
from src.auth.sessions import (
    create_session,
    end_refused_session,
    end_reused_session_chain,
    end_reused_session_chain_with_retry,
    end_session_past_lifetime,
    exchange_session_for_access_token,
    get_active_session_by_secret,
    get_legacy_access_token_expires_delta,
    get_session_access_token_expires_delta,
    get_session_by_secret,
    get_session_expires_delta,
    is_session_active,
    issue_access_token_for_user,
    record_activity,
    revoke_session,
    revoke_user_sessions,
    rotate_session,
    sync_privilege,
    touch_session,
)
from src.auth.totp_enrolment import (
    activate_totp,
    activate_totp_with_codes,
    begin_totp_setup,
    disable_totp,
    enrolment_needs_email_code,
    ensure_email_change_allowed,
)
from src.auth.user_queries import (
    get_user_by_email,
    get_user_by_id,
    get_users,
    get_users_by_ids,
)
from src.auth.utils import (
    ANONYMISED_PASSWORD_MARKER,
    DUMMY_PASSWORD_HASH,
    get_password_hash,
    get_password_hash_async,
    verify_password_async,
)
from src.exceptions import AppException, AuthorizationError
from src.utils.datetime import utc_now

logger = logging.getLogger(__name__)

__all__ = [
    "activate_totp",
    "activate_totp_with_codes",
    "audit_assignment",
    "begin_totp_setup",
    "count_role_assignments_for_role",
    "create_permission",
    "create_role",
    "create_session",
    "create_user_role_assignment",
    "delegation_authority",
    "delete_role",
    "delete_user_role_assignment",
    "disable_totp",
    "end_refused_session",
    "end_reused_session_chain",
    "end_reused_session_chain_with_retry",
    "end_session_past_lifetime",
    "enrolment_needs_email_code",
    "exchange_session_for_access_token",
    "get_active_session_by_secret",
    "get_legacy_access_token_expires_delta",
    "get_permission",
    "get_permissions_with_count",
    "get_role",
    "get_roles_with_count",
    "get_session_access_token_expires_delta",
    "get_session_by_secret",
    "get_session_expires_delta",
    "get_user_by_email",
    "get_user_by_id",
    "get_user_role_assignment",
    "get_user_role_assignments",
    "get_users",
    "get_users_by_ids",
    "has_effective_permission",
    "holds_user_admin_key",
    "is_eligible_for_app",
    "is_session_active",
    "is_staff_eligible",
    "issue_access_token_for_user",
    "record_activity",
    "request_staff_access",
    "require_approved_account",
    "require_assignment_management",
    "require_user_management",
    "revoke_session",
    "revoke_user_sessions",
    "rotate_session",
    "sync_privilege",
    "touch_session",
    "update_permission",
    "update_role",
    "update_user_role_assignment",
]


def create_user_sync(*, session: SQLAlchemySession, user_create: UserCreate) -> User:
    """Create a new user with hashed password (sync, for init_db and the seed scripts).

    The username is stored trimmed and lower-cased like every other create path
    (#2693); the database refuses outer whitespace. The format, reserved-word and
    held-name checks of ``create_user`` do not run here."""
    db_obj = User(
        **{
            **user_create.model_dump(exclude={"password"}),
            "username": usernames.normalise(user_create.username),
        },
        hashed_password=get_password_hash(user_create.password),
    )
    session.add(db_obj)
    session.commit()
    session.refresh(db_obj)
    return db_obj


async def create_user(
    *, session: AsyncSession, user_create: UserCreate, bootstrap: bool = False
) -> User:
    """Create a new user with hashed password. The username follows the choice rules
    (format, reserved, held, case-insensitive); only the first-superuser seed passes
    ``bootstrap=True`` to skip format and reserved (#2680)."""
    placeholders.require_usable_identity(
        email=user_create.email, username=user_create.username
    )
    username = await usernames.require_creatable(
        session, user_create.username, bootstrap=bootstrap
    )
    hashed_password = await get_password_hash_async(user_create.password)
    db_obj = User(
        **{
            **user_create.model_dump(exclude={"password"}),
            "username": username,
        },
        hashed_password=hashed_password,
    )
    if auth_settings.ENVIRONMENT != "local":
        db_obj.email_verification_required = True
    session.add(db_obj)
    try:
        await session.commit()
    except IntegrityError as error:
        await session.rollback()
        raise AppException(
            "An account already uses that username or email.", 409
        ) from error
    await session.refresh(db_obj)
    logger.info("User created", extra={"user_id": str(db_obj.id)})
    return db_obj


async def update_user(
    *, session: AsyncSession, db_user: User, user_in: UserUpdate
) -> Any:
    """Update user with optional password hashing."""
    placeholders.require_usable_identity(email=user_in.email, username=user_in.username)
    # Both are for ``closures.before_admin_change``, which ran before.
    user_data = user_in.model_dump(
        exclude_unset=True, exclude={"remove_authenticator", "restore_closure_id"}
    )
    if user_data.get("is_active") is False or user_data.get("is_superuser") is False:
        # Deactivating or demoting the last active superuser is refused (#1481). The
        # route already runs demote_superuser for demotion; this covers direct callers.
        # Lock order everywhere: active superusers in id order, then the account row.
        # Taking the row first deadlocked two superusers deactivating each other.
        from src.auth import superuser_invitation

        await superuser_invitation.guard_last_superuser(session, target=db_user)
    await _lock_for_edit(session, db_user)
    if user_data.get("username") not in (None, db_user.username):
        # A change goes through the audited route, which holds the old name (#2680).
        raise AppException(
            "Change a username with PATCH /auth/admin/people/{user_id}/username.", 400
        )
    user_data.pop("username", None)
    previous_email = db_user.email
    extra_data = {}
    if "password" in user_data:
        password = user_data["password"]
        hashed_password = await get_password_hash_async(password)
        extra_data["hashed_password"] = hashed_password
    # The same address in other capitals is the same mailbox: its proof stays.
    if user_in.email and user_in.email.lower() != db_user.email.lower():
        await ensure_email_change_allowed(session=session, user=db_user)
        from src.auth import closures

        await closures.before_address_change(session, db_user, str(user_in.email))
        db_user.email_verified_at = None
        db_user.email_verification_required = True
        await _unlink_business_contacts(session, db_user.id)
    audited = ("email", *PROFILE_AUDIT_FIELDS, *cms_access.GRANT_FIELDS)
    before = {key: getattr(db_user, key) for key in audited}
    for key, value in {**user_data, **extra_data}.items():
        if key != "password":
            setattr(db_user, key, value)
    after = {key: getattr(db_user, key) for key in audited}
    await _audit_own_edit(
        session,
        db_user,
        record_type="account_email",
        before={"email": before["email"]},
        after={"email": after["email"]},
        set_actor=False,
    )
    await _audit_own_edit(
        session,
        db_user,
        record_type="account_profile",
        before={k: before[k] for k in PROFILE_AUDIT_FIELDS},
        after={k: after[k] for k in PROFILE_AUDIT_FIELDS},
        set_actor=False,
    )
    await _audit_own_edit(
        session,
        db_user,
        record_type="account_cms_access",
        before={k: before[k] for k in cms_access.GRANT_FIELDS},
        after={k: after[k] for k in cms_access.GRANT_FIELDS},
        set_actor=False,
        personal=False,
    )
    if (
        user_data.get("is_active") is False
        or "password" in user_data
        or "email" in user_data
    ):
        await session.execute(
            delete(AuthSession).where(AuthSession.user_id == db_user.id)
        )
    if user_data.get("is_active") is False or user_data.get("is_superuser") is False:
        # Deactivated or demoted: the invitations this account sent stop working.
        from src.auth import superuser_invitation

        await superuser_invitation.close_for_inviter(session, db_user.id)
    if cms_access.GRANT_FIELDS & user_data.keys():
        await session.execute(
            delete(AuthSession).where(
                AuthSession.user_id == db_user.id, AuthSession.app_name == "cms"
            )
        )
    session.add(db_user)
    if "password" in user_data:
        # An administrator set the password: the holder is told, at the address they
        # had before this save (a changed address is not yet theirs to trust).
        account_notices.notify(
            session,
            email=previous_email,
            change=account_notices.Change.PASSWORD_CHANGED,
            kind="broadcast",
        )
    await session.commit()
    await session.refresh(db_user)
    return db_user


#: How long the last notice to a deleted account is tried.
ACCOUNT_DELETED_NOTICE_USEFUL = timedelta(hours=1)
PROFILE_AUDIT_FIELDS = (
    "first_name",
    "middle_name",
    "last_name",
    "title",
    "preferred_name",
)
#: The person's own postal address columns (#3427). Audited with the profile edit.
ADDRESS_FIELDS = ("address_line_1", "address_line_2", "address_town", "address_parish")


async def _lock_for_edit(session: AsyncSession, user: User) -> None:
    """Take the account row lock deletion takes, re-read the edited fields (the date of birth too, so a staff
    correction made while this edit waited is not overwritten), and refuse
    an account anonymised while this edit waited (#2906), so no edit commits clear
    values after the redaction."""
    await session.refresh(
        user,
        attribute_names=[
            "username",
            "email",
            # They belong to the address, so they are read together with it.
            "email_verified_at",
            "email_verification_required",
            "date_of_birth",
            "date_of_birth_ever_set",
            "onboarding_skipped_at",
            *PROFILE_AUDIT_FIELDS,
            *ADDRESS_FIELDS,
        ],
        with_for_update=True,
    )
    if placeholders.is_placeholder_username(user.username):
        raise AppException(usernames.DELETED_MESSAGE, 409)


async def lock_account_for_edit(session: AsyncSession, user: User) -> None:
    """Public form of ``_lock_for_edit`` for a caller that saves other tables (the HR
    profile save): serialises it with account deletion even when no name is sent, and
    refuses an anonymised account (409). Lock order stays: active superusers, account
    rows, employment (#3457)."""
    await _lock_for_edit(session, user)


async def update_profile_names(
    *, session: AsyncSession, user: User, values: dict[str, Any]
) -> None:
    """Set name and title fields for the HR profile save and audit them like
    ``update_account_profile``. Does not commit: the caller's transaction does."""
    await _lock_for_edit(session, user)
    before = {key: getattr(user, key) for key in PROFILE_AUDIT_FIELDS}
    for key, value in values.items():
        if key in PROFILE_AUDIT_FIELDS:
            setattr(user, key, value)
    await _audit_own_edit(
        session,
        user,
        record_type="account_profile",
        before=before,
        after={key: getattr(user, key) for key in PROFILE_AUDIT_FIELDS},
    )
    session.add(user)


async def _audit_own_edit(
    session: AsyncSession,
    user: User,
    *,
    record_type: str,
    before: dict[str, Any],
    after: dict[str, Any],
    set_actor: bool = True,
    personal: bool = True,
) -> None:
    """One audit row under the account for an edit of its name, email or CMS grants (#2906).

    ``set_actor`` names the account itself as the actor (its own edit); an
    administrator's edit passes False and keeps the signed-in actor.

    Only fields whose value changed are listed, and every ``personal`` value is
    ``sensitive`` so a reader without ``audit.view_sensitive`` sees it masked. The phone is never copied
    (the HR audit already tracks ``contact_phone``). Joins the caller's transaction."""
    changes = {
        field: (before[field], after[field])
        for field in after
        if before[field] != after[field]
    }
    if not changes:
        return
    from src.audit import service as audit

    if set_actor:
        audit.set_actor(session, user.id)
    await audit.record_change(
        session,
        entity_type="account",
        entity_id=str(user.id),
        record_type=record_type,
        record_id=str(user.id),
        action="updated",
        changes=changes,
        sensitive=frozenset(changes) if personal else frozenset(),
    )


ACCOUNT_EDIT_RECORD_TYPES = ("account_profile", "account_email")


async def redact_account_edit_audit(
    session: AsyncSession, *, user_id: uuid.UUID
) -> int:
    """Replace every value in a deleted account's name and email audit rows (#2906).

    Same rule as the username rows (#2692): the rows, fields, actions, actors and
    times stay; the old and new values become ``[redacted]``. Idempotent, and run
    in the deletion's transaction."""
    from src.audit import service as audit
    from src.audit.models import AuditEntry

    rows = await session.execute(
        select(AuditEntry.id, AuditEntry.changes).where(
            AuditEntry.entity_type == "account",
            AuditEntry.entity_id == str(user_id),
            AuditEntry.record_type.in_(ACCOUNT_EDIT_RECORD_TYPES),
        )
    )
    count = 0
    for entry_id, changes in rows.all():
        redacted = [
            {**c, "old": usernames.REDACTED, "new": usernames.REDACTED} for c in changes
        ]
        if redacted != list(changes):
            await audit.redact_changes(session, entry_id=entry_id, changes=redacted)
            count += 1
    return count


def _named(fields: set[str]) -> Callable[[dict[str, Any]], bool]:
    def keep(change: dict[str, Any]) -> bool:
        return change.get("field") in fields

    return keep


async def _redact_fields(
    session: AsyncSession,
    rows: Sequence[tuple[uuid.UUID, list[dict[str, Any]]]],
    keep: Callable[[dict[str, Any]], bool],
) -> int:
    """Replace old and new of every change ``keep`` accepts with ``[redacted]``, through
    ``audit.service.redact_changes``. Rows with nothing to change are not written."""
    from src.audit import service as audit

    count = 0
    for entry_id, changes in rows:
        redacted = [
            {**c, "old": usernames.REDACTED, "new": usernames.REDACTED}
            if keep(c)
            else c
            for c in changes
        ]
        if redacted != list(changes):
            await audit.redact_changes(session, entry_id=entry_id, changes=redacted)
            count += 1
    return count


async def redact_address_audit(session: AsyncSession, *, user_id: uuid.UUID) -> int:
    """Replace the copies of a deleted account's address and photo text in its own audit
    rows.

    Same rule as ``redact_account_edit_audit`` (rows, fields, actors and times stay;
    only the values become ``[redacted]``):

    * ``account_activation`` rows under the account that hold its address;
    * ``profile_image`` rows (the photo description, ``alt_text``).

    The rows of invitations: ``redact_invitation_audit``. Idempotent, in the deletion's
    transaction."""
    from src.audit.models import AuditEntry

    count = 0
    for entity, record_type, fields in (
        ("account", "account_activation", {"email"}),
        ("employee", "profile_image", {"alt_text"}),
    ):
        rows = await session.execute(
            select(AuditEntry.id, AuditEntry.changes).where(
                AuditEntry.entity_type == entity,
                AuditEntry.entity_id == str(user_id),
                AuditEntry.record_type == record_type,
            )
        )
        count += await _redact_fields(
            session,
            [(i, list(c)) for i, c in rows.all()],
            _named(fields),
        )
    return count


async def redact_invitation_audit(
    session: AsyncSession, *, invitation_ids: Collection[str], email: str
) -> int:
    """Replace a deleted account's address in the ``organisation_invitation`` audit rows of
    every organisation. Same rule as ``redact_address_audit``.

    Runs after ``members.erase_invitations_to``, which names the invitations it deleted
    or rewrote (``invitation_ids``), so one that was sent while the deletion ran is among
    them. For an invitation whose row was gone before, the rows whose decoded ``email``
    value is the address. A row of an invitation that still exists and is not the
    account's (another account accepted it) is never touched. The address is compared as
    decoded JSON, so an address written with escapes in the stored text is still found."""
    from src.audit.models import AuditEntry
    from src.notifications.service import normalise_email
    from src.organisations.models import Invitation

    clean = normalise_email(email)
    change = func.json_array_elements(AuditEntry.changes).table_valued(
        sql_column("value", JSON)
    )
    value = change.c.value
    named = exists(
        select(literal(1))
        .select_from(change)
        .where(
            value["field"].as_string() == "email",
            or_(
                func.lower(func.trim(func.coalesce(value["old"].as_string(), "")))
                == clean,
                func.lower(func.trim(func.coalesce(value["new"].as_string(), "")))
                == clean,
            ),
        )
    )
    invited = await session.execute(
        select(AuditEntry.id, AuditEntry.changes).where(
            AuditEntry.entity_type == "platform_organisation",
            AuditEntry.record_type == "organisation_invitation",
            or_(
                AuditEntry.record_id.in_(invitation_ids),
                and_(
                    AuditEntry.record_id.not_in(select(Invitation.id)),
                    named,
                ),
            ),
        )
    )
    return await _redact_fields(
        session,
        [(i, list(c)) for i, c in invited.all()],
        _named({"email"}),
    )


#: The account phone history the HR audit keeps under the employee entity (#3532):
#: ``account_contact`` rows hold ``User.contact_phone``. The profile phone, emergency
#: contact, date of birth and address history are redacted by HR's own deletion step
#: (``src/hr/account_deletion.py``), which knows which of them the deletion cleared.
PHONE_AUDIT_FIELDS = {
    "account_contact": frozenset({"contact_phone"}),
}


async def redact_phone_audit(session: AsyncSession, *, user_id: uuid.UUID) -> int:
    """Replace the old and new values of a deleted account's phone audit changes (#3532).

    Same rule as the name rows: the rows, fields, actions, actors and times stay, only
    the numbers become ``[redacted]``. Other changes inside the same row (a
    row with other changes) are left as they are, and
    other people's rows are never selected. Idempotent, and run in the deletion's
    transaction."""
    from src.audit import service as audit
    from src.audit.models import AuditEntry

    rows = await session.execute(
        select(AuditEntry.id, AuditEntry.record_type, AuditEntry.changes).where(
            AuditEntry.entity_type == "employee",
            AuditEntry.entity_id == str(user_id),
            AuditEntry.record_type.in_(PHONE_AUDIT_FIELDS),
        )
    )
    count = 0
    for entry_id, record_type, changes in rows.all():
        fields = PHONE_AUDIT_FIELDS[record_type]
        redacted = [
            {**c, "old": usernames.REDACTED, "new": usernames.REDACTED}
            if c.get("field") in fields
            else c
            for c in changes
        ]
        if redacted != list(changes):
            await audit.redact_changes(session, entry_id=entry_id, changes=redacted)
            count += 1
    return count


async def update_user_me(
    *,
    session: AsyncSession,
    current_user: User,
    user_in: UserUpdateMe,
    keep_session_id: uuid.UUID | None = None,
) -> User:
    """Update the person's own fields.

    A changed email needs ``email_code``, the code sent to the NEW address by
    ``email_change.start_code`` (#3083); the caller has already required a fresh
    "Confirm it's you". The proven address is marked verified, the old address is told
    and every session except ``keep_session_id`` ends (this device stays signed in)."""
    placeholders.require_usable_identity(email=user_in.email, username=user_in.username)
    await _lock_for_edit(session, current_user)
    changes_email = bool(user_in.email) and user_in.email != current_user.email
    # Lazy import: email_change imports app_service, which imports this module.
    from src.auth import app_service, email_change

    if changes_email:
        await ensure_email_change_allowed(session=session, user=current_user)
        # The new address must be proven before it is used (#3083); the attempt limit
        # counts here, before the 409 below can tell a taken address.
        await email_change.require_new_address_code(
            session=session,
            user=current_user,
            new_email=str(user_in.email),
            email_code=user_in.email_code,
        )
    if user_in.email:
        existing = await get_user_by_email(session=session, email=user_in.email)
        if existing and existing.id != current_user.id:
            raise AppException("User with this email already exists", 409)
    user_data = user_in.model_dump(exclude_unset=True, exclude={"email_code"})
    # A username is never changed here (#2680): PUT /auth/users/me/username decides
    # the choice, the 14-day fix and the lock. A save that echoes the current name is
    # ignored, so it never spends the free choice or trips the lock.
    new_username = user_data.pop("username", None)
    if new_username is not None and (
        usernames.normalise(new_username) != current_user.username.lower()
    ):
        raise AppException(
            "Change your username with PUT /auth/users/me/username.", 400
        )
    old_email = current_user.email
    if changes_email:
        # The code sent to the new address proved the mailbox.
        await app_service.mailbox_proved(session, current_user)
        current_user.email_verification_required = True
        await _unlink_business_contacts(session, current_user.id)
        ended = delete(AuthSession).where(AuthSession.user_id == current_user.id)
        if keep_session_id is not None:
            ended = ended.where(AuthSession.id != keep_session_id)
        await session.execute(ended)
        await email_change.forget_pending_codes(session, current_user)
        email_change.notify_old_address(session, old_email=old_email)
    before = {key: getattr(current_user, key) for key in user_data}
    for key, value in user_data.items():
        setattr(current_user, key, value)
    await _audit_own_edit(
        session,
        current_user,
        record_type="account_email",
        before={"email": old_email},
        after={"email": current_user.email},
    )
    await _audit_own_edit(
        session,
        current_user,
        record_type="account_profile",
        before={k: v for k, v in before.items() if k in PROFILE_AUDIT_FIELDS},
        after={k: v for k, v in user_data.items() if k in PROFILE_AUDIT_FIELDS},
    )
    session.add(current_user)
    await session.commit()
    from src.auth.access import load_effective_roles

    await session.refresh(current_user)
    await load_effective_roles(session, current_user)
    return current_user


def name_is_placeholder(user: User) -> bool:
    """True while the account has no name the person gave.

    A sign-up with no name (``app_service._create_member``) stores the part of the
    email before the @ as the first name and an empty last name. A blank first name
    counts too. Any first name that differs from that part of the email is a real
    name, with or without a last name (one-word names are allowed).
    """
    first = (user.first_name or "").strip()
    if not first:
        return True
    if not shown_names.starts_email(first, user.email):
        return False
    return not (user.last_name or "").strip()


def _address_of(user: User) -> tuple[object, ...] | None:
    values = tuple(getattr(user, key) for key in ADDRESS_FIELDS)
    return values if any(values) else None


async def _audit_address_change(
    session: AsyncSession, user: User, *, before: tuple[object, ...] | None
) -> None:
    """Record that the address was added, changed or removed, never what it said
    (like the date of birth): the row holds one ``address`` field whose new value is
    the action. Writes nothing when the address is unchanged."""
    after = _address_of(user)
    if before == after:
        return
    action = "removed" if after is None else "added" if before is None else "changed"
    from src.audit import service as audit

    audit.set_actor(session, user.id)
    await audit.record_change(
        session,
        entity_type="account",
        entity_id=str(user.id),
        record_type="account_profile",
        record_id=str(user.id),
        action="updated",
        changes={"address": (None, action)},
        sensitive=frozenset({"address"}),
    )


async def update_account_profile(
    *, session: AsyncSession, user: User, profile_in: AccountProfileUpdate
) -> User:
    """Save the person's own name and contact phone (the account app's checklist).

    The number goes in ``contact_phone``: a contact detail, not unique and never
    verified. The sign-in number (``phone_e164``, ``phone_verified_at``) is not
    read or written here.
    """
    await _lock_for_edit(session, user)
    fields = profile_in.model_fields_set
    before = {key: getattr(user, key) for key in PROFILE_AUDIT_FIELDS}
    address_before = _address_of(user)
    was_complete = profile_completed.is_complete(
        user, name_given=not name_is_placeholder(user)
    )
    if "date_of_birth" in fields:
        # Checked first: a refusal saves nothing else from this request.
        await dob.apply_own(session=session, user=user, new=profile_in.date_of_birth)
    if "first_name" in fields and profile_in.first_name is not None:
        user.first_name = profile_in.first_name
    if "last_name" in fields and profile_in.last_name is not None:
        user.last_name = profile_in.last_name
    if "title" in fields:
        user.title = profile_in.title
    if "middle_name" in fields:
        user.middle_name = profile_in.middle_name
    if "phone" in fields:
        user.contact_phone = profile_in.phone
    if "preferred_name" in fields:
        user.preferred_name = profile_in.preferred_name
    if profile_in.onboarding_skipped is not None:
        skipped = profile_in.onboarding_skipped
        if skipped and user.onboarding_skipped_at is None:
            user.onboarding_skipped_at = utc_now()
        elif not skipped:
            user.onboarding_skipped_at = None
    if "address" in fields:
        address = profile_in.address
        user.address_line_1 = address.line_1 if address else None
        user.address_line_2 = address.line_2 if address else None
        user.address_town = address.town if address else None
        user.address_parish = address.parish.value if address else None
    await _audit_own_edit(
        session,
        user,
        record_type="account_profile",
        before=before,
        after={key: getattr(user, key) for key in PROFILE_AUDIT_FIELDS},
    )
    await _audit_address_change(session, user, before=address_before)
    if not was_complete and profile_completed.is_complete(
        user, name_given=not name_is_placeholder(user)
    ):
        # Once per account while the outbox keeps the row, no values (#3796).
        await profile_completed.publish(session, user)
    session.add(user)
    await session.commit()
    await session.refresh(user)
    return user


async def set_password(
    *,
    session: AsyncSession,
    user: User,
    new_password: str,
    audit_action: str = PASSWORD_CHANGED,
    keep_session_id: uuid.UUID | None = None,
) -> None:
    """Set the password, revoke sessions, clear challenges and audit it (#2916).

    ``keep_session_id`` spares the session that made the change (#3083): the person
    stays signed in on this device and every other one ends. Left out, all end.

    ``audit_action`` is ``password_changed`` (the signed-in change) or
    ``password_reset`` (the emailed link). The row holds no password or hash."""
    user.hashed_password = await get_password_hash_async(new_password)
    changed_at = utc_now()
    user.password_changed_at = changed_at
    session.add(user)
    # Autoflush is off, so flush now to lock the account before challenges and sessions.
    await session.flush()
    from src.auth.modern_models import AuthChallenge

    await session.execute(delete(AuthChallenge).where(AuthChallenge.user_id == user.id))
    await sessions.revoke_sessions_for_password_change(
        session=session,
        user_id=user.id,
        changed_at=changed_at,
        keep_session_id=keep_session_id,
    )
    await record_auth_event(session, user, audit_action, method="password")
    account_notices.notify(
        session,
        email=user.email,
        change=account_notices.Change.PASSWORD_CHANGED,
        kind="requested",
    )
    await session.commit()
    logger.info("Password changed", extra={"user_id": str(user.id)})


async def update_password(
    *,
    session: AsyncSession,
    user: User,
    current_password: str | None,
    new_password: str,
    keep_session_id: uuid.UUID | None = None,
) -> None:
    """Change the password once the current one is checked (#1533).

    A wrong current password counts on the ``lockout.SIGNED_IN`` key for the account
    email and on the account-wide key password sign-in uses (as
    the email-change code does, #2342). A
    locked account is refused before the hash is checked, so it learns nothing.

    A correct password here never clears the count, so a session holder who knows
    the password cannot reset it between guesses. A completed sign-in clears the
    account-wide count and that address's count, but not the ``SIGNED_IN`` lock: it
    expires after ``LOGIN_LOCKOUT_SECONDS``.

    ``current_password=None`` means the caller already required a fresh "Confirm it's
    you" (``account_security.require_recent_sign_in``, #3083), which proved the
    password; a value sent is still checked. ``keep_session_id`` keeps that session.

    An account with no usable password (it signs in with emailed codes) is refused:
    it adds a first one with ``POST /auth/users/me/password`` and nothing here may
    leave an unusable password, end sessions or send a notice for it.
    """
    if not has_usable_password(user):
        raise AppException(
            "This account has no password yet. Add one instead of changing it.", 400
        )
    if await sign_in_locked(user.email, SIGNED_IN):
        raise AccountLockedError()
    if current_password is not None:
        if not await verify_password_async(current_password, user.hashed_password):
            await record_sign_in_failure(user.email, SIGNED_IN)
            raise AppException("Incorrect password", 400)
        if current_password == new_password:
            raise AppException(
                "New password must be different from current password", 400
            )
    elif await verify_password_async(new_password, user.hashed_password):
        raise AppException("New password must be different from current password", 400)
    checked = user.hashed_password
    await breached_passwords.refuse_if_breached(new_password, session=session)
    # The outside question ended the transaction: lock the account and read it again.
    # The password that was checked must still be the stored one (#2842).
    await session.refresh(user, with_for_update=True)
    if user.hashed_password != checked:
        raise AppException("Your password was changed meanwhile. Sign in again.", 409)
    await set_password(
        session=session,
        user=user,
        new_password=new_password,
        keep_session_id=keep_session_id,
    )


async def verify_disable_proof(
    *,
    session: AsyncSession,
    user: User,
    password: str | None,
    code: str,
    email_code: str | None = None,
) -> None:
    """Check the proof and a factor code before two-step verification is turned off.

    An account with a password proves it with the password. An account with none (it
    signs in with email codes) proves it with a fresh ``email_code`` instead (#3080),
    checked first and used up only once the factor code is right. A wrong password
    counts on the sign-in key for the account email (shared with password sign-in). A
    wrong authenticator or recovery code counts on the separate
    ``lockout.factor_lockout`` key by account id, so a stolen session cannot lock the
    owner's password sign-in by guessing codes (#1533). Both keys are checked before
    any hash or code check, so a locked account cannot tell whether its proof was right.
    """
    # Lazy: security_proof imports app_service, which imports this module.
    from src.auth import security_proof

    if await sign_in_locked(user.email, SIGNED_IN) or await factor_lockout.is_locked(
        str(user.id)
    ):
        raise AccountLockedError()
    challenge = None
    if has_usable_password(user):
        if not password or not await authenticate(
            session=session, email=user.email, password=password
        ):
            await record_sign_in_failure(user.email, SIGNED_IN)
            raise AppException("Incorrect password", 400)
    else:
        challenge = await security_proof.check_code(
            session=session, user=user, email_code=email_code
        )
    if not await verify_factor(session, user, code):
        await record_factor_failure(session, user)
        raise AppException("Authenticator or recovery code was not accepted", 400)
    if challenge is not None:
        await security_proof.use_up(session=session, challenge=challenge)
    await reset_sign_in(user.email, SIGNED_IN)
    await factor_lockout.reset(str(user.id))


async def _unlink_business_contacts(
    session: AsyncSession, user_id: uuid.UUID, *, account_deleted: bool = False
) -> None:
    """Drop the account link on every business contact (ADR-0058). On deletion a
    pseudonymous handle stays (#2007). Lazy import: the contacts domain sits above
    auth in the import graph."""
    from src.contacts import service as contacts_service

    await contacts_service.unlink_account(
        session, user_id, account_deleted=account_deleted
    )


async def _end_access_links(
    session: AsyncSession, user_id: uuid.UUID, now: datetime
) -> None:
    """Remove plain role links and end live role assignments (history stays)."""
    from src.auth import app_connections
    from src.auth.models import UserRoleAssignment, UserRoleLink

    await session.execute(delete(UserRoleLink).where(UserRoleLink.user_id == user_id))
    await app_connections.close_all(session, user_id=user_id, now=now)
    await session.execute(
        update(UserRoleAssignment)
        .where(
            UserRoleAssignment.user_id == user_id,
            or_(
                UserRoleAssignment.effective_to.is_(None),
                UserRoleAssignment.effective_to > now,
            ),
        )
        .values(effective_to=now)
    )


async def _end_organisation_access(
    session: AsyncSession, user_id: uuid.UUID, now: datetime
) -> None:
    """Mark every membership removed and revoke its live grants. Rows stay for history."""
    from src.organisations.models import Membership, MembershipGrant, MembershipStatus

    await session.execute(
        update(Membership)
        .where(
            Membership.user_id == user_id,
            Membership.status != MembershipStatus.REMOVED.value,
        )
        .values(status=MembershipStatus.REMOVED.value, updated_at=now)
    )
    await session.execute(
        update(MembershipGrant)
        .where(
            MembershipGrant.membership_id.in_(
                select(Membership.id).where(Membership.user_id == user_id)
            ),
            MembershipGrant.revoked_at.is_(None),
        )
        .values(revoked_at=now)
    )


async def require_no_live_employment(session: AsyncSession, user: User) -> None:
    """Refuse self-deletion while any employment record has not ended (owner decision,
    14 Nov 2026), whatever its status: a record with no end date, or an end date today
    or later, blocks. Only a record whose end date has passed lets the person delete
    their account. HR ends the employment first."""
    from src.staff.models import EmploymentRecord
    from src.utils.timezones import local_today

    live = await session.scalar(
        select(EmploymentRecord.id)
        .where(
            EmploymentRecord.user_id == user.id,
            or_(
                EmploymentRecord.end_date.is_(None),
                EmploymentRecord.end_date >= local_today(),
            ),
        )
        .limit(1)
    )
    if live is not None:
        raise AuthorizationError(
            "You are still employed. Contact HR before deleting your account."
        )


def is_anonymised(user: User) -> bool:
    """True only for an account ``delete_user`` has really anonymised. Every marker is
    one a person cannot set: deactivation, the shared password hash only the
    anonymiser writes, and the placeholder email and username (refused on every write
    path). An account that someone else deactivated with a placeholder email still
    gets the full deletion."""
    return (
        not user.is_active
        and user.hashed_password == ANONYMISED_PASSWORD_MARKER
        and placeholders.is_placeholder_email(user.email)
        and placeholders.is_placeholder_username(user.username)
    )


async def _new_placeholder_token(session: AsyncSession) -> str:
    """A random token that no account's placeholder uses yet. The draw is random, so a
    collision is practically impossible; the check repeats the draw if one ever occurs."""
    for _ in range(5):
        token = placeholders.new_placeholder_token()
        taken = await session.scalar(
            select(User.id).where(
                or_(
                    User.email == placeholders.placeholder_email(token),
                    User.username == placeholders.placeholder_username(token),
                )
            )
        )
        if taken is None:
            return token
    raise AppException("The account could not be anonymised. Try again.", 503)


def _anonymise_fields(user: User, token: str, now: datetime) -> None:
    """Replace the personal fields and deactivate the account (ADR-0058 section 7).

    The email and username are unique, so they become random placeholders on
    ``example.com`` (reserved for documentation, never delivered). The password hash
    becomes ``ANONYMISED_PASSWORD_MARKER``: a fixed value that is not bcrypt, so no
    password matches it and ``verify_password`` answers False without raising.
    """
    user.email = placeholders.placeholder_email(token)
    user.username = placeholders.placeholder_username(token)
    user.first_name = "Deleted"
    user.last_name = "user"
    user.middle_name = None
    user.preferred_name = None
    user.onboarding_skipped_at = None
    user.title = None
    for column in ADDRESS_FIELDS:
        setattr(user, column, None)
    user.date_of_birth = None  # the marker stays: it holds no date (#3425)
    user.phone_e164 = None
    user.phone_verified_at = None
    # contact_phone is cleared with a Core statement in delete_user (an ORM change here
    # would write the old number into the account_contact audit history).
    user.email_verified_at = None
    user.email_verification_required = False
    user.password_setup_pending = False
    user.registration_pending = False
    user.staff_access_requested_at = None
    user.last_login_at = None
    user.password_changed_at = None
    user.hashed_password = ANONYMISED_PASSWORD_MARKER
    user.totp_secret = None
    user.totp_enabled = False
    user.totp_last_step = None
    user.known_device_keys = []
    user.mfa_recovery_hashes = []
    user.is_active = False
    user.is_superuser = False
    user.cms_access = "none"
    user.cms_signal_access = "none"
    user.updated_at = now


async def delete_user(
    *,
    session: AsyncSession,
    user: User,
    actor: User | None = None,
    erase_business_contacts: bool = False,
) -> None:
    """Anonymise an account instead of deleting its row (ADR-0058 section 7, #1375).

    The row stays under the same id because other tables reference it: the rewards
    ledger, HR employment and pay records, and the audit trail. A hard delete was
    refused (409) for any of them, and a cascade would have removed records the law may
    require. So access and personal data go: sessions, API keys it created, Google
    sign-ins, the authenticator and recovery codes, remembered devices, roles,
    memberships, notification history, the photo and any open redemption code. The
    account is deactivated, which every token check refuses. The deletion is audited
    with no personal value.

    Business contact records are the businesses' own (#2007, owner decision 29 Nov
    2026): they stay, unlinked, under a pseudonymous ``former_user_id`` so a later
    erasure request reaches them. ``erase_business_contacts`` (the person's opt-in)
    erases them now instead.
    """
    from src.audit import service as audit
    from src.auth.app_service import revoke_access_material
    from src.auth.models import UserImage
    from src.auth.modern_models import AuthChallenge
    from src.notifications import address_log, named_people
    from src.notifications.models import Notification, NotificationPreference
    from src.notifications.service import normalise_email
    from src.organisations import grants as organisation_grants
    from src.profile_images import service as profile_images
    from src.rewards import service as rewards_service
    from src.staff.models import StaffCredential

    # A sweep that is writing reminders finishes first, so they are cleared below; one
    # that comes later reads the names as this deletion leaves them.
    await named_people.wait_for_sweeps(session)
    # The account lock is next (#1523): every path that creates or reactivates a
    # membership for this person takes it before its roster lock, so after it is held
    # the read of the person's organisations below is stable. The user is refreshed so
    # a deletion that ran while this one waited is seen and not repeated.
    user = await organisation_grants.lock_user(session, user.id, refuse_deleted=False)
    if is_anonymised(user):
        # Already done: no second pass and no second audit row.
        logger.info("User already anonymised", extra={"user_id": str(user.id)})
        return
    # Roster locks of every affected organisation come first, in id order (#1501,
    # #1564): the documented order is roster, then the rows. Account deletion changes
    # the person's role links and sessions, which an administrator's access change
    # (roster lock, then user row, then role link and sessions) locks in that order.
    locked_organisations = await organisation_grants.lock_affected_rosters(
        session, user.id
    )
    # The last active superuser cannot be anonymised (#1481). The lock comes before
    # any other write in this transaction.
    from src.auth import superuser_invitation

    await superuser_invitation.guard_last_superuser(session, target=user)
    # The account row, locked as a username change locks it (#2685), so a rename in
    # flight finishes before the names are read and a later one is refused. Lock
    # order: account advisory lock, rosters in id order, then rows (this one). A
    # username change takes only this row lock, so the two cannot deadlock.
    await usernames.lock_for_deletion(session, user)
    user_id = user.id
    actor_id = (actor or user).id
    now = utc_now()
    from src.auth import closures

    closure = await closures.mark_wiped(session, user_id, now)
    # What the owner chose when they closed it counts, whoever has it wiped.
    erase_business_contacts = erase_business_contacts or (
        closure is not None and closure.erase_business_contacts
    )
    token = await _new_placeholder_token(session)
    audit.set_actor(session, actor_id)
    # Outstanding activation/sign-in challenges must not outlive the account.
    await session.execute(delete(AuthChallenge).where(AuthChallenge.user_id == user_id))
    # Tokens sent to the address before any sign-in (link sign-in, newsletter) carry
    # only the address, no account id: they go too, matched the way the delivery log is
    # (trimmed, lower case). A newsletter link asked for after the closing stays: it is
    # a new sign-up, not the account's.
    from src.auth import app_service

    await session.execute(
        delete(AuthChallenge).where(
            AuthChallenge.user_id.is_(None),
            *(
                [~app_service.newsletter_link_sent_after(closure.closed_at)]
                if closure
                else []
            ),
            func.lower(func.trim(AuthChallenge.data["email"].as_string()))
            == normalise_email(user.email),
        )
    )
    # Sign-up codes hold no address, only a key made from it, and the names typed.
    await session.execute(
        delete(AuthChallenge).where(
            AuthChallenge.user_id.is_(None),
            AuthChallenge.token_hash.in_(
                app_service.sign_up_code_keys(normalise_email(user.email))
            ),
        )
    )
    # The username and the names still held stay unavailable to everyone for 90 days,
    # as keyed hashes that do not point at this account (#2685).
    await usernames.hold_for_deleted_account(session, user=user, now=now)
    # The audit rows of its username changes keep the names too: redact them (#2692).
    await usernames.redact_audit_names(session, user_id=user_id)
    await redact_account_edit_audit(session, user_id=user_id)
    # Earlier phone numbers in the HR audit trail go the same way (#3532).
    await redact_phone_audit(session, user_id=user_id)
    # Copies of its address and photo text in the audit trail go the same way.
    await redact_address_audit(session, user_id=user_id)
    # A migration's log of this account's earlier name (#2680, #2693) names it too.
    await session.execute(
        delete(UsernameRename).where(UsernameRename.user_id == user_id)
    )
    # The photo row is removed here (no cascade now); its stored files go after commit.
    photo = await profile_images.get_image(session=session, user_id=user_id)
    photo_prefix = photo.object_key if photo else None
    await session.execute(delete(UserImage).where(UserImage.user_id == user_id))
    if erase_business_contacts:
        from src.contacts import service as contacts_service

        await contacts_service.erase_account_contacts(session, user_id, actor=actor)
    await _unlink_business_contacts(session, user_id, account_deleted=True)
    # Sessions, Google sign-ins, remembered devices and API keys the account created.
    await revoke_access_material(session, user)
    await rewards_service.cancel_open_redemptions(session, account=user)
    await _end_access_links(session, user_id, now)
    # Product steps (Domain.account_deletion, src/auth/account_deletion.py): each
    # runs now, while the memberships still exist, and may return a step for after
    # they end. Ticketing notes who holds Printix access (#1564), Bookings closes a
    # business whose last owner this is (ADR-0066 item 7), HR clears personal
    # details (ADR-0058 section 7).
    from src.domains import account_deletion_steps

    deletion = AccountDeletion(
        user_id=user_id, now=now, organisations=tuple(locked_organisations)
    )
    after_access_ends = [
        after
        for step in account_deletion_steps()
        if (after := await step(session, deletion)) is not None
    ]
    await _end_organisation_access(session, user_id, now)
    # Grants the account handed to others end too (#1496). Runs after its memberships
    # are removed, which the cascade relies on.
    await organisation_grants.end_grants_of_deleted_account(
        session, user_id=user_id, actor_id=actor_id
    )
    for after in after_access_ends:
        await after()
    # Mailing lists and invitations addressed to the person go too (owner
    # decision 29 Nov 2026). Local imports: both modules import auth.
    from src.organisations import join_requests
    from src.organisations import members as organisation_members
    from src.subscriptions import service as subscription_service
    from src.subscriptions.constants import CONFIRMATION_TEMPLATE

    await subscription_service.erase_for_deleted_account(
        session,
        email=user.email,
        # A sign-up made after the closing is not the account's: it stays, as one made
        # after a deletion does.
        asked_before=closure.closed_at if closure else None,
    )
    erased_invitations = await organisation_members.erase_invitations_to(
        session,
        user_id=user_id,
        email=user.email,
        placeholder=placeholders.placeholder_email(token),
    )
    await redact_invitation_audit(
        session, invitation_ids=erased_invitations, email=user.email
    )
    # What the person asked to join goes too: the row holds words they typed.
    await join_requests.erase_for(session, user_id=user_id)
    await superuser_invitation.erase_open_to(session, email=user.email)
    # The delivery log and queued mail keep the address (#1629). Runs after the lists and
    # invitations, so the mail of one that was erased goes with it, and before
    # _anonymise_fields replaces the address; the same placeholder token.
    await address_log.clear_address(
        session,
        email=user.email,
        placeholder=placeholders.placeholder_email(token),
        # A sign-up made after the closing stays, so the mail with its link must leave.
        keep_unsent=(CONFIRMATION_TEMPLATE, closure.closed_at) if closure else None,
    )
    # One last notice to the address (#1629). Queued after the log was cleared so the
    # clearing does not erase it; its log row is written under the placeholder and
    # the outbox clears its payload once sent, so it leaves no copy of the address.
    from src import email_layout as layout
    from src.auth import email_cards
    from src.notifications import outbox_handlers

    notice = email_cards.account_deleted()
    await outbox_handlers.enqueue_email(
        session,
        to_email=user.email,
        subject=notice.subject,
        dedupe_key=f"account-deleted:{user_id}",
        # The queue holds the address until then.
        useless_after=now + ACCOUNT_DELETED_NOTICE_USEFUL,
        # Without an actor the person deleted their own account.
        kind="requested" if actor is None else "broadcast",
        transactional=True,
        template=layout.CARD_TEMPLATE,
        props=layout.to_props(notice),
        log_as=placeholders.placeholder_email(token),
    )
    await session.execute(
        update(StaffCredential)
        .where(StaffCredential.user_id == user_id, StaffCredential.revoked_at.is_(None))
        .values(revoked_at=now)
    )
    await session.execute(
        delete(Notification).where(Notification.recipient_user_id == user_id)
    )
    # Notices the person wrote to colleagues. Those about the person's requests are
    # cleared by the product that sent them, in its step above.
    await named_people.forget_sender(session, user_id)
    await session.execute(
        delete(NotificationPreference).where(NotificationPreference.user_id == user_id)
    )
    # Core statement, not an ORM change: the HR audit tracks the User row's contact
    # number, and an ORM change would store the old number in the audit trail. It also
    # clears the columns an edit may have committed after this deletion read the row
    # (the read takes no row lock, and a stale None to None change emits no UPDATE).
    await session.execute(
        update(User)
        .where(User.id == user_id)
        .values(
            contact_phone=None,
            middle_name=None,
            preferred_name=None,
            onboarding_skipped_at=None,
            title=None,
            date_of_birth=None,
            # Sign-in factors and remembered devices, also written by other
            # sessions after the unlocked read (#3509).
            phone_e164=None,
            phone_verified_at=None,
            totp_secret=None,
            totp_enabled=False,
            totp_last_step=None,
            mfa_recovery_hashes=[],
            known_device_keys=[],
            # Access flags: a reactivation or grant committed after the unlocked read
            # must not survive the anonymisation (#3629).
            is_active=False,
            is_superuser=False,
            cms_access="none",
            cms_signal_access="none",
            **dict.fromkeys(ADDRESS_FIELDS),
        )
    )
    _anonymise_fields(user, token, now)
    # An anonymised superuser's open invitations must not outlive them (ADR-0059).
    await superuser_invitation.close_for_inviter(session, user_id)
    # The helpers above change the session's actor (the redemption reversal names the
    # account, and the contact link restores what it found). The deletion is the
    # actor's act, so name them again before the audit row is written.
    audit.set_actor(session, actor_id)
    await audit.record_change(
        session,
        entity_type="account",
        entity_id=str(user_id),
        record_type="account_deletion",
        record_id=str(user_id),
        action="anonymised",
        changes={"account": (None, "anonymised")},
    )
    await session.commit()
    if photo_prefix:
        await profile_images.delete_stored_files(photo_prefix)
    logger.info("User anonymised", extra={"user_id": str(user_id)})


async def authenticate(
    *, session: AsyncSession, email: str, password: str
) -> User | None:
    """Authenticate user with email and password."""
    db_user = await get_user_by_email(session=session, email=email)
    if not db_user:
        # Equalize timing with the found-user path so a missing account is not
        # distinguishable from a wrong password by response latency.
        await verify_password_async(password, DUMMY_PASSWORD_HASH)
        return None
    if not await verify_password_async(password, db_user.hashed_password):
        return None
    return db_user
