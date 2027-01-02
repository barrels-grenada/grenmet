"""Double opt-in mailing-list subscriptions.

Public callers never learn whether an address is already known: ``subscribe``
returns the same acknowledgement for new, pending, confirmed, unsubscribed and
suppressed addresses. Emails go through the notifications outbox.
"""

import logging
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qs, urlencode, urlsplit

import jwt
from jwt.exceptions import InvalidTokenError
from sqlalchemy import exists, func, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from src import email_layout
from src.auth import signed_jwt
from src.auth.closure_models import AccountClosure
from src.auth.models import User
from src.config import settings
from src.email_config import email_settings
from src.exceptions import AppValidationError
from src.notifications import service as notification_service
from src.organisations import sites
from src.utils.datetime import utc_now
from src.utils.email_hash import hash_email

from . import list_hooks, transitions
from .config import subscriptions_settings
from .constants import (
    CAP_ALERTS_LIST_KEY,
    CONFIRM_PURPOSE,
    CONFIRMATION_TEMPLATE,
    MAILING_LISTS,
    NEWSLETTER_PREFERENCES_PATH,
    UNSUBSCRIBE_PURPOSE,
    MailingList,
)
from .exceptions import SubscriptionLinkInvalidError
from .models import ListSubscription, SubscriptionStatus

logger = logging.getLogger(__name__)

ACCEPTED_MESSAGE = (
    "If this address can be subscribed, we have sent a confirmation email. "
    "Follow the link in it to finish."
)


# ── Tokens (stateless, signed with the app secret) ───────────────────────────


def _make_token(
    *, subscription_id: uuid.UUID, purpose: str, ttl: timedelta | None
) -> str:
    # ``typ`` keeps these links from ever passing as an access token (#2185).
    claims: dict[str, object] = {
        "sub": str(subscription_id),
        "purpose": purpose,
        "typ": "subscription",
    }
    now = datetime.now(UTC)
    if ttl is not None:
        claims["exp"] = now + ttl
    claims["sent"] = now.timestamp()  # read by ``_sent_after``
    return signed_jwt.sign(claims)


def _verify_token(token: str, *, verify_exp: bool = True) -> dict[str, Any]:
    return signed_jwt.verify(
        token,
        typ="subscription",
        audience=lambda _: signed_jwt.SUBSCRIPTION_AUDIENCE,
        # Links sent before #2185 have no ``typ``.
        current_types=("subscription", None),
        verify_exp=verify_exp,
    )


def _read_token(token: str, *, purpose: str) -> uuid.UUID | None:
    """Subscription id named by a valid token of this purpose, else None.

    An expired token raises ``jwt.ExpiredSignatureError`` so the caller can say
    "expired" instead of "invalid"."""
    try:
        claims = _verify_token(token)
        if claims.get("purpose") != purpose:
            return None
        return uuid.UUID(str(claims["sub"]))
    except jwt.ExpiredSignatureError:
        raise
    except InvalidTokenError, KeyError, ValueError:
        return None


def _sent_after(token: str, moment: datetime) -> bool:
    """Whether a valid link was made after ``moment`` (UTC, without a zone). One without
    the claim is older than every sign-up it could be compared with."""
    sent = _verify_token(token).get("sent")
    return (
        isinstance(sent, int | float) and sent >= moment.replace(tzinfo=UTC).timestamp()
    )


def _unverified_subscription_id(token: str, *, purpose: str) -> uuid.UUID | None:
    """Subscription id of an expired token of this purpose, to find its list only."""
    try:
        claims = _verify_token(token, verify_exp=False)
        if claims.get("purpose") != purpose:
            return None
        return uuid.UUID(str(claims["sub"]))
    except InvalidTokenError, KeyError, ValueError:
        return None


# ── Links ────────────────────────────────────────────────────────────────────


def _api_base() -> str:
    base = (
        subscriptions_settings.SUBSCRIPTIONS_API_BASE_URL
        or (str(settings.API_BASE_URL) if settings.API_BASE_URL else None)
        or "http://localhost:8000"
    )
    return f"{base.rstrip('/')}{settings.API_V1_STR}"


def _action_link(action: str, token: str) -> str:
    return f"{_api_base()}/subscriptions/{action}?{urlencode({'token': token})}"


def _site_url(list_key: str | None) -> str:
    sites = subscriptions_settings.SUBSCRIPTIONS_SITE_URLS
    key = list_hooks.site_key_for(list_key or "")
    base = sites.get(key) or next(iter(sites.values()), "")
    return base.rstrip("/")


def site_url(list_key: str | None) -> str:
    """Public site origin of a list (no trailing slash); only configured origins."""
    return _site_url(list_key)


def unsubscribe_link(subscription_id: uuid.UUID) -> str:
    """Signed one-click unsubscribe link for one subscription row."""
    return _action_link(
        "unsubscribe",
        _make_token(
            subscription_id=subscription_id, purpose=UNSUBSCRIBE_PURPOSE, ttl=None
        ),
    )


async def site_url_for(session: AsyncSession, list_key: str | None) -> str:
    """Public origin of a list: its public site's ``site_url`` (ADR-0025 N1), else
    the deprecated ``SUBSCRIPTIONS_SITE_URLS`` setting. Only configured origins."""
    if list_key:
        site = await sites.resolve_public_site(
            session, list_hooks.site_key_for(list_key)
        )
        if site is not None and site.site_url:
            return site.site_url.rstrip("/")
    return _site_url(list_key)


async def _status_url(session: AsyncSession, list_key: str | None, result: str) -> str:
    """The site's status page. A notify-me list also names its kind and app id
    (``list=app-open&app=<id>``) so the page can name the app (#2645)."""
    base = await site_url_for(session, list_key)
    query = {"result": result}
    if list_key:
        query |= list_hooks.status_query(list_key)
    return f"{base}/subscribe/status?{urlencode(query)}"


# ── Subscribe ────────────────────────────────────────────────────────────────


async def subscribe(
    *,
    session: AsyncSession,
    list_key: str,
    email: str,
    list_name: str | None = None,
) -> None:
    """Record a pending subscription and queue the confirmation email.

    ``list_name`` comes from a public site (``org.public_site``); without it the
    list must be one of ``MAILING_LISTS``."""
    mailing_list = MAILING_LISTS.get(list_key)
    if list_name is not None:
        mailing_list = MailingList(key=list_key, name=list_name)
    if mailing_list is None:
        raise AppValidationError("Unknown mailing list")
    email = notification_service.normalise_email(email)

    if await notification_service.is_suppressed(session=session, email=email):
        logger.info("Subscription skipped: address suppressed")
        return

    now = utc_now()
    address_hash = hash_email(email)
    await session.execute(
        pg_insert(ListSubscription)
        .values(
            id=uuid.uuid4(),
            list_key=list_key,
            email=email,
            email_hash=address_hash,
            status=SubscriptionStatus.PENDING.value,
            requested_at=now,
            created_at=now,
            updated_at=now,
        )
        .on_conflict_do_nothing()
    )
    row = await session.scalar(
        select(ListSubscription)
        .where(
            ListSubscription.list_key == list_key,
            or_(
                ListSubscription.email_hash == address_hash,
                ListSubscription.email == email,
            ),
        )
        .with_for_update()
    )
    if row is None:  # pragma: no cover - the insert above guarantees a row
        return
    if row.email_hash is None:  # legacy row: hash it on first contact
        row.email_hash = address_hash

    closed_at = await _closed_since(session, row)
    if row.status == SubscriptionStatus.CONFIRMED.value and closed_at is None:
        await session.commit()
        return
    if closed_at is not None and row.status == SubscriptionStatus.PENDING.value:
        row.requested_at = now
    if row.status == SubscriptionStatus.UNSUBSCRIBED.value:
        # A fresh request is fresh consent: start the double opt-in again.
        row.email = email  # plaintext was dropped on unsubscribe; needed to send
        transitions.move_subscription(row, "resubscribe")
        row.requested_at = now
        row.confirmed_at = None
        row.last_confirmation_sent_at = None
    resend_after = timedelta(
        minutes=subscriptions_settings.SUBSCRIPTIONS_RESEND_MINUTES
    )
    if (
        row.last_confirmation_sent_at is not None
        # One sent before the closing does not count: this sign-up is a new one.
        and (closed_at is None or row.last_confirmation_sent_at > closed_at)
        and now - row.last_confirmation_sent_at < resend_after
    ):
        await session.commit()
        return

    confirm_ttl = timedelta(days=subscriptions_settings.SUBSCRIPTIONS_CONFIRM_TTL_DAYS)
    notification_service.enqueue_email(
        session=session,
        to_email=email,
        subject=f"Confirm your subscription to {mailing_list.name}",
        transactional=False,
        template=CONFIRMATION_TEMPLATE,
        kind="requested",
        props={
            "projectName": email_settings.PROJECT_NAME,
            "listName": mailing_list.name,
            "accent": mailing_list.accent,
            "confirmLink": _action_link(
                "confirm",
                _make_token(
                    subscription_id=row.id, purpose=CONFIRM_PURPOSE, ttl=confirm_ttl
                ),
            ),
            "unsubscribeLink": _action_link(
                "unsubscribe",
                _make_token(
                    subscription_id=row.id, purpose=UNSUBSCRIBE_PURPOSE, ttl=None
                ),
            ),
        },
    )
    row.last_confirmation_sent_at = now
    row.updated_at = now
    await session.commit()
    logger.info("Subscription confirmation queued", extra={"list_key": list_key})


# ── Confirm / unsubscribe ────────────────────────────────────────────────────


async def confirm(*, session: AsyncSession, token: str) -> str:
    """Confirm the subscription named by the token. Returns the redirect URL.

    An expired link answers ``result=expired`` (the page says to sign up again)
    and confirms nothing."""
    try:
        subscription_id = _read_token(token, purpose=CONFIRM_PURPOSE)
    except jwt.ExpiredSignatureError:
        expired_id = _unverified_subscription_id(token, purpose=CONFIRM_PURPOSE)
        expired_row = (
            await session.get(ListSubscription, expired_id) if expired_id else None
        )
        return await _status_url(
            session, expired_row.list_key if expired_row else None, "expired"
        )
    row = (
        # Locked: the deletion of a closed account may be ending this row.
        await session.get(
            ListSubscription,
            subscription_id,
            with_for_update=True,
            populate_existing=True,
        )
        if subscription_id
        else None
    )
    if row is None or row.status == SubscriptionStatus.UNSUBSCRIBED.value:
        return await _status_url(session, row.list_key if row else None, "invalid")
    pending = row.status == SubscriptionStatus.PENDING.value
    if (
        pending
        # Confirmed before, and put back to waiting by the deletion of the account.
        and row.confirmed_at is not None
        and not _sent_after(token, row.requested_at)
    ):
        return await _status_url(session, row.list_key, "expired")
    now = utc_now()
    closed_at = await _closed_since(session, row)
    # Somebody on the list already asked again only with a link sent since; the link of
    # the first sign-up may be opened twice.
    asked_again = closed_at is not None and (pending or _sent_after(token, closed_at))
    if asked_again:
        # Dated from the link itself where that is still after the closing, so the
        # unsubscribe link of the same mail goes on working.
        made = _sent_moment(token)
        row.requested_at = made if made and closed_at and made > closed_at else now
    if pending:
        transitions.move_subscription(row, "confirm")
        row.confirmed_at = now
        asked_again = True
    if asked_again:
        row.updated_at = now
        await session.commit()
    return await _status_url(session, row.list_key, "confirmed")


async def _mark_unsubscribed(
    session: AsyncSession, row: ListSubscription, now: datetime
) -> None:
    """Unsubscribe a row and drop its plaintext address, keeping only the hash. A
    legacy row whose hash a sibling in the same list already holds keeps no hash (#2237)."""
    if row.email_hash is None and row.email is not None:
        row.email_hash = await _hash_unless_taken(session, row)
    transitions.move_subscription(row, "unsubscribe")
    row.unsubscribed_at = now
    row.updated_at = now
    row.email = None
    # A queued "now open" mail of this row must not go out (#2495): the
    # app_waitlists module installs this hook.
    await list_hooks.unsubscribed(session, row)


#: How far apart a row's two dates may be while it is still on its first sign-up.
FIRST_SIGN_UP_MARGIN = timedelta(minutes=1)

ALERTS_STOPPED_KEY_PREFIX = "alerts-stopped:"


def _sent_moment(token: str) -> datetime | None:
    """When a valid link was made (UTC, without a zone), if it says."""
    sent = _verify_token(token).get("sent")
    if not isinstance(sent, int | float):
        return None
    return datetime.fromtimestamp(sent, UTC).replace(tzinfo=None)


def _link_acts_on(token: str, row: ListSubscription) -> bool:
    """Whether a valid unsubscribe link may act on ``row``: one made since that
    sign-up began.

    A row is reused when the address signs up again, and a link in an older mail
    belongs to the earlier subscription. This holds for the row the link names and
    for every other list it reaches through the preferences."""
    claims = _verify_token(token)
    if "sent" in claims:
        return _sent_after(token, row.requested_at)
    # Mailed before links said when they were made, so it cannot be dated against
    # another sign-up: good for its own row, while that is on its first one.
    return (
        claims.get("sub") == str(row.id)
        and row.requested_at <= row.created_at + FIRST_SIGN_UP_MARGIN
        and (
            row.unsubscribed_at is None or row.status == SubscriptionStatus.UNSUBSCRIBED
        )
    )


async def _locked_row(
    session: AsyncSession, row_id: uuid.UUID
) -> ListSubscription | None:
    """The row as it is now, held until the commit. A stop must decide on this: a
    sign-up or confirmation of the same row may be committing."""
    return await session.get(
        ListSubscription, row_id, with_for_update=True, populate_existing=True
    )


async def _unsubscribe_row(
    session: AsyncSession, token: str, *, lock: bool = False
) -> ListSubscription | None:
    subscription_id = _read_token(token, purpose=UNSUBSCRIBE_PURPOSE)
    if subscription_id is None:
        return None
    row = (
        await _locked_row(session, subscription_id)
        if lock
        else await session.get(ListSubscription, subscription_id)
    )
    return row if row is not None and _link_acts_on(token, row) else None


async def _stop_by_link(
    session: AsyncSession, row: ListSubscription, now: datetime
) -> None:
    """Unsubscribe from an emailed link. A reader who stops weather warnings is told,
    once per sign-up, so a stop they did not mean can be put right. The stop stands
    even when the note cannot be queued."""
    email = (
        row.email
        if row.list_key == CAP_ALERTS_LIST_KEY
        and row.status == SubscriptionStatus.CONFIRMED.value
        else None
    )
    await _mark_unsubscribed(session, row, now)
    if email is None:
        return
    row_id = row.id
    try:
        async with session.begin_nested():
            await _queue_stopped_note(session, row, email)
    except Exception:
        logger.exception(
            "Warnings-stopped note not queued", extra={"target_id": str(row_id)}
        )


async def _queue_stopped_note(
    session: AsyncSession, row: ListSubscription, email: str
) -> None:
    list_name = await _list_name(session, row.list_key)
    base = await site_url_for(session, row.list_key)
    subject = f"You no longer get {list_name}"
    await notification_service.enqueue_email_once(
        session=session,
        to_email=email,
        subject=subject,
        dedupe_key=(
            f"{ALERTS_STOPPED_KEY_PREFIX}{row.id}:{row.requested_at.isoformat()}"
        ),
        template=email_layout.CARD_TEMPLATE,
        props=email_layout.to_props(
            email_layout.EmailCard(
                subject=subject,
                eyebrow="Grenada Meteorological Service",
                title=subject,
                paragraphs=(
                    "This address was removed from weather warning emails by an "
                    "unsubscribe link.",
                    "If that was not you, or you want the warnings again, sign up "
                    "below.",
                ),
                primary=email_layout.Action(
                    "Sign up again", f"{base}/alerts/get-alerts"
                ),
            )
        ),
    )


async def renewed_unsubscribe_link(session: AsyncSession, link: str) -> str | None:
    """A current link in place of one in a queued mail that no longer acts, because
    the reader signed up again while the mail waited. None to keep it as it is."""
    token = parse_qs(urlsplit(link).query).get("token", [""])[0]
    try:
        subscription_id = _read_token(token, purpose=UNSUBSCRIBE_PURPOSE)
    except jwt.ExpiredSignatureError:
        return None
    if subscription_id is None:
        return None
    row = await session.get(ListSubscription, subscription_id, populate_existing=True)
    if row is None or _link_acts_on(token, row):
        return None
    if NEWSLETTER_PREFERENCES_PATH in link:
        return preferences_link(link.split(NEWSLETTER_PREFERENCES_PATH)[0], row.id)
    return unsubscribe_link(row.id)


async def stopped_note_wanted(session: AsyncSession, dedupe_key: str) -> bool:
    """Asked at send time: a reader who is confirmed again needs no note. A sign-up
    still waiting does not count, since anybody can type an address."""
    name = dedupe_key.removeprefix(ALERTS_STOPPED_KEY_PREFIX).partition(":")[0]
    try:
        row_id = uuid.UUID(name)
    except ValueError:
        return True
    row = await session.get(ListSubscription, row_id, populate_existing=True)
    return row is None or row.status != SubscriptionStatus.CONFIRMED.value


async def _list_name(session: AsyncSession, list_key: str) -> str:
    mailing_list = MAILING_LISTS.get(list_key)
    if mailing_list is not None:
        return mailing_list.name
    # A notify list of an app that has launched keeps its name (#2495).
    launched = list_hooks.launched_name(list_key)
    if launched is not None:
        return launched
    site = await sites.resolve_public_site(session, list_key)
    return site.name if site is not None else list_key


def unsubscribe_confirm_url(token: str) -> str:
    """Confirmation page for an unsubscribe token. Opening it changes nothing."""
    return (
        f"{_api_base()}/subscriptions/unsubscribe/confirm?{urlencode({'token': token})}"
    )


def unsubscribe_action_url(token: str) -> str:
    """Where the confirmation page posts, and the one-click target in mail headers."""
    return _action_link("unsubscribe", token)


async def unsubscribe_context(*, session: AsyncSession, token: str) -> str | None:
    """Name of the list an unsubscribe token belongs to; changes nothing.

    None for a token that is missing, forged, expired or of another purpose."""
    row = await _unsubscribe_row(session, token)
    if row is None:
        return None
    return await _list_name(session, row.list_key)


async def unsubscribe(*, session: AsyncSession, token: str) -> str | None:
    """Unsubscribe the address named by the token (POST only).

    Returns the list name, or None for an invalid token. Repeating it is harmless."""
    row = await _unsubscribe_row(session, token, lock=True)
    if row is None:
        return None
    if row.status != SubscriptionStatus.UNSUBSCRIBED.value:
        await _stop_by_link(session, row, utc_now())
        await session.commit()
    return await _list_name(session, row.list_key)


def pending_expiry_cutoff(now: datetime) -> datetime:
    """Unconfirmed rows whose newest confirmation link lapsed before this are expired.

    The retention purge deletes them. A link lives ``SUBSCRIPTIONS_CONFIRM_TTL_DAYS``
    from the time it was sent."""
    return now - timedelta(days=subscriptions_settings.SUBSCRIPTIONS_CONFIRM_TTL_DAYS)


# ── Preferences (ADR-0052): the lists behind one emailed link ───────────────


async def _address_rows(
    session: AsyncSession,
    *,
    email_hash: str | None,
    email: str | None,
    confirmed_only: bool,
) -> list[ListSubscription]:
    """Rows of one address on any list. Matches the keyed hash or legacy plaintext.

    Takes the two address fields by value: callers commit in between, and an
    expired ORM row cannot be read again inside the async session."""
    matches = []
    if email_hash:
        matches.append(ListSubscription.email_hash == email_hash)
    if email:
        matches.append(ListSubscription.email == email)
    if not matches:
        return []
    conditions = [or_(*matches)]
    if confirmed_only:
        conditions.append(ListSubscription.status == SubscriptionStatus.CONFIRMED.value)
    rows = await session.scalars(select(ListSubscription).where(*conditions))
    return list(rows.all())


async def _preference_lists(
    session: AsyncSession, *, token: str, email_hash: str | None, email: str | None
) -> list[dict[str, str]]:
    rows = await _address_rows(
        session, email_hash=email_hash, email=email, confirmed_only=True
    )
    lists = [
        {"list_key": row.list_key, "list_name": await _list_name(session, row.list_key)}
        for row in rows
        if _link_acts_on(token, row)
    ]
    return sorted(lists, key=lambda item: item["list_name"])


async def _token_row(session: AsyncSession, token: str) -> ListSubscription:
    """The row an unsubscribe-purpose token names; raises when it names none."""
    row = await _unsubscribe_row(session, token)
    if row is None:
        raise SubscriptionLinkInvalidError()
    return row


async def preferences(*, session: AsyncSession, token: str) -> list[dict[str, str]]:
    """Confirmed lists of the address named by the token (read only)."""
    row = await _token_row(session, token)
    return await _preference_lists(
        session, token=token, email_hash=row.email_hash, email=row.email
    )


async def unsubscribe_one_list(
    *, session: AsyncSession, token: str, list_key: str
) -> list[dict[str, str]]:
    """Stop one list of the token's address. Other lists and addresses are untouched.

    An address that is not on ``list_key`` changes nothing, so the reply does not
    reveal anything about other lists. Returns the lists still confirmed."""
    token_row = await _token_row(session, token)
    email_hash, email = token_row.email_hash, token_row.email
    now = utc_now()
    for row in await _address_rows(
        session, email_hash=email_hash, email=email, confirmed_only=True
    ):
        if row.list_key != list_key:
            continue
        held = await _locked_row(session, row.id)
        if (
            held is not None
            and held.status == SubscriptionStatus.CONFIRMED.value
            and _link_acts_on(token, held)
        ):
            await _stop_by_link(session, held, now)
    await session.commit()
    return await _preference_lists(
        session, token=token, email_hash=email_hash, email=email
    )


def preferences_link(base: str, subscription_id: uuid.UUID) -> str:
    """Preferences page under a list's site origin, with that row's signed token."""
    token = _make_token(
        subscription_id=subscription_id, purpose=UNSUBSCRIBE_PURPOSE, ttl=None
    )
    return f"{base}{NEWSLETTER_PREFERENCES_PATH}?{urlencode({'token': token})}"


async def preferences_url(
    session: AsyncSession, list_key: str, subscription_id: uuid.UUID
) -> str:
    """Preferences link for one row (one database lookup for the origin)."""
    return preferences_link(await site_url_for(session, list_key), subscription_id)


async def _hash_unless_taken(
    session: AsyncSession, row: ListSubscription
) -> str | None:
    """The hash of a legacy row's plaintext, or None when another row in the same list
    already holds that hash (unique on ``list_key, email_hash``). The other row keeps
    the consent proof; the legacy row keeps its dates and only loses its plaintext."""
    assert row.email is not None
    address_hash = hash_email(row.email)
    taken = await session.scalar(
        select(ListSubscription.id).where(
            ListSubscription.list_key == row.list_key,
            ListSubscription.email_hash == address_hash,
            ListSubscription.id != row.id,
        )
    )
    return None if taken is not None else address_hash


def paused_for_closed_account() -> Any:
    """SQL condition on ``ListSubscription``: its reader closed their account after
    joining, and can still restore it (#5140). Optional mail waits; the row stays for a
    restore. Weather warnings never ask this: they go to whoever signed up for them."""
    return exists().where(
        AccountClosure.ended_at.is_(None),
        User.id == AccountClosure.user_id,
        func.lower(User.email) == func.lower(func.trim(ListSubscription.email)),
        ListSubscription.requested_at <= AccountClosure.closed_at,
    )


async def _closed_since(
    session: AsyncSession, row: ListSubscription
) -> datetime | None:
    """When this row's reader closed their account, if that is still open and the row
    is older. Its deletion ends such a row, so whoever signs up for it now, and proves
    the mailbox, gets a new date (#5140): nobody loses warnings they asked for again."""
    if row.email is None:
        return None
    closed_at: datetime | None = await session.scalar(
        select(AccountClosure.closed_at)
        .join(User, User.id == AccountClosure.user_id)
        .where(
            AccountClosure.ended_at.is_(None),
            func.lower(User.email) == row.email.strip().lower(),
            AccountClosure.closed_at >= row.requested_at,
        )
        .limit(1)
    )
    return closed_at


async def waits_for_closed_account(session: AsyncSession, row_id: uuid.UUID) -> bool:
    found = await session.scalar(
        select(ListSubscription.id).where(
            ListSubscription.id == row_id, paused_for_closed_account()
        )
    )
    return found is not None


async def erase_for_deleted_account(
    session: AsyncSession, *, email: str, asked_before: datetime | None = None
) -> int:
    """End every mailing-list subscription of a deleted account's address (#1629,
    owner decision 29 Nov 2026). Runs in the caller's transaction; does not commit.

    A pending row is deleted: it was never confirmed, so there is no consent to
    prove. A confirmed row is unsubscribed the normal way, which drops the plaintext
    address and keeps only ``email_hash`` as the consent record. An unsubscribed row
    is not unsubscribed again: a legacy one that still holds plaintext is hashed and
    cleared, and its dates stay as they are (#2093). When a sibling row in the same
    list already holds that hash, the legacy row is cleared without a hash rather than
    deleted, so its dates survive and the deletion transaction does not fail (#2237).
    A row already clean is left alone. With ``asked_before``, so is a row requested after
    that moment. A confirmed row whose reader signed up again since, and has not followed
    the new link yet, waits for it as a pending one: anybody can type an address, but the
    link in that mail must still work. Returns the number of rows changed."""
    clean = notification_service.normalise_email(email)
    address_hash = hash_email(clean)
    rows = (
        await session.scalars(
            select(ListSubscription)
            .where(
                or_(
                    ListSubscription.email_hash == address_hash,
                    # Legacy rows may predate the hash and normalisation.
                    func.lower(func.trim(ListSubscription.email)) == clean,
                ),
                *(
                    ()
                    if asked_before is None
                    else (ListSubscription.requested_at <= asked_before,)
                ),
            )
            .with_for_update()
        )
    ).all()
    now = utc_now()
    changed = 0
    # Pending rows go first and are flushed, so the hash checks below only see rows
    # that survive the sweep (a deleted pending row must not keep a hash, #2237).
    for row in rows:
        if row.status == SubscriptionStatus.PENDING.value:
            await session.delete(row)
            changed += 1
    await session.flush()
    # The session has autoflush off: flush after each row, so the next collision check
    # sees the hash this row just took (two case variants must not share one).
    for row in rows:
        if row.status == SubscriptionStatus.PENDING.value:
            continue
        if row.status == SubscriptionStatus.UNSUBSCRIBED.value:
            if row.email is not None:
                if row.email_hash is None:
                    row.email_hash = await _hash_unless_taken(session, row)
                row.email = None
                changed += 1
        elif (
            asked_before is not None
            and row.last_confirmation_sent_at is not None
            and row.last_confirmation_sent_at > asked_before
        ):
            transitions.move_subscription(row, "ask_again")
            # ``confirmed_at`` stays: it tells ``confirm`` that older links are spent.
            row.requested_at = row.last_confirmation_sent_at
            row.updated_at = now
            changed += 1
        else:
            await _mark_unsubscribed(session, row, now)
            changed += 1
        await session.flush()
    return changed


async def confirm_verified(
    session: AsyncSession, *, list_key: str, email: str
) -> SubscriptionStatus | None:
    """Put an address on a list as confirmed, because its mailbox was just proven by a
    sign-in code or link (#3976): that proof is the double opt-in, so no mail is sent.

    Runs in the caller's transaction and does not commit. A suppressed address is
    skipped (returns None). An unsubscribed row starts again, as a fresh request is
    fresh consent; a confirmed row is left as it is."""
    if list_key not in MAILING_LISTS:
        raise AppValidationError("Unknown mailing list")
    clean = notification_service.normalise_email(email)
    if await notification_service.is_suppressed(session=session, email=clean):
        return None
    now = utc_now()
    address_hash = hash_email(clean)
    await session.execute(
        pg_insert(ListSubscription)
        .values(
            id=uuid.uuid4(),
            list_key=list_key,
            email=clean,
            email_hash=address_hash,
            status=SubscriptionStatus.PENDING.value,
            requested_at=now,
            created_at=now,
            updated_at=now,
        )
        .on_conflict_do_nothing()
    )
    row = await session.scalar(
        select(ListSubscription)
        .where(
            ListSubscription.list_key == list_key,
            or_(
                ListSubscription.email_hash == address_hash,
                ListSubscription.email == clean,
            ),
        )
        .with_for_update()
    )
    if row is None:  # pragma: no cover - the insert above guarantees a row
        return None
    if row.email_hash is None:
        row.email_hash = address_hash
    if await _closed_since(session, row) is not None:
        row.requested_at = now
        row.updated_at = now
    if row.status == SubscriptionStatus.CONFIRMED.value:
        return SubscriptionStatus.CONFIRMED
    if row.status == SubscriptionStatus.UNSUBSCRIBED.value:
        row.email = clean  # plaintext was dropped on unsubscribe; needed to send
        transitions.move_subscription(row, "resubscribe")
        row.requested_at = now
    transitions.move_subscription(row, "confirm")
    row.confirmed_at = now
    row.updated_at = now
    return SubscriptionStatus.CONFIRMED


async def address_status(
    session: AsyncSession, *, list_key: str, email: str
) -> SubscriptionStatus | None:
    """Where one address stands on one list (the signed-in person's own address)."""
    clean = notification_service.normalise_email(email)
    row = await session.scalar(
        select(ListSubscription).where(
            ListSubscription.list_key == list_key,
            or_(
                ListSubscription.email_hash == hash_email(clean),
                ListSubscription.email == clean,
            ),
        )
    )
    return None if row is None else SubscriptionStatus(row.status)


async def opt_out(session: AsyncSession, *, list_key: str, email: str) -> None:
    """Stop one list for the signed-in person's own address: a confirmed row is
    unsubscribed. A pending row is left alone: it never consented and is mailed
    nothing, and deleting it would let opting out and in again reset the resend guard
    and send the confirmation mail again. Commits."""
    clean = notification_service.normalise_email(email)
    row = await session.scalar(
        select(ListSubscription)
        .where(
            ListSubscription.list_key == list_key,
            or_(
                ListSubscription.email_hash == hash_email(clean),
                ListSubscription.email == clean,
            ),
        )
        .with_for_update()
    )
    if row is None or row.status != SubscriptionStatus.CONFIRMED.value:
        return
    await _mark_unsubscribed(session, row, utc_now())
    await session.commit()


# ── Notify lists: reads and marks for a module that owns a family of lists ───


@dataclass(frozen=True)
class SendCounts:
    to_send: int
    already_sent: int
    suppressed: int
    set_aside_suppressed: int
    set_aside_deduped: int


def _confirmed_on(list_key: str) -> tuple[Any, ...]:
    return (
        ListSubscription.list_key == list_key,
        ListSubscription.status == SubscriptionStatus.CONFIRMED.value,
        ListSubscription.email.is_not(None),
    )


async def confirmed_rows(
    session: AsyncSession, list_key: str
) -> list[ListSubscription]:
    """Confirmed rows of one list, oldest confirmation first (read only)."""
    rows = await session.scalars(
        select(ListSubscription)
        .where(
            ListSubscription.list_key == list_key,
            ListSubscription.status == SubscriptionStatus.CONFIRMED.value,
        )
        .order_by(ListSubscription.confirmed_at, ListSubscription.id)
    )
    return list(rows)


async def send_counts(session: AsyncSession, list_key: str) -> SendCounts:
    """What a send to one list would do, read only: confirmed rows with an address,
    split by the notified and set-aside markers and by current suppression."""
    suppressed = or_(
        notification_service.suppressed_address(
            ListSubscription.email_hash, ListSubscription.email
        ),
        paused_for_closed_account(),
    )
    unsent = (
        ListSubscription.notified_at.is_(None),
        ListSubscription.set_aside.is_(None),
    )
    row = (
        await session.execute(
            select(
                func.count(ListSubscription.id)
                .filter(*unsent, ~suppressed)
                .label("to_send"),
                func.count(ListSubscription.id)
                .filter(ListSubscription.notified_at.is_not(None))
                .label("already_sent"),
                func.count(ListSubscription.id)
                .filter(*unsent, suppressed)
                .label("suppressed"),
                func.count(ListSubscription.id)
                .filter(ListSubscription.set_aside == "suppressed")
                .label("set_aside_suppressed"),
                func.count(ListSubscription.id)
                .filter(ListSubscription.set_aside == "deduped")
                .label("set_aside_deduped"),
            ).where(*_confirmed_on(list_key))
        )
    ).one()
    return SendCounts(
        to_send=int(row.to_send),
        already_sent=int(row.already_sent),
        suppressed=int(row.suppressed),
        set_aside_suppressed=int(row.set_aside_suppressed),
        set_aside_deduped=int(row.set_aside_deduped),
    )


async def claim_unsent(
    session: AsyncSession, list_key: str, limit: int
) -> list[ListSubscription]:
    """Lock up to ``limit`` confirmed, unsent, not set aside, not suppressed rows of one
    list (``FOR UPDATE SKIP LOCKED``, oldest confirmation first). The locks last until
    the caller's transaction ends, so mark them with ``mark_notified`` or
    ``set_aside_row`` in it."""
    rows = await session.scalars(
        select(ListSubscription)
        .where(
            *_confirmed_on(list_key),
            ListSubscription.notified_at.is_(None),
            ListSubscription.set_aside.is_(None),
            ~notification_service.suppressed_address(
                ListSubscription.email_hash, ListSubscription.email
            ),
            ~paused_for_closed_account(),
        )
        .order_by(ListSubscription.confirmed_at, ListSubscription.id)
        .limit(limit)
        .with_for_update(skip_locked=True)
    )
    return list(rows.all())


def mark_notified(row: ListSubscription, now: datetime) -> None:
    """Record that this row's mail is queued. The caller flushes and commits."""
    row.notified_at = now
    row.updated_at = now


def set_aside_row(row: ListSubscription, reason: str, now: datetime) -> None:
    """Set a claimed row aside (``no_address``, ``suppressed``, ``deduped``, ``held``)
    so the next claim skips it. The caller flushes and commits."""
    row.set_aside = reason
    row.updated_at = now


async def get_confirmed_row(
    session: AsyncSession, row_id: uuid.UUID, list_key: str
) -> ListSubscription | None:
    """One row by id, only if it is confirmed on ``list_key`` and has an address."""
    row = await session.get(ListSubscription, row_id)
    if (
        row is None
        or row.status != SubscriptionStatus.CONFIRMED.value
        or row.list_key != list_key
        or row.email is None
    ):
        return None
    return row
