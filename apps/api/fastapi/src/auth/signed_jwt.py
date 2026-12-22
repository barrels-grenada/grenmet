"""Sign and verify the JWTs signed with ``SECRET_KEY`` (#2919).

Every token carries a key id (``kid`` header), an issuer bound to the environment and
an audience. Only ``SECRET_KEY`` signs; verification also accepts the retired keys
listed in ``AUTH_PREVIOUS_SECRET_KEYS`` (``docs/operations/secret-rotation.md``,
section 1).

Tokens in the old form carry none of the three. They are accepted until
``OLD_FORM_ACCEPTED_UNTIL`` and refused afterwards, except where the caller says a
token with no expiry must keep working (unsubscribe links already sent).
"""

import hashlib
import hmac
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

import jwt

from src.auth.config import auth_settings

ALGORITHM = "HS256"
SUBSCRIPTION_AUDIENCE = "barrels:subscription"
PASSWORD_RESET_AUDIENCE = "barrels:password-reset"

#: End of the transition window for old-form tokens. Access tokens live for minutes
#: and confirmation links for days, so this must fall at least two weeks after the
#: release that switches signing reaches production: move it if that is later than
#: mid-January 2027.
OLD_FORM_ACCEPTED_UNTIL = datetime(2027, 1, 31, 23, 59, 59, tzinfo=UTC)


def issuer() -> str:
    """The issuer of tokens in this environment."""
    return f"barrels-api/{auth_settings.ENVIRONMENT}"


def access_audience(app: str | None) -> str:
    """The audience of an access token: one per app, one for account sessions."""
    return "barrels:access" if app is None else f"barrels:app:{app}"


def key_id(key: str) -> str:
    """A stable name for a signing key in this environment that does not reveal it."""
    message = f"jwt-key-id-v1/{auth_settings.ENVIRONMENT}".encode()
    return hmac.new(key.encode(), message, hashlib.sha256).hexdigest()[:16]


def _signing_key() -> str:
    return auth_settings.SECRET_KEY.get_secret_value()


def _verification_keys() -> list[str]:
    previous = auth_settings.AUTH_PREVIOUS_SECRET_KEYS
    return [_signing_key(), *(key.get_secret_value() for key in previous)]


def sign(claims: dict[str, Any], *, audience: str) -> str:
    """Sign ``claims`` with the current key. ``typ`` is required (#2185)."""
    if not claims.get("typ"):
        raise ValueError("A signed token needs a typ claim")
    key = _signing_key()
    return jwt.encode(
        {**claims, "iss": issuer(), "aud": audience},
        key,
        algorithm=ALGORITHM,
        headers={"kid": key_id(key)},
    )


def _decode(token: str, *, verify_exp: bool) -> tuple[str | None, dict[str, Any]]:
    """``(kid, claims)`` of a token signed with one of the accepted keys."""
    kid = jwt.get_unverified_header(token).get("kid")
    keys = _verification_keys()
    if kid is not None:
        keys = [key for key in keys if key_id(key) == kid]
        if not keys:
            raise jwt.InvalidTokenError("Unknown key id")
    for key in keys:
        try:
            claims: dict[str, Any] = jwt.decode(
                token,
                key,
                algorithms=[ALGORITHM],
                # The audience and issuer are compared by ``verify`` below.
                options={"verify_aud": False, "verify_exp": verify_exp},
            )
        except jwt.InvalidSignatureError:
            continue
        return kid, claims
    raise jwt.InvalidSignatureError("Signature verification failed")


def verify(
    token: str,
    *,
    typ: str,
    audience: Callable[[dict[str, Any]], str],
    old_types: tuple[str | None, ...],
    keep_unexpiring_old: bool = False,
    verify_exp: bool = True,
) -> dict[str, Any]:
    """The verified claims of a token. Raises ``jwt.InvalidTokenError``.

    ``typ`` and ``audience`` are what the token must carry (the audience is named
    from its claims). ``old_types`` are the ``typ`` values an old-form token may have.
    """
    kid, claims = _decode(token, verify_exp=verify_exp)
    if kid is None and "iss" not in claims and "aud" not in claims:
        unexpiring = keep_unexpiring_old and "exp" not in claims
        if not unexpiring and datetime.now(UTC) > OLD_FORM_ACCEPTED_UNTIL:
            raise jwt.InvalidTokenError("Token predates key ids")
        if claims.get("typ") not in old_types:
            raise jwt.InvalidTokenError("Wrong token type")
        return claims
    if kid is None:
        raise jwt.InvalidTokenError("Token has no key id")
    if claims.get("iss") != issuer():
        raise jwt.InvalidIssuerError("Wrong issuer")
    if claims.get("aud") != audience(claims):
        raise jwt.InvalidAudienceError("Wrong audience")
    if claims.get("typ") != typ:
        raise jwt.InvalidTokenError("Wrong token type")
    return claims
