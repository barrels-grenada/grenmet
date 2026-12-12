"""Signed manage links: a customer's way back to a booking, minted when a mail is built.

The booking stores only the SHA-256 of its random manage token, so a later mail
cannot repeat it. A signed link is minted on demand instead. It is a token of
this form::

    v1.<booking id as 32 hex>.<expires, Unix seconds>.<tag>

``tag`` is the first 16 bytes of HMAC-SHA256 over ``purpose|version|id|expires``,
URL-safe base64 without padding. The key is HKDF-SHA256 (RFC 5869) of the
application ``SECRET_KEY`` with the info string ``bookings-manage-link-v1``: a
domain-separated derivation, so the same secret that signs JWTs never signs
these directly, and the email-code key stays separate. Worker and API share the
secret (deploy compose), so a link minted by the reminder job verifies in the
API. Rotating ``SECRET_KEY`` ends every outstanding signed link; the random
legacy tokens are unaffected.

A link expires ``GRACE`` after its booking ends. The route also needs the stored
token hash to be present (retention clears it), so clearing it revokes every
link at once. A legacy random token is ``token_urlsafe``, which never contains a
dot, so :func:`is_signed` tells the two forms apart.

Pure: no database and no clock of its own (the caller passes ``now``).
"""

import uuid
from datetime import UTC, datetime, timedelta

from src.auth.config import auth_settings
from src.utils import signed_token
from src.utils.signed_token import hkdf_sha256 as hkdf_sha256

PURPOSE_MANAGE = "manage"
#: A link that can only switch off the reminder to book again (#2075). It outlives
#: the manage link, because that mail is sent weeks after the visit.
PURPOSE_REBOOK_STOP = "rebook-stop"
#: The leave link in a waitlist mail (#2054). Valid until the waitlist date ends,
#: and never accepted as a manage or stop link (the purpose is in the tag).
PURPOSE_WAITLIST_LEAVE = "waitlist-leave"
CURRENT_VERSION = "v1"
#: How long a signed link works after its booking ends.
GRACE = timedelta(days=7)
_KEY_INFO = {"v1": b"bookings-manage-link-v1"}
_TAG_BYTES = 16


def signing_key(version: str = CURRENT_VERSION) -> bytes:
    """The HMAC key for one key version, derived from ``SECRET_KEY``."""
    return signed_token.derive_key(
        auth_settings.SECRET_KEY.get_secret_value(), info=_KEY_INFO[version]
    )


def _epoch(moment: datetime) -> int:
    if moment.tzinfo is None:  # the database holds naive UTC
        moment = moment.replace(tzinfo=UTC)
    return int(moment.timestamp())


def _tag(purpose: str, version: str, booking_hex: str, expires: str) -> str:
    message = f"{purpose}|{version}|{booking_hex}|{expires}".encode()
    return signed_token.tag(signing_key(version), message, length=_TAG_BYTES)


def mint(
    booking_id: uuid.UUID,
    ends_at: datetime,
    *,
    purpose: str = PURPOSE_MANAGE,
    valid_until: datetime | None = None,
) -> str:
    """A signed link for ``booking_id``, valid until ``GRACE`` after ``ends_at``
    (naive UTC, as stored), or until ``valid_until`` when given."""
    expiry = valid_until if valid_until is not None else ends_at + GRACE
    expires = str(_epoch(expiry))
    booking_hex = booking_id.hex
    tag = _tag(purpose, CURRENT_VERSION, booking_hex, expires)
    return f"{CURRENT_VERSION}.{booking_hex}.{expires}.{tag}"


def _readable_tag(
    reference: str, booking_id: uuid.UUID, organisation_id: str, secret_hash: str
) -> str:
    """The 22-character tag of a later mail's readable link (#1952). It covers the
    booking, its business, its reference and its stored secret hash, so clearing
    the hash (retention) leaves no tag that verifies."""
    message = (
        f"readable|{CURRENT_VERSION}|{booking_id.hex}|{organisation_id}|"
        f"{reference}|{secret_hash}"
    ).encode()
    return signed_token.tag(signing_key(CURRENT_VERSION), message, length=_TAG_BYTES)


def mint_readable(
    reference: str, booking_id: uuid.UUID, organisation_id: str, secret_hash: str
) -> str:
    """``<REFERENCE>-<tag>``: the readable form of a later mail's manage link. It has
    the shape of the readable secret (``manage_secret``) and nothing is stored."""
    return f"{reference}-{_readable_tag(reference, booking_id, organisation_id, secret_hash)}"


def readable_matches(
    tag: str,
    *,
    reference: str,
    booking_id: uuid.UUID,
    organisation_id: str,
    secret_hash: str,
    ends_at: datetime,
    now: datetime,
) -> bool:
    """Whether ``tag`` is the readable tag of this booking and it has not lapsed
    (``GRACE`` after the booking ends, as a signed link does). The tag is compared
    in constant time, and the lapse is checked whatever the comparison said."""
    expected = _readable_tag(reference, booking_id, organisation_id, secret_hash)
    valid = signed_token.matches(expected, tag)
    return valid and _epoch(now) <= _epoch(ends_at + GRACE)


def is_signed(token: str) -> bool:
    """True for the signed form. A legacy random token never contains a dot."""
    return "." in token


def verify(
    token: str, *, now: datetime, purpose: str = PURPOSE_MANAGE
) -> uuid.UUID | None:
    """The booking id when ``token`` is a valid, unexpired signed link for
    ``purpose``; otherwise None. Every failure gives the same answer."""
    parts = token.split(".")
    if len(parts) != 4:
        return None
    version, booking_hex, expires, tag = parts
    if version not in _KEY_INFO or not (expires.isascii() and expires.isdigit()):
        return None
    try:
        booking_id = uuid.UUID(hex=booking_hex)
    except ValueError:
        return None
    if booking_id.hex != booking_hex:  # canonical lowercase hex only
        return None
    expected = _tag(purpose, version, booking_hex, expires)
    if not signed_token.matches(expected, tag):
        return None
    if _epoch(now) > int(expires):
        return None
    return booking_id
