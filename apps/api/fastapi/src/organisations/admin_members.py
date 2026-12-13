"""Superuser membership management (owner decision 2026-10-21, ADR-0022 stands).

A superuser reaches a business's data by becoming a *member* through an explicit,
audited route; there is no silent organisation bypass (``resolve_org_context``,
``require_org_app`` and ``org_or_key`` are untouched). The caller must be an active
superuser with an enrolled authenticator (``superuser_mfa``), a reason is required,
and every use writes a ``platform_organisation_member`` audit entry with actor,
target user, role and reason next to the membership field diff.

Role rules are the existing ones: ``add_member`` / ``apply_role_change`` demand a
verified or administrator-activated target for owner and admin roles
(``skip_email_check`` stays False) and the last active owner is protected. A
superuser acts as an owner here, so they may grant, change and remove owners.
Functions flush; the router commits.
"""

import uuid

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.auth import superuser_mfa
from src.auth.email_verification import require_verified_or_admin_activated
from src.auth.models import User
from src.exceptions import AppException
from src.notifications import service as notification_service
from src.organisations import grants, members, service, transitions
from src.organisations.exceptions import AlreadyMemberError, OrganisationNotFoundError
from src.organisations.models import (
    Invitation,
    Membership,
    MembershipRole,
    MembershipStatus,
    PlatformOrganisation,
)
from src.utils.datetime import utc_now

RECORD_TYPE = "platform_organisation_member"
_POWER_ROLES = frozenset({MembershipRole.ADMIN, MembershipRole.OWNER})


async def _organisation(session: AsyncSession, organisation_id: str) -> None:
    if await session.get(PlatformOrganisation, organisation_id) is None:
        raise OrganisationNotFoundError()


async def _target(
    session: AsyncSession, *, user_id: uuid.UUID | None, email: str | None
) -> User:
    if user_id is not None:
        user = await session.get(User, user_id)
    elif email:
        clean = notification_service.normalise_email(email)
        user = await session.scalar(select(User).where(func.lower(User.email) == clean))
    else:
        raise AppException("Give a user id or an email address", 422)
    if user is None:
        raise AppException("Account not found", 404)
    if not user.is_active:
        raise AppException("Inactive accounts cannot be added", 409)
    return user


async def _record(
    session: AsyncSession,
    actor: User,
    organisation_id: str,
    membership: Membership,
    *,
    action: str,
    reason: str,
    old_role: str | None,
    new_role: str | None,
    old_status: str | None = None,
) -> None:
    audit_service.set_actor(session, actor.id)
    await audit_service.record_change(
        session,
        entity_type="platform_organisation",
        entity_id=organisation_id,
        record_type=RECORD_TYPE,
        record_id=membership.id,
        action=action,
        changes={
            "reason": (None, reason),
            "target_user_id": (None, str(membership.user_id)),
            "role": (old_role, new_role),
            "self_service": (None, membership.user_id == actor.id),
            **(
                {"status": (old_status, MembershipStatus.ACTIVE.value)}
                if old_status is not None
                else {}
            ),
        },
        organisation_id=organisation_id,
    )


async def _cancel_pending_invitations(
    session: AsyncSession, organisation_id: str, user: User
) -> None:
    """The person is a member now; an open invitation must not linger."""
    stale = await session.scalars(
        select(Invitation).where(
            Invitation.organisation_id == organisation_id,
            Invitation.email == notification_service.normalise_email(user.email),
            Invitation.accepted_at.is_(None),
            Invitation.revoked_at.is_(None),
        )
    )
    now = utc_now()
    for invitation in stale.all():
        invitation.revoked_at = now


async def add(
    session: AsyncSession,
    actor: User,
    organisation_id: str,
    *,
    user_id: uuid.UUID | None,
    email: str | None,
    role: MembershipRole,
    reason: str,
) -> tuple[Membership, User]:
    superuser_mfa.require_superuser_mfa(actor)
    await _organisation(session, organisation_id)
    target = await _target(session, user_id=user_id, email=email)
    # Lock order: the account, then the roster, then the membership row (#1523). The
    # target is refreshed under the account lock, so a deletion that ran first refuses.
    user = await grants.lock_user(session, target.id)
    await grants.lock_roster(session, organisation_id)
    audit_service.set_actor(session, actor.id)
    existing = await session.scalar(
        select(Membership)
        .where(
            Membership.organisation_id == organisation_id,
            Membership.user_id == user.id,
        )
        .with_for_update()
    )
    if existing is not None and existing.status == MembershipStatus.ACTIVE.value:
        raise AlreadyMemberError()
    old_role = old_status = None
    if existing is None:
        try:
            async with session.begin_nested():
                membership = await service.add_member(
                    session,
                    organisation_id=organisation_id,
                    user_id=user.id,
                    role=role,
                    invited_by_user_id=actor.id,
                    skip_email_check=False,
                )
        except IntegrityError:  # a concurrent first-time add won the unique key
            raise AlreadyMemberError() from None
    else:  # a removed or invited row is reactivated (one row per organisation and user)
        if role in _POWER_ROLES:
            await require_verified_or_admin_activated(
                session, user, f"become an organisation {role.value}"
            )
        old_role, old_status = existing.role, existing.status
        transitions.move_membership(existing, "reactivate")
        existing.role = role.value
        existing.invited_by_user_id = actor.id
        membership = existing
        await session.flush()
        await grants.ensure_default_grants(
            session, organisation_id=organisation_id, membership_id=membership.id
        )
    await _cancel_pending_invitations(session, organisation_id, user)
    await _record(
        session,
        actor,
        organisation_id,
        membership,
        action="add",
        reason=reason,
        old_role=old_role,
        new_role=role.value,
        old_status=old_status,
    )
    await session.flush()
    return membership, user


async def change(
    session: AsyncSession,
    actor: User,
    organisation_id: str,
    membership_id: str,
    role: MembershipRole,
    *,
    reason: str,
) -> tuple[Membership, User]:
    superuser_mfa.require_superuser_mfa(actor)
    await _organisation(session, organisation_id)
    before = await session.scalar(
        select(Membership.role).where(
            Membership.id == membership_id,
            Membership.organisation_id == organisation_id,
        )
    )
    membership, user = await members.apply_role_change(
        session,
        organisation_id,
        membership_id,
        role,
        actor_id=actor.id,
        actor_may_grant_owner=True,
    )
    await _record(
        session,
        actor,
        organisation_id,
        membership,
        action="change_role",
        reason=reason,
        old_role=before,
        new_role=role.value,
    )
    await session.flush()
    return membership, user


async def remove(
    session: AsyncSession,
    actor: User,
    organisation_id: str,
    membership_id: str,
    *,
    reason: str,
) -> None:
    superuser_mfa.require_superuser_mfa(actor)
    await _organisation(session, organisation_id)
    membership = await members.apply_removal(
        session,
        organisation_id,
        membership_id,
        actor_id=actor.id,
        actor_may_grant_owner=True,
    )
    await _record(
        session,
        actor,
        organisation_id,
        membership,
        action="remove",
        reason=reason,
        old_role=membership.role,
        new_role=None,
    )
    await session.flush()
