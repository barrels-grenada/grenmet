"""Read-only people report (ADR-0088 step 1, #3806): counts and ids, never personal data.

Per organisation it counts accounts with a membership, employment records with no
matching active membership, leavers (employment ended, membership still active), contacts linked and unlinked to an account, and legacy
``auth.user_role_assignment`` rows. Ids are account ids (opaque UUIDs); names, emails,
phone numbers and contact ids are never selected. Nothing is written.
"""

import uuid
from dataclasses import dataclass, field
from datetime import date

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from src.auth.models import UserRoleAssignment
from src.organisations.models import Membership, MembershipStatus, PlatformOrganisation
from src.staff.models import EmploymentRecord, live_employment_clause
from src.utils.datetime import utc_now

# A column-level view of ``org.contact`` (owned by ``contacts``, which imports this
# module's package, so the model cannot be imported here). Only these three columns
# are ever read: never name, email or phone.
Contact = sa.table(
    "contact",
    sa.column("organisation_id", sa.String),
    sa.column("user_id", sa.Uuid),
    sa.column("erased_at", sa.DateTime),
    schema="org",
)

#: Most account ids listed per organisation and list; the counts stay exact.
MAX_IDS = 500


@dataclass
class OrganisationPeople:
    organisation_id: str
    active_memberships: int = 0
    inactive_memberships: int = 0
    employment_records: int = 0
    live_employment_records: int = 0
    employment_without_membership: int = 0
    employment_without_membership_user_ids: list[uuid.UUID] = field(
        default_factory=list
    )
    leavers_with_active_membership: int = 0
    leavers_with_active_membership_user_ids: list[uuid.UUID] = field(
        default_factory=list
    )
    contacts_linked: int = 0
    contacts_unlinked: int = 0
    assignments: int = 0
    assignments_without_membership: int = 0
    assignments_without_employment: int = 0
    assignments_without_employment_user_ids: list[uuid.UUID] = field(
        default_factory=list
    )


def _active_membership(
    org_col: InstrumentedAttribute[str], user_col: InstrumentedAttribute[uuid.UUID]
) -> sa.Exists:
    return sa.exists().where(
        Membership.organisation_id == org_col,
        Membership.user_id == user_col,
        Membership.status == MembershipStatus.ACTIVE.value,
    )


async def _capped_ids(
    session: AsyncSession, pairs: sa.Subquery
) -> list[tuple[str, uuid.UUID]]:
    """Up to ``MAX_IDS`` (organisation, account) pairs per organisation, ordered, in SQL."""
    ranked = sa.select(
        pairs.c.organisation_id,
        pairs.c.user_id,
        sa.func.row_number()
        .over(partition_by=pairs.c.organisation_id, order_by=pairs.c.user_id)
        .label("rank"),
    ).subquery()
    result = await session.execute(
        sa.select(ranked.c.organisation_id, ranked.c.user_id)
        .where(ranked.c.rank <= MAX_IDS)
        .order_by(ranked.c.organisation_id, ranked.c.user_id)
    )
    return [(org, user) for org, user in result]


async def build_people_report(
    session: AsyncSession, *, today: date | None = None
) -> list[OrganisationPeople]:
    """One row per organisation, ordered by id. Read-only; the caller owns the session."""
    today = today or utc_now().date()
    rows: dict[str, OrganisationPeople] = {}

    def row(organisation_id: str) -> OrganisationPeople:
        if organisation_id not in rows:
            rows[organisation_id] = OrganisationPeople(organisation_id)
        return rows[organisation_id]

    for (organisation_id,) in await session.execute(sa.select(PlatformOrganisation.id)):
        row(organisation_id)

    active = Membership.status == MembershipStatus.ACTIVE.value
    for organisation_id, is_active, count in await session.execute(
        sa.select(Membership.organisation_id, active, sa.func.count()).group_by(
            Membership.organisation_id, active
        )
    ):
        target = row(organisation_id)
        if is_active:
            target.active_memberships = count
        else:
            target.inactive_memberships = count

    live = live_employment_clause(today)
    for organisation_id, total, live_count in await session.execute(
        sa.select(
            EmploymentRecord.organisation_id,
            sa.func.count(),
            sa.func.count().filter(live),
        ).group_by(EmploymentRecord.organisation_id)
    ):
        target = row(organisation_id)
        target.employment_records = total
        target.live_employment_records = live_count

    unmatched = (
        sa.select(EmploymentRecord.organisation_id, EmploymentRecord.user_id)
        .where(
            ~_active_membership(
                EmploymentRecord.organisation_id, EmploymentRecord.user_id
            )
        )
        .subquery()
    )
    for organisation_id, count in await session.execute(
        sa.select(unmatched.c.organisation_id, sa.func.count()).group_by(
            unmatched.c.organisation_id
        )
    ):
        row(organisation_id).employment_without_membership = count
    for organisation_id, user_id in await _capped_ids(session, unmatched):
        row(organisation_id).employment_without_membership_user_ids.append(user_id)

    # Leavers: employment in this organisation is no longer live, membership still is.
    leavers = (
        sa.select(EmploymentRecord.organisation_id, EmploymentRecord.user_id)
        .where(
            ~live,
            _active_membership(
                EmploymentRecord.organisation_id, EmploymentRecord.user_id
            ),
        )
        .subquery()
    )
    for organisation_id, count in await session.execute(
        sa.select(leavers.c.organisation_id, sa.func.count()).group_by(
            leavers.c.organisation_id
        )
    ):
        row(organisation_id).leavers_with_active_membership = count
    for organisation_id, user_id in await _capped_ids(session, leavers):
        row(organisation_id).leavers_with_active_membership_user_ids.append(user_id)

    linked = Contact.c.user_id.is_not(None)
    for organisation_id, is_linked, count in await session.execute(
        sa.select(Contact.c.organisation_id, linked, sa.func.count())
        .where(Contact.c.erased_at.is_(None))
        .group_by(Contact.c.organisation_id, linked)
    ):
        target = row(organisation_id)
        if is_linked:
            target.contacts_linked = count
        else:
            target.contacts_unlinked = count

    has_employment = sa.exists().where(
        EmploymentRecord.organisation_id == UserRoleAssignment.organisation_id,
        EmploymentRecord.user_id == UserRoleAssignment.user_id,
    )
    for organisation_id, total, without_membership in await session.execute(
        sa.select(
            UserRoleAssignment.organisation_id,
            sa.func.count(),
            sa.func.count().filter(
                ~_active_membership(
                    UserRoleAssignment.organisation_id, UserRoleAssignment.user_id
                )
            ),
        ).group_by(UserRoleAssignment.organisation_id)
    ):
        target = row(organisation_id)
        target.assignments = total
        target.assignments_without_membership = without_membership

    # Distinct accounts, so the count matches the id list.
    no_employment = (
        sa.select(UserRoleAssignment.organisation_id, UserRoleAssignment.user_id)
        .where(~has_employment)
        .distinct()
        .subquery()
    )
    for organisation_id, count in await session.execute(
        sa.select(no_employment.c.organisation_id, sa.func.count()).group_by(
            no_employment.c.organisation_id
        )
    ):
        row(organisation_id).assignments_without_employment = count
    for organisation_id, user_id in await _capped_ids(session, no_employment):
        row(organisation_id).assignments_without_employment_user_ids.append(user_id)

    return [rows[key] for key in sorted(rows)]
