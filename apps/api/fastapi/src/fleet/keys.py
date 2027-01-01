"""One locked key per movement and one projection for every key read."""

from uuid import UUID, uuid4

from sqlalchemy import and_, case, func, literal, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src import seen
from src.auth.models import User
from src.exceptions import AppValidationError, AuthorizationError, NotFoundError
from src.organisations import grants
from src.organisations.dependencies import OrgContext
from src.organisations.models import Membership
from src.pagination import PaginatedResponse, PaginationParams
from src.utils.datetime import utc_now

from . import models as m
from . import notifications, people, service, tenant_keys, transitions
from . import schemas as s
from .models import Key, KeyEvent
from .transitions import Conflict

#: Every step after which another person or place has the key.
MOVES = ("signed_out", "handed_over", "taken_back", "reported_lost", "found")
MOVED_ON = "This key changed hands meanwhile. Open the key again."
OTHER_HOLDER = (
    "This key passed to somebody else meanwhile. Open it again to see who has it."
)


async def search(
    session: AsyncSession,
    org: OrgContext,
    paging: PaginationParams,
    *,
    mine: bool = False,
    key_id: UUID | None = None,
    status: s.KeyStatus | None = None,
    q: str | None = None,
    vehicle_id: UUID | None = None,
    overdue: bool = False,
    left: bool = False,
    opens: str | None = None,
) -> PaginatedResponse[s.KeyPublic]:
    rights = await grants.effective_keys(session, membership=org.membership)
    places = "fleet.key_places.read" in rights
    if opens is not None and not places:
        raise AuthorizationError(
            "You cannot see what keys open. Ask the owner of your organisation for that right."
        )
    departed = and_(
        Key.holder_user_id.is_not(None),
        ~notifications.active(org.organisation_id)
        .where(Membership.user_id == Key.holder_user_id)
        .exists(),
    )
    late = and_(Key.due_back_at.is_not(None), Key.due_back_at < utc_now())
    incoming = Key.offered_to == org.user.id
    involved = or_(Key.holder_user_id == org.user.id, incoming)
    visible = or_(literal("fleet.keys.read" in rights), involved)
    query = select(
        Key.id,
        Key.number,
        Key.note,
        Key.vehicle_id,
        Key.status,
        Key.holder_user_id,
        Key.holder_name,
        Key.holder_company,
        case((visible, Key.offered_to)).label("offered_to"),
        case((visible, Key.offered_at)).label("offered_at"),
        case((visible, Key.offer_id)).label("offer_id"),
        func.coalesce(incoming, False).label("offered_to_me"),
        case((Key.status == "out", Key.loan_id)).label("loan_id"),
        Key.custody_id,
        Key.out_since,
        Key.due_back_at,
        Key.signed_out_by,
        (Key.opens if places else literal(None)).label("opens"),
        tenant_keys.outstanding().label("with_tenant"),
        departed.label("left"),
        late.label("overdue"),
    ).where(Key.organisation_id == org.organisation_id)
    if mine:
        query = query.where(involved)
    if key_id:
        query = query.where(Key.id == key_id)
    if status:
        query = query.where(Key.status == status)
    if vehicle_id:
        query = query.where(Key.vehicle_id == vehicle_id)
    if overdue:
        query = query.where(late)
    if left:
        query = query.where(departed)
    if q:
        query = query.where(Key.number.icontains(q, autoescape=True))
    if opens:
        query = query.where(Key.opens.icontains(opens, autoescape=True))
    count = await session.scalar(select(func.count()).select_from(query.subquery()))
    rows = await session.execute(
        query.order_by(Key.number, Key.id).offset(paging.skip).limit(paging.size)
    )
    data = [s.KeyPublic.model_validate(row) for row in rows.mappings()]
    await people.fill_names(session, data)
    return PaginatedResponse(
        data=data,
        count=count or 0,
        page=paging.page,
        size=paging.size,
    )


async def detail(session: AsyncSession, org: OrgContext, key_id: UUID) -> s.KeyPublic:
    rows = await search(session, org, PaginationParams(size=1), key_id=key_id)
    if not rows.data:
        raise NotFoundError(service.NOT_FOUND)
    return rows.data[0]


def event(key: Key, actor: UUID, action: str, note: str | None = None) -> KeyEvent:
    return KeyEvent(
        organisation_id=key.organisation_id,
        key_id=key.id,
        loan_id=key.loan_id,
        holder_user_id=key.holder_user_id,
        holder_name=key.holder_name,
        holder_company=key.holder_company,
        recorded_by=actor,
        recorded_at=utc_now(),
        action=action,
        note=note,
    )


async def save(
    session: AsyncSession,
    org: OrgContext,
    body: s.KeyChange | s.KeyCreate,
    key_id: UUID | None = None,
) -> s.KeyPublic:
    if body.vehicle_id:
        await service.get(session, m.Vehicle, org.organisation_id, body.vehicle_id)
    if isinstance(body, s.KeyCreate):
        key = Key(organisation_id=org.organisation_id, **body.model_dump())
        await service.register(session, org, key)
    else:
        assert key_id is not None
        key = await service.get(session, Key, org.organisation_id, key_id, lock=True)
        if key.status == "retired":
            raise Conflict(
                "This key is retired. Use another key, or register a new one."
            )
        wanted = body.model_dump(exclude_unset=True, exclude={"seen"})
        now = {name: getattr(key, name) for name in wanted}
        shown = body.seen.model_dump() if body.seen is not None else now.copy()
        if "opens" in wanted and "fleet.key_places.read" not in (
            await grants.effective_keys(session, membership=org.membership)
        ):
            # The page showed that person nothing, and a refusal would tell them so much.
            shown["opens"] = now["opens"]
        service.refuse_overtaken(seen.overtaken(now, shown, wanted), "key")
        for name, value in seen.changes(now, shown, wanted).items():
            setattr(key, name, value)
        if session.is_modified(key, include_collections=False):
            session.add(event(key, org.user.id, "changed"))
            await session.flush()
    return await detail(session, org, key.id)


async def _lock_key(
    session: AsyncSession, org: OrgContext, key_id: UUID, action: str
) -> Key:
    # A concurrent acceptance can leave the status 'out'. Compare custody
    # across the wait so an officer cannot take it back from the new holder.
    before = None
    if action in (
        "handed_over",
        "taken_back",
        "reported_lost",
        "found",
        "accepted",
        "declined",
        "withdrawn",
    ):
        before = (
            await session.execute(
                select(
                    Key.loan_id,
                    Key.custody_id,
                    Key.holder_user_id,
                    Key.holder_name,
                    Key.holder_company,
                    Key.offered_to,
                    Key.offered_at,
                    Key.offer_id,
                ).where(Key.organisation_id == org.organisation_id, Key.id == key_id)
            )
        ).one_or_none()
    key = await service.get(session, Key, org.organisation_id, key_id, lock=True)
    if before is not None and tuple(before) != (
        key.loan_id,
        key.custody_id,
        key.holder_user_id,
        key.holder_name,
        key.holder_company,
        key.offered_to,
        key.offered_at,
        key.offer_id,
    ):
        raise Conflict(
            "This key changed hands a moment ago. Open it again before you go on."
        )
    return key


async def _check_custody(
    session: AsyncSession, key: Key, body: s.Loss | s.Custody | s.HandOver
) -> None:
    if "custody_id" in body.model_fields_set:
        if body.custody_id != key.custody_id:
            raise Conflict(OTHER_HOLDER if isinstance(body, s.TakeBack) else MOVED_ON)
    elif isinstance(body, s.Loss) and key.status == "in" and key.custody_id is not None:
        raise Conflict(
            "This page shows an older state of the key. "
            "Open the key again before reporting it lost."
        )
    elif key.loan_id is not None and await session.scalar(
        select(
            select(KeyEvent.id)
            .where(
                KeyEvent.organisation_id == key.organisation_id,
                KeyEvent.key_id == key.id,
                KeyEvent.loan_id == key.loan_id,
                KeyEvent.action == "handed_over",
            )
            .exists()
        )
    ):
        raise Conflict(MOVED_ON)


async def _member(session: AsyncSession, key: Key, user_id: UUID) -> Membership | None:
    member: Membership | None = await session.scalar(
        notifications.active(key.organisation_id)
        .where(Membership.user_id == user_id)
        .with_for_update(read=True, of=(Membership, User))
        .execution_options(populate_existing=True)
    )
    return member


async def _with_tenant(session: AsyncSession, key: Key) -> bool:
    return bool(
        await session.scalar(
            select(tenant_keys.outstanding())
            .select_from(Key)
            .where(Key.id == key.id, Key.organisation_id == key.organisation_id)
        )
    )


async def _issue(
    session: AsyncSession,
    org: OrgContext,
    key: Key,
    action: str,
    body: s.Issue,
    event_id: UUID,
) -> str:
    if isinstance(body, s.HandOver):
        offering = key.holder_user_id == org.user.id and body.holder_user_id is not None
        rights = await grants.effective_keys(session, membership=org.membership)
        if offering:
            if "fleet.keys.hand_over" not in rights:
                raise AuthorizationError(
                    "You cannot pass keys on. Give the key back at the keys office."
                )
            if "due_back_at" in body.model_fields_set:
                raise AuthorizationError(
                    "Only the keys office changes the date. Pass the key on without one."
                )
            action = "offered"
        elif "fleet.keys.sign_out" not in rights:
            raise AuthorizationError(
                "Only the keys office can do this. You can offer a key you hold to a colleague."
            )
        elif body.custody_id is None and body.loan_id is None:
            raise AppValidationError(
                "The page did not say who has the key. Open the key again."
            )
        if body.loan_id is not None and body.loan_id != key.loan_id:
            raise Conflict("This loan has ended meanwhile. Open the key again.")
        await _check_custody(session, key, body)
        if (body.holder_user_id, body.holder_name, body.holder_company) == (
            key.holder_user_id,
            key.holder_name,
            key.holder_company,
        ):
            raise Conflict("This person has the key already. Choose somebody else.")

    if body.holder_user_id:
        member = await _member(session, key, body.holder_user_id)
        if member is None:
            raise AppValidationError(
                "This person is not an active member of your organisation. Choose somebody else."
            )
        if action == "offered":
            transitions.move_key(key, action)
            key.offered_to = body.holder_user_id
            key.offered_at = utc_now()
            key.offer_id = event_id
            return action

    transitions.move_key(key, action)
    if action == "signed_out":
        if await _with_tenant(session, key):
            raise Conflict(
                "This key is with a tenant. Sign it out when the tenant has given it back."
            )
        key.loan_id = uuid4()
        key.out_since = utc_now()
        key.signed_out_by = org.user.id
    key.holder_user_id = body.holder_user_id
    key.holder_name = body.holder_name
    key.holder_company = body.holder_company
    if action == "signed_out" or "due_back_at" in body.model_fields_set:
        key.due_back_at = body.due_back_at
    return action


async def _reply(session: AsyncSession, key: Key, actor: UUID, action: str) -> str:
    expected = key.holder_user_id if action == "withdrawn" else key.offered_to
    if key.offered_to is None or expected != actor:
        raise Conflict("This offer is gone. Open the key again to see who has it.")
    if action != "withdrawn" and await _member(session, key, actor) is None:
        raise Conflict(
            "Your access to this organisation has ended. The key stays with the person who offered it."
        )
    if action == "accepted":
        key.holder_user_id = actor
        action = "handed_over"
    transitions.move_key(key, action)
    return action


async def move(
    session: AsyncSession,
    org: OrgContext,
    key_id: UUID,
    action: str,
    body: s.Phone | s.OfferReply | s.Reason,
) -> KeyEvent:
    receipt = None
    if isinstance(body, (s.Phone, s.OfferReply)):
        receipt, new = await service.claim(session, org, action, key_id, body)
        if not new:
            return await service.get(
                session, KeyEvent, org.organisation_id, receipt.result_id
            )
    key = await _lock_key(session, org, key_id, action)
    if action == "retired" and key.status == "in" and await _with_tenant(session, key):
        raise Conflict(
            "This key is with a tenant. Retire it when the tenant has given it back."
        )
    actor = org.user.id
    if isinstance(body, (s.TakeBack, s.OfferReply)) and body.loan_id != key.loan_id:
        raise Conflict("This loan has ended meanwhile. Open the key again.")
    if (
        isinstance(body, s.Loss)
        and "loan_id" in body.model_fields_set
        and body.loan_id != key.loan_id
    ):
        raise Conflict("This loan has ended meanwhile. Open the key again.")
    if isinstance(body, (s.Loss, s.Custody)):
        await _check_custody(session, key, body)
    if (
        action == "found"
        and key.status == "lost"
        and "custody_id" not in body.model_fields_set
    ):
        losses, other_loan = (
            await session.execute(
                select(
                    func.count(),
                    func.count().filter(KeyEvent.loan_id.is_distinct_from(key.loan_id)),
                ).where(
                    KeyEvent.organisation_id == key.organisation_id,
                    KeyEvent.key_id == key.id,
                    KeyEvent.action == "reported_lost",
                )
            )
        ).one()
        if losses > 1 or other_loan:
            raise Conflict(MOVED_ON)
    if (
        isinstance(body, s.OfferReply)
        and key.offer_id is not None
        and body.offer_id != key.offer_id
    ):
        raise Conflict(
            "This key was offered again meanwhile. Open the key to see the new offer."
        )
    previous = key.holder_user_id
    recipient = key.offered_to
    if isinstance(body, s.Issue):
        assert receipt is not None
        action = await _issue(session, org, key, action, body, receipt.result_id)
    elif isinstance(body, s.OfferReply):
        action = await _reply(session, key, actor, action)
    else:
        transitions.move_key(key, action)
    note = (
        body.note
        if isinstance(body, s.KeyStep)
        else body.reason
        if isinstance(body, (s.PhoneReason, s.Reason))
        else None
    )
    entry = event(key, actor, action, note)
    if action == "offered":
        entry.offered_to = key.offered_to
    elif action in ("declined", "withdrawn"):
        entry.offered_to = recipient
    if key.status != "out":
        key.holder_user_id = key.holder_name = key.holder_company = None
        key.out_since = key.due_back_at = key.signed_out_by = None
        if key.status != "lost":
            key.loan_id = None
    if receipt and isinstance(body, (s.Phone, s.OfferReply)):
        entry.id = receipt.result_id
        entry.request_hash = receipt.request_hash
        entry.client_key = body.client_key
        entry.client_time = body.client_time
    if action in MOVES:
        key.custody_id = entry.id
    session.add(entry)
    await session.flush()
    notice = None
    if action == "offered":
        notice = (notifications.OFFERED, key.offered_to)
    elif action == "declined":
        notice = (notifications.DECLINED, previous)
    elif action == "handed_over":
        notice = (
            (notifications.TAKEN_OVER, previous)
            if isinstance(body, s.OfferReply)
            else (notifications.HANDOVER, key.holder_user_id)
        )
    if notice is not None and notice[1] is not None:
        await notifications.bell(
            session,
            org.organisation_id,
            notice[0],
            key.number,
            {notice[1]},
            str(entry.id),
        )
    return entry


async def history(
    session: AsyncSession, org: OrgContext, key_id: UUID, paging: PaginationParams
) -> PaginatedResponse[s.KeyEventPublic]:
    """Movements without names and remarks: those fields stay in the answer, empty."""
    await service.get(session, Key, org.organisation_id, key_id)
    page = await service.page(
        session,
        select(KeyEvent)
        .where(
            KeyEvent.organisation_id == org.organisation_id, KeyEvent.key_id == key_id
        )
        .order_by(KeyEvent.recorded_at.desc(), KeyEvent.id),
        paging,
        s.KeyEventPublic,
    )
    for event in page.data:
        event.holder_member_name = event.holder_name = event.holder_company = None
        event.offered_to_name = event.recorded_by_name = event.note = None
    return page
