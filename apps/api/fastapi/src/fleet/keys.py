"""One locked key per movement and one projection for every key read."""

from uuid import UUID, uuid4

from sqlalchemy import and_, func, literal, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppValidationError, AuthorizationError, NotFoundError
from src.organisations import grants
from src.organisations.dependencies import OrgContext
from src.organisations.models import Membership
from src.pagination import PaginatedResponse, PaginationParams
from src.utils.datetime import utc_now

from . import models as m
from . import notifications, service, tenant_keys, transitions
from . import schemas as s
from .models import Key, KeyEvent
from .transitions import Conflict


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
        raise AuthorizationError()
    departed = and_(
        Key.holder_user_id.is_not(None),
        ~notifications.active(org.organisation_id)
        .where(Membership.user_id == Key.holder_user_id)
        .exists(),
    )
    late = and_(Key.due_back_at.is_not(None), Key.due_back_at < utc_now())
    query = select(
        Key.id,
        Key.number,
        Key.note,
        Key.vehicle_id,
        Key.status,
        Key.holder_user_id,
        Key.holder_name,
        Key.holder_company,
        Key.out_since,
        Key.due_back_at,
        Key.signed_out_by,
        (Key.opens if places else literal(None)).label("opens"),
        tenant_keys.outstanding().label("with_tenant"),
        departed.label("left"),
        late.label("overdue"),
    ).where(Key.organisation_id == org.organisation_id)
    if mine:
        query = query.where(Key.holder_user_id == org.user.id)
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
    return PaginatedResponse(
        data=[s.KeyPublic.model_validate(row) for row in rows.mappings()],
        count=count or 0,
        page=paging.page,
        size=paging.size,
    )


async def detail(session: AsyncSession, org: OrgContext, key_id: UUID) -> s.KeyPublic:
    rows = await search(session, org, PaginationParams(size=1), key_id=key_id)
    if not rows.data:
        raise NotFoundError()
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
    body: s.KeyChange,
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
            raise Conflict("This key is retired")
        for name, value in body.model_dump(exclude_unset=True).items():
            setattr(key, name, value)
        session.add(event(key, org.user.id, "changed"))
        await session.flush()
    return await detail(session, org, key.id)


async def move(
    session: AsyncSession,
    org: OrgContext,
    key_id: UUID,
    action: str,
    body: s.Phone | s.Reason,
) -> KeyEvent:
    receipt = None
    if isinstance(body, s.Phone):
        receipt, new = await service.claim(session, org, action, key_id, body)
        if not new:
            return await service.get(
                session, KeyEvent, org.organisation_id, receipt.result_id
            )
    # Two officers can both pass on an out key. Do not let a stale handover
    # silently take the key away from the first officer's new holder.
    before = None
    if action == "handed_over":
        before = (
            await session.execute(
                select(
                    Key.loan_id, Key.holder_user_id, Key.holder_name, Key.holder_company
                ).where(Key.organisation_id == org.organisation_id, Key.id == key_id)
            )
        ).one_or_none()
    key = await service.get(session, Key, org.organisation_id, key_id, lock=True)
    actor = org.user.id
    if action == "handed_over" and isinstance(body, s.Issue):
        needs_officer = (
            key.holder_user_id != actor
            or body.holder_user_id is None
            or "due_back_at" in body.model_fields_set
        )
        if needs_officer and "fleet.keys.sign_out" not in await grants.effective_keys(
            session, membership=org.membership
        ):
            raise AuthorizationError()
    if before is not None and tuple(before) != (
        key.loan_id,
        key.holder_user_id,
        key.holder_name,
        key.holder_company,
    ):
        raise Conflict("The key holder changed. Check the current holder")
    transitions.move_key(key, action)
    note = (
        body.note
        if isinstance(body, s.KeyStep)
        else body.reason
        if isinstance(body, (s.PhoneReason, s.Reason))
        else None
    )
    if isinstance(body, s.Issue):
        if action == "signed_out":
            if await session.scalar(
                select(tenant_keys.outstanding())
                .select_from(Key)
                .where(Key.id == key.id, Key.organisation_id == org.organisation_id)
            ):
                raise Conflict("This key is with a tenant")
            key.loan_id = uuid4()
            key.out_since = utc_now()
            key.signed_out_by = actor
        elif (body.holder_user_id, body.holder_name, body.holder_company) == (
            key.holder_user_id,
            key.holder_name,
            key.holder_company,
        ):
            raise Conflict("Choose the next holder")
        if body.holder_user_id:
            member = await session.scalar(
                notifications.active(org.organisation_id)
                .where(Membership.user_id == body.holder_user_id)
                .with_for_update(read=True, of=Membership)
            )
            if member is None:
                raise AppValidationError("Choose an active member")
        key.holder_user_id = body.holder_user_id
        key.holder_name = body.holder_name
        key.holder_company = body.holder_company
        if action == "signed_out" or "due_back_at" in body.model_fields_set:
            key.due_back_at = body.due_back_at
    entry = event(key, actor, action, note)
    if key.status != "out":
        key.holder_user_id = key.holder_name = key.holder_company = None
        key.out_since = key.due_back_at = key.signed_out_by = None
        if key.status != "lost":
            key.loan_id = None
    if receipt and isinstance(body, s.Phone):
        entry.id = receipt.result_id
        entry.request_hash = receipt.request_hash
        entry.client_key = body.client_key
        entry.client_time = body.client_time
    session.add(entry)
    await session.flush()
    if action == "handed_over" and key.holder_user_id:
        await notifications.bell(
            session,
            org.organisation_id,
            notifications.HANDOVER,
            key.number,
            {key.holder_user_id},
            str(entry.id),
        )
    return entry


async def history(
    session: AsyncSession, org: OrgContext, key_id: UUID, paging: PaginationParams
) -> PaginatedResponse[s.KeyEventPublic]:
    await service.get(session, Key, org.organisation_id, key_id)
    return await service.page(
        session,
        select(KeyEvent)
        .where(
            KeyEvent.organisation_id == org.organisation_id, KeyEvent.key_id == key_id
        )
        .order_by(KeyEvent.recorded_at.desc(), KeyEvent.id),
        paging,
        s.KeyEventPublic,
    )
