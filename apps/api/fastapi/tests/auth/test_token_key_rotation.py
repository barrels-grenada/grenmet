"""Tokens signed with ``SECRET_KEY`` name their key, issuer and audience (#2919).

The issuer is bound to the environment. A rotation moves the old ``SECRET_KEY`` to
``AUTH_PREVIOUS_SECRET_KEYS``: tokens it signed keep verifying while new ones are
signed with the new key. Old-form tokens carry none of ``kid``, ``iss`` and ``aud``
and are accepted only until ``OLD_FORM_ACCEPTED_UNTIL``.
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
    _window(monkeypatch, open_=True)


def _window(monkeypatch: pytest.MonkeyPatch, *, open_: bool) -> None:
    offset = timedelta(days=1) if open_ else -timedelta(seconds=1)
    monkeypatch.setattr(
        signed_jwt, "OLD_FORM_ACCEPTED_UNTIL", datetime.now(UTC) + offset
    )


def _rotate(monkeypatch: pytest.MonkeyPatch, *, keep_old: bool = True) -> None:
    monkeypatch.setattr(auth_settings, "SECRET_KEY", SecretStr(NEW_KEY))
    monkeypatch.setattr(
        auth_settings,
        "AUTH_PREVIOUS_SECRET_KEYS",
        [SecretStr(OLD_KEY)] if keep_old else [],
    )


def _claims(**claims: object) -> dict[str, object]:
    expires = datetime.now(UTC) + timedelta(minutes=5)
    return {"sub": "abc", "exp": expires, "typ": "access", **claims}


def _old_form(*, key: str = OLD_KEY, **claims: object) -> str:
    """A token in the old form: no key id, issuer or audience."""
    return jwt.encode(_claims(**claims), key, algorithm=ALGORITHM)


def _new_form(*, key: str = OLD_KEY, kid: str | None = None, **changes: object) -> str:
    """A new-form access token with ``changes``; a ``None`` value removes a claim."""
    app = changes.get("app")
    claims = _claims(
        iss=signed_jwt.issuer(),
        aud=signed_jwt.access_audience(None if app is None else str(app)),
    )
    claims.update(changes)
    return jwt.encode(
        {name: value for name, value in claims.items() if value is not None},
        key,
        algorithm=ALGORITHM,
        headers={"kid": kid or signed_jwt.key_id(key)},
    )


def test_issued_tokens_carry_key_id_issuer_and_audience() -> None:
    lifetime = timedelta(minutes=5)
    subscription = subscriptions._make_token(
        subscription_id=uuid.uuid4(), purpose="subscription-unsubscribe", ttl=None
    )
    for token, audience in (
        (create_access_token("abc", lifetime), signed_jwt.access_audience(None)),
        (
            create_access_token("abc", lifetime, app="events"),
            signed_jwt.access_audience("events"),
        ),
        (subscription, signed_jwt.SUBSCRIPTION_AUDIENCE),
        (
            generate_password_reset_token("someone@example.com"),
            signed_jwt.PASSWORD_RESET_AUDIENCE,
        ),
    ):
        assert jwt.get_unverified_header(token)["kid"] == signed_jwt.key_id(OLD_KEY)
        claims: dict[str, Any] = jwt.decode(token, options={"verify_signature": False})
        assert (claims["iss"], claims["aud"]) == (signed_jwt.issuer(), audience)


@pytest.mark.parametrize("claims", [{}, {"typ": None}, {"app": "events"}])
def test_an_old_form_token_works_only_inside_the_window(
    monkeypatch: pytest.MonkeyPatch, claims: dict[str, object]
) -> None:
    body = {k: v for k, v in _claims(**claims).items() if v is not None}
    token = jwt.encode(body, OLD_KEY, algorithm=ALGORITHM)
    assert decode_access_token(token)["sub"] == "abc"
    _window(monkeypatch, open_=False)
    with pytest.raises(jwt.InvalidTokenError):
        decode_access_token(token)


def test_an_old_link_that_never_expires_outlives_the_window(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Unsubscribe links already in people's mail have no expiry and no new claims."""
    subscription, purpose = uuid.uuid4(), "subscription-unsubscribe"
    link = jwt.encode(
        {"sub": str(subscription), "purpose": purpose}, OLD_KEY, algorithm=ALGORITHM
    )
    _window(monkeypatch, open_=False)
    assert subscriptions._read_token(link, purpose=purpose) == subscription


def test_an_old_link_with_an_expiry_follows_the_window(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    purpose = "subscription-confirm"
    link = _old_form(sub=str(uuid.uuid4()), purpose=purpose, typ="subscription")
    assert subscriptions._read_token(link, purpose=purpose)
    _window(monkeypatch, open_=False)
    assert subscriptions._read_token(link, purpose=purpose) is None


@pytest.mark.parametrize("app", [None, "events"])
def test_a_new_form_token_verifies(app: str | None) -> None:
    assert decode_access_token(_new_form(app=app))["sub"] == "abc"


@pytest.mark.parametrize(
    "changes",
    [
        {"iss": "someone-else"},
        {"iss": None},
        {"aud": None},
        {"aud": "barrels:subscription"},
        {"typ": "subscription"},
        {"typ": None},
        {"exp": None},
    ],
)
def test_a_wrong_or_missing_claim_is_refused(changes: dict[str, object]) -> None:
    with pytest.raises(jwt.InvalidTokenError):
        decode_access_token(_new_form(**changes))


@pytest.mark.parametrize(
    ("app", "audience_of"),
    [("events", "cms"), ("events", None), (None, "events")],
)
def test_the_audience_must_match_the_apps_own_claim(
    app: str | None, audience_of: str | None
) -> None:
    token = _new_form(app=app, aud=signed_jwt.access_audience(audience_of))
    with pytest.raises(jwt.InvalidAudienceError):
        decode_access_token(token)


def test_an_unknown_key_id_is_refused() -> None:
    with pytest.raises(jwt.InvalidTokenError):
        decode_access_token(_new_form(kid="0000000000000000"))


def test_issuer_and_audience_without_a_key_id_are_refused() -> None:
    token = _old_form(iss=signed_jwt.issuer(), aud=signed_jwt.access_audience(None))
    with pytest.raises(jwt.InvalidTokenError):
        decode_access_token(token)


def test_new_form_tokens_are_bound_to_their_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(auth_settings, "ENVIRONMENT", "staging")
    token = _new_form()
    assert decode_access_token(token)["sub"] == "abc"
    monkeypatch.setattr(auth_settings, "ENVIRONMENT", "production")
    with pytest.raises(jwt.InvalidTokenError):
        decode_access_token(token)


@pytest.mark.parametrize("typ", ["subscription", "password-reset", "refresh"])
def test_an_old_form_of_another_type_is_not_an_access_token(typ: str) -> None:
    with pytest.raises(jwt.InvalidTokenError):
        decode_access_token(_old_form(typ=typ))


@pytest.mark.parametrize("typ", ["access", "password-reset"])
def test_an_old_form_of_another_type_is_not_a_subscription_link(typ: str) -> None:
    link = _old_form(sub=str(uuid.uuid4()), purpose="subscription-unsubscribe", typ=typ)
    assert subscriptions._read_token(link, purpose="subscription-unsubscribe") is None


def test_after_rotation_the_old_key_verifies_and_the_new_key_signs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    before, new_form = _old_form(), _new_form()
    _rotate(monkeypatch)
    assert decode_access_token(before)["sub"] == "abc"
    assert decode_access_token(new_form)["sub"] == "abc"
    after = create_access_token("abc", timedelta(minutes=5))
    assert jwt.get_unverified_header(after)["kid"] == signed_jwt.key_id(NEW_KEY)
    jwt.decode(after, NEW_KEY, algorithms=[ALGORITHM], options={"verify_aud": False})
    assert decode_access_token(after)["sub"] == "abc"


def test_a_key_that_is_no_longer_listed_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    before, new_form = _old_form(), _new_form()
    _rotate(monkeypatch, keep_old=False)
    for token in (before, new_form):
        with pytest.raises(jwt.InvalidTokenError):
            decode_access_token(token)


def test_subscription_links_of_both_forms_survive_a_rotation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    subscription = uuid.uuid4()
    purpose = "subscription-unsubscribe"
    old = _old_form(sub=str(subscription), purpose=purpose, typ="subscription")
    issued = subscriptions._make_token(
        subscription_id=subscription, purpose=purpose, ttl=None
    )
    claims = {
        "sub": str(subscription),
        "purpose": purpose,
        "typ": "subscription",
        "iss": signed_jwt.issuer(),
        "aud": signed_jwt.SUBSCRIPTION_AUDIENCE,
    }
    headers = {"kid": signed_jwt.key_id(OLD_KEY)}
    new_form = jwt.encode(claims, OLD_KEY, algorithm=ALGORITHM, headers=headers)
    _rotate(monkeypatch)
    for link in (old, issued, new_form):
        assert subscriptions._read_token(link, purpose=purpose) == subscription
    for changes in ({"aud": "barrels:access"}, {"iss": "someone-else"}):
        forged = jwt.encode(
            {**claims, **changes}, OLD_KEY, algorithm=ALGORITHM, headers=headers
        )
        assert subscriptions._read_token(forged, purpose=purpose) is None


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
