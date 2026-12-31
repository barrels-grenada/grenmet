"""Request/response shapes for app-scoped sign-in (src/auth/apps.py)."""

import uuid
from typing import Annotated, Literal, Self

from pydantic import EmailStr, Field, model_validator

from src.models import BaseModel, UtcDateTime

PHONE_PATTERN = r"^\+[1-9]\d{7,14}$"
CODE_PATTERN = r"^\d{6}$"


#: Fields an app may ask for beyond id, name and email (``apps.PROFILE_FIELD_MENU``).
ProfileFieldName = Literal["photo", "phone"]
#: Every field a consent screen can list: the defaults, then the declared ones.
ConsentFieldName = Literal["name", "email", "photo", "phone"]


class AppIdentityPublic(BaseModel):
    id: str
    username: str
    email: str
    is_superuser: bool
    permission_keys: list[str]
    shown_name: str | None = Field(
        default=None,
        description="The name to show beside this person's work, or null when there "
        "is none to show. Never show the username or email address instead.",
    )


class AppPublic(BaseModel):
    key: str
    label: str
    self_signup: bool
    methods: list[str]


class AppEmailCodeStart(BaseModel):
    email: EmailStr
    #: Used only when this creates a new account.
    first_name: str | None = Field(default=None, max_length=100)
    last_name: str | None = Field(default=None, max_length=100)
    #: The versions of the Terms and Privacy Notice the person agreed to on the
    #: "Agree and create account" button (#3419, #3444). Only a new account needs
    #: them; the verify step records them after the second factor. Apps whose
    #: form shows no agreement line ignore them (#3695).
    terms_version: str | None = Field(default=None, max_length=20)
    privacy_version: str | None = Field(default=None, max_length=20)


class AccountEmailCodeStart(AppEmailCodeStart):
    """The account's code start: also carries the Turnstile token (#959)."""

    #: Required only while AUTH_TURNSTILE_SECRET_KEY is set on the API.
    turnstile_token: str | None = Field(default=None, max_length=2048)
    #: A random value the auth app keeps in this browser's cookie (never the email).
    #: With it the code email also carries a Continue link, which signs in only the
    #: browser that holds the same value (#3976).
    browser_nonce: str | None = Field(default=None, min_length=32, max_length=200)
    #: The unticked "Send me the Barrels newsletter" box. Nothing is subscribed until
    #: the code or link proves the mailbox.
    newsletter_opt_in: bool = False


class AccountEmailCodeLink(BaseModel):
    """The Continue link of a code email (``/code/link?token=``)."""

    token: str = Field(min_length=32, max_length=200)
    browser_nonce: str | None = Field(default=None, min_length=32, max_length=200)
    totp_code: str | None = Field(default=None, max_length=64)


class NewsletterSubscribe(BaseModel):
    """The public website newsletter box."""

    email: EmailStr
    #: Required while AUTH_TURNSTILE_SECRET_KEY is set on the API.
    turnstile_token: str | None = Field(default=None, max_length=2048)


class NewsletterConfirm(BaseModel):
    """The token of the newsletter confirmation email."""

    token: str = Field(min_length=32, max_length=200)


class NewsletterConfirmed(BaseModel):
    """The address that is now subscribed (it opens the front door pre-filled)."""

    email: EmailStr


class AppEmailCodeVerify(BaseModel):
    email: EmailStr
    code: str = Field(pattern=CODE_PATTERN)
    totp_code: str | None = Field(default=None, max_length=64)


class AppPasswordLogin(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    totp_code: str | None = Field(default=None, max_length=64)


class AppPhoneCodeStart(BaseModel):
    phone: str = Field(pattern=PHONE_PATTERN, description="E.164, e.g. +14734401234")
    channel: Literal["sms", "whatsapp"] = "sms"


class AppPhoneCodeVerify(BaseModel):
    totp_code: str | None = Field(default=None, max_length=64)
    phone: str = Field(pattern=PHONE_PATTERN)
    code: str = Field(pattern=CODE_PATTERN)


class AppHandoffStart(BaseModel):
    #: The auth.barrels.gd account session secret (never an app session).
    session_token: str = Field(min_length=1, max_length=500)
    #: Random value the app stored in its own cookie; redeem must present it.
    state: str = Field(min_length=16, max_length=200)
    #: Grant a self-sign-up app's default role ("Join <app>").
    join: bool = False
    #: Public clients only (ADR-0086): PKCE S256 challenge, base64url of the
    #: SHA-256 of the app's code verifier (43 characters). ``plain`` is refused.
    code_challenge: str | None = Field(
        default=None, min_length=43, max_length=43, pattern=r"^[A-Za-z0-9_-]{43}$"
    )
    code_challenge_method: Literal["S256"] | None = None
    #: Public clients only: one of the app's registered redirect URIs, exactly.
    redirect_uri: str | None = Field(default=None, max_length=500)
    #: The consent screen's answer (ADR-0072 decision 2, #2541): the declared fields
    #: the person ticked, and the ``version`` the screen showed. Sent together or not
    #: at all; recorded when the app redeems the code.
    consent_fields: list[ProfileFieldName] | None = Field(default=None, max_length=2)
    consent_version: str | None = Field(default=None, min_length=1, max_length=200)

    @model_validator(mode="after")
    def _consent_together(self) -> Self:
        if (self.consent_fields is None) != (self.consent_version is None):
            raise ValueError("Send consent_fields and consent_version together")
        return self


class AppHandoffCode(BaseModel):
    code: str
    #: The app's registered callback; auth redirects the browser here.
    callback_url: str


class AppHandoffRedeem(BaseModel):
    code: str = Field(min_length=16, max_length=200)
    state: str = Field(min_length=16, max_length=200)
    #: A confidential app's own secret, so only its web server can redeem codes.
    #: Public clients send ``code_verifier`` and ``redirect_uri`` instead.
    client_secret: str | None = Field(default=None, min_length=1, max_length=200)
    #: Public clients only (ADR-0086): the PKCE verifier (RFC 7636, 43 to 128 characters).
    code_verifier: str | None = Field(
        default=None, min_length=43, max_length=128, pattern=r"^[A-Za-z0-9._~-]+$"
    )
    #: Public clients only: the redirect URI the code was issued for.
    redirect_uri: str | None = Field(default=None, max_length=500)


class DeletedAccountsRequest(BaseModel):
    """The accounts a staff app keeps a copy of. The app proves itself with its secret."""

    client_secret: str = Field(min_length=1, max_length=200)
    account_ids: list[uuid.UUID] = Field(min_length=1, max_length=500)


class DeletedAccountsPublic(BaseModel):
    deleted: list[uuid.UUID]


class AccountSessionRequest(BaseModel):
    #: The auth.barrels.gd account session secret (never an app session).
    session_token: str = Field(min_length=1, max_length=500)


#: How an app connection was made (ADR-0072); the same values as the table check.
ConnectionSource = Literal["sign_in", "store", "invite", "account", "backfill"]


class AccountAppPublic(BaseModel):
    key: str
    label: str
    #: Where the app lives in this environment, so staging links to staging.
    url: str
    #: Whether this account can use the app now.
    joined: bool
    #: Whether "Join" is offered: instant for self-service apps, an access
    #: request for staff apps; never for superuser-granted apps (CMS).
    can_join: bool
    #: Staff apps: access was requested and awaits an administrator.
    pending: bool = False
    #: Whether the person may leave themselves (self sign-up apps).
    can_leave: bool
    #: When the current connection opened (ADR-0072). Null when no connection is
    #: open, for example when access comes from an organisation role.
    connected_at: UtcDateTime | None = None
    #: How the current connection was made. Null when no connection is open.
    source: ConnectionSource | None = None


class AppShelfPublic(BaseModel):
    """The person's apps for an app's Apps sheet (ADR-0072 decision 5, #2542).

    App keys only (the ``src/auth/apps.py`` registry keys), in registry order: the
    self-service apps with an open connection and the staff or admin-granted apps
    the person can use now. Labels and links come from the shared catalogue.
    """

    app_keys: list[Annotated[str, Field(max_length=64)]] = Field(max_length=64)


class AppJoinResult(BaseModel):
    joined: bool
    #: True when joining asked an administrator for access (staff apps).
    pending: bool = False


class AppLeaveResult(BaseModel):
    left: bool
    #: True when a role granted some other way (an administrator, an
    #: organisation assignment) still gives access, so leaving changed nothing.
    still_has_access: bool


class AppConsentPublic(BaseModel):
    """What an app reads about the signed-in person, and whether to ask first.

    ``fields`` comes from the server's app registry, never from the caller. Empty
    for an app that takes no connections (staff tools, CMS, the phone apps)."""

    key: str
    label: str
    #: What the consent screen lists, in order: name and email, then the fields the
    #: app declares.
    fields: list[ConsentFieldName]
    #: Send this back as ``consent_version`` with the handoff; null when nothing is asked.
    version: str | None
    #: True until the person agrees to this exact list on an open connection.
    consent_required: bool
    #: When the person last agreed on the open connection, or null.
    consented_at: UtcDateTime | None
    #: Declared fields the person currently lets the app read.
    granted_fields: list[ProfileFieldName]
