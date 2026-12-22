"""Tokens signed with ``SECRET_KEY`` name their key, issuer and audience (#2919).

A rotation moves the old ``SECRET_KEY`` to ``AUTH_PREVIOUS_SECRET_KEYS``: tokens it
signed keep verifying while new ones are signed with the new key. Tokens minted
before #2919 carry none of ``kid``, ``iss`` and ``aud`` and are accepted only until
``LEGACY_CLAIMS_ACCEPTED_UNTIL``.
"""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import jwt
import pytest
from pydantic import SecretStr, ValidationError

from src.auth import signed_jwt
from src.auth.config import AuthConfig, auth_settings
from src.auth.signed_jwt import ALGORITHM
from src.auth.utils import (
    create_access_token,
    decode_access_token,
    generate_password_reset_token,
)
from src.subscriptions import service as subscriptions

OLD_KEY = "test-old-signing-key-01-32-characters"
NEW_KEY = "test-new-signing-key-02-32-characters"


@pytest.fixture(autouse=True)
def keys(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(auth_settings, "SECRET_KEY", SecretStr(OLD_KEY))
    monkeypatch.setattr(auth_settings, "AUTH_PREVIOUS_SECRET_KEYS", [])


def _window(monkeypatch: pytest.MonkeyPatch, *, open_: bool) -> None:
    offset = timedelta(days=1) if open_ else -timedelta(seconds=1)
    monkeypatch.setattr(
        signed_jwt, "LEGACY_CLAIMS_ACCEPTED_UNTIL", datetime.now(UTC) + offset
    )


def _rotate(monkeypatch: pytest.MonkeyPatch, *, keep_old: bool = True) -> None:
    monkeypatch.setattr(auth_settings, "SECRET_KEY", SecretStr(NEW_KEY))
    monkeypatch.setattr(
        auth_settings,
        "AUTH_PREVIOUS_SECRET_KEYS",
        [SecretStr(OLD_KEY)] if keep_old else [],
    )


def _access(app: str | None = None) -> str:
    return create_access_token("abc", timedelta(minutes=5), app=app)


def _parts(token: str) -> tuple[dict[str, Any], dict[str, Any]]:
    header = jwt.get_unverified_header(token)
    return header, jwt.decode(token, options={"verify_signature": False})


def _resigned(
    token: str, *, key: str = OLD_KEY, kid: str | None = None, **changes: object
) -> str:
    """The token's claims with ``changes`` (None removes one), validly re-signed."""
    header, claims = _parts(token)
    for name, value in changes.items():
        if value is None:
            claims.pop(name, None)
        else:
            claims[name] = value
    return jwt.encode(
        claims, key, algorithm=ALGORITHM, headers={"kid": kid or header["kid"]}
    )


def _legacy(*, key: str = OLD_KEY, **claims: object) -> str:
    """A token as minted before #2919: no key id, issuer or audience."""
    body = {"sub": "abc", "exp": datetime.now(UTC) + timedelta(minutes=5), **claims}
    return jwt.encode(body, key, algorithm=ALGORITHM)


def test_access_tokens_carry_key_id_issuer_and_audience() -> None:
    header, claims = _parts(_access())
    assert header["kid"] == signed_jwt.key_id(OLD_KEY)
    assert claims["iss"] == signed_jwt.ISSUER
    assert claims["aud"] == signed_jwt.access_audience(None)
    assert _parts(_access("events"))[1]["aud"] == signed_jwt.access_audience("events")
    assert signed_jwt.access_audience("events") != signed_jwt.access_audience("cms")


def test_key_id_does_not_contain_the_key() -> None:
    assert signed_jwt.key_id(OLD_KEY) not in OLD_KEY
    assert signed_jwt.key_id(OLD_KEY) != signed_jwt.key_id(NEW_KEY)


@pytest.mark.parametrize(
    "changes",
    [
        {"iss": "someone-else"},
        {"iss": None},
        {"aud": "barrels:subscription"},
        {"aud": "barrels:app:cms"},
        {"aud": None},
        {"exp": None},
    ],
)
def test_a_wrong_or_missing_claim_is_refused(changes: dict[str, object]) -> None:
    """Refused even inside the window: a token with a key id is not a legacy one."""
    token = _access("events")
    assert decode_access_token(_resigned(token))["app"] == "events"
    with pytest.raises(jwt.InvalidTokenError):
        decode_access_token(_resigned(token, **changes))


def test_an_unknown_key_id_is_refused() -> None:
    with pytest.raises(jwt.InvalidTokenError):
        decode_access_token(_resigned(_access(), kid="0000000000000000"))


def test_claims_without_a_key_id_are_refused() -> None:
    claims = _parts(_access())[1]
    with pytest.raises(jwt.InvalidTokenError):
        decode_access_token(jwt.encode(claims, OLD_KEY, algorithm=ALGORITHM))


@pytest.mark.parametrize("claims", [{}, {"typ": "access"}, {"app": "events"}])
def test_an_old_token_works_only_inside_the_window(
    monkeypatch: pytest.MonkeyPatch, claims: dict[str, object]
) -> None:
    token = _legacy(**claims)
    _window(monkeypatch, open_=True)
    assert decode_access_token(token)["sub"] == "abc"
    _window(monkeypatch, open_=False)
    with pytest.raises(jwt.InvalidTokenError):
        decode_access_token(token)


def test_after_rotation_the_old_key_verifies_and_the_new_key_signs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _window(monkeypatch, open_=True)
    before, legacy = _access(), _legacy()
    _rotate(monkeypatch)
    assert decode_access_token(before)["sub"] == "abc"
    assert decode_access_token(legacy)["sub"] == "abc"
    after = _access()
    assert _parts(after)[0]["kid"] == signed_jwt.key_id(NEW_KEY)
    jwt.decode(after, NEW_KEY, algorithms=[ALGORITHM], options={"verify_aud": False})
    assert decode_access_token(after)["sub"] == "abc"


def test_a_key_that_is_no_longer_listed_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _window(monkeypatch, open_=True)
    before, legacy = _access(), _legacy()
    _rotate(monkeypatch, keep_old=False)
    for token in (before, legacy):
        with pytest.raises(jwt.InvalidTokenError):
            decode_access_token(token)


def test_subscription_links_survive_a_rotation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    subscription = uuid.uuid4()
    link = subscriptions._make_token(
        subscription_id=subscription, purpose="subscription-unsubscribe", ttl=None
    )
    header, claims = _parts(link)
    assert header["kid"] == signed_jwt.key_id(OLD_KEY)
    assert claims["aud"] == signed_jwt.SUBSCRIPTION_AUDIENCE
    _rotate(monkeypatch)
    assert (
        subscriptions._read_token(link, purpose="subscription-unsubscribe")
        == subscription
    )
    for changes in ({"aud": "barrels:access"}, {"iss": "someone-else"}):
        forged = _resigned(link, **changes)
        assert (
            subscriptions._read_token(forged, purpose="subscription-unsubscribe")
            is None
        )


def test_an_old_link_that_never_expires_outlives_the_window(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Unsubscribe links already in people's mail have no expiry and no new claims."""
    subscription = uuid.uuid4()
    link = jwt.encode(
        {"sub": str(subscription), "purpose": "subscription-unsubscribe"},
        OLD_KEY,
        algorithm=ALGORITHM,
    )
    _window(monkeypatch, open_=False)
    assert (
        subscriptions._read_token(link, purpose="subscription-unsubscribe")
        == subscription
    )


def test_an_old_link_with_an_expiry_follows_the_window(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    link = _legacy(
        sub=str(uuid.uuid4()), purpose="subscription-confirm", typ="subscription"
    )
    _window(monkeypatch, open_=True)
    assert subscriptions._read_token(link, purpose="subscription-confirm")
    _window(monkeypatch, open_=False)
    assert subscriptions._read_token(link, purpose="subscription-confirm") is None


def test_password_reset_preview_token_has_its_own_audience() -> None:
    token = generate_password_reset_token("someone@example.com")
    assert _parts(token)[1]["aud"] == signed_jwt.PASSWORD_RESET_AUDIENCE
    with pytest.raises(jwt.InvalidTokenError):
        decode_access_token(token)


def test_signing_requires_a_type() -> None:
    with pytest.raises(ValueError, match="typ"):
        signed_jwt.sign({"sub": "abc"}, audience="barrels:access")


def test_a_short_previous_key_is_refused_outside_local() -> None:
    with pytest.raises(ValidationError, match="AUTH_PREVIOUS_SECRET_KEYS"):
        AuthConfig(
            _env_file=None,
            ENVIRONMENT="staging",
            SECRET_KEY=NEW_KEY,
            AUTH_PRIVILEGED_MFA_MODE="disabled",
            AUTH_PREVIOUS_SECRET_KEYS=["short-1"],
        )
