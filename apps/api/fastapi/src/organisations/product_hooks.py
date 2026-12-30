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

#: Session, organisation, source kind, source ids and account: those sources whose
#: cancelled order this person had or worked on, with no finished work since.
CancelledWork = Callable[
    [AsyncSession, str, str, Collection[str], uuid.UUID], Awaitable[set[str]]
]

_access_watchers: dict[str, AccessWatcher] = {}
_invitation_guards: dict[str, InvitationGuard] = {}
_verification_listeners: list[VerificationListener] = []
_order_settlement: OrderSettlement | None = None
_cancelled_work: CancelledWork | None = None


def register_order_settlement(check: OrderSettlement) -> None:
    global _order_settlement
    _order_settlement = check


def register_cancelled_work(find: CancelledWork) -> None:
    global _cancelled_work
    _cancelled_work = find


async def had_cancelled_work(
    session: AsyncSession,
    organisation_id: str,
    source_kind: str,
    source_ids: Collection[str],
    user_id: uuid.UUID,
) -> set[str]:
    """A cancelled order names no repairer, so ask Work orders who was busy with it."""
    if _cancelled_work is None or not source_ids:
        return set()
    return await _cancelled_work(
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
