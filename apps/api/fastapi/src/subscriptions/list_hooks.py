"""Hooks a module installs to add its own kind of mailing list (#2998).

The subscriptions module owns the generic list code (sign-up, double opt-in,
unsubscribe, preferences). A module with its own family of lists, such as the
notify-me lists of ``app_waitlists``, installs the parts that differ from its
manifest's ``registrations``, so this module imports no such module.

With nothing registered every list behaves as a plain site list.
"""

import logging
from collections.abc import Awaitable, Callable
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from src.email_colour import CLIENT_ACCENT

from .constants import MAILING_LISTS, MailingList
from .models import ListSubscription

logger = logging.getLogger(__name__)

# Lists and queued mail that a module owns. When that module's hook is not installed
# (a process that never ran the manifest registrations) the checks fail closed: the
# mail is not wanted, so nobody is mailed after unsubscribing or erasure.
OWNED_LIST_PREFIXES = ("app-open-",)
OWNED_MAIL_KEY_PREFIXES = ("app-open:",)

SiteKeyFor = Callable[[str], str | None]
StatusQuery = Callable[[str], dict[str, str]]
LaunchedName = Callable[[str], str | None]
OnUnsubscribed = Callable[[AsyncSession, ListSubscription], Awaitable[None]]
MailStillWanted = Callable[[AsyncSession, str], Awaitable[bool]]
MailWithdrawn = Callable[[AsyncSession, str], Awaitable[str | None]]
MailRefresh = Callable[
    [AsyncSession, str], Awaitable[tuple[str, dict[str, Any]] | None]
]

_site_key_for: list[SiteKeyFor] = []
_status_query: list[StatusQuery] = []
_launched_name: list[LaunchedName] = []
_on_unsubscribed: list[OnUnsubscribed] = []
_mail_still_wanted: list[MailStillWanted] = []
_mail_withdrawn: list[MailWithdrawn] = []
_mail_refresh: list[MailRefresh] = []


def _add[T](hooks: list[T], hook: T) -> None:
    if hook not in hooks:
        hooks.append(hook)


def add_mailing_lists(lists: dict[str, str], *, accent: str = CLIENT_ACCENT) -> None:
    """Register list names and their confirmation email accent."""
    for key, name in lists.items():
        MAILING_LISTS[key] = MailingList(key=key, name=name, accent=accent)


def register_site_key_for(hook: SiteKeyFor) -> None:
    """The public site whose origin a list's links use, or None for "not mine"."""
    _add(_site_key_for, hook)


def register_status_query(hook: StatusQuery) -> None:
    """Extra query parameters on the site's status page for a list."""
    _add(_status_query, hook)


def register_launched_name(hook: LaunchedName) -> None:
    """The display name of a list that is not in ``MAILING_LISTS`` any more."""
    _add(_launched_name, hook)


def register_on_unsubscribed(hook: OnUnsubscribed) -> None:
    """Runs when a row unsubscribes (or is erased), in the caller's transaction."""
    _add(_on_unsubscribed, hook)


def register_mail_still_wanted(hook: MailStillWanted) -> None:
    """Send-time check of a queued mail by its dedupe key; False drops the mail."""
    _add(_mail_still_wanted, hook)


def register_mail_withdrawn(hook: MailWithdrawn) -> None:
    """Send-time check of a queued mail whose subject may have ended. Returns why it
    must not go out, or None."""
    _add(_mail_withdrawn, hook)


async def mail_withdrawn(session: AsyncSession, dedupe_key: str) -> str | None:
    for hook in _mail_withdrawn:
        reason = await hook(session, dedupe_key)
        if reason is not None:
            return reason
    return None


def register_mail_refresh(hook: MailRefresh) -> None:
    """The subject and changed props of a queued mail right before it is sent, by its
    dedupe key; None for "not mine" or "as queued"."""
    _add(_mail_refresh, hook)


async def mail_refresh(
    session: AsyncSession, dedupe_key: str
) -> tuple[str, dict[str, Any]] | None:
    for hook in _mail_refresh:
        fresh = await hook(session, dedupe_key)
        if fresh is not None:
            return fresh
    return None


def site_key_for(list_key: str) -> str:
    for hook in _site_key_for:
        key = hook(list_key)
        if key is not None:
            return key
    return list_key


def status_query(list_key: str) -> dict[str, str]:
    query: dict[str, str] = {}
    for hook in _status_query:
        query |= hook(list_key)
    return query


def launched_name(list_key: str) -> str | None:
    for hook in _launched_name:
        name = hook(list_key)
        if name is not None:
            return name
    return None


async def unsubscribed(session: AsyncSession, row: ListSubscription) -> None:
    if not _on_unsubscribed and row.list_key.startswith(OWNED_LIST_PREFIXES):
        # No address or id in the log: only that the release could not run.
        logger.warning(
            "Unsubscribe hook missing for an owned list; mail check fails closed"
        )
    for hook in _on_unsubscribed:
        await hook(session, row)


async def mail_still_wanted(session: AsyncSession, dedupe_key: str) -> bool:
    if not _mail_still_wanted and dedupe_key.startswith(OWNED_MAIL_KEY_PREFIXES):
        logger.warning("Send-time check missing for an owned mail; not sending")
        return False
    for hook in _mail_still_wanted:
        if not await hook(session, dedupe_key):
            return False
    return True
