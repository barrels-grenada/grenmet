"""The staff inbox: settings, reading, assignment and the way to an answer (#1892).

Functions flush; the router commits. Every read and write is limited to the caller's
organisation and to the kinds the caller may see (``visible_kinds``): an assistance
request can say something about a person's health, so it needs a key of its own.
"""

import uuid
from collections.abc import Mapping, Sequence

from sqlalchemy import Select, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names
from src.auth.models import User
from src.exceptions import AppValidationError
from src.notifications import dispatch
from src.notifications import service as notification_service
from src.organisations import grants
from src.organisations.dependencies import OrgContext
from src.organisations.models import (
    Membership,
    MembershipStatus,
)
from src.utils.datetime import utc_now
from src.utils.email_hash import hash_email_variant

from . import email_cards, mail, notifications, steps
from .exceptions import RequestConflictError, RequestNotFoundError
from .models import (
    APPROVAL_KINDS,
    DEFAULT_RETENTION_DAYS,
    FoundItem,
    FoundItemState,
    RequestAction,
    RequestEvent,
    RequestKind,
    RequestSettings,
    RequestState,
    SenderRequest,
)
from .schemas import (
    RequestAnswer,
    RequestAnswerRequired,
    RequestAssignee,
    RequestAssignees,
    RequestAssignment,
    RequestHistoryEntry,
    RequestReopen,
    RequestSeen,
    RequestSettingsPublic,
    RequestSettingsState,
    RequestSettingsUpdate,
    RequestSettingsValues,
    SeenForm,
    SenderRequestDetail,
    SenderRequestSummary,
)
from .transitions import is_closed, move_request

READ_KEY = "requests.requests.read"
ASSISTANCE_KEY = "requests.assistance.read"
ITEMS_KEY = "requests.found_items.read"
MANAGE_KEY = "requests.settings.manage"
ANSWERED_FIRST = "Answered before the confirmation was sent"
CHANGED = "The request changed after it was read"
OVERTAKEN = "A later answer took its place"
_APPROVAL_VALUES = frozenset(kind.value for kind in APPROVAL_KINDS)


# Settings


async def get_settings(
    session: AsyncSession, organisation_id: str
) -> RequestSettingsState:
    row = await session.get(RequestSettings, organisation_id)
    if row is None:
        return RequestSettingsState(
            open_kinds=[],
            airports=[],
            teams=[],
            retention_days=DEFAULT_RETENTION_DAYS,
        )
    return RequestSettingsState.model_validate(row, from_attributes=True)


async def settings_for(
    session: AsyncSession, context: OrgContext
) -> RequestSettingsPublic:
    settings = await get_settings(session, context.organisation_id)
    held = await grants.effective_keys(session, membership=context.membership)
    return RequestSettingsPublic(**settings.model_dump(), can_change=MANAGE_KEY in held)


def _values(
    settings: RequestSettingsValues | RequestSettings,
) -> tuple[list[str], list[str], list[str], int]:
    return (
        sorted(RequestKind(kind).value for kind in settings.open_kinds),
        list(settings.airports),
        list(settings.teams),
        settings.retention_days,
    )


async def update_settings(
    session: AsyncSession, organisation_id: str, body: RequestSettingsUpdate
) -> None:
    # Two first saves at once must not collide on the primary key.
    await session.execute(
        pg_insert(RequestSettings)
        .values(
            organisation_id=organisation_id,
            open_kinds=[],
            airports=[],
            teams=[],
            retention_days=DEFAULT_RETENTION_DAYS,
            updated_at=utc_now(),
        )
        .on_conflict_do_nothing()
    )
    row = await session.scalar(
        select(RequestSettings)
        .where(RequestSettings.organisation_id == organisation_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    assert row is not None
    # Compared under the lock: of two different saves at once, the later one is refused.
    # The same save sent again after a lost answer is not another one.
    if body.seen is not None and _values(row) not in (
        _values(body.seen),
        _values(body),
    ):
        raise RequestConflictError("The settings changed after they were read")
    row.open_kinds = sorted({kind.value for kind in body.open_kinds})
    row.airports = list(body.airports)
    row.teams = list(body.teams)
    row.retention_days = body.retention_days
    await session.flush()


# Reading


async def visible_kinds(
    session: AsyncSession, membership: Membership
) -> frozenset[str]:
    kinds = {kind.value for kind in RequestKind}
    if ASSISTANCE_KEY not in await grants.effective_keys(
        session, membership=membership
    ):
        kinds.discard(RequestKind.ASSISTANCE.value)
    return frozenset(kinds)


async def _visible_request(
    session: AsyncSession, context: OrgContext, request_id: str
) -> Select[tuple[SenderRequest]]:
    return select(SenderRequest).where(
        SenderRequest.id == request_id,
        SenderRequest.organisation_id == context.organisation_id,
        SenderRequest.kind.in_(await visible_kinds(session, context.membership)),
    )


async def find(
    session: AsyncSession, context: OrgContext, request_id: str, *, lock: bool = False
) -> SenderRequest:
    statement = await _visible_request(session, context, request_id)
    if lock:
        statement = statement.with_for_update().execution_options(
            populate_existing=True
        )
    request: SenderRequest | None = await session.scalar(statement)
    if request is None:
        raise RequestNotFoundError()
    return request


def _name(names: Mapping[uuid.UUID, str | None], who: uuid.UUID | None) -> str | None:
    return names.get(who) if who is not None else None


def _summary(
    request: SenderRequest, names: Mapping[uuid.UUID, str | None]
) -> SenderRequestSummary:
    return SenderRequestSummary(
        id=request.id,
        reference=request.reference,
        kind=RequestKind(request.kind),
        state=RequestState(request.state),
        needs_approval=request.kind in _APPROVAL_VALUES,
        airport=request.airport,
        sender_name=request.name,
        assignee_user_id=request.assignee_user_id,
        assignee_name=_name(names, request.assignee_user_id),
        team=request.team,
        created_at=request.created_at,
        state_changed_at=request.state_changed_at,
    )


async def inbox(
    session: AsyncSession,
    context: OrgContext,
    *,
    kind: RequestKind | None,
    state: RequestState | None,
    team: str | None,
    mine: bool,
    skip: int,
    limit: int,
) -> tuple[list[SenderRequestSummary], int]:
    where = [
        SenderRequest.organisation_id == context.organisation_id,
        SenderRequest.kind.in_(await visible_kinds(session, context.membership)),
    ]
    if kind is not None:
        where.append(SenderRequest.kind == kind.value)
    if state is not None:
        where.append(SenderRequest.state == state.value)
    if team is not None:
        where.append(SenderRequest.team == team)
    if mine:
        where.append(SenderRequest.assignee_user_id == context.user.id)
    count = await session.scalar(
        select(func.count()).select_from(SenderRequest).where(*where)
    )
    rows = (
        await session.scalars(
            select(SenderRequest)
            .where(*where)
            .order_by(SenderRequest.created_at.desc(), SenderRequest.id)
            .offset(skip)
            .limit(limit)
        )
    ).all()
    names = await shown_names.names_of(
        session, {row.assignee_user_id for row in rows if row.assignee_user_id}
    )
    return [_summary(row, names) for row in rows], count or 0


async def events_of(session: AsyncSession, request_id: str) -> Sequence[RequestEvent]:
    return (
        await session.scalars(
            select(RequestEvent)
            .where(RequestEvent.request_id == request_id)
            .order_by(RequestEvent.id)
        )
    ).all()


async def _item_ids(
    session: AsyncSession, request: SenderRequest
) -> tuple[list[str], list[str]]:
    """Every item matched to the request, and those of them that were handed over."""
    rows = await session.execute(
        select(FoundItem.id, FoundItem.state)
        .where(
            FoundItem.request_id == request.id,
            FoundItem.organisation_id == request.organisation_id,
        )
        .order_by(FoundItem.id)
    )
    items = [(item_id, state) for item_id, state in rows]
    gone = FoundItemState.HANDED_OVER.value
    return [who for who, _ in items], [who for who, state in items if state == gone]


async def detail(
    session: AsyncSession, context: OrgContext, request_id: str
) -> SenderRequestDetail:
    # The assignee and history are one view, even when an assignment commits mid-read.
    statement = await _visible_request(session, context, request_id)
    rows = (
        await session.execute(
            statement.add_columns(RequestEvent)
            .outerjoin(
                RequestEvent,
                (RequestEvent.request_id == SenderRequest.id)
                & (RequestEvent.organisation_id == SenderRequest.organisation_id),
            )
            .order_by(RequestEvent.id)
            .execution_options(populate_existing=True)
        )
    ).all()
    if not rows:
        raise RequestNotFoundError()
    request = rows[0][0]
    events = [event for _, event in rows if event is not None]
    mails = await mail.states(session, request, events)
    people = {request.assignee_user_id, *(event.actor_user_id for event in events)}
    names = await shown_names.names_of(session, {who for who in people if who})
    held = await grants.effective_keys(session, membership=context.membership)
    matched, collected = await _item_ids(session, request)
    return SenderRequestDetail.model_validate(
        {
            **_summary(request, names).model_dump(),
            "sender_email": request.email,
            "sender_phone": request.phone,
            "details": request.details,
            "closed_at": request.closed_at,
            "contact_removed_at": request.contact_removed_at,
            "history": [
                RequestHistoryEntry(
                    action=RequestAction(event.action),
                    actor_user_id=event.actor_user_id,
                    actor_name=_name(names, event.actor_user_id),
                    text=event.text,
                    sent_to_sender=event.sent_to_sender,
                    mail=mails.get(event.id),
                    created_at=event.created_at,
                )
                for event in events
            ],
            "steps": steps.allowed(request, held, own=_is_own(request, context)),
            "found_item_ids": matched,
            "collected_item_ids": collected,
            "can_open_found_items": ITEMS_KEY in held,
        }
    )


# Working on a request


async def _find_as_seen(
    session: AsyncSession,
    context: OrgContext,
    request_id: str,
    seen: RequestSeen | None,
    *,
    taking: bool = False,
) -> SenderRequest:
    """The locked request, refused when a colleague did something since it was read.

    One's own steps do not count, except an assignment for Take. If the caller still
    holds the request, Take is a no-op. A match or hand-over always counts for a write.
    Every step, match and hand-over takes this lock, so none slips in between."""
    request = await find(session, context, request_id, lock=True)
    if seen is None or (taking and request.assignee_user_id == context.user.id):
        return request
    later = await session.execute(
        select(RequestEvent.actor_user_id, RequestEvent.action)
        .where(RequestEvent.request_id == request.id)
        .order_by(RequestEvent.id)
        .offset(seen.history)
    )
    shown = (sorted(seen.found_item_ids), sorted(seen.collected_item_ids))
    if any(
        who != context.user.id or (taking and action == RequestAction.ASSIGNED.value)
        for who, action in later
    ) or shown != tuple(sorted(ids) for ids in await _item_ids(session, request)):
        raise RequestConflictError(CHANGED)
    return request


def _record(
    session: AsyncSession,
    request: SenderRequest,
    context: OrgContext,
    action: RequestAction,
    text: str | None = None,
    *,
    sent: bool = False,
) -> RequestEvent:
    # Every step counts as activity, a note too: removal looks at the last one.
    request.updated_at = utc_now()
    event = RequestEvent(
        request_id=request.id,
        organisation_id=request.organisation_id,
        action=action.value,
        actor_user_id=context.user.id,
        text=text,
        sent_to_sender=sent,
    )
    session.add(event)
    return event


async def _mail_sender(
    session: AsyncSession,
    request: SenderRequest,
    context: OrgContext,
    event: RequestEvent,
    text: str | None = None,
) -> None:
    """Mail one step to the sender, unless their address was removed."""
    if request.email is None:
        return
    await session.flush()  # the mail's key holds the step's id
    # In a flood the confirmation can still be waiting: after an answer it only confuses.
    await dispatch.drop_unsent_by_key(
        session, dedupe_key=mail.received_key(request), reason=ANSWERED_FIRST
    )
    mail.answer(
        session,
        request=request,
        event=event,
        to=request.email,
        card=email_cards.answer(
            organisation_name=context.organisation.name,
            kind=request.kind,
            reference=request.reference,
            action=RequestAction(event.action),
            text=text,
        ),
    )


async def _drop_earlier_mail(session: AsyncSession, request: SenderRequest) -> None:
    """Before a new outcome: an earlier mail that still waits, or failed and is tried
    again, would arrive after it and say what is no longer true."""
    await dispatch.drop_unsent_by_key_prefix(
        session,
        organisation_id=request.organisation_id,
        key_prefix=mail.sender_prefix(request),
        reason=OVERTAKEN,
    )


def _start_work(
    session: AsyncSession, request: SenderRequest, context: OrgContext
) -> None:
    if is_closed(request):
        # The same move exists for reopening, which needs another key.
        raise RequestConflictError("A closed request must be reopened first")
    move_request(request, RequestState.IN_PROGRESS)
    _record(session, request, context, RequestAction.STARTED)


async def start(
    session: AsyncSession,
    context: OrgContext,
    request_id: str,
    body: SeenForm | None,
) -> None:
    seen = body.seen if body else None
    request = await _find_as_seen(session, context, request_id, seen)
    if (
        seen is not None
        and "assignee_user_id" in seen.model_fields_set
        and request.assignee_user_id != seen.assignee_user_id
    ):
        raise RequestConflictError(CHANGED)
    _start_work(session, request, context)
    await session.flush()


async def wait_for_sender(
    session: AsyncSession,
    context: OrgContext,
    request_id: str,
    body: RequestAnswerRequired,
) -> None:
    request = await _find_as_seen(session, context, request_id, body.seen)
    question = body.answer
    if request.email is None:
        raise RequestConflictError("The sender's contact details were removed")
    move_request(request, RequestState.WAITING_FOR_SENDER)
    event = _record(
        session, request, context, RequestAction.WAITING, question, sent=True
    )
    await _mail_sender(session, request, context, event, question)
    await session.flush()


def _is_own(request: SenderRequest, context: OrgContext) -> bool:
    return request.sender_hash == hash_email_variant(context.user.email)


async def finish(
    session: AsyncSession,
    context: OrgContext,
    request_id: str,
    *,
    action: RequestAction,
    body: RequestAnswer | RequestAnswerRequired,
) -> None:
    """Close a request. ``action`` says which route, and so which key, was used."""
    request = await _find_as_seen(session, context, request_id, body.seen)
    answer = body.answer
    decides = action in (RequestAction.APPROVED, RequestAction.REFUSED)
    if decides != (request.kind in _APPROVAL_VALUES):
        raise RequestConflictError(
            "This request is not one that needs approval"
            if decides
            else "This request needs an approval decision"
        )
    if decides and _is_own(request, context):
        raise RequestConflictError("Somebody else must decide on your own request")
    if action is RequestAction.APPROVED and request.contact_removed_at is not None:
        # Whose request it was is gone, so nobody can tell whether it is the approver's
        # own. It can still be refused, which closes it.
        raise RequestConflictError(
            "The sender's contact details were removed, so it can only be refused"
        )
    granted = action in (RequestAction.APPROVED, RequestAction.COMPLETED)
    move_request(request, RequestState.DONE if granted else RequestState.DECLINED)
    await _drop_earlier_mail(session, request)
    # After removal an answer could bring back what was removed, so it is not kept.
    kept = answer if request.contact_removed_at is None else None
    sent = request.email is not None
    event = _record(session, request, context, action, kept, sent=sent)
    await _mail_sender(session, request, context, event, answer)
    await session.flush()


async def reopen(
    session: AsyncSession, context: OrgContext, request_id: str, body: RequestReopen
) -> None:
    request = await _find_as_seen(session, context, request_id, body.seen)
    if request.contact_removed_at is not None:
        raise RequestConflictError("The sender's contact details were removed")
    if not is_closed(request):
        raise RequestConflictError("Only a closed request can be reopened")
    move_request(request, RequestState.IN_PROGRESS)
    await _drop_earlier_mail(session, request)
    # The reason is for staff: the mail says only that it is looked at again.
    event = _record(session, request, context, RequestAction.REOPENED, body.reason)
    await _mail_sender(session, request, context, event)
    await session.flush()


async def write_note(
    session: AsyncSession, context: OrgContext, request_id: str, text: str
) -> None:
    request = await find(session, context, request_id, lock=True)
    if request.contact_removed_at is not None:
        # A new note could bring back what was removed, and nothing would clear it.
        raise RequestConflictError("The sender's contact details were removed")
    _record(session, request, context, RequestAction.NOTE, text)
    await session.flush()


def _reader_keys(kind: str) -> frozenset[str]:
    if kind == RequestKind.ASSISTANCE.value:
        return frozenset({READ_KEY, ASSISTANCE_KEY})
    return frozenset({READ_KEY})


async def readers(
    session: AsyncSession, organisation_id: str, needed: frozenset[str]
) -> list[User]:
    """Active members with a working account who hold every key in ``needed``."""
    held = await grants.holders(
        session, organisation_id=organisation_id, permission_keys=needed
    )
    people = await session.scalars(
        select(User)
        .where(
            User.id.in_([who for who, keys in held.items() if needed <= keys]),
            User.is_active,
        )
        .order_by(User.first_name, User.last_name, User.id)
    )
    return list(people)


async def assignees(
    session: AsyncSession, context: OrgContext, request_id: str
) -> RequestAssignees:
    request = await find(session, context, request_id)
    settings = await get_settings(session, context.organisation_id)
    people = await readers(session, context.organisation_id, _reader_keys(request.kind))
    return RequestAssignees(
        data=[
            RequestAssignee(user_id=person.id, name=shown_names.name_of(person))
            for person in people
        ],
        teams=settings.teams,
    )


async def _require_reader(
    session: AsyncSession, request: SenderRequest, user_id: uuid.UUID
) -> None:
    """The person can open the request; the refusal does not say why not."""
    membership = await session.scalar(
        select(Membership)
        .join(User, User.id == Membership.user_id)
        .where(
            Membership.organisation_id == request.organisation_id,
            Membership.user_id == user_id,
            Membership.status == MembershipStatus.ACTIVE.value,
            User.is_active,
        )
    )
    if membership is None or not _reader_keys(
        request.kind
    ) <= await grants.effective_keys(session, membership=membership):
        raise AppValidationError("This person cannot open the request")


async def assign(
    session: AsyncSession,
    context: OrgContext,
    request_id: str,
    body: RequestAssignment,
) -> None:
    request = await _find_as_seen(
        session, context, request_id, body.seen, taking=body.take
    )
    if (
        body.take
        and body.seen is not None
        and request.assignee_user_id == context.user.id
    ):
        await _require_reader(session, request, context.user.id)
        return
    if is_closed(request):
        raise RequestConflictError("A closed request cannot be assigned")
    assignee = context.user.id if body.take else body.assignee_user_id
    team = request.team if body.take else body.team
    # A team taken out of the settings stays on the request until somebody changes it.
    if team is not None and team != request.team:
        settings = await get_settings(session, context.organisation_id)
        if team not in settings.teams:
            raise AppValidationError("Choose one of the teams in the settings")
    if assignee is not None:
        await _require_reader(session, request, assignee)
    changed_person = assignee != request.assignee_user_id
    request.assignee_user_id = assignee
    request.team = team
    _record(session, request, context, RequestAction.ASSIGNED)
    if body.take and request.state == RequestState.NEW.value:
        held = await grants.effective_keys(session, membership=context.membership)
        if steps.RequestStep.START in steps.allowed(
            request, held, own=_is_own(request, context)
        ):
            _start_work(session, request, context)
    if changed_person and assignee is not None:
        await notification_service.notify(
            session,
            event_key=notifications.ASSIGNED,
            organisation_id=request.organisation_id,
            recipients=[assignee],
            context={"reference": request.reference},
            entity_type="request",
            entity_id=request.id,
            exclude=[context.user.id],
            recipients_only=True,
        )
    await session.flush()
