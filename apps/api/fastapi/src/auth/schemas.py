import uuid
from datetime import UTC, date, datetime
from typing import Annotated, Any, Literal, Self

from pydantic import (
    AfterValidator,
    ConfigDict,
    EmailStr,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from src.models import BaseModel, Message, UtcDateTime
from src.utils.phone import normalise_phone
from src.utils.text import bounded_text, clean_reason

from .models import AddressParish, RoleAssignmentScope, Title, UserBase
from .password_policy import PASSWORD_DESCRIPTION, BcryptSafe


# Properties to receive via API on creation
class UserCreate(UserBase):
    password: Annotated[str, BcryptSafe] = Field(
        min_length=8, max_length=128, description=PASSWORD_DESCRIPTION
    )


# Properties for user registration (public signup)
class UserRegister(BaseModel):
    email: EmailStr
    username: str = Field(min_length=3, max_length=255)
    password: Annotated[str, BcryptSafe] = Field(
        min_length=12, max_length=128, description=PASSWORD_DESCRIPTION
    )
    first_name: str = Field(min_length=1, max_length=100)
    middle_name: str | None = None
    last_name: str = Field(min_length=1, max_length=100)


# Properties to receive via API on update, all are optional
class UserUpdate(BaseModel):
    cms_access: Literal["none", "writer", "publisher"] = "none"
    cms_signal_access: Literal["none", "writer", "publisher"] = "none"
    email: EmailStr | None = None
    username: str | None = Field(default=None, min_length=3, max_length=255)
    title: Title | None = None
    first_name: str | None = Field(default=None, min_length=1, max_length=100)
    middle_name: str | None = Field(default=None, max_length=100)
    last_name: str | None = Field(default=None, min_length=1, max_length=100)
    password: Annotated[str, BcryptSafe] | None = Field(
        default=None, description=PASSWORD_DESCRIPTION
    )
    is_active: bool | None = None
    is_superuser: bool | None = None
    remove_authenticator: bool = Field(
        default=False,
        description=(
            "Only with `is_active: true` on an account that its owner closed "
            "(`closed_until`): also remove the authenticator and its recovery codes. "
            "Without it they stay and the owner needs them to sign in. 409 otherwise."
        ),
    )
    restore_closure_id: uuid.UUID | None = Field(
        default=None,
        description=(
            "With `is_active: true`: the `closure_id` that the administrator was shown. "
            "Needed to restore an account that its owner closed. 409, and nothing is "
            "changed, without it or when that closing has ended meanwhile, for example "
            "because somebody else restored the account."
        ),
    )


class UserDeleteMe(BaseModel):
    """Optional choices when deleting your own account (#2007)."""

    erase_business_contacts: bool = Field(
        default=False,
        description=(
            "Also erase your details from the contact list of every business you "
            "booked or bought from on Barrels. Without it they keep their own record, "
            "unlinked from your account."
        ),
    )
    restore_days: int | None = Field(
        default=None,
        ge=0,
        le=365,
        description=(
            "The days that `GET /auth/users/me/deletion-terms` gave and the person was "
            "shown, 0 included. 409, and nothing is deleted, when it is another number "
            "by now. Without it nothing is compared."
        ),
    )


class PersonalExportRequest(BaseModel):
    """Which form of the download to make (#2921)."""

    format: Literal["json", "html"] = Field(
        default="json",
        description=(
            "`json` for a file a program can read, `html` for one page a person can "
            "read. Both hold the same sections."
        ),
    )


class PersonalExportSection(BaseModel):
    """One part of the download: a title, a note and rows of plain values."""

    key: str = Field(description="Stable name of the section, such as `account`.")
    title: str
    note: str = Field(
        description="One plain sentence to read above the rows, or empty."
    )
    rows: list[dict[str, Any]] = Field(
        description="Rows of plain values; the fields differ per section."
    )


class PersonalExportNotIncluded(BaseModel):
    """One thing the file does not hold, why, and whom to ask."""

    what: str
    why: str
    ask: str


class PersonalExportFile(BaseModel):
    """The JSON form of the download (the HTML form holds the same sections)."""

    format_version: int
    made_at: str = Field(description="When the file was made, UTC, ending in `Z`.")
    about_this_file: str
    sections: list[PersonalExportSection]
    not_included: list[PersonalExportNotIncluded]


class UserUpdateMe(BaseModel):
    email: EmailStr | None = None
    username: str | None = Field(default=None, min_length=3, max_length=255)
    first_name: str | None = Field(default=None, min_length=1, max_length=100)
    middle_name: str | None = Field(default=None, max_length=100)
    last_name: str | None = Field(default=None, min_length=1, max_length=100)
    # Proof for a changed email (#3083): the 6-digit code sent to the NEW address by
    # POST /auth/users/me/email-change/code. Never stored.
    email_code: str | None = Field(default=None, min_length=6, max_length=6)

    @model_validator(mode="after")
    def _null_means_unchanged(self) -> Self:
        # email, username, first_name and last_name are NOT NULL columns: an
        # explicit null leaves them as they are instead of reaching the database.
        for name in ("email", "username", "first_name", "last_name"):
            if name in self.model_fields_set and getattr(self, name) is None:
                self.model_fields_set.discard(name)
        return self


def clean_name(value: str) -> str:
    """A name with the shared free-text cleaning (no control, bidi or zero-width
    characters) and single spaces; NUL is refused."""
    if "\x00" in value:
        raise ValueError("Enter a name")
    return " ".join((clean_reason(value) or "").split())


MIN_BIRTH_YEAR = 1900


def check_birth_date(value: date | None) -> date | None:
    """A real birth date: not in the future (Grenada time) and not before 1900."""
    if value is None:
        return None
    from src.auth.dob import today_in_grenada

    if value > today_in_grenada() or value.year < MIN_BIRTH_YEAR:
        raise ValueError("Enter a real date of birth")
    return value


def _clean_address_text(value: object) -> object:
    if not isinstance(value, str):
        return value
    if "\x00" in value:
        raise ValueError("Enter a valid address")
    return " ".join((clean_reason(value) or "").split())


class GrenadaAddress(BaseModel):
    """A postal address in Grenada. The country is always Grenada and is not sent."""

    model_config = ConfigDict(extra="forbid")

    line_1: str = Field(min_length=1, max_length=255, description="Street and number")
    line_2: str | None = Field(
        default=None, max_length=255, description="Optional: apartment, building"
    )
    town: str = Field(min_length=1, max_length=100, description="Town or village")
    parish: AddressParish

    @field_validator("line_1", "line_2", "town", mode="before")
    @classmethod
    def _text(cls, value: object) -> object:
        return _clean_address_text(value)

    @field_validator("line_2", mode="after")
    @classmethod
    def _line_2(cls, value: str | None) -> str | None:
        return value or None

    @field_validator("line_1", "town", mode="after")
    @classmethod
    def _required(cls, value: str) -> str:
        if not value:
            raise ValueError("This is required")
        return value


class AccountProfileUpdate(BaseModel):
    """The fields a person fills in after a quick sign-up. A field left out is not
    changed; a blank or null ``phone`` removes the number. A one-word name is
    allowed: the first name is required, the last name may be blank."""

    model_config = ConfigDict(extra="forbid")

    first_name: str | None = Field(default=None, max_length=100)
    last_name: str | None = Field(default=None, max_length=100)
    #: Honorific; the same enum and limits as the HR profile (ProfileDetailsUpdate).
    title: Title | None = None
    middle_name: str | None = Field(default=None, max_length=100)
    phone: str | None = Field(
        default=None,
        max_length=40,
        description="With the country code, e.g. +1 473 440 1234. Stored as E.164.",
    )
    date_of_birth: date | None = Field(
        default=None,
        description=(
            "Optional, never asked at sign-up. Once set it can only be moved later; "
            "an earlier date, or a re-add after removal, is refused (403). Null "
            "removes it and returns the account to the kid-safe defaults."
        ),
    )

    address: GrenadaAddress | None = Field(
        default=None,
        description=(
            "Optional postal address in Grenada, saved as a whole. Null removes it. "
            "Only the person reads it back; the audit log records that it changed, "
            "never what it said."
        ),
    )
    preferred_name: str | None = Field(
        default=None,
        max_length=100,
        description=(
            "Optional: what the account app greets the person by. Blank or null "
            "removes it."
        ),
    )
    onboarding_skipped: bool | None = Field(
        default=None,
        description=(
            "True records that the person skipped the profile set-up, on every "
            "device; false brings it back. Null leaves it unchanged."
        ),
    )

    @field_validator("preferred_name", mode="before")
    @classmethod
    def _preferred_name(cls, value: object) -> object:
        if value is None or not isinstance(value, str):
            return value
        return clean_name(value) or None

    @field_validator("date_of_birth")
    @classmethod
    def _date_of_birth(cls, value: date | None) -> date | None:
        return check_birth_date(value)

    @field_validator("middle_name", mode="before")
    @classmethod
    def _middle_name(cls, value: object) -> object:
        if value is None:
            return None
        if not isinstance(value, str):
            return value
        return clean_name(value) or None

    @field_validator("first_name", mode="before")
    @classmethod
    def _first_name(cls, value: object) -> object:
        if value is None:
            raise ValueError("Enter a name")
        if not isinstance(value, str):
            return value
        cleaned = clean_name(value)
        if not cleaned:
            raise ValueError("Enter a name")
        return cleaned

    @field_validator("last_name", mode="before")
    @classmethod
    def _last_name(cls, value: object) -> object:
        if value is None:
            return ""
        return clean_name(value) if isinstance(value, str) else value

    @field_validator("phone", mode="before")
    @classmethod
    def _phone(cls, value: object) -> str | None:
        return normalise_phone(value)


class AccountProfilePublic(BaseModel):
    """The signed-in person's own profile fields, for the account app's checklist."""

    email: str
    first_name: str
    last_name: str
    #: True while the first name is blank or is the stand-in a nameless sign-up
    #: stores (the part of the email before the @) with no last name.
    name_is_placeholder: bool
    #: The contact number (E.164), or null. Not the sign-in number. Also the HR
    #: profile's phone (one number, #2732).
    phone: str | None = None
    title: Title | None = None
    middle_name: str | None = None
    #: The person's own date of birth, or null. Only they and holders of
    #: ``user.date_of_birth.read`` ever see it.
    date_of_birth: date | None = None
    #: True with no date of birth, or under 13 today: apps read this, never the date.
    kid_safe_defaults: bool = True
    #: True once a date was ever set. Then only a removal or a later date is open to
    #: the person; a re-add or an earlier date needs Barrels support.
    date_of_birth_ever_set: bool = False
    #: The person's own postal address in Grenada, or null.
    address: GrenadaAddress | None = None
    #: What the account app greets the person by, or null.
    preferred_name: str | None = None
    #: True once the person skipped the profile set-up (any device).
    onboarding_skipped: bool = False


class DateOfBirthStaffSet(BaseModel):
    """Staff set a date on someone's behalf (earlier date or re-add)."""

    date_of_birth: date
    #: Why; stored in the audit entry only (3 to 500 characters).
    reason: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=3, max_length=500)
    ]

    @field_validator("date_of_birth")
    @classmethod
    def _date_of_birth(cls, value: date) -> date:
        checked = check_birth_date(value)
        assert checked is not None
        return checked

    @field_validator("reason", mode="before")
    @classmethod
    def _clean_reason(cls, value: object) -> object:
        if isinstance(value, str):
            return clean_reason(value)
        return value


class DateOfBirthStaffView(BaseModel):
    user_id: uuid.UUID
    date_of_birth: date | None
    kid_safe_defaults: bool
    date_of_birth_ever_set: bool


class UsernameStatus(BaseModel):
    """Where the signed-in person stands with their username (#2680). The server
    decides every field; the web app only mirrors it."""

    username: str
    #: ``first``: the free first choice is still open. ``fix``: one change is left,
    #: until ``change_allowed_until``. ``locked``: only Barrels support can change it.
    state: Literal["first", "fix", "locked"]
    can_change: bool
    #: End of the 14-day window while ``state`` is ``fix``; otherwise null.
    change_allowed_until: UtcDateTime | None = None
    #: Free names built from the person's name, for the first choice (empty otherwise).
    suggestions: list[str]


class UsernameChoose(BaseModel):
    #: Trimmed and lower-cased by the server, then checked: 3 to 30 characters, lowercase
    #: letters, numbers, dots and underscores, starting with a letter, no two dots in a row.
    username: str = Field(min_length=1, max_length=64)


class AdminUsernameChange(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    #: Why support is changing it; stored in the audit entry only (3 to 500 characters).
    reason: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=3, max_length=500)
    ]

    @field_validator("reason", mode="before")
    @classmethod
    def _clean_reason(cls, value: object) -> object:
        if isinstance(value, str):
            return clean_reason(value)
        return value


class AdminUsernameResult(BaseModel):
    user_id: uuid.UUID
    username: str
    previous_username: str
    #: The old name stays out of circulation until this time (90 days).
    previous_held_until: UtcDateTime


class EmailChangeCodeRequest(BaseModel):
    """The new address a code is sent to (#3083)."""

    email: EmailStr


class UpdatePassword(BaseModel):
    # Optional since #3083: the route needs a fresh "Confirm it's you" instead. A value
    # sent is still checked.
    current_password: str | None = None
    new_password: Annotated[str, BcryptSafe] = Field(
        min_length=12, max_length=128, description=PASSWORD_DESCRIPTION
    )


class AddPassword(BaseModel):
    """The first password of a code-only account (#3078).

    ``email_code`` is needed only when the session did not prove the mailbox lately."""

    new_password: Annotated[str, BcryptSafe] = Field(
        min_length=12, max_length=128, description=PASSWORD_DESCRIPTION
    )
    email_code: str | None = Field(default=None, min_length=6, max_length=64)


# Properties to return via API, id is always required
class UserPublic(UserBase):
    cms_access: Literal["none", "writer", "publisher"] = "none"
    cms_signal_access: Literal["none", "writer", "publisher"] = "none"
    registration_pending: bool = False
    #: When this account asked for staff access (ADR-0017); null if never.
    staff_access_requested_at: UtcDateTime | None = None
    id: uuid.UUID
    created_at: UtcDateTime
    updated_at: UtcDateTime
    last_login_at: UtcDateTime | None = None
    full_name: str  # Computed field from first_name and last_name
    closed_until: UtcDateTime | None = Field(
        default=None,
        description=(
            "The owner closed this account and can restore it until then (#5140). Null "
            "for an open account and for one that an administrator switched off."
        ),
    )
    closure_id: uuid.UUID | None = Field(
        default=None,
        description="The closing that `closed_until` is about. Send it back to restore.",
    )


class StaffMePublic(UserPublic):
    """``GET /auth/staff/me``: the signed-in staff account and its admin console keys."""

    #: The admin console permission keys this account holds, sorted (ADR-0070). A
    #: superuser holds all of them. Display only: FastAPI re-checks every call.
    console_keys: list[str]


class UsersPublic(BaseModel):
    data: list[UserPublic]
    count: int


# User Image schemas
class UserImageBase(BaseModel):
    alt_text: str | None = None
    object_key: str


class UserImageCreate(UserImageBase):
    pass


class UserImageUpdate(BaseModel):
    alt_text: str | None = None
    object_key: str | None = None


class UserImagePublic(UserImageBase):
    id: uuid.UUID
    created_at: UtcDateTime
    updated_at: UtcDateTime
    user_id: uuid.UUID


# Role schemas
class RoleBase(BaseModel):
    name: str
    description: str = ""


class RoleCreate(RoleBase):
    # Column widths of ``role`` (String(100), String(500)); NUL cannot be stored.
    name: Annotated[str, bounded_text(100, 1)]
    description: Annotated[str, bounded_text(500)] = ""


class RoleUpdate(BaseModel):
    name: Annotated[str, bounded_text(100, 1)] | None = None
    description: Annotated[str, bounded_text(500)] | None = None

    @model_validator(mode="after")
    def _null_means_unchanged(self) -> Self:
        # ``role.name`` and ``role.description`` are NOT NULL and the schema allows
        # null: an explicit null leaves the field as it is.
        for name in ("name", "description"):
            if name in self.model_fields_set and getattr(self, name) is None:
                self.model_fields_set.discard(name)
        return self


class RolePublic(RoleBase):
    id: uuid.UUID
    created_at: UtcDateTime
    updated_at: UtcDateTime


class RolesPublic(BaseModel):
    data: list[RolePublic]
    count: int


# Permission schemas
class PermissionBase(BaseModel):
    key: str | None = None
    action: str
    entity: str
    access: str
    description: str = ""


class PermissionCreate(PermissionBase):
    # Column widths of ``permission``; NUL cannot be stored.
    key: Annotated[str, bounded_text(120)] | None = None
    action: Annotated[str, bounded_text(50)]
    entity: Annotated[str, bounded_text(50)]
    access: Annotated[str, bounded_text(50)]
    description: Annotated[str, bounded_text(500)] = ""


class PermissionUpdate(BaseModel):
    key: Annotated[str, bounded_text(120)] | None = None
    action: Annotated[str, bounded_text(50)] | None = None
    entity: Annotated[str, bounded_text(50)] | None = None
    access: Annotated[str, bounded_text(50)] | None = None
    description: Annotated[str, bounded_text(500)] | None = None


class PermissionPublic(PermissionBase):
    id: uuid.UUID
    created_at: UtcDateTime
    updated_at: UtcDateTime


class PermissionsPublic(BaseModel):
    data: list[PermissionPublic]
    count: int


# Session schemas
class SessionBase(BaseModel):
    mfa_verified_at: UtcDateTime | None = None
    expires_at: UtcDateTime
    client_type: str
    app_name: str | None = None
    last_used_at: UtcDateTime
    revoked_at: UtcDateTime | None = None


class StepUpRequest(BaseModel):
    """An authenticator (TOTP) code. Recovery codes are not accepted (ADR-0070)."""

    code: str = Field(min_length=6, max_length=10)
    action: Literal["view_pay", "other_admin"] | None = Field(
        default=None,
        description="What this step-up approves (#4247). `view_pay` opens only the "
        "organisation-wide pay reads; `other_admin` every other high-impact action. "
        "Left out, the stamp stays session-wide.",
    )


class StepUpPublic(BaseModel):
    step_up_verified_at: UtcDateTime
    expires_at: UtcDateTime


class SessionCreate(BaseModel):
    mfa_verified_at: UtcDateTime | None = None
    step_up_verified_at: UtcDateTime | None = None
    email_code_verified_at: UtcDateTime | None = None
    signed_in_at: UtcDateTime | None = None
    privileged: bool = False
    user_id: uuid.UUID
    session_token: str
    expires_at: UtcDateTime
    client_type: str = Field(default="web", min_length=1, max_length=50)
    app_name: str | None = Field(default=None, max_length=100)
    user_agent: str | None = Field(default=None, max_length=500)
    ip_address: str | None = Field(default=None, max_length=64)
    last_used_at: UtcDateTime | None = None


class SessionPublic(SessionBase):
    id: uuid.UUID
    created_at: UtcDateTime
    updated_at: UtcDateTime
    user_id: uuid.UUID


class SessionLoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    client_type: str = Field(default="web", min_length=1, max_length=50)
    app_name: str | None = Field(default=None, max_length=100)
    totp_code: str | None = Field(default=None, max_length=64)


class SessionTokenRequest(BaseModel):
    session_token: str = Field(min_length=32, max_length=500)


class SessionLogoutRequest(SessionTokenRequest):
    this_device: bool = Field(
        default=False,
        description="The person pressed Sign out: end the account session and every "
        "app they opened in this browser. Left out, only what a staff app's or the "
        "account session's end takes with it.",
    )
    next_session_token: str | None = Field(
        default=None,
        min_length=32,
        max_length=500,
        description="The session that took this one's place in the browser. For the "
        "same person the everyday apps stay open and belong to the new sign-in; for "
        "another person everything of the old one ends.",
    )


class SessionLockRequest(SessionTokenRequest):
    account: uuid.UUID = Field(description="The account the page was opened for.")


class SessionStateRequest(SessionTokenRequest):
    account: uuid.UUID | None = Field(
        default=None,
        description="The account the page was opened for; left out by a page that "
        "only asks whose session this is.",
    )
    active: bool = Field(
        default=False,
        description="The person did something on the page: count it as activity.",
    )


class SessionStatePublic(BaseModel):
    """Where a staff app's session stands. Seconds, so a wrong clock does no harm."""

    account: uuid.UUID
    name: str
    status: Literal["open", "locked"]
    locks_in_seconds: int = Field(description="0 when locked.")
    ends_in_seconds: int
    #: What unlocks it. Both false while it is open.
    password: bool = False
    passkey: bool = False


class PasskeyAssertionResponse(BaseModel):
    client_data_json: str = Field(alias="clientDataJSON", max_length=4096)
    authenticator_data: str = Field(alias="authenticatorData", max_length=4096)
    signature: str = Field(max_length=4096)
    user_handle: str | None = Field(default=None, alias="userHandle", max_length=256)


class PasskeyAssertion(BaseModel):
    """What ``navigator.credentials.get`` returned, as JSON. Other members are ignored."""

    # A credential ID has at most 1023 bytes, 1364 characters in base64url.
    id: str = Field(max_length=1400)
    raw_id: str = Field(alias="rawId", max_length=1400)
    type: Literal["public-key"]
    response: PasskeyAssertionResponse


class SessionUnlockRequest(SessionLockRequest):
    """One proof: the password, or the browser's answer to the passkey options."""

    password: str | None = Field(default=None, min_length=1, max_length=128)
    ceremony_token: str | None = Field(default=None, min_length=32, max_length=256)
    credential: PasskeyAssertion | None = None

    @model_validator(mode="after")
    def _one_proof(self) -> Self:
        passkey = self.ceremony_token is not None and self.credential is not None
        if (self.password is not None) == passkey:
            raise ValueError("Send the password or the passkey answer")
        return self


class SessionUserPublic(BaseModel):
    """Minimal user projection returned with browser session credentials.

    A self-service app (ADR-0072 decision 2, #2541) always gets ``is_superuser``
    false, and ``phone`` and ``has_photo`` only for the fields the person granted
    it; null means not granted. Staff apps and the account keep this projection.
    """

    email: EmailStr
    full_name: str
    id: uuid.UUID
    is_active: bool
    is_superuser: bool
    #: The person's verified sign-in number (E.164), when granted to this app.
    phone: str | None = Field(default=None, max_length=20)
    #: Whether the person has a profile photo, when the photo is granted to this app.
    has_photo: bool | None = None


# --- Two-factor authentication ---


class TwoFactorSetupResponse(BaseModel):
    secret: str
    provisioning_uri: str
    # True for a privileged account: a one-time code was emailed to it and activation
    # needs that code as ``email_code`` alongside the authenticator code.
    email_code_required: bool = False


class TwoFactorCodeRequest(BaseModel):
    code: str = Field(min_length=6, max_length=10)
    # The emailed code. Required only to activate the first authenticator of a
    # privileged account (issue #625); ignored otherwise.
    email_code: str | None = Field(default=None, min_length=6, max_length=6)


class TwoFactorDisableRequest(BaseModel):
    # All three are optional since #3083: the route needs a fresh "Confirm it's you"
    # instead. Anything sent is still checked as before.
    code: str | None = Field(default=None, min_length=6, max_length=64)
    # An account with a password sends it. An account that signs in with email codes
    # has none and sends email_code instead (#3080).
    password: str | None = Field(default=None, min_length=8, max_length=128)
    email_code: str | None = Field(default=None, max_length=16)


class TwoFactorActivatedPublic(BaseModel):
    """Two-step is on. ``recovery_codes`` are shown once; only hashes are stored."""

    enabled: bool
    recovery_codes: list[str]


class TwoFactorStatusPublic(BaseModel):
    enabled: bool


class SessionAuthenticationBase(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"
    access_token_expires_at: UtcDateTime
    session_expires_at: UtcDateTime
    session: SessionPublic
    user: SessionUserPublic


class SessionLoginResponse(SessionAuthenticationBase):
    session_token: str


class SessionAccessTokenResponse(SessionAuthenticationBase):
    #: Told to Events only, which then keeps this account out of individual
    #: analytics. True only for a recorded date of birth that says under 13.
    recorded_under_13: bool | None = None


class NewPassword(BaseModel):
    token: str
    new_password: Annotated[str, BcryptSafe] = Field(
        min_length=12, max_length=128, description=PASSWORD_DESCRIPTION
    )


class PasswordResetSignIn(NewPassword):
    """A reset that also signs the person in (#3085)."""

    totp_code: str | None = Field(default=None, max_length=64)
    client_type: str = Field(default="web", min_length=1, max_length=50)
    app_name: str | None = Field(default=None, max_length=100)


class PasswordResetResponse(Message):
    # For the sign-in form that follows. The link went to this address.
    email: str
    # False for an account still waiting to set a password: password sign-in refuses
    # it, so the person signs in with an emailed code.
    password_ready: bool


class PasswordResetSignInResponse(BaseModel):
    message: str
    # None for an account that is still waiting to set a password: password sign-in
    # refuses it, so the person signs in with an emailed code instead.
    session: SessionLoginResponse | None = None


def _naive_utc(value: datetime) -> datetime:
    """The naive UTC time of the column; a time without an offset is UTC already."""
    if value.tzinfo is None:
        return value
    try:
        return value.astimezone(UTC).replace(tzinfo=None)
    except OverflowError as exc:
        raise ValueError("The date is out of range") from exc


RoleEnd = Annotated[UtcDateTime, AfterValidator(_naive_utc)]


class UserRoleAssignmentBase(BaseModel):
    user_id: uuid.UUID
    role_id: uuid.UUID
    scope: RoleAssignmentScope = RoleAssignmentScope.SELF
    department_id: str | None = None
    effective_to: RoleEnd | None = None


class UserRoleAssignmentCreate(UserRoleAssignmentBase):
    organisation_id: str | None = None


class UserRoleAssignmentUpdate(BaseModel):
    scope: RoleAssignmentScope | None = None
    department_id: str | None = None
    effective_to: RoleEnd | None = None


class UserRoleAssignmentPublic(UserRoleAssignmentBase):
    authority_assignment_id: uuid.UUID | None = None
    is_effective: bool = True
    organisation_id: str
    id: uuid.UUID
    effective_from: UtcDateTime
    created_at: UtcDateTime
    updated_at: UtcDateTime


class UserRoleAssignmentsPublic(BaseModel):
    data: list[UserRoleAssignmentPublic]
    count: int


class EffectiveAccess(BaseModel):
    is_superuser: bool
    role_names: list[str]
    permission_keys: list[str]
    global_permission_keys: list[str] = Field(
        default_factory=list,
        description="Preserved never-scoped legacy permissions for shared global definitions; organisation-scoped ALL grants are excluded.",
    )
    all_scope_permission_keys: list[str] = Field(
        default_factory=list,
        description="Permissions from live ALL assignments or preserved unscoped legacy roles; organisation boundaries still apply.",
    )


class ReviewInput(BaseModel):
    decision: Literal["RETAIN", "REVOKE"]
    reason: str = Field(min_length=5, max_length=1000)


class ReviewPublic(BaseModel):
    id: uuid.UUID
    assignment_id: uuid.UUID
    subject_id: uuid.UUID
    reviewer_id: uuid.UUID
    decision: str
    reason: str
    created_at: UtcDateTime


class ReviewAssignment(BaseModel):
    id: uuid.UUID
    user_id: uuid.UUID
    name: str
    role: str
    scope: str
    department_id: str | None
    effective_from: UtcDateTime
    effective_to: UtcDateTime | None
    is_superuser: bool
    permissions: list[str]


class AccessReviewData(BaseModel):
    assignments: list[ReviewAssignment]
    reviews: list[ReviewPublic]
    superusers: list[str]


class RoleConfiguration(BaseModel):
    id: uuid.UUID
    name: str
    permission_keys: list[str]


class RolePermissionsInput(BaseModel):
    permission_keys: list[str] = Field(max_length=100)
