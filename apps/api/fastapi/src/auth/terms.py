"""The current Terms and Privacy Notice versions, and who has agreed (#3419).

Sign-up is the agreement: the button reads "Agree and create account" with the two
links above it, and the account's row records the versions and the time. Changing a
version here makes every account see one "Agree" screen at its next sign-in, once.
Bump a version in the same change that publishes the new text at barrels.gd/terms or
barrels.gd/privacy.
"""

import re
import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import TermsAcceptance
from src.exceptions import AppException

#: The dates the published texts took effect (ISO date, so versions sort).
CURRENT_TERMS_VERSION = "2026-12-10"
CURRENT_PRIVACY_VERSION = "2026-12-10"
#: Every version this API ever published, current or past. A bump adds the old
#: version here in the same change, so a page one release behind still agrees to a
#: real text. A version outside these sets is never stored (the API is the source).
KNOWN_TERMS_VERSIONS = frozenset({"2026-12-10"})
KNOWN_PRIVACY_VERSIONS = frozenset({"2026-12-10"})

SOURCE_SIGN_UP = "sign_up"
SOURCE_SIGN_IN = "sign_in"
SOURCE_RE_ACCEPT = "re_accept"

NOT_AGREED_DETAIL = (
    "Agree to the current Terms and Privacy Notice to create an account."
)
#: Stable ``code`` of the 403 a handoff answers when the account has not agreed to the
#: current versions; the sign-in pages route it to the Agree screen (#3661).
TERMS_ACCEPTANCE_REQUIRED_CODE = "terms_acceptance_required"
ACCEPTANCE_REQUIRED_DETAIL = (
    "Agree to the current Terms and Privacy Notice to continue."
)
#: The account app stays reachable without agreeing (delete account, sign out).
EXEMPT_APP_KEY = "account"
STALE_DETAIL = "The Terms or Privacy Notice changed. Reload the page and agree again."


_VERSION = re.compile(r"\d{4}-\d{2}-\d{2}")


def _known(version: str | None, published: frozenset[str], current: str) -> bool:
    """A real published version: an exact date (no trailing newline) we know."""
    return (
        version is not None
        and _VERSION.fullmatch(version) is not None
        and (version == current or version in published)
    )


@dataclass(frozen=True)
class Agreement:
    """The versions a person agreed to on the page, as the page sent them."""

    terms_version: str | None
    privacy_version: str | None

    def is_given(self) -> bool:
        return _known(
            self.terms_version, KNOWN_TERMS_VERSIONS, CURRENT_TERMS_VERSION
        ) and _known(
            self.privacy_version, KNOWN_PRIVACY_VERSIONS, CURRENT_PRIVACY_VERSION
        )

    def is_sent(self) -> bool:
        return bool(self.terms_version or self.privacy_version)

    def is_current(self) -> bool:
        return (
            self.terms_version == CURRENT_TERMS_VERSION
            and self.privacy_version == CURRENT_PRIVACY_VERSION
        )


def acceptance_required_error() -> AppException:
    """403 whose stable ``code`` lets a page send the person to the Agree screen."""
    error = AppException(ACCEPTANCE_REQUIRED_DETAIL, 403)
    error.extra = {"code": TERMS_ACCEPTANCE_REQUIRED_CODE}
    return error


def require_given(agreement: Agreement) -> None:
    """Refuse a sign-up that agreed to nothing, or to a version never published.

    A past published version is still an agreement (a deploy can put the page and
    the API one release apart): it is recorded as sent, and the account sees the
    Agree screen at once. A version the API never published is refused (#3419).
    """
    if agreement.is_given():
        return
    raise AppException(STALE_DETAIL if agreement.is_sent() else NOT_AGREED_DETAIL, 400)


async def latest(session: AsyncSession, user_id: uuid.UUID) -> TermsAcceptance | None:
    return (
        await session.scalars(
            select(TermsAcceptance)
            .where(TermsAcceptance.user_id == user_id)
            .order_by(TermsAcceptance.accepted_at.desc())
            .limit(1)
        )
    ).first()


def record(
    session: AsyncSession,
    user_id: uuid.UUID,
    *,
    source: str,
    agreement: Agreement | None = None,
) -> TermsAcceptance:
    """Add an agreement now: the versions sent, or the current ones. The caller commits."""
    row = TermsAcceptance(
        user_id=user_id,
        terms_version=(agreement and agreement.terms_version) or CURRENT_TERMS_VERSION,
        privacy_version=(agreement and agreement.privacy_version)
        or CURRENT_PRIVACY_VERSION,
        source=source,
    )
    session.add(row)
    return row


def needs_acceptance(row: TermsAcceptance | None) -> bool:
    return (
        row is None
        or row.terms_version != CURRENT_TERMS_VERSION
        or row.privacy_version != CURRENT_PRIVACY_VERSION
    )


async def record_given(
    session: AsyncSession,
    user_id: uuid.UUID,
    agreement: Agreement,
    *,
    created: bool,
) -> None:
    """Record what a finished sign-in agreed to, after every sign-in step passed.

    A new account always gets its sign-up row. A returning account gets a row only
    when its button sent newer versions than its newest agreement (never older ones).
    """
    if not agreement.is_given():
        return
    if created:
        record(session, user_id, source=SOURCE_SIGN_UP, agreement=agreement)
        return
    row = await latest(session, user_id)
    if row is None:
        record(session, user_id, source=SOURCE_SIGN_IN, agreement=agreement)
        return
    # Versions are ISO dates, so they sort. A page one release behind sends an older
    # version: it must not become the newest row, or it would send the person back
    # to the Agree screen for text they already accepted a newer version of.
    sent = (agreement.terms_version or "", agreement.privacy_version or "")
    kept = (row.terms_version, row.privacy_version)
    if sent != kept and sent[0] >= kept[0] and sent[1] >= kept[1]:
        record(session, user_id, source=SOURCE_SIGN_IN, agreement=agreement)


async def record_if_needed(
    session: AsyncSession, user_id: uuid.UUID, *, source: str
) -> None:
    """Record the current versions unless the account already agreed to them."""
    if needs_acceptance(await latest(session, user_id)):
        record(session, user_id, source=source)
