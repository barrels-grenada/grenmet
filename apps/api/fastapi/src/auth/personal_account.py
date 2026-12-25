"""The account's part of "Download your data": who you are, how you sign in, what you agreed to.

Explicit field lists only (``src/auth/personal_data.py``). Never the password hash, the
authenticator secret, recovery codes, device keys, a session token (not even its hash),
a passkey's key material or a one-time token.
"""

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import app_consent
from src.auth.apps import find_app
from src.auth.models import (
    AppConnection,
    AppFieldGrant,
    Role,
    TermsAcceptance,
    User,
    UsernameRename,
    UserRoleAssignment,
    UserRoleLink,
)
from src.auth.models import Session as LoginSession
from src.auth.modern_models import ExternalIdentity
from src.auth.passkeys.models import PasskeyCredential
from src.auth.personal_data import Person, Row, Section, read_pages, utc_text
from src.auth.second_factor import has_second_factor
from src.auth.session_policy import end_reason
from src.staff.models import Organisation
from src.utils.datetime import utc_now


async def _account(session: AsyncSession, person: Person) -> Section:
    user = await session.get(User, person.user_id)
    assert user is not None
    row: Row = {
        "id": str(user.id),
        "email": user.email,
        "email_verified_at": utc_text(user.email_verified_at),
        "username": user.username,
        "title": user.title.value if user.title else None,
        "first_name": user.first_name,
        "middle_name": user.middle_name,
        "last_name": user.last_name,
        "preferred_name": user.preferred_name,
        "phone_e164": user.phone_e164,
        "phone_verified_at": utc_text(user.phone_verified_at),
        "contact_phone": user.contact_phone,
        "date_of_birth": utc_text(user.date_of_birth),
        "address_line_1": user.address_line_1,
        "address_line_2": user.address_line_2,
        "address_town": user.address_town,
        "address_parish": user.address_parish,
        "created_at": utc_text(user.created_at),
        "last_login_at": utc_text(user.last_login_at),
        "two_step_sign_in": await has_second_factor(session, user),
    }
    return Section("account", "Your account", [row])


async def _usernames(session: AsyncSession, person: Person) -> Section:
    rows = await read_pages(
        session,
        select(
            UsernameRename.original_username,
            UsernameRename.renamed_to,
            UsernameRename.created_at,
        )
        .where(UsernameRename.user_id == person.user_id)
        .order_by(UsernameRename.created_at, UsernameRename.user_id),
    )
    return Section(
        "usernames",
        "Earlier usernames",
        [
            {
                "username": r.original_username,
                "changed_to": r.renamed_to,
                "changed_at": utc_text(r.created_at),
            }
            for r in rows
        ],
    )


async def _sessions(session: AsyncSession, person: Person) -> Section:
    found = await read_pages(
        session,
        select(LoginSession)
        .where(
            LoginSession.user_id == person.user_id,
            LoginSession.revoked_at.is_(None),
        )
        .order_by(LoginSession.created_at, LoginSession.id),
    )
    now = utc_now()
    # Live by the rule the sign-in check uses (lifetime, total time, idle time).
    rows = [r[0] for r in found if end_reason(r[0], now) is None]
    return Section(
        "sessions",
        "Where you are signed in",
        [
            {
                "app": r.app_name,
                "client_type": r.client_type,
                "browser": r.user_agent,
                "ip_address": r.ip_address,
                "signed_in_at": utc_text(r.signed_in_at or r.created_at),
                "last_used_at": utc_text(r.last_used_at),
                "expires_at": utc_text(r.expires_at),
            }
            for r in rows
        ],
        note="The sign-in itself (the token) is never given out.",
    )


async def _sign_in_methods(session: AsyncSession, person: Person) -> Section:
    providers = await read_pages(
        session,
        select(ExternalIdentity.provider)
        .where(ExternalIdentity.user_id == person.user_id)
        .order_by(ExternalIdentity.provider, ExternalIdentity.subject),
    )
    passkeys = await read_pages(
        session,
        select(
            PasskeyCredential.nickname,
            PasskeyCredential.authenticator_name,
            PasskeyCredential.created_at,
            PasskeyCredential.last_used_at,
            PasskeyCredential.disabled_at,
        )
        .where(PasskeyCredential.user_id == person.user_id)
        .order_by(PasskeyCredential.created_at, PasskeyCredential.id),
    )
    rows: list[Row] = [
        {"kind": "linked sign-in", "provider": r.provider} for r in providers
    ]
    rows += [
        {
            "kind": "passkey",
            "name": r.nickname,
            "authenticator": r.authenticator_name,
            "created_at": utc_text(r.created_at),
            "last_used_at": utc_text(r.last_used_at),
            "disabled_at": utc_text(r.disabled_at),
        }
        for r in passkeys
    ]
    return Section(
        "sign_in_methods",
        "Ways you can sign in",
        rows,
        note="Key material and the provider's own id for you are never given out.",
    )


async def _terms(session: AsyncSession, person: Person) -> Section:
    rows = await read_pages(
        session,
        select(
            TermsAcceptance.terms_version,
            TermsAcceptance.privacy_version,
            TermsAcceptance.source,
            TermsAcceptance.accepted_at,
        )
        .where(TermsAcceptance.user_id == person.user_id)
        .order_by(TermsAcceptance.accepted_at, TermsAcceptance.id),
    )
    return Section(
        "terms",
        "Terms and privacy notice you accepted",
        [
            {
                "terms_version": r.terms_version,
                "privacy_version": r.privacy_version,
                "source": r.source,
                "accepted_at": utc_text(r.accepted_at),
            }
            for r in rows
        ],
    )


async def _fields_read(
    session: AsyncSession, person: Person, connection: Any
) -> list[str] | None:
    """What the app reads about the person now: the default fields and the fields
    granted (``app_consent.granted_fields``). An ended connection reads nothing; an app
    that is not a limited self-service app reads as the person's own sign-in allows,
    so no list is given (``None``)."""
    if connection.removed_at is not None:
        return []
    app = find_app(connection.app_key)
    if app is None or not app_consent.applies(app):
        return None
    granted, _, _ = await app_consent.granted_fields(session, person.user_id, app)
    return [*app_consent.DEFAULT_FIELDS, *granted]


async def _connected_apps(session: AsyncSession, person: Person) -> Section:
    connections = await read_pages(
        session,
        select(
            AppConnection.id,
            AppConnection.app_key,
            AppConnection.connected_at,
            AppConnection.removed_at,
            AppConnection.source,
            AppConnection.consented_at,
        )
        .where(AppConnection.user_id == person.user_id)
        .order_by(AppConnection.connected_at, AppConnection.id),
    )
    grants = await read_pages(
        session,
        select(
            AppFieldGrant.connection_id,
            AppFieldGrant.field,
            AppFieldGrant.granted_at,
            AppFieldGrant.withdrawn_at,
        )
        .join(AppConnection, AppConnection.id == AppFieldGrant.connection_id)
        .where(AppConnection.user_id == person.user_id)
        .order_by(AppFieldGrant.granted_at, AppFieldGrant.id),
    )
    by_connection: dict[object, list[Row]] = {}
    for g in grants:
        by_connection.setdefault(g.connection_id, []).append(
            {
                "field": g.field,
                "granted_at": utc_text(g.granted_at),
                "withdrawn_at": utc_text(g.withdrawn_at),
            }
        )
    reads: dict[object, list[str] | None] = {}
    for c in connections:
        reads[c.id] = await _fields_read(session, person, c)
    return Section(
        "connected_apps",
        "Apps you connected and what you let them see",
        [
            {
                "app": c.app_key,
                "connected_at": utc_text(c.connected_at),
                "removed_at": utc_text(c.removed_at),
                "joined_by": c.source,
                "fields_read": reads[c.id],
                "consented_at": utc_text(c.consented_at),
                "field_grants": by_connection.get(c.id, []),
            }
            for c in connections
        ],
    )


async def _roles(session: AsyncSession, person: Person) -> Section:
    rows = await read_pages(
        session,
        select(
            Role.name,
            UserRoleAssignment.scope,
            Organisation.name.label("organisation"),
            UserRoleAssignment.effective_from,
            UserRoleAssignment.effective_to,
        )
        .select_from(UserRoleAssignment)
        .join(Role, Role.id == UserRoleAssignment.role_id)
        .outerjoin(Organisation, Organisation.id == UserRoleAssignment.organisation_id)
        .where(UserRoleAssignment.user_id == person.user_id)
        .order_by(UserRoleAssignment.effective_from, UserRoleAssignment.id),
    )
    scoped = select(UserRoleAssignment.role_id).where(
        UserRoleAssignment.user_id == person.user_id
    )
    plain = await read_pages(
        session,
        select(Role.name)
        .select_from(UserRoleLink)
        .join(Role, Role.id == UserRoleLink.role_id)
        .where(UserRoleLink.user_id == person.user_id, Role.id.not_in(scoped))
        .order_by(Role.name, Role.id),
    )
    held: list[Row] = [
        {
            "role": r.name,
            "scope": r.scope.value if hasattr(r.scope, "value") else str(r.scope),
            "organisation": r.organisation,
            "from": utc_text(r.effective_from),
            "to": utc_text(r.effective_to),
        }
        for r in rows
    ]
    held += [
        {"role": r.name, "scope": None, "organisation": None, "from": None, "to": None}
        for r in plain
    ]
    return Section(
        "roles",
        "Roles you hold or held",
        held,
        note="Roles that have ended show the date they ended.",
    )


async def about(session: AsyncSession, person: Person) -> list[Section]:
    return [
        await _account(session, person),
        await _usernames(session, person),
        await _sessions(session, person),
        await _sign_in_methods(session, person),
        await _terms(session, person),
        await _connected_apps(session, person),
        await _roles(session, person),
    ]
