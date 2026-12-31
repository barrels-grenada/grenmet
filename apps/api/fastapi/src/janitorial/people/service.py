"""Contractor, cleaning staff and building grants.

Staff and grant holders are Barrels Login users; this domain stores their ids by
value and reads names through the auth service, never the auth tables directly.
"""

import logging
from uuid import UUID

from pydantic import TypeAdapter
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service as auth_service
from src.auth.models import User
from src.exceptions import AppValidationError, NotFoundError
from src.janitorial import access, history, staff_scope
from src.janitorial.dependencies import AccessCheck
from src.janitorial.exceptions import JanitorialConflict
from src.janitorial.models import (
    Building,
    BuildingGrant,
    Contractor,
    ProofPhoto,
    Staff,
)
from src.organisations import service as organisations_service

from . import schemas

logger = logging.getLogger(__name__)

_STAFF_ROLE = TypeAdapter(schemas.StaffRole)

NO_ACCOUNT = "No Barrels Login account uses that email. Create the account first."


def _name(user: User | None) -> str | None:
    if user is None:
        return None
    return " ".join(part for part in (user.first_name, user.last_name) if part)


JANITOR_APP = "janitorial"
LINK_FORBIDDEN = (
    "Only Barrels staff and janitorial scope managers can link an organisation"
)
# One message for "no such slug", "inactive" and "app not switched on", so a
# caller cannot probe which organisation slugs exist.
UNUSABLE_ORGANISATION = (
    "No active organisation with that slug uses Barrels Janitor. "
    "Check the slug, and that the app is switched on for the organisation."
)
ORGANISATION_TAKEN = "Another contractor already uses that organisation"
HAS_PHOTOS = "This contractor already has photos, so its organisation cannot change"


async def _present(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    contractors: list[Contractor],
) -> list[schemas.JanitorialContractor]:
    # The organisation link is shown only to those who may change it.
    show_link = access.all_buildings(user)
    if not show_link:
        return [
            schemas.JanitorialContractor(
                id=c.id,
                name=c.name,
                active=c.active,
                revision=c.revision,
                organisationId=None,
                organisationSlug=None,
                organisationLocked=False,
            )
            for c in contractors
        ]
    ids = {c.organisation_id for c in contractors if c.organisation_id}
    slugs = await organisations_service.slugs_by_ids(main, ids)
    locked = (
        set(
            await session.scalars(
                select(ProofPhoto.organisation_id)
                .where(ProofPhoto.organisation_id.in_(ids))
                .distinct()
            )
        )
        if ids
        else set()
    )
    return [
        schemas.JanitorialContractor(
            id=c.id,
            name=c.name,
            active=c.active,
            revision=c.revision,
            organisationId=c.organisation_id,
            organisationSlug=slugs.get(c.organisation_id or ""),
            organisationLocked=c.organisation_id in locked,
        )
        for c in contractors
    ]


def _staff(
    member: Staff, user: User | None, *, can_roster: bool = True
) -> schemas.JanitorialStaffMember:
    return schemas.JanitorialStaffMember(
        id=member.id,
        userId=member.user_id,
        name=_name(user),
        email=user.email if user else None,
        accountActive=bool(user and user.is_active),
        contractorId=member.contractor_id,
        role=_STAFF_ROLE.validate_python(member.role),
        badgeNo=member.badge_no,
        active=member.active,
        canRoster=member.active and can_roster,
        revision=member.revision,
    )


async def _account(main: AsyncSession, email: str) -> User:
    user = await auth_service.get_user_by_email(session=main, email=email)
    if user is None:
        raise NotFoundError(NO_ACCOUNT)
    return user


# --- Staff list ------------------------------------------------------------


async def staff_list(
    session: AsyncSession, main: AsyncSession, user: User
) -> schemas.JanitorialStaffList:
    access.require_view(user)
    condition = await staff_scope.visible(session, user)
    query, companies = select(Staff), select(Contractor).order_by(Contractor.name)
    if condition is not None:
        query = query.where(condition)
        companies = companies.where(
            Contractor.id.in_(select(Staff.contractor_id).where(condition))
        )
    contractors = list(await session.scalars(companies))
    members = list(await session.scalars(query))
    users = await auth_service.get_users_by_ids(
        session=main, user_ids=[member.user_id for member in members]
    )
    allowed = await staff_scope.list_rosterable(session, user)
    free = {member.id for member in members}
    if allowed is not None:
        free = set(await session.scalars(select(Staff.id).where(allowed)))
    rows = [
        _staff(member, users.get(member.user_id), can_roster=member.id in free)
        for member in members
    ]
    rows.sort(key=lambda row: (not row.active, (row.name or row.email or "").lower()))
    if condition is not None:
        # The boards need a name only; the rest is for who manages staff.
        rows = [row.model_copy(update={"email": None, "badgeNo": None}) for row in rows]
    return schemas.JanitorialStaffList(
        contractors=await _present(session, main, user, contractors), staff=rows
    )


# --- Contractors -----------------------------------------------------------


async def _active_organisation_id(main: AsyncSession, slug: str) -> str:
    organisation = await organisations_service.active_by_slug(main, slug.strip())
    if organisation is None:
        raise AppValidationError(UNUSABLE_ORGANISATION)
    # Otherwise any scope manager could park an unrelated organisation here and
    # block the real contractor (one contractor per organisation).
    if not await organisations_service.is_app_enabled(
        main, organisation_id=organisation.id, app_key=JANITOR_APP
    ):
        raise AppValidationError(UNUSABLE_ORGANISATION)
    return organisation.id


async def create_contractor(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    payload: schemas.ContractorCreate,
) -> schemas.JanitorialContractor:
    access.require_staff(user)
    organisation_id: str | None = None
    if payload.organisationSlug is not None:
        access.require_scope_admin_for(user, LINK_FORBIDDEN)
        organisation_id = await _active_organisation_id(main, payload.organisationSlug)
    contractor = Contractor(
        name=payload.name.strip(),
        organisation_id=organisation_id,
        created_by=user.id,
    )
    session.add(contractor)
    await history.flush(session, "That record already exists")
    changes: dict[str, list[object]] = {"name": [None, contractor.name]}
    if organisation_id is not None:
        changes["organisation_id"] = [None, organisation_id]
    history.record(
        session,
        entity="contractor",
        entity_id=contractor.id,
        revision=1,
        action="created",
        actor_id=user.id,
        changes=changes,
    )
    await history.commit(
        session,
        f"Contractor {payload.name} already exists, or another contractor "
        "already uses that organisation",
    )
    return (await _present(session, main, user, [contractor]))[0]


async def update_contractor(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    contractor_id: UUID,
    payload: schemas.ContractorUpdate,
    *,
    access_check: AccessCheck,
) -> schemas.JanitorialContractor:
    access.require_staff(user)
    contractor = await session.get(Contractor, contractor_id, with_for_update=True)
    if contractor is None:
        raise NotFoundError("Contractor not found")
    history.check_revision(contractor, payload.expectedRevision)
    if payload.active != contractor.active:
        await access_check()
    changes = history.apply(
        contractor, {"name": payload.name.strip(), "active": payload.active}
    )
    if changes:
        contractor.revision += 1
        contractor.updated_at = func.now()
        history.record(
            session,
            entity="contractor",
            entity_id=contractor.id,
            revision=contractor.revision,
            action="updated",
            actor_id=user.id,
            changes=changes,
        )
    await history.commit(session, f"Contractor {payload.name} already exists")
    return (await _present(session, main, user, [contractor]))[0]


async def set_contractor_organisation(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    contractor_id: UUID,
    payload: schemas.ContractorOrganisationSet,
) -> schemas.JanitorialContractor:
    """Link the contractor to the organisation that owns its uploads.

    The link decides whose members read the proof photos, so it is limited to
    superusers and ``janitorial.scope.manage`` holders and is frozen once the
    contractor has any photo (photo rows keep the organisation that owned them).
    """
    access.require_scope_admin_for(user, LINK_FORBIDDEN)
    contractor = await session.get(Contractor, contractor_id, with_for_update=True)
    if contractor is None:
        raise NotFoundError("Contractor not found")
    history.check_revision(contractor, payload.expectedRevision)
    organisation_id = await _active_organisation_id(main, payload.organisationSlug)
    if contractor.organisation_id != organisation_id:
        # Photo attaches hold a shared lock on this row, so none can slip in now.
        # Photos the contractor's current organisation owns; where a cleaner works
        # now does not matter (one contractor per organisation).
        has_photos = (
            await session.scalar(
                select(ProofPhoto.id)
                .where(ProofPhoto.organisation_id == contractor.organisation_id)
                .limit(1)
            )
            if contractor.organisation_id
            else None
        )
        if has_photos is not None:
            raise JanitorialConflict(HAS_PHOTOS)
        taken = await session.scalar(
            select(Contractor.id).where(
                Contractor.organisation_id == organisation_id,
                Contractor.id != contractor.id,
            )
        )
        if taken is not None:
            raise JanitorialConflict(ORGANISATION_TAKEN)
        changes = history.apply(contractor, {"organisation_id": organisation_id})
        contractor.revision += 1
        contractor.updated_at = func.now()
        history.record(
            session,
            entity="contractor",
            entity_id=contractor.id,
            revision=contractor.revision,
            action="organisation_linked",
            actor_id=user.id,
            changes=changes,
        )
        await history.commit(session, ORGANISATION_TAKEN)
    return (await _present(session, main, user, [contractor]))[0]


# --- Staff -----------------------------------------------------------------


async def _active_contractor(session: AsyncSession, contractor_id: UUID) -> None:
    contractor = await session.get(Contractor, contractor_id)
    if contractor is None or not contractor.active:
        raise NotFoundError("Contractor not found")


async def create_staff(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    payload: schemas.StaffCreate,
) -> schemas.JanitorialStaffMember:
    access.require_staff(user)
    account = await _account(main, str(payload.email))
    await _active_contractor(session, payload.contractorId)
    member = Staff(
        user_id=account.id,
        contractor_id=payload.contractorId,
        role=payload.role,
        badge_no=payload.badgeNo,
        created_by=user.id,
    )
    session.add(member)
    await history.flush(session, "That person or badge number is already on staff")
    history.record(
        session,
        entity="staff",
        entity_id=member.id,
        revision=1,
        action="created",
        actor_id=user.id,
        changes={"userId": [None, str(account.id)], "role": [None, payload.role]},
    )
    await history.commit(session, "That person or badge number is already on staff")
    logger.info("Janitorial staff added", extra={"staff_id": str(member.id)})
    return _staff(member, account)


async def update_staff(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    staff_id: UUID,
    payload: schemas.StaffUpdate,
    *,
    access_check: AccessCheck,
) -> schemas.JanitorialStaffMember:
    access.require_staff(user)
    member = await session.get(Staff, staff_id, with_for_update=True)
    if member is None:
        raise NotFoundError("Staff member not found")
    history.check_revision(member, payload.expectedRevision)
    moved = payload.contractorId != member.contractor_id
    if moved or payload.active != member.active:
        await access_check()
    if moved:
        await _active_contractor(session, payload.contractorId)
    changes = history.apply(
        member,
        {
            "contractor_id": payload.contractorId,
            "role": payload.role,
            "badge_no": payload.badgeNo,
            "active": payload.active,
        },
    )
    if changes:
        member.revision += 1
        member.updated_at = func.now()
        history.record(
            session,
            entity="staff",
            entity_id=member.id,
            revision=member.revision,
            action="updated",
            actor_id=user.id,
            changes=changes,
        )
    await history.commit(session, "That badge number is already in use")
    account = await auth_service.get_user_by_id(session=main, user_id=member.user_id)
    return _staff(member, account)


# --- Building grants -------------------------------------------------------


def _grant(grant: BuildingGrant, holder: User | None) -> schemas.JanitorialGrant:
    return schemas.JanitorialGrant(
        id=grant.id,
        userId=grant.user_id,
        name=_name(holder),
        email=holder.email if holder else None,
        buildingId=grant.building_id,
        grantedBy=grant.granted_by,
        grantedAt=grant.granted_at,
    )


async def grants(
    session: AsyncSession, main: AsyncSession, user: User
) -> list[schemas.JanitorialGrant]:
    access.require_scope_admin(user)
    rows = list(
        await session.scalars(
            select(BuildingGrant)
            .where(BuildingGrant.revoked_at.is_(None))
            .order_by(BuildingGrant.granted_at)
        )
    )
    users = await auth_service.get_users_by_ids(
        session=main, user_ids=[row.user_id for row in rows]
    )
    return [_grant(row, users.get(row.user_id)) for row in rows]


async def create_grants(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    payload: schemas.GrantCreate,
) -> list[schemas.JanitorialGrant]:
    """Grant each building not already held; existing grants are left alone."""
    access.require_scope_admin(user)
    holder = await _account(main, str(payload.email))
    wanted = set(payload.buildingIds)
    known = set(
        await session.scalars(select(Building.id).where(Building.id.in_(wanted)))
    )
    if known != wanted:
        raise NotFoundError("Building not found")
    held = set(
        await session.scalars(
            select(BuildingGrant.building_id).where(
                BuildingGrant.user_id == holder.id,
                BuildingGrant.revoked_at.is_(None),
            )
        )
    )
    created = [
        BuildingGrant(user_id=holder.id, building_id=building_id, granted_by=user.id)
        for building_id in sorted(wanted - held)
    ]
    session.add_all(created)
    await history.flush(session, "That record already exists")
    for grant in created:
        history.record(
            session,
            entity="building_grant",
            entity_id=grant.id,
            revision=1,
            action="granted",
            actor_id=user.id,
            changes={
                "userId": [None, str(holder.id)],
                "buildingId": [None, grant.building_id],
            },
        )
    await history.commit(session, "That building is already granted")
    for grant in created:
        await session.refresh(grant)
    return [_grant(grant, holder) for grant in created]


async def revoke_grant(session: AsyncSession, user: User, grant_id: UUID) -> None:
    access.require_scope_admin(user)
    grant = await session.get(BuildingGrant, grant_id, with_for_update=True)
    if grant is None or grant.revoked_at is not None:
        raise NotFoundError("Grant not found")
    grant.revoked_by = user.id
    grant.revoked_at = func.now()
    history.record(
        session,
        entity="building_grant",
        entity_id=grant.id,
        revision=2,
        action="revoked",
        actor_id=user.id,
    )
    await history.commit(session, "Grant could not be revoked")
