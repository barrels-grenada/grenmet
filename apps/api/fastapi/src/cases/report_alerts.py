"""A bell when a report sent without sign-in arrives (ADR-0069 decision 9).

The public form writes one outbox message in the same transaction as the report, so the
form is no slower and cannot fail because of a notification. The worker handles it here:
members who may sort reports of that programme (and have an active account) get a bell,
never an email unless they chose one. Neither the bell, its entity, its dedupe key nor the
message holds a word of the report, a name, a contact or a place: ids only.

A flood is bounded by the rank of the report among the saved ones of its clock hour (UTC,
per organisation and programme), not by a counter, so a repeated delivery decides the same
again: ranks 1 to 10 each ring once; rank 11 rings one "More reports are waiting" for the
hour; later ones ring nothing. A report already sorted when the message is handled rings
nothing. Nobody who may sort: no bell and no error.
"""

import logging
import uuid
from datetime import datetime

from pydantic import BaseModel, ValidationError
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.auth.models import User
from src.notifications import service as notification_service
from src.organisations import grants
from src.organisations.models import Membership, MembershipStatus

from .hazard_models import PublicReport, ReportPlace, ReportStatus
from .models import Programme
from .notifications import PLACE_BUSY, REPORT_ARRIVED, REPORTS_WAITING

logger = logging.getLogger(__name__)

TOPIC = "cases.report_arrived"
BUSY_TOPIC = "cases.place_busy"
SORT_KEY_SUFFIX = "reports.sort"
#: Reports of one clock hour that each get their own bell.
BELLS_PER_HOUR = 10


class ArrivedPayload(BaseModel):
    report_id: str


async def enqueue_arrival(session: AsyncSession, report: PublicReport) -> None:
    """In the caller's transaction (no commit): ids only."""
    await outbox.enqueue(
        session,
        topic=TOPIC,
        organisation_id=report.organisation_id,
        dedupe_key=f"cases.report:{report.id}",
        payload={"report_id": report.id},
    )


class BusyPayload(BaseModel):
    place_id: str
    hour: str


async def enqueue_place_busy(
    session: AsyncSession, report: PublicReport, hour: datetime
) -> None:
    """Many saved reports from one place in one clock hour: one message for the place and
    the hour (a repeat is ignored). In the caller's transaction; ids and the hour only."""
    stamp = _hour_start(hour)
    await outbox.enqueue(
        session,
        topic=BUSY_TOPIC,
        organisation_id=report.organisation_id,
        dedupe_key=f"cases.place-busy:{report.place_id}:{stamp}",
        payload={"place_id": report.place_id, "hour": stamp},
    )


async def _rank(session: AsyncSession, report: PublicReport) -> int:
    """Place of the report among the saved ones of its clock hour, 1 for the first."""
    hour = func.date_trunc("hour", PublicReport.created_at)
    count = await session.scalar(
        select(func.count())
        .select_from(PublicReport)
        .where(
            PublicReport.organisation_id == report.organisation_id,
            PublicReport.programme == report.programme,
            hour == func.date_trunc("hour", report.created_at),
            or_(
                PublicReport.created_at < report.created_at,
                and_(
                    PublicReport.created_at == report.created_at,
                    PublicReport.id <= report.id,
                ),
            ),
        )
    )
    return int(count or 0)


async def _sorters(
    session: AsyncSession, organisation_id: str, programme: str
) -> set[uuid.UUID]:
    memberships = await session.scalars(
        select(Membership)
        .join(User, User.id == Membership.user_id)
        .where(
            Membership.organisation_id == organisation_id,
            Membership.status == MembershipStatus.ACTIVE.value,
            User.is_active.is_(True),
        )
    )
    key = f"{programme}.{SORT_KEY_SUFFIX}"
    return {
        m.user_id
        for m in memberships.all()
        if await grants.has_org_permission(session, membership=m, permission_key=key)
    }


def _hour_start(moment: datetime) -> str:
    return moment.replace(minute=0, second=0, microsecond=0).strftime("%Y%m%d%H")


@outbox.handler(TOPIC)
async def report_arrived(session: AsyncSession, message: outbox.OutboxMessage) -> None:
    try:
        payload = ArrivedPayload.model_validate(message.payload)
    except ValidationError as exc:
        raise outbox.TerminalFailure(
            "cases.report_arrived payload is not valid"
        ) from exc
    report = await session.get(PublicReport, payload.report_id)
    if report is None or report.status != ReportStatus.TO_SORT.value:
        return
    rank = await _rank(session, report)
    if rank > BELLS_PER_HOUR + 1:
        return
    recipients = await _sorters(session, report.organisation_id, report.programme)
    if not recipients:
        return
    programme = Programme(report.programme)
    link = f"/cases/{programme.value}/reports"
    if rank <= BELLS_PER_HOUR:
        event_key = REPORT_ARRIVED
        dedupe = f"cases:report:{report.id}"
    else:
        event_key = REPORTS_WAITING
        dedupe = (
            f"cases:reports-waiting:{report.organisation_id}:{report.programme}:"
            f"{_hour_start(report.created_at)}"
        )
    await notification_service.notify(
        session,
        event_key=event_key,
        organisation_id=report.organisation_id,
        recipients=recipients,
        context={},
        link_path=link,
        entity_type="public_report",
        entity_id=report.id,
        dedupe_key=dedupe,
        recipients_only=True,
    )


@outbox.handler(BUSY_TOPIC)
async def place_busy(session: AsyncSession, message: outbox.OutboxMessage) -> None:
    """One bell for a place and a clock hour: the place's name (written by staff), no
    word of any report."""
    try:
        payload = BusyPayload.model_validate(message.payload)
    except ValidationError as exc:
        raise outbox.TerminalFailure("cases.place_busy payload is not valid") from exc
    place = await session.get(ReportPlace, payload.place_id)
    if place is None:
        return
    recipients = await _sorters(session, place.organisation_id, place.programme)
    if not recipients:
        return
    await notification_service.notify(
        session,
        event_key=PLACE_BUSY,
        organisation_id=place.organisation_id,
        recipients=recipients,
        context={"place": place.name},
        link_path=f"/cases/{place.programme}/reports",
        entity_type="report_place",
        entity_id=place.id,
        dedupe_key=f"cases:place-busy:{place.id}:{payload.hour}",
        recipients_only=True,
    )
