"""Usernames people choose for themselves (#2680).

Rules (owner decision, 4 Dec 2026):

* 3 to 30 characters: lower-case letters, digits, dots and underscores; the first is a
  letter; no two dots in a row. Input is trimmed and lower-cased before it is checked.
* Unique ignoring case (a unique index on ``lower(username)`` is the last word).
* A stored name, and a held one, never starts or ends with whitespace (#2693): every
  write path stores the ``normalise`` form and a CHECK constraint refuses anything
  else. Otherwise a stored ``"alice "`` would not stop someone else choosing ``alice``.
* Reserved words are refused, and so is the ``deleted-`` placeholder form.
* The first choice is free. One self-serve change is allowed within 14 days of the
  first choice; after that only an administrator holding ``user.username.change``
  can change it, through an audited route.
* An old name is held for 90 days so nobody else can take it (``held_username``).
* A deleted account's name, and the names it still held, stay unavailable to everyone
  for 90 days from the deletion (#2685). Only a keyed hash and an expiry are kept
  (``deleted_username_hold``): no user id, no name. The expiry is the Monday
  (00:00 UTC) after the 90 days, so the hold lasts 90 to 97 days and the row shows
  the seven-day window of the deletion, not its day or time. The refusal is the ordinary "isn't
  available" 409. The daily retention purge removes expired holds of both kinds.
  Limit: the audit rows of earlier username changes still name the account (#2692).

Invariants: ``choose_own`` and ``admin_change`` lock the account row, re-read the
state and refuse a deleted account; account deletion takes the same row lock
(``lock_for_deletion``) before it reads the names; ``require_creatable`` guards every create path (only the first-superuser seed
passes ``bootstrap=True``); the support route (``user.username.change`` plus step-up)
refuses the caller's own account and a superuser unless the caller is one; audit rows
mark the names sensitive; ``update_user`` and ``PATCH /auth/users/me`` refuse a rename.
Tests: ``tests/auth/test_usernames.py``, ``tests/auth/test_deleted_username_hold.py``.

Accounts that exist already, and every new sign-up, have ``username_chosen_at`` null:
they keep their name and have one free choice. The server decides; the web app only
mirrors the state.
"""

from __future__ import annotations

import re
import unicodedata
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit
from src.audit.models import AuditEntry
from src.auth import placeholders
from src.auth.models import DeletedUsernameHold, HeldUsername, User
from src.exceptions import AppException
from src.utils.datetime import utc_now
from src.utils.email_hash import hash_username

MIN_LENGTH = 3
MAX_LENGTH = 30
HOLD_DAYS = 90
CHANGE_WINDOW_DAYS = 14
SUGGESTION_COUNT = 5

_FORMAT = re.compile(r"^[a-z][a-z0-9._]{2,29}$")

#: Generic words nobody may choose as the whole name (``me``, ``info``, ``root``).
#: Only the whole name is refused, so ordinary names such as ``mallory.me``,
#: ``tom_help`` or ``ann.hr`` stay available. Look-alikes are folded first.
RESERVED: frozenset[str] = frozenset(
    {
        "abuse",
        "access",
        "account",
        "accounts",
        "airport",
        "anonymous",
        "api",
        "auth",
        "bookings",
        "cms",
        "contact",
        "deleted",
        "docs",
        "events",
        "grenada",
        "help",
        "hr",
        "info",
        "login",
        "logout",
        "mail",
        "mbia",
        "me",
        "null",
        "owner",
        "root",
        "signal",
        "signin",
        "signup",
        "team",
        "undefined",
        "user",
        "users",
        "www",
    }
)

#: Words that pass for staff or the platform. Refused whole and as a dot/underscore
#: part, with trailing digits ignored (``support.team``, ``barrels_support``,
#: ``gms.admin``, ``admin1``).
STAFF_WORDS: frozenset[str] = frozenset(
    {
        "babydoll",
        "elections",
        "gaa",
        "gms",
        "printix",
        "ticketing",
        "supportdesk",
        "weather",
        "admin",
        "administrator",
        "barrels",
        "barrelsgd",
        "billing",
        "finance",
        "helpdesk",
        "hostmaster",
        "moderator",
        "noreply",
        "official",
        "payroll",
        "postmaster",
        "security",
        "staff",
        "stripe",
        "superuser",
        "support",
        "system",
        "webmaster",
        "wipay",
    }
)

#: The long, distinctive subset that may not start or end a name either
#: (``sysadmin``, ``admin_joe``, ``barrelsfan``). Words like ``support`` or
#: ``billing`` are not here: ``supporter`` and ``billingsley`` are ordinary names.
IMPERSONATION: frozenset[str] = frozenset(
    {
        "babydoll",
        "gaa",
        "gms",
        "printix",
        "ticketing",
        "admin",
        "administrator",
        "barrels",
        "barrelsgd",
        "hostmaster",
        "moderator",
        "postmaster",
        "superuser",
        "webmaster",
    }
)

_LOOK_ALIKES = str.maketrans({"0": "o", "3": "e", "5": "s"})
_DIGITS = "0123456789"

UsernameState = Literal["first", "fix", "locked"]

LOCKED_MESSAGE = (
    "Your username can't be changed any more. Contact Barrels support if you need "
    "it changed."
)
FORMAT_MESSAGE = (
    "A username is 3 to 30 characters: lowercase letters, numbers, dots and "
    "underscores. It starts with a letter and has no two dots in a row."
)
UNAVAILABLE_MESSAGE = "That username isn't available. Choose another."
DELETED_MESSAGE = "That account has been deleted."


def strip_format_characters(text: str) -> str:
    """The text in compatibility form (NFKC) without invisible format characters
    (Unicode category Cf: zero-width space and joiners, soft hyphen, word joiner, byte
    order mark, bidirectional marks). They make a name look like another one (#2708)."""
    return "".join(
        char
        for char in unicodedata.normalize("NFKC", text)
        if unicodedata.category(char) != "Cf"
    )


def normalise(raw: str) -> str:
    return strip_format_characters(raw).strip().lower()


def _variants(text: str) -> set[str]:
    """The name as written plus its look-alike readings: 0/o, 3/e, 5/s, 1 as l or i,
    l as i, rn/m and vv/w."""
    folded = text.translate(_LOOK_ALIKES)
    as_l = folded.replace("1", "l")
    found = {text}
    for reading in (as_l, folded.replace("1", "i"), as_l.replace("l", "i")):
        found.add(reading.replace("rn", "m").replace("vv", "w"))
    return found


def is_reserved(name: str) -> bool:
    for variant in _variants(name):
        compact = variant.replace(".", "").replace("_", "")
        bare = compact.rstrip(_DIGITS)
        parts = {p for p in re.split(r"[._]", variant) if p}
        parts |= {p.rstrip(_DIGITS) for p in parts}
        if (
            compact in RESERVED
            or bare in RESERVED
            or compact in STAFF_WORDS
            or parts & STAFF_WORDS
        ):
            return True
        if any(
            compact.startswith(word) or compact.endswith(word) for word in IMPERSONATION
        ):
            return True
    return False


def is_well_formed(name: str) -> bool:
    return bool(_FORMAT.fullmatch(name)) and ".." not in name


def check_rules(name: str) -> None:
    """Raise 422 unless ``name`` (already normalised) follows the format and is not
    reserved. Does not look at the database."""
    if placeholders.is_placeholder_username(name):
        raise AppException("That username can't be used. Choose another.", 422)
    if not is_well_formed(name):
        raise AppException(FORMAT_MESSAGE, 422)
    if is_reserved(name):
        raise AppException(UNAVAILABLE_MESSAGE, 422)


@dataclass(frozen=True)
class ChangeState:
    state: UsernameState
    #: End of the 14-day window while ``state`` is ``fix``; otherwise null.
    change_allowed_until: datetime | None


def change_state(user: User, *, now: datetime | None = None) -> ChangeState:
    now = now or utc_now()
    chosen_at = user.username_chosen_at
    if chosen_at is None:
        return ChangeState("first", None)
    until = chosen_at + timedelta(days=CHANGE_WINDOW_DAYS)
    if user.username_change_count == 0 and now <= until:
        return ChangeState("fix", until)
    return ChangeState("locked", None)


async def _taken_by_other(
    session: AsyncSession, names: set[str], *, user_id: uuid.UUID
) -> set[str]:
    rows = await session.scalars(
        select(func.lower(User.username)).where(
            func.lower(User.username).in_(names), User.id != user_id
        )
    )
    return set(rows)


async def _held_by_other(
    session: AsyncSession, names: set[str], *, user_id: uuid.UUID, now: datetime
) -> set[str]:
    rows = await session.scalars(
        select(HeldUsername.username_lower).where(
            HeldUsername.username_lower.in_(names),
            HeldUsername.held_until > now,
            HeldUsername.user_id != user_id,
        )
    )
    return set(rows)


async def _held_after_deletion(
    session: AsyncSession, names: set[str], *, now: datetime
) -> set[str]:
    """Names a deleted account left behind (#2685). Held from everyone: the row has no
    owner, so not even a new account with the deleted person's email gets it back."""
    by_hash = {hash_username(name): name for name in names}
    rows = await session.scalars(
        select(DeletedUsernameHold.name_hash).where(
            DeletedUsernameHold.name_hash.in_(by_hash),
            DeletedUsernameHold.held_until > now,
        )
    )
    return {by_hash[name_hash] for name_hash in rows}


async def unavailable_names(
    session: AsyncSession, names: set[str], *, user_id: uuid.UUID, now: datetime
) -> set[str]:
    """The subset of ``names`` (lower-case) another account uses or is holding, or a
    deleted account left behind.

    The order matters. A deletion moves a name from the account (and its held names)
    to ``deleted_username_hold`` in one transaction, and each query here sees what is
    committed when it runs. Reading the deleted holds last means a deletion that
    commits between the queries is still seen: the name is never free in between.
    """
    if not names:
        return set()
    taken = await _taken_by_other(session, names, user_id=user_id)
    held = await _held_by_other(session, names, user_id=user_id, now=now)
    return taken | held | await _held_after_deletion(session, names, now=now)


async def _require_available(
    session: AsyncSession, name: str, *, user_id: uuid.UUID, now: datetime
) -> None:
    if await unavailable_names(session, {name}, user_id=user_id, now=now):
        raise AppException(UNAVAILABLE_MESSAGE, 409)


async def _hold_old_name(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    old: str,
    new: str,
    now: datetime,
) -> None:
    """Hold ``old`` for 90 days (not when only the case changed) and release the
    person's own earlier hold on ``new``."""
    new_lower = normalise(new)
    await session.execute(
        delete(HeldUsername).where(
            HeldUsername.user_id == user_id, HeldUsername.username_lower == new_lower
        )
    )
    old_lower = normalise(old)
    if old_lower == new_lower or placeholders.is_placeholder_username(old):
        return
    held_until = now + timedelta(days=HOLD_DAYS)
    # One statement, so two requests holding the same name cannot collide.
    await session.execute(
        pg_insert(HeldUsername)
        .values(
            id=uuid.uuid4(),
            username_lower=old_lower,
            user_id=user_id,
            held_until=held_until,
            created_at=now,
        )
        .on_conflict_do_update(
            index_elements=["username_lower"],
            set_={"user_id": user_id, "held_until": held_until, "created_at": now},
        )
    )


def deleted_hold_until(now: datetime) -> datetime:
    """The first Monday, 00:00 UTC, after ``now`` plus 90 days: the hold lasts more
    than 90 and at most 97 days. Week granularity on purpose: an exact expiry would
    equal the time of the deletion's audit row plus 90 days and point at the account.
    The row still shows which seven-day window the deletion fell in."""
    end = now + timedelta(days=HOLD_DAYS)
    return datetime(end.year, end.month, end.day) + timedelta(days=7 - end.weekday())


async def hold_for_deleted_account(
    session: AsyncSession, *, user: User, now: datetime
) -> None:
    """Keep a deleted account's names unavailable for 90 days (#2685).

    Call inside the deletion's transaction, after ``lock_for_deletion`` and before
    the username becomes the placeholder. The current name and every name the account still holds get a fresh
    90 days from the deletion (the stricter of that and the old hold's own expiry),
    as rows that carry no user id and no readable name. The account's
    ``held_username`` rows are removed, so nothing links those names to it.
    """
    released = await session.execute(
        delete(HeldUsername)
        .where(HeldUsername.user_id == user.id)
        .returning(HeldUsername.username_lower, HeldUsername.held_until)
    )
    names = {name for name, held_until in released.all() if held_until > now}
    names.add(user.username)
    # Trimmed and lower-cased exactly as a claim is (``normalise``), so the hold covers
    # the form a claimant can type. A name from before the format rule can differ from
    # another of the account's names only in case or outer spaces: the set keeps one,
    # because one statement may not write the same row twice.
    names = {normalise(name) for name in names}
    names = {name for name in names if not placeholders.is_placeholder_username(name)}
    if not names:
        return
    held_until = deleted_hold_until(now)
    statement = pg_insert(DeletedUsernameHold).values(
        [
            {"name_hash": name_hash, "held_until": held_until}
            # Sorted, so two deletions writing the same rows lock them in one order.
            for name_hash in sorted({hash_username(name) for name in names})
        ]
    )
    # An expired row for the same name may remain until the purge: keep the later date.
    await session.execute(
        statement.on_conflict_do_update(
            index_elements=["name_hash"],
            set_={
                "held_until": func.greatest(
                    DeletedUsernameHold.held_until, statement.excluded.held_until
                )
            },
        )
    )


async def _audit(
    session: AsyncSession,
    *,
    actor_id: uuid.UUID,
    target_id: uuid.UUID,
    action: str,
    old: str,
    new: str,
    reason: str | None = None,
) -> None:
    audit.set_actor(session, actor_id)
    changes: dict[str, tuple[object, object]] = {"username": (old, new)}
    if reason is not None:
        changes["reason"] = (None, reason)
    await audit.record_change(
        session,
        entity_type="account",
        entity_id=str(target_id),
        record_type="username",
        record_id=str(target_id),
        action=action,
        changes=changes,
        sensitive=frozenset({"username", "reason"}),
    )


REDACTED = "[redacted]"


def redact_username_changes(
    changes: list[dict[str, object]],
) -> tuple[list[dict[str, object]], bool]:
    """The change list with the ``username`` field's old and new values redacted (#2692).

    Returns the new list and whether anything changed, so a second run is a no-op.
    Other fields (the admin's reason) and every other key of an entry stay.
    """
    changed = False
    result: list[dict[str, object]] = []
    for change in changes:
        if change.get("field") == "username" and (
            change.get("old") != REDACTED or change.get("new") != REDACTED
        ):
            change = {**change, "old": REDACTED, "new": REDACTED}
            changed = True
        result.append(change)
    return result, changed


async def redact_audit_names(session: AsyncSession, *, user_id: uuid.UUID) -> int:
    """Replace the names in a deleted account's username audit rows (#2692).

    Covers ``username_chosen``, ``username_changed`` and ``username_admin`` (every
    row of ``record_type="username"`` under the account). The rows, their action,
    actor and time stay. Runs in the deletion's transaction; idempotent.
    """
    rows = await session.execute(
        select(AuditEntry.id, AuditEntry.changes).where(
            AuditEntry.entity_type == "account",
            AuditEntry.entity_id == str(user_id),
            AuditEntry.record_type == "username",
        )
    )
    count = 0
    for entry_id, changes in rows.all():
        redacted, changed = redact_username_changes(list(changes))
        if changed:
            await audit.redact_changes(session, entry_id=entry_id, changes=redacted)
            count += 1
    return count


async def _commit(session: AsyncSession, user: User) -> None:
    try:
        await session.commit()
    except IntegrityError as error:
        # Two people took the same name at the same moment: the unique index decides.
        await session.rollback()
        raise AppException(UNAVAILABLE_MESSAGE, 409) from error
    await session.refresh(user)


async def _lock(session: AsyncSession, user: User, *also: str) -> None:
    """Lock the account row and re-read the fields the decision depends on (the address too: a change that
    committed while this request waited is the one to act on), so two
    requests for the same account are decided one after the other, not on stale state."""
    await session.refresh(
        user,
        attribute_names=[
            "username",
            "username_chosen_at",
            "username_change_count",
            "email",
            *also,
        ],
        with_for_update=True,
    )


async def lock_for_deletion(session: AsyncSession, user: User) -> None:
    """The row lock ``choose_own`` and ``admin_change`` take, for account deletion
    (#2685): a rename in flight finishes first and its new name and new hold are
    then read, and a rename that arrives later waits and is refused. The person's own
    names are read again too: the deletion looks for them in what others typed."""
    await _lock(
        session, user, "first_name", "middle_name", "last_name", "preferred_name"
    )


def _refuse_deleted(user: User) -> None:
    """After the lock: the account may have been deleted while this request waited."""
    if placeholders.is_placeholder_username(user.username):
        raise AppException(DELETED_MESSAGE, 409)


async def require_creatable(
    session: AsyncSession, raw: str, *, bootstrap: bool = False
) -> str:
    """Check a username for a new account (sign-up paths, staff create, activation) and
    return the stored form. Same rules as a choice: format, reserved words, held names
    and case-insensitive clashes. ``bootstrap`` (the first superuser seed only) skips
    the format and reserved checks, never the held-name and clash checks."""
    name = normalise(raw)
    if placeholders.is_placeholder_username(name):
        raise AppException("That username can't be used. Choose another.", 422)
    if not bootstrap:
        check_rules(name)
    await _require_available(session, name, user_id=uuid.uuid4(), now=utc_now())
    return name


async def choose_own(*, session: AsyncSession, user: User, raw: str) -> User:
    """The person's own choice: the free first one, or the one fix inside 14 days."""
    name = normalise(raw)
    check_rules(name)
    await _lock(session, user)
    _refuse_deleted(user)
    now = utc_now()
    state = change_state(user, now=now)
    if state.state == "locked":
        raise AppException(LOCKED_MESSAGE, 403)
    user_id, old = user.id, user.username
    if name == old and state.state == "fix":
        return user
    if name != old:
        await _require_available(session, name, user_id=user_id, now=now)
        await _hold_old_name(session, user_id=user_id, old=old, new=name, now=now)
        user.username = name
    if state.state == "first":
        user.username_chosen_at = now
        action = "username_chosen"
    else:
        user.username_change_count += 1
        action = "username_changed"
    session.add(user)
    await _audit(
        session, actor_id=user_id, target_id=user_id, action=action, old=old, new=name
    )
    await _commit(session, user)
    return user


async def admin_change(
    *, session: AsyncSession, actor: User, user: User, raw: str, reason: str
) -> User:
    """Support's change: no window, always counted, audited with the reason."""
    name = normalise(raw)
    check_rules(name)
    _refuse_deleted(user)
    await _lock(session, user)
    _refuse_deleted(user)
    now = utc_now()
    old = user.username
    if name == old:
        raise AppException("That is already this person's username.", 409)
    user_id = user.id
    await _require_available(session, name, user_id=user_id, now=now)
    await _hold_old_name(session, user_id=user_id, old=old, new=name, now=now)
    user.username = name
    if user.username_chosen_at is None:
        user.username_chosen_at = now
    user.username_change_count += 1
    session.add(user)
    await _audit(
        session,
        actor_id=actor.id,
        target_id=user_id,
        action="username_admin",
        old=old,
        new=name,
        reason=reason,
    )
    await _commit(session, user)
    return user


def _slug(value: str | None) -> str:
    return re.sub(r"[^a-z0-9]", "", (value or "").lower())


def _candidates(user: User) -> list[str]:
    first, last = _slug(user.first_name), _slug(user.last_name)
    local = _slug(user.email.split("@", 1)[0])
    raw: list[str] = []
    if first and last:
        raw += [
            f"{first}.{last}",
            f"{first}{last}",
            f"{first}_{last}",
            f"{first[0]}{last}",
            f"{last}.{first}",
        ]
    raw += [base for base in (first, local) if base]
    for base in (f"{first}.{last}" if first and last else "", first or local):
        if base:
            raw += [f"{base}{number}" for number in (1, 7, 23, 99)]
    seen: list[str] = []
    for candidate in raw:
        name = candidate[:MAX_LENGTH]
        if name not in seen and is_well_formed(name) and not is_reserved(name):
            seen.append(name)
    return seen


async def suggestions(session: AsyncSession, user: User) -> list[str]:
    """Up to five valid names built from the person's name, free right now."""
    now = utc_now()
    candidates = _candidates(user)
    blocked = await unavailable_names(
        session, set(candidates), user_id=user.id, now=now
    )
    free = [name for name in candidates if name not in blocked]
    return free[:SUGGESTION_COUNT]
