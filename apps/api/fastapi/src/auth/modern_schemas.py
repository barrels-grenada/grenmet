from typing import Annotated

from pydantic import EmailStr, Field

from src.models import BaseModel, UtcDateTime

from .password_policy import PASSWORD_DESCRIPTION, BcryptSafe


class EmailRequest(BaseModel):
    email: EmailStr


class EmailConfirm(BaseModel):
    token: str = Field(min_length=32, max_length=256)
    new_password: Annotated[str, BcryptSafe] = Field(
        min_length=12, max_length=128, description=PASSWORD_DESCRIPTION
    )


class GoogleStart(BaseModel):
    browser_binding: str = Field(pattern="^[a-f0-9]{64}$")


class AccountGoogleStart(GoogleStart):
    #: Versions agreed to on the sign-in page (#3419); a new account needs the
    #: current ones, checked when Google answers.
    terms_version: str | None = Field(default=None, max_length=20)
    privacy_version: str | None = Field(default=None, max_length=20)


class GoogleStartPublic(BaseModel):
    authorization_url: str


class GoogleComplete(GoogleStart):
    code: str = Field(min_length=1, max_length=4096)
    state: str = Field(min_length=32, max_length=256)


class GoogleChallengePublic(BaseModel):
    challenge: str
    requires_totp: bool


class GoogleFinish(BaseModel):
    challenge: str = Field(min_length=32, max_length=256)
    totp_code: str | None = Field(default=None, max_length=64)


class SecuritySessionPublic(BaseModel):
    mfa_verified_at: UtcDateTime | None = None
    id: str
    app_name: str | None = None
    client_type: str
    user_agent: str | None = None
    ip_address: str | None = None
    last_used_at: UtcDateTime
    expires_at: UtcDateTime
    # Began with the sign-in that asks: the account app itself and every app opened
    # from the same sign-in of this browser.
    current_sign_in: bool = False


class AccountSecurityPublic(BaseModel):
    privileged_mfa_required: bool = False
    privileged_mfa_enforced: bool = False
    authenticator_storage_ready: bool = False
    recovery_codes_remaining: int = 0
    email_verified: bool
    google_configured: bool
    google_linked: bool
    totp_enabled: bool
    password_changed_at: UtcDateTime | None = None
    # False for an email-code account: the page then asks for no password.
    has_password: bool
    # True when this session may add a first password with no emailed code (#3078).
    password_proof_fresh: bool = False
    sessions: list[SecuritySessionPublic]


class SecurityProof(BaseModel):
    # Required only for an account that has a password (ADR-0059 rule 3).
    password: str | None = Field(default=None, max_length=128)
    # Optional since #3083: a fresh "Confirm it's you" already proved the factor. A
    # value sent is still checked.
    code: str | None = Field(default=None, min_length=6, max_length=64)
    # An account with no password sends the code emailed by POST .../2fa/code with a
    # body proof (#3083), as turning two-step off does.
    email_code: str | None = Field(default=None, max_length=16)


class RecoveryCodesPublic(BaseModel):
    codes: list[str]


class TermsStatus(BaseModel):
    """The current Terms and Privacy Notice versions and the account's agreement."""

    terms_version: str
    privacy_version: str
    accepted_terms_version: str | None = None
    accepted_privacy_version: str | None = None
    accepted_at: UtcDateTime | None = None
    needs_acceptance: bool


class TermsAccept(BaseModel):
    """The versions shown on the "Agree" screen; they must be the current ones."""

    terms_version: str = Field(max_length=20)
    privacy_version: str = Field(max_length=20)


class TermsVersions(BaseModel):
    """The Terms and Privacy Notice versions in force; public, the same for everyone."""

    terms_version: str
    privacy_version: str
