"""A sender's own data: export, erasure and removal after the retention period (#1892).

``_remove`` is the one place that clears a request: name, email, phone, the typed
answers, every history text and what was written about a matched item that left. The
reference, kind, state and dates stay, so counts keep working.

Functions flush and never commit, and log counts only.
"""

import logging
import uuid
from collections.abc import Sequence
from datetime import datetime, timedelta

from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.auth.account_deletion import AccountDeletion
from src.auth.models import User
from src.notifications import address_log
from src.organisations.dependencies import OrgContext
from src.utils.datetime import utc_now
from src.utils.email_hash import normalise_email

from . import mail, service
from .models import (
    DEFAULT_RETENTION_DAYS,
    MIN_RETENTION_DAYS,
    FoundItem,
    RequestAction,
    RequestEvent,
    RequestKind,
    RequestSettings,
    SenderRequest,
)
from .schemas import RequestPersonErased, RequestPersonExport, RequestPersonRecord

logger = logging.getLogger(__name__)

BATCH_SIZE = 200
#: A request nobody ever closed does not keep its sender's details for ever.
STALE_DAYS = 730
AUDIT_SUBJECT = "platform_organisation"


async def _remove(
    session: AsyncSession,
    requests: Sequence[SenderRequest],
    now: datetime,
    *,
    actor_id: uuid.UUID | None = None,
) -> int:
    ids = [request.id for request in requests]
    if not ids:
        return 0
    for request in requests:
        request.name = None
        request.email = None
        request.sender_hash = None
        request.phone = None
        request.details = None
        request.contact_removed_at = now
    await session.execute(
        update(RequestEvent).where(RequestEvent.request_id.in_(ids)).values(text=None)
    )
    await session.execute(
        update(FoundItem)
        .where(FoundItem.request_id.in_(ids), FoundItem.released_at.is_not(None))
        .values(description=None, disposal_note=None, handed_over_to=None)
    )
    session.add_all(
        RequestEvent(
            request_id=request.id,
            organisation_id=request.organisation_id,
            action=RequestAction.CONTACT_REMOVED.value,
            actor_user_id=actor_id,
        )
        for request in requests
    )
    await session.flush()
    return len(ids)


async def export_person(
    session: AsyncSession, context: OrgContext, email: str
) -> RequestPersonExport:
    """Count omitted assistance requests only. Hidden footage leaves no trace."""
    organisation_id = context.organisation_id
    kinds = await service.visible_kinds(session, context.membership)
    rows = (
        await session.scalars(
            select(SenderRequest)
            .where(
                SenderRequest.organisation_id == organisation_id,
                SenderRequest.email == normalise_email(email),
                SenderRequest.kind.in_(kinds | {RequestKind.ASSISTANCE.value}),
            )
            .order_by(SenderRequest.created_at, SenderRequest.id)
        )
    ).all()
    shown = [request for request in rows if request.kind in kinds]
    records = []
    for request in shown:
        collected = (
            await session.execute(
                select(FoundItem.description, FoundItem.handed_over_to)
                .where(
                    FoundItem.request_id == request.id,
                    FoundItem.organisation_id == organisation_id,
                    FoundItem.handed_over_to.is_not(None),
                )
                .order_by(FoundItem.released_at, FoundItem.id)
            )
        ).all()
        records.append(
            RequestPersonRecord.model_validate(
                {
                    "reference": request.reference,
                    "kind": request.kind,
                    "state": request.state,
                    "airport": request.airport,
                    "name": request.name,
                    "email": request.email,
                    "phone": request.phone,
                    "details": request.details,
                    "created_at": request.created_at,
                    "closed_at": request.closed_at,
                    "texts": [
                        event.text
                        for event in await service.events_of(session, request.id)
                        if event.text
                    ],
                    "collected_items": [
                        row.description for row in collected if row.description
                    ],
                    "collected_by": [row.handed_over_to for row in collected],
                }
            )
        )
    return RequestPersonExport(
        requests=records,
        assistance_left_out=len(rows) - len(shown),
        footage_included=RequestKind.FOOTAGE.value in kinds,
    )


def record_privacy_action(
    session: AsyncSession,
    *,
    organisation_id: str,
    actor_id: uuid.UUID,
    action: str,
    requests: int,
) -> None:
    """The shared count covers only requests in the organisation history."""
    audit_service.stage_entry(
        session,
        entity_type=AUDIT_SUBJECT,
        entity_id=organisation_id,
        record_type="request_person",
        record_id=organisation_id,
        action=action,
        organisation_id=organisation_id,
        actor_user_id=actor_id,
        changes=[
            {"field": "requests", "old": None, "new": requests, "sensitive": False}
        ],
    )


async def _requests_of(
    session: AsyncSession,
    email: str,
    organisation_id: str | None = None,
    *,
    include_footage: bool = True,
) -> Sequence[SenderRequest]:
    statement = select(SenderRequest).where(
        SenderRequest.email == normalise_email(email)
    )
    if organisation_id is not None:
        statement = statement.where(SenderRequest.organisation_id == organisation_id)
    if not include_footage:
        statement = statement.where(SenderRequest.kind != RequestKind.FOOTAGE.value)
    return (
        await session.scalars(statement.order_by(SenderRequest.id).with_for_update())
    ).all()


async def erase_person(
    session: AsyncSession, context: OrgContext, email: str
) -> RequestPersonErased:
    """Remove one person's details and the mail this organisation sent them about those
    requests. A request that arrives meanwhile stays, and so does its confirmation."""
    organisation_id = context.organisation_id
    kinds = await service.visible_kinds(session, context.membership)
    include_footage = RequestKind.FOOTAGE.value in kinds
    requests = await _requests_of(
        session, email, organisation_id, include_footage=include_footage
    )
    removed = await _remove(session, requests, utc_now(), actor_id=context.user.id)
    if removed:
        await address_log.clear_contact_mail(
            session,
            organisation_id=organisation_id,
            email=email,
            key_prefixes=[mail.sender_prefix(request) for request in requests],
        )
    record_privacy_action(
        session,
        organisation_id=organisation_id,
        actor_id=context.user.id,
        action="erase",
        requests=sum(row.kind != RequestKind.FOOTAGE.value for row in requests),
    )
    return RequestPersonErased(requests=removed, footage_included=include_footage)


async def on_account_deleted(session: AsyncSession, deletion: AccountDeletion) -> None:
    """Account deletion step: requests sent from the account's own address.

    Only a verified address counts. Otherwise somebody could open an account with a
    stranger's address and delete that person's requests. The delivery log is cleared
    by account deletion itself."""
    row = (
        await session.execute(
            select(User.email, User.email_verified_at).where(
                User.id == deletion.user_id
            )
        )
    ).one_or_none()
    if row is None or row.email_verified_at is None:
        return
    await _remove(session, await _requests_of(session, row.email), deletion.now)


async def remove_expired_batch(session: AsyncSession, now: datetime) -> int | None:
    """Return the count for shared reporting, or None when the batch is empty.

    A request keeps the period its form promised, or today's setting if shorter."""
    setting = func.coalesce(RequestSettings.retention_days, DEFAULT_RETENTION_DAYS)
    promised = func.least(SenderRequest.promised_days, setting)
    requests = (
        await session.scalars(
            select(SenderRequest)
            .outerjoin(
                RequestSettings,
                RequestSettings.organisation_id == SenderRequest.organisation_id,
            )
            .where(
                SenderRequest.contact_removed_at.is_(None),
                or_(
                    and_(
                        # No period is shorter; this bound can use the index.
                        SenderRequest.closed_at
                        < now - timedelta(days=MIN_RETENTION_DAYS),
                        SenderRequest.closed_at + func.make_interval(0, 0, 0, promised)
                        < now,
                    ),
                    and_(
                        SenderRequest.kind == RequestKind.FOOTAGE.value,
                        SenderRequest.created_at
                        <= now - timedelta(days=MIN_RETENTION_DAYS),
                    ),
                    SenderRequest.updated_at < now - timedelta(days=STALE_DAYS),
                ),
            )
            .order_by(SenderRequest.id)
            .limit(BATCH_SIZE)
            .with_for_update(of=SenderRequest, skip_locked=True)
        )
    ).all()
    for request in requests:
        if request.kind == RequestKind.FOOTAGE.value and request.email:
            await address_log.clear_contact_mail(
                session,
                organisation_id=request.organisation_id,
                email=request.email,
                key_prefixes=[mail.sender_prefix(request)],
            )
    removed = await _remove(session, requests, now)
    # What was written about an item goes with the item: a passport carries a name.
    items = (
        await session.scalars(
            select(FoundItem)
            .outerjoin(
                RequestSettings,
                RequestSettings.organisation_id == FoundItem.organisation_id,
            )
            .where(
                FoundItem.description.is_not(None),
                FoundItem.released_at < now - timedelta(days=MIN_RETENTION_DAYS),
                FoundItem.released_at + func.make_interval(0, 0, 0, setting) < now,
            )
            .order_by(FoundItem.id)
            .limit(BATCH_SIZE)
            .with_for_update(of=FoundItem, skip_locked=True)
        )
    ).all()
    for item in items:
        item.description = None
        item.disposal_note = None
        item.handed_over_to = None
    await session.flush()
    if not removed and not items:
        return None
    return len(items) + sum(row.kind != RequestKind.FOOTAGE.value for row in requests)
