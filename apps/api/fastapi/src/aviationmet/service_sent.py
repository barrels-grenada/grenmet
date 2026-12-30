"""Which METARs, SPECIs and TAFs left the office. Routers commit; these flush.

Two sources that never overwrite each other: what the public aviation weather site
showed (``report_lookup.py``), and what staff say they sent. Neither is edited. An
entry of staff is corrected by a newer one, and the newest counts.
"""

from collections.abc import Iterable
from datetime import datetime, timedelta

from sqlalchemy import func, select, text, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names
from src.auth.models import User
from src.exceptions import AppException, AppValidationError
from src.notifications import gms
from src.utils.datetime import utc_now

from .exceptions import WarningConflictError
from .models import FoundReport, ReportChannel, ReportKind, ReportLookup, SentReport
from .report_lookup import AERODROME, unreadable
from .schemas_sent import (
    AnsweredTime,
    FoundReportPublic,
    SentReportCreate,
    SentReportPublic,
    ShiftReports,
)
from .service import naive_utc

#: As under a shift handover.
KEEP_NAMES = timedelta(days=731)
#: Clock difference tolerated between the desk and the server.
FUTURE_TOLERANCE = timedelta(minutes=5)
MAX_BACKDATE = timedelta(days=2)
#: What the shift page and the handover look at.
DAYS_BACK = timedelta(days=2)
#: How long before the time in its name a report can have been sent.
_EARLIEST = {
    ReportKind.METAR: timedelta(minutes=15),
    ReportKind.SPECI: timedelta(minutes=5),
    ReportKind.TAF: timedelta(hours=8),
}


def _checked(payload: SentReportCreate) -> tuple[datetime, datetime | None]:
    now = utc_now()
    for_at = naive_utc(payload.for_at).replace(second=0, microsecond=0)
    if payload.kind is not ReportKind.SPECI and for_at.minute:
        raise AppValidationError("A METAR or a TAF is for a full hour")
    early = _EARLIEST[payload.kind]
    if for_at > now + early:
        raise AppValidationError("It is too early for this report")
    if for_at < now - MAX_BACKDATE:
        raise AppValidationError("The report is more than 2 days old")
    if payload.sent_at is None:
        if payload.replaces_id is None:
            raise AppValidationError("Only an entry that stands can be taken back")
        return for_at, None
    sent_at = naive_utc(payload.sent_at).replace(second=0, microsecond=0)
    if sent_at > now + FUTURE_TOLERANCE:
        raise AppValidationError("The time it was sent cannot be in the future")
    if sent_at < for_at - early:
        raise AppValidationError("The time it was sent is before the report itself")
    return for_at, sent_at


async def record_sent(
    session: AsyncSession,
    *,
    organisation_id: str,
    author: User,
    payload: SentReportCreate,
) -> SentReportPublic:
    if organisation_id != gms.organisation_id():
        raise AppException("Only the Met Service sends these reports", 409)
    for_at, sent_at = _checked(payload)
    # One at a time within an organisation, so that each sees the newest entry.
    await session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"aviationmet:sent:{organisation_id}"},
    )
    same = await session.scalars(
        select(SentReport).where(
            SentReport.organisation_id == organisation_id,
            SentReport.aerodrome == AERODROME,
            SentReport.kind == payload.kind.value,
            SentReport.for_at == for_at,
            SentReport.channel == payload.channel.value,
        )
    )
    entries = same.all()
    replaced = {entry.replaces_id for entry in entries}
    newest = next((entry.id for entry in entries if entry.id not in replaced), None)
    if newest != payload.replaces_id:
        raise WarningConflictError(
            "Somebody else recorded this report meanwhile. Look at it again."
        )
    now = utc_now()
    entry = SentReport(
        organisation_id=organisation_id,
        aerodrome=AERODROME,
        kind=payload.kind.value,
        for_at=for_at,
        channel=payload.channel.value,
        sent_at=sent_at,
        replaces_id=newest,
        created_by=author.id,
        created_at=now,
        names_until=now + KEEP_NAMES,
    )
    session.add(entry)
    await session.flush()
    [shown] = await _shown(session, [entry])
    return shown


async def _shown(
    session: AsyncSession, entries: Iterable[SentReport]
) -> list[SentReportPublic]:
    entries = list(entries)
    names = await shown_names.names_of(
        session, {entry.created_by for entry in entries if entry.created_by}
    )
    return [
        SentReportPublic(
            id=entry.id,
            kind=ReportKind(entry.kind),
            for_at=entry.for_at,
            channel=ReportChannel(entry.channel),
            sent_at=entry.sent_at,
            created_at=entry.created_at,
            created_by_name=names.get(entry.created_by) if entry.created_by else None,
            replaces_id=entry.replaces_id,
        )
        for entry in entries
    ]


async def shift_reports(session: AsyncSession, *, organisation_id: str) -> ShiftReports:
    """The reports of the last two days, for the Met Service's own organisation."""
    start = utc_now() - DAYS_BACK
    if organisation_id != gms.organisation_id():
        return ShiftReports(
            metar_answered=[],
            taf_answered=[],
            found=[],
            sent=[],
        )
    lookups = await session.scalars(
        select(ReportLookup)
        .where(ReportLookup.aerodrome == AERODROME, ReportLookup.answered_at >= start)
        .order_by(ReportLookup.answered_since)
    )
    answered: dict[str, list[AnsweredTime]] = {"metar": [], "taf": []}
    for lookup in lookups:
        answered[lookup.list].append(
            AnsweredTime(first=lookup.answered_since, last=lookup.answered_at)
        )
    found = await session.scalars(
        select(FoundReport)
        .where(
            FoundReport.aerodrome == AERODROME,
            FoundReport.for_at >= start,
        )
        # A report and its correction can be found in one run: the first to arrive.
        # Without a time of arrival the time it was found stands in, so that an
        # original does not come after its correction.
        .order_by(
            FoundReport.for_at,
            func.coalesce(FoundReport.received_at, FoundReport.found_at),
            FoundReport.found_at,
            FoundReport.id,
        )
    )
    sent = await session.scalars(
        select(SentReport)
        .where(
            SentReport.organisation_id == organisation_id,
            SentReport.for_at >= start,
        )
        .order_by(SentReport.created_at, SentReport.id)
    )
    return ShiftReports(
        metar_answered=answered["metar"],
        taf_answered=answered["taf"],
        found=[
            FoundReportPublic(
                kind=ReportKind(report.kind),
                for_at=report.for_at,
                text=report.text,
                received_at=report.received_at,
                found_at=report.found_at,
                unreadable=unreadable(report.kind, report.text),
            )
            for report in found
        ],
        sent=await _shown(session, sent),
    )


async def remove_old_names(session: AsyncSession) -> int:
    """Remove who made an entry once ``names_until`` has passed; the entry stays."""
    result = await session.execute(
        update(SentReport)
        .where(SentReport.names_until <= utc_now(), SentReport.created_by.is_not(None))
        .values(created_by=None)
    )
    assert isinstance(result, CursorResult)
    return result.rowcount
