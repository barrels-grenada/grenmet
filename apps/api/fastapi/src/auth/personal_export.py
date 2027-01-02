"""Builds the file of "Download your data" (#2921, ADR-0072 section 6).

``build_export`` asks every domain that names a ``personal_data`` function in its manifest
(auth first, so the account leads), in manifest order, and joins the sections. Nothing is
stored: the file is built when asked and goes back in the same answer. Empty sections are
left out; the file says what it does not hold, why, and whom to ask. The person is told by
mail that a download was made (``account_notices``), without its content.
"""

import json
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import timedelta
from typing import Any, Literal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool
from starlette.responses import Response

from src.audit.models import AuditEntry
from src.audit.service import stage_entry
from src.auth import account_notices, personal_export_html
from src.auth.exceptions import (
    NoExportForDeletedAccountError,
    PersonalExportLimitError,
)
from src.auth.lockout import personal_export_start_limit
from src.auth.models import User
from src.auth.personal_data import Person, Section, utc_text
from src.auth.placeholders import is_placeholder_email
from src.db_io import end_transaction
from src.exceptions import AppException
from src.organisations import grants
from src.utils.datetime import utc_now

__all__ = ["NOT_INCLUDED", "NoExportForDeletedAccountError", "build_export"]

FORMAT_VERSION = 1

#: What the file does not hold: what, why, and whom to ask. Plain words; the file is read
#: by the person. Never states how a protection is set today. The page says the same
#: (``apps/web/account/src/app/your-data/page.tsx``), and a table that points at an account
#: is read by the download or named here: ``tests/auth/test_personal_export_map.py``.
NOT_INCLUDED: tuple[dict[str, str], ...] = (
    {
        "what": "Passwords, sign-in codes, authenticator secrets, recovery codes, session tokens, keys and links that sign you in",
        "why": "They are secrets. A file that held them could be used to sign in as you.",
        "ask": "Nothing to ask: they are never given out, to anyone.",
    },
    {
        "what": "Records kept by your employer, including staff files, leave, attendance, duty rosters, pay, signed forms, read-and-sign receipts, staff training, the operations log, tickets about broken things, incident reports, safety cases, the hazard register, staff credentials and the names on weather products",
        "why": "Your employer controls these records, not Barrels Grenada. For airport and weather staff that is Grenada Airports Authority and the Grenada Meteorological Service.",
        "ask": "Staff: ask your HR team.",
    },
    {
        "what": "A business's private notes about you as its customer, the remarks its staff wrote in the timeline of your bookings, its sales routes, and its own list of its staff",
        "why": "They are the business's own record. Its record of you and your bookings made since it was linked to your account, or that you claimed, are in this file.",
        "ask": "Ask the business.",
    },
    {
        "what": "Notes, names and reasons typed with a booking, and the name, phone and address a business has for you",
        "why": "The booking does not show which account typed them.",
        "ask": "Ask the business.",
    },
    {
        "what": "Messages and data requests sent through a contact form, and request forms such as lost property or assistance",
        "why": "A form does not prove who typed the address, and a request is the record of the organisation asked.",
        "ask": "Ask Barrels Grenada, or the organisation you wrote to.",
    },
    {
        "what": "The organisation's own records of its work: work orders, inspections and their findings, vehicles, keys and checks, tenant handovers, records of how full a car park was, visitor passes, and security shifts and reports",
        "why": "They are records of the organisation or the employer. Your name can be in them because of the work, a key or a signature. Who recorded how full a car park was is removed after 90 days. Your own pass requests, with the reason given for each, are in this file.",
        "ask": "Staff: ask your HR team. Others: ask the organisation.",
    },
    {
        "what": "Your saved stop, your check-ins and your undone check-ins on the staff bus, and the runs you drove",
        "why": "The staff bus keeps them in its own database, which this download does not read yet.",
        "ask": "Ask Barrels Grenada.",
    },
    {
        "what": "Safety reports sent without signing in",
        "why": "Without a sign-in, a report does not show which account sent it.",
        "ask": "Ask the organisation.",
    },
    {
        "what": "Mailing lists that are not confirmed, or that have ended",
        "why": "An address does not show who joined or left a list. The file has the names of the lists confirmed on your address.",
        "ask": "Ask Barrels Grenada.",
    },
    {
        "what": "Bookings and business records that are not linked to your account, such as a booking made as a guest, by phone or with another address, and a ticket bought at a sales point",
        "why": "This file finds them through the link to your account. Without it we cannot tell that they are yours.",
        "ask": "If your account is closed, restore it first. Claim past bookings in My bookings in the Account app, then download again. For the rest, ask the business.",
    },
    {
        "what": "Bookings and business records from before the business's record was linked to your account, unless you claimed them",
        "why": "The link is what shows that they are yours, and it counts from the time it was made. The file has what was made since then, and what you claimed. If we have no date for the link, none are in the file.",
        "ask": "Some older bookings that you claimed may be missing. Ask the business.",
    },
    {
        "what": "The payments themselves, for tickets and for the deposit of a booking: what was paid, the payment method, refunds and payment dates, except the day a business marked a deposit as received",
        "why": "They are the financial record of the organiser or the business. The file has the order or the booking with its state and dates, and the deposit that was due or asked for.",
        "ask": "Ask the organiser or the business.",
    },
    {
        "what": "Files you uploaded for an organisation, the list of them, and the access keys you made for it",
        "why": "They belong to the organisation. For airport and weather staff they are operational records of the employer.",
        "ask": "Ask the organisation.",
    },
    {
        "what": "An organisation's own records about its staff, members and helpers, such as invitations, who did what in its name and reviews of who has access, and its billing and financial records",
        "why": "They belong to the organisation. Ended roles show their end date. Removed staff roles without dates are missing.",
        "ask": "Ask the organisation.",
    },
    {
        "what": "Visit records kept under your account number from your use of Events while signed in, such as the pages you opened",
        "why": "PostHog, the service we use to count visits, keeps them for us. This download does not read them.",
        "ask": "Ask Barrels Grenada.",
    },
    {
        "what": "Sign-ins that have ended, and usernames that were given back",
        "why": "Only the places you are signed in now are listed, and a name that was given back is no longer yours.",
        "ask": "Nothing to ask.",
    },
    {
        "what": "Anything found only by your email address, such as mailing lists, when the address is not verified",
        "why": "An address you have not verified is not proof that it is yours, and the file must not give it to someone who only typed it in.",
        "ask": "If your account is closed, restore it first. Verify your address in the Account app, then download again.",
    },
    {
        "what": "The words of a notice, and the codes on your tickets",
        "why": "A notice can be about other people, and a ticket code opens the door.",
        "ask": "If your account is closed, restore it first. You can read your notices and show your tickets in the app.",
    },
    {
        "what": "Security and audit records, such as the history of who did what, the days an account was closed or restored, the browsers we have seen you sign in from before, the log of mail we sent, addresses that mail could not reach, and the queue of mail waiting to be sent",
        "why": "They record how the platform was used and kept safe.",
        "ask": "Ask Barrels Grenada.",
    },
    {
        "what": "Reports and blocks that other people made about you, and our safety checks on your account",
        "why": "A report or a block could show who made it, and a safety check only works when it is not announced.",
        "ask": "Ask Barrels Grenada.",
    },
    {
        "what": "Who the other person is in a connection, a conversation, a gift or a block",
        "why": "It is about them, not you. The file has your side, with the date and your own words.",
        "ask": "Nothing to ask.",
    },
)


def _is_deleted(user: User | None) -> bool:
    return user is None or is_placeholder_email(user.email)


#: The domain whose part reads storage over the network. It runs last, after every
#: read of the database, because it ends the transaction (and the account lock) first.
LAST_DOMAIN = "profile_images"


async def _sections(session: AsyncSession, person: Person) -> list[Section]:
    from src.domains import personal_data_functions

    functions = personal_data_functions()
    # Presentation order: the account first, then manifest order.
    shown = {name: (name != "auth", index) for index, (name, _) in enumerate(functions)}
    found: list[tuple[tuple[bool, int], Section]] = []
    # Reading order: the photo last, so no section reads the database after it.
    for name, about in sorted(functions, key=lambda item: item[0] == LAST_DOMAIN):
        found.extend((shown[name], section) for section in await about(session, person))
    found.sort(key=lambda item: item[0])
    return [section for _, section in found if section.rows]


async def build_export(session: AsyncSession, *, user_id: uuid.UUID) -> dict[str, Any]:
    """The whole export of one account, as plain values ready for JSON or HTML.

    Raises ``NoExportForDeletedAccountError`` for a deleted or unknown account."""
    user = await session.get(User, user_id)
    if user is None or _is_deleted(user):
        raise NoExportForDeletedAccountError()
    person = Person(
        user_id=user.id,
        verified_email=user.email if user.email_verified_at is not None else None,
    )
    sections = await _sections(session, person)
    return {
        "format_version": FORMAT_VERSION,
        "made_at": utc_text(utc_now()),
        "about_this_file": (
            "What the Barrels products hold about you, made when you asked. Times are in "
            "UTC. The last part names what is not in this file, why, and whom to ask."
        ),
        "sections": [
            {
                "key": section.key,
                "title": section.title,
                "note": section.note,
                "rows": list(section.rows),
            }
            for section in sections
        ],
        "not_included": [dict(item) for item in NOT_INCLUDED],
    }


#: At most this many downloads per account in ``DOWNLOAD_WINDOW`` (counted from the
#: audit lines, so the count survives a restart and needs no second store).
DOWNLOADS_PER_WINDOW = 5
DOWNLOAD_WINDOW = timedelta(hours=24)


async def start_download(user_id: uuid.UUID) -> None:
    """Count requests before taking the account lock, including unfinished ones."""
    retry_after = await personal_export_start_limit.retry_after_for_attempt(
        str(user_id)
    )
    if retry_after:
        raise AppException(
            "You have requested your data 20 times in the last hour. Try again later.",
            429,
            headers={"Retry-After": str(retry_after)},
        )


async def require_download_allowed(session: AsyncSession, user: User) -> None:
    """Refuse (429, ``Retry-After``) a sixth download in 24 hours.

    The account row is locked and read again first, so two requests at once cannot
    both pass, and a deletion that ended while this request waited is seen (404). The
    lock lets rows that point at the account be added meanwhile, such as a notice."""
    user_id = user.id
    await session.refresh(user, with_for_update={"key_share": True})
    if _is_deleted(user):
        raise NoExportForDeletedAccountError()
    now = utc_now()
    made = list(
        await session.scalars(
            select(AuditEntry.created_at)
            .where(
                AuditEntry.entity_type == "account",
                AuditEntry.entity_id == str(user_id),
                AuditEntry.record_type == "personal_export",
                AuditEntry.created_at > now - DOWNLOAD_WINDOW,
            )
            .order_by(AuditEntry.created_at.desc())
            .limit(DOWNLOADS_PER_WINDOW)
        )
    )
    if len(made) >= DOWNLOADS_PER_WINDOW:
        frees_at = made[-1] + DOWNLOAD_WINDOW
        raise PersonalExportLimitError(int((frees_at - now).total_seconds()) + 1)


@dataclass(frozen=True)
class Download:
    """The bytes of one download, its type and the name to save it under."""

    content: bytes
    media_type: str
    filename: str

    def response(self) -> Response:
        return Response(
            content=self.content,
            media_type=self.media_type,
            headers={
                "Content-Disposition": f'attachment; filename="{self.filename}"',
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
            },
        )


def _written(made: dict[str, Any], file_format: Literal["json", "html"]) -> Download:
    """The file's bytes. Slow for a long history: callers run it in the thread pool."""
    if file_format == "html":
        return Download(
            personal_export_html.render(made).encode(),
            "text/html; charset=utf-8",
            "barrels-your-data.html",
        )
    return Download(
        json.dumps(made, ensure_ascii=False, indent=2).encode(),
        "application/json; charset=utf-8",
        "barrels-your-data.json",
    )


async def make_download(
    session: AsyncSession,
    *,
    user: User,
    file_format: Literal["json", "html"],
    still_authorized: Callable[[AsyncSession, User], Awaitable[None]],
    is_disconnected: Callable[[], Awaitable[bool]],
) -> Download | None:
    """Check under lock before reading and again after rendering without a lock.

    A disconnected caller gets no file. The route commits the audit and notice
    together before returning any bytes.
    """
    await require_download_allowed(session, user)
    await still_authorized(session, user)
    made = await build_export(session, user_id=user.id)
    await end_transaction(session)
    download = await run_in_threadpool(_written, made, file_format)
    if await is_disconnected():
        return None

    await grants.hold_accounts(session, user.id)
    await require_download_allowed(session, user)
    await still_authorized(session, user)
    stage_entry(
        session,
        entity_type="account",
        entity_id=str(user.id),
        record_type="personal_export",
        record_id=str(user.id),
        action="created",
        changes=[{"field": "format", "old": None, "new": file_format}],
        actor_user_id=user.id,
    )
    account_notices.notify(
        session,
        email=user.email,
        change=account_notices.Change.DATA_DOWNLOADED,
        closed=not user.is_active,
        kind="requested",
    )
    return download
