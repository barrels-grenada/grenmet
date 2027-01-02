"""What products do when organisation access or verification changes (#2873).

Organisations is a platform module and imports no product. A product registers
here from its manifest's ``registrations``:

- ``watch_access(app_key, watcher)``: a product that hands out a sign-in role from
  organisation access (Ticketing: ``ticketing-member``). Before a change that can
  take access away (a demotion, a removal, a revoked grant, the app switched off),
  and after the roster lock, ``before_access_change`` asks every watcher (or only
  ``app_key``'s) for what it needs; each returns a coroutine function that
  ``after_access_change`` runs once the change is flushed (Ticketing: drop the role
  from whoever lost their last access). Neither commits.
- ``on_verification_decided(listener)``: runs after every verification decision
  (``service.decide_verification``), in the same transaction (Events: mark its
  organiser verified and notify the owners).
"""

import uuid
from collections.abc import Awaitable, Callable, Collection
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User

from .models import PlatformOrganisation

AfterAccessChange = Callable[[], Awaitable[None]]
AccessWatcher = Callable[[AsyncSession, str], Awaitable[AfterAccessChange]]


@dataclass(frozen=True)
class VerificationDecided:
    """One verification decision, already written (``service.admin_set_verified``)."""

    actor: User
    organisation: PlatformOrganisation
    verified: bool
    rejected: bool


VerificationListener = Callable[[AsyncSession, VerificationDecided], Awaitable[None]]

#: ``(session, organisation_id, role)``: raises to refuse an invitation or its acceptance.
InvitationGuard = Callable[[AsyncSession, str, str], Awaitable[None]]

#: Session, organisation, source kind and id, observed order id and version, lock,
#: observed request id when the source no longer stores the order id.
OrderSettlement = Callable[
    [AsyncSession, str, str, str, str | None, int | None, bool, str | None],
    Awaitable[bool],
]

OrderCompletion = Callable[
    [AsyncSession, str, str, str, uuid.UUID, datetime | None, bool], Awaitable[bool]
]

#: Status, assignee and number of the current order for a source.
OrderAssignment = tuple[str, uuid.UUID | None, str]
OrderAssignmentCheck = Callable[
    [AsyncSession, str, str, str, bool], Awaitable[OrderAssignment | None]
]

#: Session, organisation, source kind, source ids and account: those sources this person
#: worked for last, on an order that names no repairer or not the newest one.
UnnamedWork = Callable[
    [AsyncSession, str, str, Collection[str], uuid.UUID], Awaitable[set[str]]
]

_access_watchers: dict[str, AccessWatcher] = {}
_invitation_guards: dict[str, InvitationGuard] = {}
_verification_listeners: list[VerificationListener] = []
_order_settlement: OrderSettlement | None = None
_order_completion: OrderCompletion | None = None
_order_assignment: OrderAssignmentCheck | None = None
_unnamed_work: UnnamedWork | None = None


def register_order_settlement(check: OrderSettlement) -> None:
    global _order_settlement
    _order_settlement = check


def register_order_completion(check: OrderCompletion) -> None:
    global _order_completion
    _order_completion = check


def register_order_assignment(check: OrderAssignmentCheck) -> None:
    global _order_assignment
    _order_assignment = check


async def current_order_assignment(
    session: AsyncSession,
    organisation_id: str,
    source_kind: str,
    source_id: str,
    *,
    lock: bool,
) -> OrderAssignment | None:
    """Read the source's order even when its product is switched off."""
    if _order_assignment is None:
        return None
    return await _order_assignment(
        session, organisation_id, source_kind, source_id, lock
    )


async def completed_order_since(
    session: AsyncSession,
    organisation_id: str,
    source_kind: str,
    source_id: str,
    user_id: uuid.UUID,
    since: datetime | None,
    *,
    lock: bool,
) -> bool | None:
    """Did this person complete work for this source? None means unavailable."""
    if _order_completion is None:
        return None
    return await _order_completion(
        session, organisation_id, source_kind, source_id, user_id, since, lock
    )


def register_unnamed_work(find: UnnamedWork) -> None:
    global _unnamed_work
    _unnamed_work = find


async def did_unnamed_work(
    session: AsyncSession,
    organisation_id: str,
    source_kind: str,
    source_ids: Collection[str],
    user_id: uuid.UUID,
) -> set[str]:
    """A source knows one repairer, so ask Work orders who else was busy with it."""
    if _unnamed_work is None or not source_ids:
        return set()
    return await _unnamed_work(
        session, organisation_id, source_kind, source_ids, user_id
    )


async def order_is_settled(
    session: AsyncSession,
    organisation_id: str,
    source_kind: str,
    source_id: str,
    order_id: str | None,
    version: int | None,
    *,
    lock: bool,
    request_id: str | None = None,
) -> bool:
    """Ask Work orders to confirm the source's view. An unavailable check refuses."""
    if _order_settlement is None:
        return False
    return await _order_settlement(
        session,
        organisation_id,
        source_kind,
        source_id,
        order_id,
        version,
        lock,
        request_id,
    )


def watch_access(app_key: str, watcher: AccessWatcher) -> None:
    """Install ``app_key``'s access watcher; a second call replaces it."""
    _access_watchers[app_key] = watcher


def watches(app_key: str) -> bool:
    return app_key in _access_watchers


async def before_access_change(
    session: AsyncSession, organisation_id: str, *, app_key: str | None = None
) -> list[AfterAccessChange]:
    """Call after the roster lock and before the change; pass the result to
    ``after_access_change``. ``app_key`` limits it to that app's watcher."""
    return [
        await watcher(session, organisation_id)
        for key, watcher in _access_watchers.items()
        if app_key is None or key == app_key
    ]


async def after_access_change(pending: list[AfterAccessChange]) -> None:
    for after in pending:
        await after()


def on_verification_decided(listener: VerificationListener) -> None:
    """Add a listener; registering the same function again is a no-op."""
    if listener not in _verification_listeners:
        _verification_listeners.append(listener)


async def verification_decided(
    session: AsyncSession, decision: VerificationDecided
) -> None:
    for listener in _verification_listeners:
        await listener(session, decision)


def guard_invitations(app_key: str, guard: InvitationGuard) -> None:
    """Install ``app_key``'s invitation guard; a second call replaces it."""
    _invitation_guards[app_key] = guard


async def check_invitation(
    session: AsyncSession, organisation_id: str, role: str
) -> None:
    """Ask every guard whether ``organisation_id`` may add one more person as
    ``role``. Called when an invitation is issued and again when it is accepted."""
    for guard in _invitation_guards.values():
        await guard(session, organisation_id, role)


AssetCheck = Callable[[AsyncSession, str, str], Awaitable[bool]]
_asset_check: AssetCheck | None = None


def register_asset_check(check: AssetCheck) -> None:
    global _asset_check
    _asset_check = check


async def active_asset_exists(
    session: AsyncSession, organisation_id: str, asset_id: str
) -> bool:
    return _asset_check is not None and await _asset_check(
        session, organisation_id, asset_id
    )
