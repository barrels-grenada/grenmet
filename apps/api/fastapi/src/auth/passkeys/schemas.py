"""Request and response bodies of the passkey routes (ADR-0082)."""

import uuid
from typing import Any, Literal

from pydantic import Field, field_validator

from src.models import BaseModel, UtcDateTime

NICKNAME_MAX_LENGTH = 60


def _no_nul(value: str | None) -> str | None:
    """PostgreSQL text cannot hold U+0000; refuse it as a validation error."""
    if value is not None and "\x00" in value:
        raise ValueError("The name cannot contain a null character")
    return value


class PasskeyOptionsPublic(BaseModel):
    """The options for ``navigator.credentials.create`` or ``get`` and the ceremony token.

    The auth site keeps ``ceremony_token`` in a ``__Host-`` cookie (Secure, HttpOnly,
    SameSite=Lax) for ``expires_in_seconds`` and sends it back with the browser's answer.
    A different browser has no such cookie, so its answer is refused."""

    options: dict[str, Any]
    ceremony_token: str
    expires_in_seconds: int


class PasskeyEligibility(BaseModel):
    """Whether this account may add a passkey now (the check registration makes)."""

    can_register: bool


class PasskeyRegisterVerify(BaseModel):
    ceremony_token: str = Field(min_length=32, max_length=256)
    credential: dict[str, Any] = Field(
        description="The credential the browser returned from credentials.create()."
    )
    nickname: str | None = Field(default=None, max_length=NICKNAME_MAX_LENGTH)

    _nickname_text = field_validator("nickname")(_no_nul)


class PasskeySignInVerify(BaseModel):
    ceremony_token: str = Field(min_length=32, max_length=256)
    credential: dict[str, Any] = Field(
        description="The credential the browser returned from credentials.get()."
    )
    totp_code: str | None = Field(
        default=None,
        max_length=32,
        description="An authenticator or recovery code, for an account with two-step "
        "verification on whose passkey does not stand in for it.",
    )


class PasskeyRename(BaseModel):
    nickname: str = Field(min_length=1, max_length=NICKNAME_MAX_LENGTH)

    _nickname_text = field_validator("nickname")(_no_nul)


class PasskeyPublic(BaseModel):
    id: uuid.UUID
    nickname: str
    authenticator_name: str
    transports: list[str]
    backup_eligible: bool
    backup_state: bool
    created_at: UtcDateTime
    last_used_at: UtcDateTime
    disabled: bool = Field(
        description="True after a refused copy: the passkey cannot sign in; remove it."
    )


class PasskeyRegistered(BaseModel):
    passkey: PasskeyPublic
    recovery_codes: list[str] | None = Field(
        default=None,
        description="Eight recovery codes, shown once, with the first passkey of a "
        "privileged account that is not a superuser. Only hashes are stored.",
    )


class PasskeyCeremonyVerify(BaseModel):
    """The browser's answer to a second-step ceremony."""

    ceremony_token: str = Field(min_length=32, max_length=256)
    credential: dict[str, Any] = Field(
        description="The credential the browser returned from credentials.get()."
    )


class SecondStepRecovery(BaseModel):
    code: str = Field(min_length=6, max_length=32)


class TwoStepPassed(BaseModel):
    """The session now counts as two-step verified."""

    mfa_verified_at: UtcDateTime
    method: str = Field(
        description="passkey, or totp for a recovery code (the stamp of the authenticator app path)."
    )


StepUpAction = Literal[
    "change_access",
    "change_users",
    "change_secrets",
    "move_money",
    "view_pay",
    "other_admin",
]


class StepUpRequestCreate(BaseModel):
    action: StepUpAction = Field(
        description="A registered action key. The approval page shows fixed wording "
        "for it; the caller never supplies the text. Unknown keys are refused."
    )


class StepUpRequestCreated(BaseModel):
    request_id: str = Field(
        description="Single use, five minutes, bound to the admin session that made it."
    )
    auth_url: str = Field(
        description="The page on the auth site that runs the passkey ceremony. The "
        "request id is not part of it: the admin app passes it on."
    )
    expires_in_seconds: int


class StepUpRequestRef(BaseModel):
    request_id: str = Field(min_length=32, max_length=256)


class StepUpRequestInfo(BaseModel):
    """What the auth page shows before the person approves."""

    app_label: str
    action: str | None
    expires_in_seconds: int


class StepUpCeremonyVerify(PasskeyCeremonyVerify):
    request_id: str = Field(min_length=32, max_length=256)


class StepUpCompleted(BaseModel):
    return_url: str = Field(
        description="Where the auth page sends the person back, stored when the "
        "request was made."
    )
