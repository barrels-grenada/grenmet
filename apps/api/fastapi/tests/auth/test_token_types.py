"""Access tokens name their type, and every bearer verifier requires it (#2185).

Three issuers sign with ``SECRET_KEY``: access tokens, the password-reset preview
and subscription links. Before #2185 they were told apart only by the shape of
``sub``, so any future JWT carrying a user id would have passed as a bearer. Now an
access token carries ``typ: "access"`` and ``decode_access_token`` refuses any other
``typ``. Tokens minted before the change (no ``typ``) are accepted until they have
all expired (``ACCEPT_UNTYPED_ACCESS_TOKENS``).
"""

import ast
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import jwt
import pytest
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import signed_jwt
from src.auth.app_dependencies import user_for_app
from src.auth.config import auth_settings
from src.auth.signed_jwt import ALGORITHM
from src.auth.utils import (
    ACCESS_TOKEN_TYPE,
    generate_password_reset_token,
)
from src.exceptions import AuthenticationError
from src.organisations.dependencies import decode_bearer
from tests.auth.test_token_session_revocation import _account, _me, _sign_in

SRC = Path(__file__).resolve().parents[2] / "src"
#: Modules allowed to call PyJWT: the shared signer for ``SECRET_KEY`` tokens, and
#: the Google ID token check, which verifies Google's signature.
CODECS = {"auth/signed_jwt.py", "auth/modern_service.py"}


def _claims(token: str) -> dict[str, object]:
    return jwt.decode(token, options={"verify_signature": False})


def _sign(claims: dict[str, object]) -> str:
    """A current token with exactly these claims (key id, issuer and audience set)."""
    app = claims.get("app")
    return signed_jwt.sign(
        {"typ": ACCESS_TOKEN_TYPE, **claims},
        audience=signed_jwt.access_audience(None if app is None else str(app)),
    )


def _untyped(claims: dict[str, object]) -> str:
    """A token from before #2185 and #2919: no ``typ``, key id, issuer or audience."""
    old = {k: v for k, v in claims.items() if k not in {"typ", "iss", "aud"}}
    return jwt.encode(
        old, auth_settings.SECRET_KEY.get_secret_value(), algorithm=ALGORITHM
    )


def _reshaped(token: str, **changes: object) -> str:
    """The same live claims (user, session, expiry) with ``typ`` changed or removed."""
    return _sign({**_claims(token), **changes})


@pytest.mark.asyncio
async def test_access_tokens_name_their_type(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await _account(db_async)
    tokens = await _sign_in(async_client, user.email)
    assert _claims(tokens["access"])["typ"] == ACCESS_TOKEN_TYPE


@pytest.mark.asyncio
async def test_a_token_of_another_type_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """Same user, same live session: only ``typ`` differs, and that is enough."""
    user = await _account(db_async)
    tokens = await _sign_in(async_client, user.email)
    for other in ("subscription", "password-reset", "refresh"):
        assert await _me(async_client, _reshaped(tokens["access"], typ=other)) == 401


@pytest.mark.asyncio
async def test_untyped_tokens_still_work_while_they_drain(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        signed_jwt,
        "LEGACY_CLAIMS_ACCEPTED_UNTIL",
        datetime.now(UTC) + timedelta(days=1),
    )
    user = await _account(db_async)
    tokens = await _sign_in(async_client, user.email)
    assert await _me(async_client, _untyped(_claims(tokens["access"]))) == 200


def test_organisation_verifier_refuses_another_type() -> None:
    forged = _sign(
        {
            "sub": "00000000-0000-4000-8000-000000000001",
            "exp": datetime.now(UTC) + timedelta(minutes=5),
            "typ": "subscription",
            "app": "events",
        }
    )
    credentials = HTTPAuthorizationCredentials(scheme="Bearer", credentials=forged)
    with pytest.raises(AuthenticationError):
        decode_bearer(credentials)


@pytest.mark.asyncio
async def test_app_verifier_refuses_another_type(db_async: AsyncSession) -> None:
    """A real, eligible user: the same claims pass as ``access`` and fail otherwise."""
    user = await _account(db_async)
    user.is_superuser = True
    db_async.add(user)
    await db_async.commit()

    def bearer(token_type: str) -> HTTPAuthorizationCredentials:
        token = _sign(
            {
                "sub": str(user.id),
                "exp": datetime.now(UTC) + timedelta(minutes=5),
                "typ": token_type,
                "app": "events",
            }
        )
        return HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)

    assert (
        await user_for_app(db_async, bearer(ACCESS_TOKEN_TYPE), "events")
    ).id == user.id
    with pytest.raises(AuthenticationError):
        await user_for_app(db_async, bearer("subscription"), "events")


def _calls_jwt_codec(call: ast.Call) -> bool:
    target = call.func
    return (
        isinstance(target, ast.Attribute)
        and target.attr in {"decode", "encode"}
        and isinstance(target.value, ast.Name)
        and target.value.id == "jwt"
    )


def test_only_the_shared_signer_signs_and_verifies() -> None:
    """A module calling PyJWT itself would skip the key id, issuer, audience and
    ``typ`` checks, and would not follow a key rotation (#2185, #2919)."""
    offenders = []
    for path in sorted(SRC.rglob("*.py")):
        module = path.relative_to(SRC).as_posix()
        if module in CODECS:
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        offenders.extend(
            f"{module}:{node.lineno}"
            for node in ast.walk(tree)
            if isinstance(node, ast.Call) and _calls_jwt_codec(node)
        )
    assert not offenders, (
        "Sign and verify with src.auth.signed_jwt (access tokens: "
        "src.auth.utils.decode_access_token), not PyJWT:\n" + "\n".join(offenders)
    )


def test_password_reset_preview_token_is_not_an_access_token() -> None:
    """The recovery-email preview token names its own type and its email subject."""
    claims = _claims(generate_password_reset_token("someone@example.com"))
    assert claims["typ"] == "password-reset"
    assert claims["sub"] == "someone@example.com"
    assert claims["typ"] != ACCESS_TOKEN_TYPE
