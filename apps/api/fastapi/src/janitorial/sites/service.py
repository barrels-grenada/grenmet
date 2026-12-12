"""Which organisation is a site's client, and which contractors serve it (#2926 slice 2).

Both links decide whose members may read a site's records, so only superusers and
``janitorial.scope.manage`` holders change or read them. The client organisation
lives in the main database and is looked up through the organisations service.
"""

from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.exceptions import AppValidationError, NotFoundError
from src.janitorial import access, history
from src.janitorial.exceptions import JanitorialConflict
from src.janitorial.models import Contractor, ContractorSite, Site
from src.organisations import service as organisations_service

from . import schemas

LINK_FORBIDDEN = "Only Barrels staff and janitorial scope managers can link a site"
UNUSABLE_CLIENT = "No active organisation has that slug"


async def _links(
    session: AsyncSession, main: AsyncSession, site: Site
) -> schemas.JanitorialSiteLinks:
    rows = await session.execute(
        select(ContractorSite, Contractor.name)
        .join(Contractor, Contractor.id == ContractorSite.contractor_id)
        .where(ContractorSite.site_id == site.id)
        .order_by(ContractorSite.starts_on, Contractor.name)
    )
    slug = None
    if site.client_organisation_id:
        slugs = await organisations_service.slugs_by_ids(
            main, {site.client_organisation_id}
        )
        slug = slugs.get(site.client_organisation_id)
    return schemas.JanitorialSiteLinks(
        siteId=site.id,
        siteCode=site.code,
        revision=site.revision,
        clientOrganisationId=site.client_organisation_id,
        clientOrganisationSlug=slug,
        contractors=[
            schemas.JanitorialSiteContractor(
                contractorId=link.contractor_id,
                contractorName=name,
                startsOn=link.starts_on,
                endsOn=link.ends_on,
                revision=link.revision,
            )
            for link, name in rows
        ],
    )


def _require_manager(user: User) -> None:
    access.require_scope_admin_for(user, LINK_FORBIDDEN)


async def _site(session: AsyncSession, site_id: int, *, lock: bool = False) -> Site:
    site = await session.get(Site, site_id, with_for_update=lock)
    if site is None:
        raise NotFoundError("Site not found")
    return site


async def get_links(
    session: AsyncSession, main: AsyncSession, user: User, site_id: int
) -> schemas.JanitorialSiteLinks:
    _require_manager(user)
    return await _links(session, main, await _site(session, site_id))


async def set_client(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    site_id: int,
    payload: schemas.SiteClientSet,
) -> schemas.JanitorialSiteLinks:
    _require_manager(user)
    site = await _site(session, site_id, lock=True)
    history.check_revision(site, payload.expectedRevision)
    organisation_id: str | None = None
    if payload.organisationSlug is not None:
        organisation = await organisations_service.active_by_slug(
            main, payload.organisationSlug.strip()
        )
        if organisation is None:
            raise AppValidationError(UNUSABLE_CLIENT)
        organisation_id = organisation.id
    changes = history.apply(site, {"client_organisation_id": organisation_id})
    if changes:
        site.revision += 1
        history.record(
            session,
            entity="site",
            entity_id=site.id,
            revision=site.revision,
            action="client_set",
            actor_id=user.id,
            changes=changes,
        )
        await history.commit(session, "That site was changed; reload and try again")
    return await _links(session, main, site)


async def set_contractor(
    session: AsyncSession,
    main: AsyncSession,
    user: User,
    site_id: int,
    contractor_id: UUID,
    payload: schemas.SiteContractorSet,
) -> schemas.JanitorialSiteLinks:
    _require_manager(user)
    site = await _site(session, site_id, lock=True)
    contractor = await session.get(Contractor, contractor_id)
    if contractor is None:
        raise NotFoundError("Contractor not found")
    link = await session.scalar(
        select(ContractorSite).where(
            ContractorSite.site_id == site.id,
            ContractorSite.contractor_id == contractor.id,
        )
    )
    if link is None:
        # Only a new link needs an active contractor; an existing one can always
        # be ended or corrected.
        if not contractor.active:
            raise NotFoundError("Contractor not found")
        link = ContractorSite(
            contractor_id=contractor.id,
            site_id=site.id,
            starts_on=payload.startsOn,
            ends_on=payload.endsOn,
            created_by=user.id,
        )
        session.add(link)
        await history.flush(session, "That contractor is already linked to the site")
        changes: dict[str, list[object]] = {
            "site_id": [None, site.id],
            "contractor_id": [None, str(contractor.id)],
            "starts_on": [None, str(payload.startsOn)],
            "ends_on": [None, None if payload.endsOn is None else str(payload.endsOn)],
        }
        action = "created"
    else:
        if payload.expectedRevision is None:
            raise JanitorialConflict(
                "That contractor is already linked; send the revision you last read"
            )
        history.check_revision(link, payload.expectedRevision)
        changes = history.apply(
            link, {"starts_on": payload.startsOn, "ends_on": payload.endsOn}
        )
        if changes:
            link.revision += 1
            link.updated_at = func.now()
        action = "updated"
    if changes:
        history.record(
            session,
            entity="contractor_site",
            entity_id=link.id,
            revision=link.revision,
            action=action,
            actor_id=user.id,
            changes=changes,
        )
    await history.commit(session, "That contractor is already linked to the site")
    return await _links(session, main, site)
