"""Overdue corrective action reminders (ADR-0069, issue #2227).

Each day the owner of an open action past its due date is told through
``notifications`` (bell and email); once it is ``APPROVER_GRACE_DAYS`` overdue,
members who may verify actions are told too. Done and verified actions, closed
cases and suspended organisations are skipped. Idempotent: the dedupe key holds
the action and the day, so a rerun the same day tells nobody twice.
"""

import logging
import uuid
from dataclasses import dataclass
from datetime import date, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.notifications import service as notification_service
from src.organisations import grants
from src.organisations.models import (
    Membership,
    MembershipStatus,
    OrganisationStatus,
    PlatformOrganisation,
)

from . import notifications as case_notifications
from .case_links import case_link, cases_address
from .models import Case, CaseAction, CaseActionStatus, CaseStatus

logger = logging.getLogger(__name__)

#: Days past due before the approvers are told as well.
APPROVER_GRACE_DAYS = 3
VERIFY_KEY_SUFFIX = "actions.verify"


@dataclass(frozen=True)
class SweepResult:
    notified: int = 0
    failed_organisations: int = 0


async def _overdue_organisation_ids(session: AsyncSession, today: date) -> list[str]:
    rows = await session.scalars(
        select(CaseAction.organisation_id)
        .join(
            Case,
            (Case.id == CaseAction.case_id)
            & (Case.organisation_id == CaseAction.organisation_id)
            & (Case.programme == CaseAction.programme),
        )
        .join(
            PlatformOrganisation, PlatformOrganisation.id == CaseAction.organisation_id
        )
        .where(
            CaseAction.status == CaseActionStatus.OPEN.value,
            CaseAction.due_date < today,
            Case.status != CaseStatus.CLOSED.value,
            PlatformOrganisation.status == OrganisationStatus.ACTIVE.value,
        )
        .distinct()
        .order_by(CaseAction.organisation_id)
    )
    return list(rows.all())


async def _approver_ids(
    session: AsyncSession, organisation_id: str, programme: str
) -> set[uuid.UUID]:
    memberships = await session.scalars(
        select(Membership).where(
            Membership.organisation_id == organisation_id,
            Membership.status == MembershipStatus.ACTIVE.value,
        )
    )
    key = f"{programme}.{VERIFY_KEY_SUFFIX}"
    return {
        m.user_id
        for m in memberships.all()
        if await grants.has_org_permission(session, membership=m, permission_key=key)
    }


async def _sweep_organisation(
    session: AsyncSession, organisation_id: str, today: date
) -> int:
    rows = (
        await session.execute(
            select(CaseAction, Case.reference)
            .join(
                Case,
                (Case.id == CaseAction.case_id)
                & (Case.organisation_id == CaseAction.organisation_id)
                & (Case.programme == CaseAction.programme),
            )
            .where(
                CaseAction.organisation_id == organisation_id,
                CaseAction.status == CaseActionStatus.OPEN.value,
                CaseAction.due_date < today,
                Case.status != CaseStatus.CLOSED.value,
            )
            .order_by(CaseAction.id)
        )
    ).all()
    entitled = await grants.entitled_products(session, organisation_id)
    active_members = set(
        (
            await session.scalars(
                select(Membership.user_id)
                .join(User, User.id == Membership.user_id)
                .where(
                    Membership.organisation_id == organisation_id,
                    Membership.status == MembershipStatus.ACTIVE.value,
                    User.is_active.is_(True),
                )
            )
        ).all()
    )
    address = await cases_address(session, organisation_id)
    approvers: dict[str, set[uuid.UUID]] = {}
    notified = 0
    for action, reference in rows:
        if action.programme not in entitled:
            continue
        context = {
            "reference": reference,
            "title": action.title,
            "due": f"{action.due_date:%-d %B %Y}",
        }
        link = case_link(address, action.programme, action.case_id)
        owner_ids = (
            [action.owner_user_id] if action.owner_user_id in active_members else []
        )
        notified += await notification_service.notify(
            session,
            event_key=case_notifications.ACTION_OVERDUE,
            organisation_id=organisation_id,
            recipients=owner_ids,
            context=context,
            link_path=link,
            entity_type="case_action",
            entity_id=action.id,
            dedupe_key=f"cases:overdue:{action.id}:{today.isoformat()}",
        )
        if action.due_date <= today - timedelta(days=APPROVER_GRACE_DAYS):
            if action.programme not in approvers:
                approvers[action.programme] = await _approver_ids(
                    session, organisation_id, action.programme
                )
            notified += await notification_service.notify(
                session,
                event_key=case_notifications.ACTION_OVERDUE_APPROVERS,
                organisation_id=organisation_id,
                recipients=(approvers[action.programme] & active_members)
                - {action.owner_user_id},
                context=context,
                link_path=link,
                entity_type="case_action",
                entity_id=action.id,
                dedupe_key=f"cases:overdue-approvers:{action.id}:{today.isoformat()}",
            )
    return notified


async def remind_overdue_actions(session: AsyncSession, *, today: date) -> SweepResult:
    """Queue the day's reminders; each organisation commits (or rolls back) alone."""
    notified = 0
    failed = 0
    for organisation_id in await _overdue_organisation_ids(session, today):
        try:
            notified += await _sweep_organisation(session, organisation_id, today)
            await session.commit()
        except Exception:
            await session.rollback()
            failed += 1
            logger.exception(
                "Overdue action reminders failed",
                extra={"organisation_id": organisation_id},
            )
    logger.info(
        "Overdue action reminders finished",
        extra={"notified": notified, "failed": failed},
    )
    return SweepResult(notified=notified, failed_organisations=failed)
