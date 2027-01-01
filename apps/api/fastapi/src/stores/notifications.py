"""Stores notifications: who is told when a requisition moves.

Events are registered with the notifications catalogue (``register``) and queued
with ``notify`` inside the caller's transaction, so a rolled-back change never
notifies. Titles and bodies carry only the reference, department and requester:
approver notes and line detail stay behind the login. Every event uses a
``dedupe_key`` so a retry or a repeated action never tells anyone twice.
"""

import uuid
from collections.abc import Collection
from datetime import datetime
from urllib.parse import urlsplit

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names
from src.auth.config import auth_settings
from src.notifications import events
from src.notifications import service as notification_service
from src.notifications.events import EventDef
from src.organisations.models import PlatformOrganisation
from src.staff.models import Department
from src.utils.timezones import GRENADA, utc_to_local

from .models import BudgetRequest, BudgetStep, Requisition

SUBMITTED = "stores.requisition_submitted"
APPROVED = "stores.requisition_approved"
REJECTED = "stores.requisition_rejected"
PARTIALLY_DELIVERED = "stores.requisition_partially_delivered"
DELIVERED = "stores.requisition_delivered"
# Each can name who asked, in our words or in an organisation's own (``VARIABLES``).
NAME_THE_REQUESTER = (SUBMITTED, APPROVED, REJECTED, PARTIALLY_DELIVERED, DELIVERED)
# What a notice points to, with the requisition's id.
ENTITY = "stores_requisition"

VARIABLES = ("reference", "requester_name", "department")
# Who can receive stores events (#2362): requesters need an employment record;
# approvers and keepers may act through a role alone. The configured roles
# (``stores-approver`` by default) are added by the service.
STORES_RECEIVERS = events.Audience(
    employees=True, permissions=("stores.approve", "stores.manage")
)
APPROVALS_LINK = "/salesbus/sales"
REQUISITIONS_LINK = "/salesbus/settlements/transactions"


BUDGET_WAITING_MANAGER = "stores.budget_request_waiting_manager"
BUDGET_WAITING_DIRECTOR = "stores.budget_request_waiting_director"
BUDGET_WAITING_GENERAL = "stores.budget_request_waiting_general"
BUDGET_WAITING_ACCOUNTS = "stores.budget_request_waiting_accounts"
BUDGET_APPROVED = "stores.budget_request_approved"
BUDGET_REJECTED = "stores.budget_request_rejected"
BUDGET_RETURNED = "stores.budget_request_returned"
BUDGET_RECEIVED = "stores.budget_request_received"
BUDGET_DEPUTY_NAMED = "stores.budget_deputy_named"
BUDGET_NEEDS_DEPUTY = "stores.budget_request_needs_deputy"
BUDGET_NEEDS_ROLE = "stores.budget_request_needs_role"
BUDGET_NOBODY_ASKER = "stores.budget_request_nobody_can_sign"
BUDGET_DEPUTY_CHANGED = "stores.budget_deputy_changed"

# Each can name who asked, in our words or in an organisation's own (``VARIABLES``).
BUDGET_NAME_THE_REQUESTER = (
    BUDGET_WAITING_MANAGER,
    BUDGET_WAITING_DIRECTOR,
    BUDGET_WAITING_GENERAL,
    BUDGET_WAITING_ACCOUNTS,
    BUDGET_APPROVED,
    BUDGET_REJECTED,
    BUDGET_RETURNED,
    BUDGET_RECEIVED,
    BUDGET_NEEDS_DEPUTY,  # Keep stored notices in account-deletion cleanup.
    BUDGET_NEEDS_ROLE,
    BUDGET_NOBODY_ASKER,
)
# What a budget notice points to, with the request's id.
BUDGET_ENTITY = "stores_budget_request"

# The event that tells the holders of each step that a request waits, and the role
# the organisation tunes it with (``default_roles``, notification settings).
BUDGET_WAITING_EVENTS: dict[BudgetStep, str] = {
    BudgetStep.MANAGER: BUDGET_WAITING_MANAGER,
    BudgetStep.DIRECTOR: BUDGET_WAITING_DIRECTOR,
    BudgetStep.GENERAL: BUDGET_WAITING_GENERAL,
}
BUDGET_RECEIVERS = events.Audience(
    employees=True,
    permissions=(
        "stores.budget_request.approve_manager",
        "stores.budget_request.approve_director",
        "stores.budget_request.approve_general",
        "stores.budget_request.receive",
        "stores.budget_request.read",
        "stores.budget_request.read_as_deputy",
    ),
)
BUDGET_DEPUTY_KEEPERS = events.Audience(
    employees=True, permissions=("stores.budget_deputy.manage",)
)


#: ``actor_id`` of a notice that nobody caused.
NOBODY = uuid.UUID(int=0)


def _budget_waiting(
    key: str, label: str, audience: str, role: str, who: str
) -> EventDef:
    return EventDef(
        key=key,
        label=label,
        description=f"A budget request waits for {who}.",
        audience=audience,
        title="{{ reference }} waiting for your decision"
        if who != "the accounts office"
        else "{{ reference }} approved and waiting for the accounts office",
        body="{{ requester_name }} ({{ department }}) asked for a budget item.",
        variables=VARIABLES,
        receivers=BUDGET_RECEIVERS,
        email_mutable=False,
        default_roles=(role,),
    )


def _register_budget() -> None:
    for event in (
        _budget_waiting(
            BUDGET_WAITING_MANAGER,
            "Budget request waiting for the department manager",
            "Holders of the department manager step for the request's department",
            "stores-budget-manager",
            "the department manager",
        ),
        _budget_waiting(
            BUDGET_WAITING_DIRECTOR,
            "Budget request waiting for the director",
            "Holders of the director step for the request's department",
            "stores-budget-director",
            "the director",
        ),
        _budget_waiting(
            BUDGET_WAITING_GENERAL,
            "Budget request waiting for the general manager",
            "Holders of the general manager step, or the named deputy",
            "stores-budget-general-manager",
            "the general manager",
        ),
        _budget_waiting(
            BUDGET_WAITING_ACCOUNTS,
            "Budget request waiting for the accounts office",
            "Holders of the accounts office step",
            "stores-budget-accounts",
            "the accounts office",
        ),
        EventDef(
            key=BUDGET_APPROVED,
            label="Your budget request was approved",
            description="All three steps said yes to your budget request.",
            audience="The person who asked",
            title="{{ reference }} was approved",
            body="Your budget request has all its approvals and goes to the accounts office.",
            variables=VARIABLES,
            receivers=BUDGET_RECEIVERS,
        ),
        EventDef(
            key=BUDGET_REJECTED,
            label="Your budget request was not approved",
            description="An approver rejected your budget request.",
            audience="The person who asked",
            title="{{ reference }} was not approved",
            body="The request holds the reason.",
            variables=VARIABLES,
            receivers=BUDGET_RECEIVERS,
        ),
        EventDef(
            key=BUDGET_RETURNED,
            label="Your budget request was returned",
            description="An approver sent your budget request back for changes.",
            audience="The person who asked",
            title="{{ reference }} was returned to you",
            body="The request says what to change. Change it, then submit it again.",
            variables=VARIABLES,
            receivers=BUDGET_RECEIVERS,
        ),
        EventDef(
            key=BUDGET_NEEDS_DEPUTY,
            label="A budget request waits for a deputy",
            description="A budget request reached the last step and nobody who can "
            "sign it is named deputy.",
            audience="Holders of the key to name the budget deputy",
            title="{{ reference }} waits for a deputy",
            body="A budget request waits for a deputy: name one so it can go on.",
            variables=("reference",),
            receivers=BUDGET_DEPUTY_KEEPERS,
            email_mutable=False,
        ),
        EventDef(
            key=BUDGET_NEEDS_ROLE,
            label="A budget request waits and nobody holds the role",
            description="A budget request waits for a step that nobody may take: the "
            "role is given to nobody, or only to people who may not sign this request.",
            audience="Whoever gives the budget roles",
            title="{{ reference }} waits and nobody can take the next step",
            body="Give the role {{ role }} to one more person, {{ reach }}. Other "
            "requests may wait for the same role.",
            variables=(*VARIABLES, "role", "reach"),
            fixed_text=True,
            # Only superusers give these roles today, and they can receive every event.
            receivers=events.Audience(permissions=("user.roles.assign",)),
            email_mutable=False,
        ),
        EventDef(
            key=BUDGET_NOBODY_ASKER,
            label="Nobody can take the next step of your budget request",
            description="Your budget request waits for a step that nobody can take now.",
            audience="The person who asked",
            title="{{ reference }} waits: nobody can take the next step now",
            body="The people who can repair this were told. You do not have to ask again.",
            variables=VARIABLES,
            receivers=BUDGET_RECEIVERS,
        ),
        EventDef(
            key=BUDGET_DEPUTY_CHANGED,
            label="The budget deputy can no longer sign, or can sign again",
            description="The person named budget deputy left or lost the role, or can "
            "sign again.",
            audience="Holders of the key to name the budget deputy",
            title="The budget deputy {{ state }}",
            body="{{ waiting_count }} budget request(s) wait for this deputy. {{ advice }}",
            variables=("state", "waiting_count", "advice"),
            receivers=BUDGET_DEPUTY_KEEPERS,
            email_mutable=False,
        ),
        EventDef(
            key=BUDGET_DEPUTY_NAMED,
            label="You were named budget deputy",
            description="The organisation named you to sign the last budget step "
            "when its holder is the one asking.",
            audience="The person named deputy",
            title="You were named budget deputy",
            body="{{ waiting_count }} budget request(s) wait for your decision.",
            variables=("waiting_count",),
            receivers=BUDGET_RECEIVERS,
            email_mutable=False,
        ),
        EventDef(
            key=BUDGET_RECEIVED,
            label="Your budget request was taken over by the accounts office",
            description="The accounts office received your approved budget request.",
            audience="The person who asked",
            title="{{ reference }} received by the accounts office",
            body="The accounts office has taken over your approved budget request.",
            variables=VARIABLES,
            receivers=BUDGET_RECEIVERS,
        ),
    ):
        events.register(event)


def register() -> None:
    _register_budget()
    for event in (
        EventDef(
            key=SUBMITTED,
            label="Requisition waiting for approval",
            description="A stores requisition was submitted for your department.",
            audience="Stores approvers for the requisition's department",
            title="{{ reference }} waiting for your approval",
            body="{{ requester_name }} ({{ department }}) submitted a stores requisition.",
            variables=VARIABLES,
            receivers=STORES_RECEIVERS,
            email_mutable=False,
            default_roles=("stores-approver",),
        ),
        EventDef(
            key=APPROVED,
            label="Your requisition was approved",
            description="An approver approved your stores requisition.",
            audience="The person who raised the requisition",
            title="{{ reference }} was approved",
            body="Your stores requisition was approved and is waiting for the stores.",
            variables=VARIABLES,
            receivers=STORES_RECEIVERS,
        ),
        EventDef(
            key=REJECTED,
            label="Your requisition was not approved",
            description="An approver rejected your stores requisition.",
            audience="The person who raised the requisition",
            title="{{ reference }} was not approved",
            body="Open the portal to see the decision.",
            variables=VARIABLES,
            receivers=STORES_RECEIVERS,
        ),
        EventDef(
            key=PARTIALLY_DELIVERED,
            label="Part of your requisition was delivered",
            description="The stores delivered part of your approved requisition.",
            audience="The person who raised the requisition",
            title="{{ reference }} partly delivered",
            body="Some items were delivered; the rest are still to come.",
            variables=VARIABLES,
            receivers=STORES_RECEIVERS,
        ),
        EventDef(
            key=DELIVERED,
            label="Your requisition was delivered",
            description="The stores delivered everything approved on your requisition.",
            audience="The person who raised the requisition",
            title="{{ reference }} delivered",
            body="Everything approved on your stores requisition was delivered.",
            variables=VARIABLES,
            receivers=STORES_RECEIVERS,
        ),
    ):
        events.register(event)


async def _notify(
    session: AsyncSession,
    req: Requisition,
    *,
    event_key: str,
    reference: str,
    recipients: tuple[uuid.UUID, ...],
    link_path: str,
    actor_id: uuid.UUID,
    dedupe_suffix: str = "",
) -> int:
    # Read now, not from a loaded ``User``: the caller has waited for a deletion of the
    # requester's account (``service._load``). Never an address or a part of one.
    names = await shown_names.names_of(session, [req.requester_user_id])
    department = await session.get(Department, req.department_id)
    return await notification_service.notify(
        session,
        event_key=event_key,
        organisation_id=req.organisation_id,
        recipients=recipients,
        context={
            "reference": reference,
            "requester_name": names.get(req.requester_user_id) or "A staff member",
            "department": department.name if department else req.department_id,
        },
        link_path=link_path,
        entity_type=ENTITY,
        entity_id=str(req.id),
        department_id=req.department_id,
        dedupe_key=f"{event_key}:{req.id}{dedupe_suffix}",
        exclude=(actor_id,),
    )


async def submitted(session: AsyncSession, req: Requisition, reference: str) -> int:
    """Tell the department's approvers; the requester is never told of their own."""
    return await _notify(
        session,
        req,
        event_key=SUBMITTED,
        reference=reference,
        recipients=(),
        link_path=APPROVALS_LINK,
        actor_id=req.requester_user_id,
    )


async def decided(
    session: AsyncSession,
    req: Requisition,
    reference: str,
    *,
    approved: bool,
    actor_id: uuid.UUID,
) -> int:
    return await _notify(
        session,
        req,
        event_key=APPROVED if approved else REJECTED,
        reference=reference,
        recipients=(req.requester_user_id,),
        link_path=REQUISITIONS_LINK,
        actor_id=actor_id,
    )


async def delivered(
    session: AsyncSession,
    req: Requisition,
    reference: str,
    *,
    complete: bool,
    actor_id: uuid.UUID,
) -> int:
    # Partial deliveries repeat, so the key carries the running total: a retried
    # delivery of the same total is silent, a further delivery is announced.
    total = sum(line.delivered_quantity for line in req.lines)
    return await _notify(
        session,
        req,
        event_key=DELIVERED if complete else PARTIALLY_DELIVERED,
        reference=reference,
        recipients=(req.requester_user_id,),
        link_path=REQUISITIONS_LINK,
        actor_id=actor_id,
        dedupe_suffix=f":{total}",
    )


_LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1", "0.0.0.0"})

#: Where the deputy is named, below the budget pages of Ops.
DEPUTY_PAGE = "/deputy"


async def _budget_link(
    session: AsyncSession, organisation_id: str, page: str = ""
) -> str | None:
    """The page of the Ops app (``apps/web/ops``, ``/<slug>/budget``), or None when that
    app has no address a person can open: without ``OPS_APP_URL`` a process has the
    local default, which stays out of notices elsewhere (as in ``cases/case_links.py``)."""
    base = auth_settings.OPS_APP_URL.rstrip("/")
    host = urlsplit(base).hostname or ""
    if not host or (auth_settings.ENVIRONMENT != "local" and host in _LOCAL_HOSTS):
        return None
    slug = await session.scalar(
        select(PlatformOrganisation.slug).where(
            PlatformOrganisation.id == organisation_id
        )
    )
    if slug is None:
        return None
    return f"{base}/{slug}/budget{page}"


async def _notify_budget(
    session: AsyncSession,
    req: BudgetRequest,
    *,
    event_key: str,
    reference: str,
    round_: int,
    recipients: tuple[uuid.UUID, ...],
    recipients_only: bool,
    actor_id: uuid.UUID,
    tell_requester: bool = False,
    since: datetime | None = None,
    dedupe: str | None = None,
    extra: dict[str, str] | None = None,
    page: str | None = "",
    among: Collection[uuid.UUID] | None = None,
) -> int:
    """Reference only for a missing deputy. Other notices may name the department and
    requester. ``since`` makes the notice one for each time something happened. The
    link opens the request in the Ops app, or the budget ``page`` given for people who
    may not read it (``None``: no page helps them)."""
    context = {"reference": reference}
    if event_key != BUDGET_NEEDS_DEPUTY:
        # Read now, as in ``_notify``: ``budget._read_request`` has waited for a deletion.
        names = await shown_names.names_of(session, [req.requester_user_id])
        department = await session.get(Department, req.department_id)
        context.update(
            requester_name=names.get(req.requester_user_id) or "A staff member",
            department=department.name if department else req.department_id,
        )
    context.update(extra or {})
    return await notification_service.notify(
        session,
        event_key=event_key,
        organisation_id=req.organisation_id,
        recipients=recipients,
        context=context,
        link_path=None
        if page is None
        else await _budget_link(session, req.organisation_id, page or f"/{req.id}"),
        entity_type=BUDGET_ENTITY,
        entity_id=str(req.id),
        department_id=req.department_id,
        # One notice per request, round and event; the step is in the event key.
        dedupe_key=f"{event_key}:{dedupe or f'{req.id}:r{round_}'}"
        + (f":{since.isoformat()}" if since else ""),
        # Whoever caused the event is not told; nor is the asker of a step's notice.
        exclude=(actor_id,) if tell_requester else (actor_id, req.requester_user_id),
        recipients_only=recipients_only,
        among=among,
    )


async def budget_waiting(
    session: AsyncSession,
    req: BudgetRequest,
    reference: str,
    *,
    step: BudgetStep | None,
    deputy_id: uuid.UUID | None,
    actor_id: uuid.UUID,
    among: Collection[uuid.UUID] | None,
) -> int:
    """Tell whoever decides next that the request waits. ``step`` is the step it now
    waits at, or ``None`` when all three said yes and the accounts office is next.
    When the last step is the deputy's, only the deputy is told."""
    # The last step of a request its holder asked belongs to the deputy of that
    # moment alone; with none who can sign, nobody is told (the request says it
    # waits for a deputy to be named, and the next one named is told then).
    by_deputy = step is BudgetStep.GENERAL and req.general_by_deputy
    return await _notify_budget(
        session,
        req,
        event_key=BUDGET_WAITING_ACCOUNTS
        if step is None
        else BUDGET_WAITING_EVENTS[step],
        reference=reference,
        round_=req.round,
        recipients=(deputy_id,) if by_deputy and deputy_id else (),
        recipients_only=by_deputy,
        actor_id=actor_id,
        among=among,
    )


async def budget_told(
    session: AsyncSession,
    req: BudgetRequest,
    reference: str,
    *,
    event_key: str,
    round_: int,
    actor_id: uuid.UUID,
) -> int:
    """Tell the person who asked: approved (last yes), rejected, returned, received."""
    return await _notify_budget(
        session,
        req,
        event_key=event_key,
        reference=reference,
        round_=round_,
        recipients=(req.requester_user_id,),
        recipients_only=True,
        actor_id=actor_id,
        tell_requester=True,
    )


async def budget_deputy_named(
    session: AsyncSession,
    *,
    organisation_id: str,
    deputy_id: uuid.UUID,
    named_at: str,
    waiting_count: int,
    actor_id: uuid.UUID,
) -> int:
    """Tell the person just named: that they were, and how many requests wait for
    them now (a number only: no amount, no item). One notice per naming."""
    return await notification_service.notify(
        session,
        event_key=BUDGET_DEPUTY_NAMED,
        organisation_id=organisation_id,
        recipients=(deputy_id,),
        context={"waiting_count": waiting_count},
        link_path=await _budget_link(session, organisation_id),
        entity_type="stores_budget_deputy",
        entity_id=organisation_id,
        dedupe_key=f"{BUDGET_DEPUTY_NAMED}:{organisation_id}:{deputy_id}:{named_at}",
        exclude=(actor_id,),
        recipients_only=True,
    )


async def budget_needs_deputy(
    session: AsyncSession,
    req: BudgetRequest,
    reference: str,
    *,
    recipients: Collection[uuid.UUID],
    since: datetime,
) -> int:
    """Tell whoever names the deputy that a request waits for one: the number only
    (the body names no amount, item or person)."""
    return await _notify_budget(
        session,
        req,
        event_key=BUDGET_NEEDS_DEPUTY,
        reference=reference,
        round_=req.round,
        recipients=tuple(recipients),
        recipients_only=True,
        actor_id=req.requester_user_id,
        since=since,
        page=DEPUTY_PAGE,
    )


async def budget_needs_role(
    session: AsyncSession,
    req: BudgetRequest,
    reference: str,
    *,
    role: str,
    whole_organisation: bool,
    recipients: Collection[uuid.UUID],
    since: datetime,
) -> int:
    """Tell whoever gives roles which one is missing and how wide it must reach. Once a
    day for each role and department: many requests can wait for the same person. They
    are told of their own request too: only they can arrange that another person acts."""
    day = utc_to_local(since, GRENADA).date()
    return await _notify_budget(
        session,
        req,
        event_key=BUDGET_NEEDS_ROLE,
        reference=reference,
        round_=req.round,
        recipients=tuple(recipients),
        recipients_only=True,
        # Nobody caused it, so nobody is left out.
        actor_id=NOBODY,
        tell_requester=True,
        dedupe=f"{req.organisation_id}:{req.department_id}:{role}:{day}",
        page=None,
        extra={
            "role": role,
            "reach": "for the whole organisation"
            if whole_organisation
            else "for the department of the request",
        },
    )


async def budget_nobody_asker(
    session: AsyncSession, req: BudgetRequest, reference: str, *, since: datetime
) -> int:
    """Tell the person who asked, also when their own action brought it there."""
    return await _notify_budget(
        session,
        req,
        event_key=BUDGET_NOBODY_ASKER,
        reference=reference,
        round_=req.round,
        recipients=(req.requester_user_id,),
        recipients_only=True,
        actor_id=NOBODY,
        tell_requester=True,
        since=since,
    )


async def budget_deputy_changed(
    session: AsyncSession,
    *,
    organisation_id: str,
    can_sign: bool,
    waiting_count: int,
    recipients: Collection[uuid.UUID],
    changed_at: datetime,
) -> int:
    """Tell whoever names the deputy: numbers only, no name and no request."""
    return await notification_service.notify(
        session,
        event_key=BUDGET_DEPUTY_CHANGED,
        organisation_id=organisation_id,
        recipients=recipients,
        context={
            "state": "can sign again" if can_sign else "can no longer sign",
            "waiting_count": waiting_count,
            "advice": ""
            if can_sign
            else "Name another deputy. If this person still works here, giving them the role "
            "again helps too.",
        },
        link_path=await _budget_link(session, organisation_id, DEPUTY_PAGE),
        entity_type="stores_budget_deputy",
        entity_id=organisation_id,
        dedupe_key=f"{BUDGET_DEPUTY_CHANGED}:{organisation_id}:{changed_at.isoformat()}",
        recipients_only=True,
    )
