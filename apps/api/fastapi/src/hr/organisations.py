"""Organisation context shared by personnel and scoped access services."""

import uuid
from collections.abc import Collection

from sqlalchemy import ColumnElement, or_, select, true
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from src.audit import service as audit_service
from src.auth.models import RoleAssignmentScope, User

# Organisation-scope checks live in auth (#2873); re-exported for HR code.
from src.auth.organisation_scope import active_assignments as active_assignments
from src.auth.organisation_scope import department_for as department_for
from src.auth.organisation_scope import (
    permitted_departments as permitted_departments,
)
from src.auth.organisation_scope import (
    require_organisation_permission as require_organisation_permission,
)
from src.auth.policy import require_permission
from src.exceptions import AppException
from src.hr.models import (
    Department,
    EmploymentRecord,
    Organisation,
    live_employment_clause,
)
from src.hr.schemas import HrMeOrganisationPublic, OrganisationPublic
from src.organisations import service as organisations_service
from src.organisations.models import PlatformOrganisation
from src.utils.reserved_names import is_reserved
from src.utils.timezones import local_today


async def working_in_department(
    session: AsyncSession, user_ids: Collection[uuid.UUID], department_id: str
) -> set[uuid.UUID]:
    """Those of ``user_ids`` who work in the department today."""
    found = await session.scalars(
        select(EmploymentRecord.user_id).where(
            EmploymentRecord.user_id.in_(user_ids),
            EmploymentRecord.department_id == department_id,
            live_employment_clause(local_today()),
        )
    )
    return set(found.all())


def works_where_filed(
    actor: User, filed_in: InstrumentedAttribute[str]
) -> ColumnElement[bool]:
    """The actor works today for the organisation of the department ``filed_in``.

    What someone filed about a colleague stays open to them only while this holds. The
    organisation, not the department: HR files for people in other departments."""
    if actor.is_superuser:
        return true()
    return filed_in.in_(
        select(Department.id)
        .join(
            EmploymentRecord,
            EmploymentRecord.organisation_id == Department.organisation_id,
        )
        .where(
            EmploymentRecord.user_id == actor.id,
            live_employment_clause(local_today()),
        )
    )


def filed_in_organisation(
    filed_in: InstrumentedAttribute[str], organisation_id: str
) -> ColumnElement[bool]:
    """The department ``filed_in`` belongs to the organisation."""
    return filed_in.in_(
        select(Department.id).where(Department.organisation_id == organisation_id)
    )


async def organisation_choices(
    session: AsyncSession, actor: User
) -> list[Organisation]:
    statement = select(Organisation)
    if not actor.is_superuser:
        ids = {a.organisation_id for a in await active_assignments(session, actor.id)}
        employment = await session.scalar(
            select(EmploymentRecord).where(EmploymentRecord.user_id == actor.id)
        )
        if employment:
            ids.add(employment.organisation_id)
        from src.hr.documents.models import EmployeeDocument

        ids.update(
            (
                await session.execute(
                    select(EmployeeDocument.organisation_id).where(
                        EmployeeDocument.user_id == actor.id
                    )
                )
            )
            .scalars()
            .all()
        )
        from src.hr.training.models import TrainingRecord

        ids.update(
            (
                await session.execute(
                    select(TrainingRecord.organisation_id).where(
                        TrainingRecord.user_id == actor.id
                    )
                )
            )
            .scalars()
            .all()
        )
        statement = statement.where(Organisation.id.in_(ids))
    return list(
        (await session.execute(statement.order_by(Organisation.name))).scalars().all()
    )


async def public_organisations(
    session: AsyncSession, organisations: list[Organisation]
) -> list[OrganisationPublic]:
    """Add platform slugs to the existing HR organisation responses."""
    rows = await session.execute(
        select(PlatformOrganisation.id, PlatformOrganisation.slug).where(
            PlatformOrganisation.id.in_(
                [organisation.id for organisation in organisations]
            )
        )
    )
    slugs = dict(rows.tuples().all())
    return [
        OrganisationPublic(
            id=organisation.id,
            code=organisation.code,
            name=organisation.name,
            slug=slugs.get(organisation.id),
        )
        for organisation in organisations
    ]


_SCOPE_RANK = {
    RoleAssignmentScope.SELF: 0,
    RoleAssignmentScope.DEPARTMENT: 1,
    RoleAssignmentScope.ALL: 2,
}


async def my_organisations(
    session: AsyncSession, actor: User
) -> list[HrMeOrganisationPublic]:
    """List the caller's live HR contexts, without a global superuser shortcut."""
    employment_ids = await session.scalars(
        select(EmploymentRecord.organisation_id).where(
            EmploymentRecord.user_id == actor.id,
            live_employment_clause(local_today()),
        )
    )
    scopes = dict.fromkeys(employment_ids, RoleAssignmentScope.SELF)
    for assignment in await active_assignments(session, actor.id):
        org_id = assignment.organisation_id
        scopes[org_id] = max(
            scopes.get(org_id, RoleAssignmentScope.SELF),
            assignment.scope,
            key=_SCOPE_RANK.__getitem__,
        )
    if not scopes:
        return []

    rows = await session.execute(
        select(Organisation.id, PlatformOrganisation.slug, Organisation.name)
        .join(PlatformOrganisation, PlatformOrganisation.id == Organisation.id)
        .where(Organisation.id.in_(scopes))
        .order_by(Organisation.name, Organisation.id)
    )
    return [
        HrMeOrganisationPublic(id=org_id, slug=slug, name=name, scope=scopes[org_id])
        for org_id, slug, name in rows
    ]


async def resolve_organisation(
    session: AsyncSession, actor: User, organisation_id: str | None = None
) -> str:
    choices = {org.id for org in await organisation_choices(session, actor)}
    if organisation_id is not None:
        if organisation_id not in choices:
            raise AppException("Organisation access denied", 403)
        return organisation_id
    if len(choices) != 1:
        raise AppException("Select an organisation; context is not unique", 400)
    return next(iter(choices))


async def create_organisation(
    session: AsyncSession, actor: User, *, organisation_id: str, code: str, name: str
) -> Organisation:
    require_permission(current_user=actor, permission_key="hr.organisations.create")
    audit_service.set_actor(session, actor.id)
    clean_name = name.strip()
    if not clean_name:
        raise AppException("Organisation name is required", 422)
    if await session.scalar(
        select(Organisation.id).where(
            or_(Organisation.id == organisation_id, Organisation.code == code)
        )
    ):
        raise AppException("Organisation ID or code already exists", 409)
    # A delegated holder chooses the id, which becomes the platform id and slug
    # (ADR-0043): refuse reserved names and never adopt an existing tenant. Seeds
    # and renames mirror existing HR employers through `ensure_for_hr_organisation`
    # and are not affected.
    if is_reserved(organisation_id) or is_reserved(
        organisations_service.slugify(organisation_id)
    ):
        raise AppException("That organisation ID is reserved", 422)
    if await session.get(PlatformOrganisation, organisation_id) is not None:
        raise AppException("Organisation ID or code already exists", 409)
    organisation = Organisation(id=organisation_id, code=code, name=clean_name)
    session.add(organisation)
    try:
        # Bridge A (ADR-0022): the platform row shares the HR id and commits with it.
        await organisations_service.ensure_for_hr_organisation(
            session, organisation_id=organisation_id, name=clean_name, code=code
        )
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise AppException("Organisation ID or code already exists", 409) from exc
    await session.refresh(organisation)
    return organisation


async def rename_organisation(
    session: AsyncSession, actor: User, organisation_id: str, name: str
) -> Organisation:
    require_permission(current_user=actor, permission_key="hr.organisations.update")
    if not actor.is_superuser:
        from src.baseline.service import setup_organisation_ids

        if organisation_id not in await setup_organisation_ids(
            session, actor, "hr.organisations.update"
        ):
            raise AppException("Organisation access denied", 403)
    audit_service.set_actor(session, actor.id)
    organisation = await session.get(Organisation, organisation_id)
    if organisation is None:
        raise AppException("Organisation not found", 404)
    if not name.strip():
        raise AppException("Organisation name is required", 422)
    organisation.name = name.strip()
    await organisations_service.rename_for_hr_organisation(
        session, organisation_id=organisation.id, name=organisation.name
    )
    await session.commit()
    await session.refresh(organisation)
    return organisation
