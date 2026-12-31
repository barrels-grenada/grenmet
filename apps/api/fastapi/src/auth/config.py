import secrets
import warnings
from typing import Literal, Self

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

#: Single sign-on client secret per registered app (src/auth/apps.py, ADR-0017).
#: An empty secret switches single sign-on off for that app. Ticketing has none.
SSO_CLIENT_SECRET_FIELDS: dict[str, str] = {
    "events": "EVENTS_SSO_CLIENT_SECRET",
    "gaa-admin": "GAA_ADMIN_SSO_CLIENT_SECRET",
    "barrels-admin": "BARRELS_ADMIN_SSO_CLIENT_SECRET",
    "cap": "CAP_SSO_CLIENT_SECRET",
    "ops": "OPS_SSO_CLIENT_SECRET",
    "hr": "HR_SSO_CLIENT_SECRET",
    "cms": "CMS_SSO_CLIENT_SECRET",
    "weather": "WEATHER_SSO_CLIENT_SECRET",
    "mbia": "MBIA_SSO_CLIENT_SECRET",
    "signal": "SIGNAL_SSO_CLIENT_SECRET",
    "docs": "DOCS_SSO_CLIENT_SECRET",
    "gmsdash": "GMSDASH_SSO_CLIENT_SECRET",
    "bookings": "BOOKINGS_SSO_CLIENT_SECRET",
    "account": "ACCOUNT_SSO_CLIENT_SECRET",
}
#: Staff apps that cannot sign in without single sign-on, so every deployment
#: sets their secret. Must match REQUIRED_SECRETS in scripts/production/render-env.py.
REQUIRED_SSO_CLIENT_SECRETS: tuple[str, ...] = (
    "GAA_ADMIN_SSO_CLIENT_SECRET",
    "CMS_SSO_CLIENT_SECRET",
)
#: Shortest single sign-on client secret a deployment accepts (render-env.py).
MIN_SSO_CLIENT_SECRET_LENGTH = 32


class AuthConfig(BaseSettings):
    """Auth-domain settings loaded from env. Decoupled from global Settings."""

    model_config = SettingsConfigDict(
        env_file=".env.local",
        env_ignore_empty=True,
        hide_input_in_errors=True,
        extra="ignore",
    )

    API_V1_STR: str = "/api/v1"
    GOOGLE_CLIENT_ID: str = ""
    GOOGLE_CLIENT_SECRET: SecretStr = SecretStr("")
    GOOGLE_REDIRECT_URI: str = ""
    # Sign-up with Google (#2513). Off: a verified Google email on any domain may
    # create a new account. On: a non-gmail address also needs Google's `hd` claim
    # to equal its domain, as it does for an existing account.
    GOOGLE_SIGNUP_REQUIRE_HD: bool = False
    AUTH_FRONTEND_URL: str = "http://localhost:3000"
    ALLOW_PUBLIC_SIGNUP: bool = True
    # The phone apps' own sign-in routes (`/auth/apps/{app}/email-code/*`, ADR-0061)
    # for public clients (ADR-0086). Every phone app now signs in at auth.barrels.gd,
    # so these answer 410 once this is off. Leave it on until no installed copy of a
    # phone app calls them (ADR-0086 step 5, #3777); Events and the other web apps are
    # not public clients and are never affected.
    PUBLIC_CLIENT_EMAIL_CODE_ENABLED: bool = True
    # Refuse a new password found in a known breach (src/auth/breached_passwords.py,
    # #2422). Unset: on in production only, off in local and staging.
    BREACH_CHECK_ENABLED: bool | None = None
    # App-scoped sign-in (src/auth/apps.py). Each self-service app has its own
    # sign-in pages, session cookie and Google redirect; see ADR-0016.
    EVENTS_APP_URL: str = "http://localhost:3009"
    EVENTS_GOOGLE_REDIRECT_URI: str = ""
    # Shared with the Events web server; it must present this to redeem a
    # single sign-on code (ADR-0017). Empty disables single sign-on for Events.
    EVENTS_SSO_CLIENT_SECRET: SecretStr = SecretStr("")
    # Staff apps that sign in through auth.barrels.gd (ADR-0017). An empty
    # secret switches single sign-on off for that app.
    GAA_ADMIN_APP_URL: str = "http://localhost:3001"
    GAA_ADMIN_SSO_CLIENT_SECRET: SecretStr = SecretStr("")
    BARRELS_ADMIN_APP_URL: str = "http://localhost:3012"
    BARRELS_ADMIN_SSO_CLIENT_SECRET: SecretStr = SecretStr("")
    # The CAP warning desk at cap.barrels.gd/desk (apps/web/cap). Staff scope:
    # ordinary staff tokens, so the /api/v1/cap/* permission checks apply.
    CAP_APP_URL: str = "http://localhost:3010"
    CAP_SSO_CLIENT_SECRET: SecretStr = SecretStr("")
    # Operations picture desk (apps/web/ops, #3783): a staff-scope app.
    OPS_APP_URL: str = "http://localhost:3044"
    OPS_SSO_CLIENT_SECRET: SecretStr = SecretStr("")
    HR_APP_URL: str = "http://localhost:3016"
    HR_SSO_CLIENT_SECRET: SecretStr = SecretStr("")
    CMS_APP_URL: str = "http://localhost:3006"
    CMS_SSO_CLIENT_SECRET: SecretStr = SecretStr("")
    # Public sites with "Sign in" (ADR-0017 step 4); members join automatically.
    WEATHER_APP_URL: str = "http://localhost:3003"
    WEATHER_SSO_CLIENT_SECRET: SecretStr = SecretStr("")
    MBIA_APP_URL: str = "http://localhost:3005"
    MBIA_SSO_CLIENT_SECRET: SecretStr = SecretStr("")
    SIGNAL_APP_URL: str = "http://localhost:3004"
    SIGNAL_SSO_CLIENT_SECRET: SecretStr = SecretStr("")
    DOCS_APP_URL: str = "http://localhost:3002"
    DOCS_SSO_CLIENT_SECRET: SecretStr = SecretStr("")
    GMSDASH_APP_URL: str = "http://localhost:3013"
    GMSDASH_SSO_CLIENT_SECRET: SecretStr = SecretStr("")
    BOOKINGS_APP_URL: str = "http://localhost:3015"
    BOOKINGS_SSO_CLIENT_SECRET: SecretStr = SecretStr("")
    # Barrels account (apps/web/account, ADR-0057): a person's profile and
    # security pages, separate from sign-in. Self-service, like the sites.
    ACCOUNT_APP_URL: str = "http://localhost:3018"
    ACCOUNT_SSO_CLIENT_SECRET: SecretStr = SecretStr("")
    # Printix scanner and organiser app (ADR-0061): browser-only, no client secret,
    # so it never takes part in single sign-on. Sign-in is from its own pages.
    # Issue #2851: blank TICKETING_APP_URL falls back to the retired PRINTIX_APP_URL.
    TICKETING_APP_URL: str = ""
    PRINTIX_APP_URL: str = ""
    # Shop Keeper till app (ADR-0063): browser-only, no client secret, email-code
    # sign-in, the everyday session rule (ADR-0086). Its own pages, never single sign-on.
    SHOPKEEPER_APP_URL: str = "https://shopkeeper.barrels.gd"
    # Salesbus van-sales app (ADR-0063, #2670): the same kind of app as Shop Keeper.
    SALESBUS_APP_URL: str = "https://salesbus.barrels.gd"
    # Janitor app for cleaners (ADR-0079, #2891): the same kind of app as Salesbus.
    # The organisation is a path on this host (janitor.barrels.gd/<org>).
    JANITOR_APP_URL: str = "https://janitor.barrels.gd"
    # Barrels Parking (phone app, public client).
    CARPARK_APP_URL: str = "https://park.barrels.gd"
    # Bus app for drivers and riders (ADR-0079, #2894), same kind of app as Janitor.
    BUS_APP_URL: str = "https://bus.barrels.gd"
    # One-time codes by SMS/WhatsApp. "disabled" until a provider is chosen
    # (every message costs money); "console" logs codes for local development.
    PHONE_OTP_PROVIDER: Literal["disabled", "console"] = "disabled"

    # Unset (or empty) resolves to "enforce" in staging and production and to
    # "disabled" locally (owner decision 2026-10-25, issue #501): a privileged
    # account without an enrolled authenticator is refused with
    # ``mfa_enrolment_required``. Set "disabled" explicitly to opt out.
    AUTH_PRIVILEGED_MFA_MODE: Literal["disabled", "enforce"] | None = None
    # A closed account can be restored for this many days, then it is wiped (#5140).
    # A change counts for accounts closed after it; the promised dates stay.
    ACCOUNT_RESTORE_DAYS: int = Field(default=30, ge=7, le=90)
    # How long a step-up (authenticator code re-entered for a high-impact admin action)
    # stays valid, in minutes (ADR-0070 section 3).
    AUTH_STEP_UP_MAX_AGE_MINUTES: int = Field(default=10, ge=1, le=120)
    # Dedicated Fernet keys: first encrypts; remaining keys decrypt during rotation.
    AUTH_TOTP_ENCRYPTION_KEYS: list[str] = []

    SECRET_KEY: SecretStr = SecretStr(secrets.token_urlsafe(32))
    # Retired SECRET_KEY values, as a JSON array, that still verify the tokens they
    # signed after a rotation; only SECRET_KEY signs (src/auth/signed_jwt.py, #2919).
    AUTH_PREVIOUS_SECRET_KEYS: list[SecretStr] = []
    # Legacy OAuth2 bearer token (/auth/token). Short-lived by default: the
    # primary web path is the cookie-session (15-min access + 30-day rotating
    # session via /auth/sessions/refresh), so bearer tokens need not be long-lived.
    # Override ACCESS_TOKEN_EXPIRE_MINUTES for non-interactive/service clients if needed.
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60
    SESSION_ACCESS_TOKEN_EXPIRE_MINUTES: int = 15
    # Session lifetimes (#2915, NIST SP 800-63B-4 AAL2, ASVS 7.3). Counted from the
    # original sign-in and carried through every refresh, so refreshing never extends
    # them. ``src/auth/session_policy.py`` is the one place that applies them.
    # Ordinary sessions (account and self-service apps): absolute days, idle days.
    SESSION_EXPIRE_DAYS: int = Field(default=30, ge=1, le=90)
    SESSION_IDLE_DAYS: int = Field(default=14, ge=1, le=90)
    # Work sessions (staff-scope apps, CMS, and a privileged person in any app):
    # absolute hours, idle minutes (ADR-0086, amended 27 Dec 2026). NIST SP 800-63B-4
    # asks for at most 24 hours and 1 hour at AAL2. An idle session of a staff app is
    # locked, not ended: see ``session_lock``.
    SESSION_PRIVILEGED_ABSOLUTE_HOURS: int = Field(default=12, ge=1, le=24)
    SESSION_PRIVILEGED_IDLE_MINUTES: int = Field(default=60, ge=1, le=240)
    # A rotated secret replayed within this many seconds is a retry (two tabs, a lost
    # response) and gets a plain 401. After it, the replay ends the session chain (#2193).
    SESSION_REUSE_GRACE_SECONDS: int = 30
    # GMS Admin's host-only session cookie (ADR-0017). Its same-origin proxy
    # forwards it to the cookie-authenticated routes (src/auth/browser.py).
    BROWSER_SESSION_COOKIE_NAME: str = "admin_session"
    # Account lockout (Redis-backed; disabled when REDIS_URL is unset — fail-open).
    # Failed password sign-ins from one client address to one account lock that pair
    # (#2342). Signed-in password and code proofs use the same threshold.
    LOGIN_MAX_FAILED_ATTEMPTS: int = 5
    # Failed sign-ins to one account from any address lock the account everywhere.
    # The old account-wide threshold, so spreading guesses over many addresses buys
    # no more than before; the per-address lock above only tightens.
    LOGIN_MAX_FAILED_ATTEMPTS_PER_ACCOUNT: int = 10
    LOGIN_LOCKOUT_SECONDS: int = 900
    LOGIN_FAILURE_WINDOW_SECONDS: int = 900
    ENVIRONMENT: Literal["local", "staging", "production"] = "local"
    # Passkeys (ADR-0082). The relying party ID is permanent: changing it makes every
    # passkey useless. Left blank, it follows ENVIRONMENT (see ``_passkey_defaults``).
    # The one allowed origin is the auth site, matched exactly and never widened.
    PASSKEY_RP_ID: str = ""
    PASSKEY_ORIGIN: str = ""
    PASSKEY_RP_NAME: str = "Barrels"
    # bcrypt cost factor. 12 is the modern recommended minimum and is
    # enforced as a floor outside local; test runs lower it (BCRYPT_ROUNDS=4)
    # because each hash+verify at cost 12 costs ~440ms, which dominated CI.
    BCRYPT_ROUNDS: int = 12

    @field_validator("AUTH_PRIVILEGED_MFA_MODE", mode="before")
    @classmethod
    def _empty_mfa_mode_is_unset(cls, value: object) -> object:
        return None if value == "" else value

    def _check_default_secret(self, var_name: str, value: str | None) -> None:
        if value == "changethis":
            message = (
                f'The value of {var_name} is "changethis", '
                "for security, please change it, at least for deployments."
            )
            if self.ENVIRONMENT == "local":
                warnings.warn(message, stacklevel=1)
            else:
                raise ValueError(message)

    def _validate_secret_strength(self, var_name: str, value: str | None) -> None:
        if self.ENVIRONMENT == "local":
            return
        if not value:
            raise ValueError(
                f"{var_name} is required in {self.ENVIRONMENT} environment"
            )
        min_lengths = {"SECRET_KEY": 32}
        min_length = min_lengths.get(var_name, 8)
        if len(value) < min_length:
            raise ValueError(
                f"{var_name} must be at least {min_length} characters long "
                f"(current: {len(value)} characters)"
            )
        if value.isdigit():
            raise ValueError(f"{var_name} cannot be only numbers")
        if value.isalpha():
            raise ValueError(f"{var_name} cannot be only letters")
        weak_passwords = ["password", "123456", "admin", "test", "secret"]
        if value.lower() in weak_passwords:
            raise ValueError(f"{var_name} uses a common weak password")

    def _check_previous_keys(self) -> None:
        """Retired keys are optional; a listed one must still be a strong key."""
        if self.ENVIRONMENT == "local":
            return
        if any(len(k.get_secret_value()) < 32 for k in self.AUTH_PREVIOUS_SECRET_KEYS):
            raise ValueError(
                "Every AUTH_PREVIOUS_SECRET_KEYS value must be at least 32 characters"
            )

    def sso_client_secret(self, field: str) -> str:
        """The plain value of one ``*_SSO_CLIENT_SECRET`` field ("" when unset)."""
        value: SecretStr = getattr(self, field)
        return value.get_secret_value()

    @model_validator(mode="after")
    def _ticketing_app_url_fallback(self) -> Self:
        if not self.TICKETING_APP_URL:
            self.TICKETING_APP_URL = self.PRINTIX_APP_URL or "https://scan.barrels.gd"
        return self

    @model_validator(mode="after")
    def _passkey_defaults(self) -> Self:
        rp_id, origin = {
            "production": ("barrels.gd", "https://auth.barrels.gd"),
            "staging": ("staging.barrels.gd", "https://auth.staging.barrels.gd"),
        }.get(self.ENVIRONMENT, ("localhost", self.AUTH_FRONTEND_URL.rstrip("/")))
        self.PASSKEY_RP_ID = self.PASSKEY_RP_ID or rp_id
        self.PASSKEY_ORIGIN = self.PASSKEY_ORIGIN or origin
        return self

    @model_validator(mode="after")
    def _check_lockout_policy(self) -> Self:
        for name in (
            "LOGIN_MAX_FAILED_ATTEMPTS",
            "LOGIN_MAX_FAILED_ATTEMPTS_PER_ACCOUNT",
            "LOGIN_LOCKOUT_SECONDS",
            "LOGIN_FAILURE_WINDOW_SECONDS",
        ):
            if getattr(self, name) < 1:
                raise ValueError(f"{name} must be at least 1")
        if self.LOGIN_MAX_FAILED_ATTEMPTS_PER_ACCOUNT < self.LOGIN_MAX_FAILED_ATTEMPTS:
            raise ValueError(
                "LOGIN_MAX_FAILED_ATTEMPTS_PER_ACCOUNT must be at least "
                "LOGIN_MAX_FAILED_ATTEMPTS: the account-wide lock is the looser one"
            )
        return self

    @model_validator(mode="after")
    def _enforce_auth_secrets(self) -> Self:
        # Outside local, refuse the generated ephemeral default. The default is
        # cryptographically strong, so it passes every check below — which would
        # silently hide a missing SECRET_KEY env var. An ephemeral key differs
        # per worker and per restart, invalidating all tokens. Require it explicitly.
        if self.ENVIRONMENT != "local" and "SECRET_KEY" not in self.model_fields_set:
            raise ValueError(
                f"SECRET_KEY must be set explicitly in the {self.ENVIRONMENT} "
                "environment; refusing to fall back to the generated ephemeral default."
            )
        secret_key = self.SECRET_KEY.get_secret_value()
        self._check_default_secret("SECRET_KEY", secret_key)
        self._validate_secret_strength("SECRET_KEY", secret_key)
        self._check_previous_keys()
        if self.ENVIRONMENT != "local" and self.BCRYPT_ROUNDS < 12:
            raise ValueError(
                f"BCRYPT_ROUNDS must be at least 12 in the {self.ENVIRONMENT} "
                f"environment (got {self.BCRYPT_ROUNDS}); a lowered cost factor "
                "is a test-only optimisation."
            )
        if self.AUTH_PRIVILEGED_MFA_MODE is None:
            self.AUTH_PRIVILEGED_MFA_MODE = (
                "disabled" if self.ENVIRONMENT == "local" else "enforce"
            )
        if (
            self.AUTH_PRIVILEGED_MFA_MODE == "enforce"
            and not self.AUTH_TOTP_ENCRYPTION_KEYS
        ):
            raise ValueError(
                "Privileged MFA enforcement requires AUTH_TOTP_ENCRYPTION_KEYS"
            )
        from src.utils.secret_box import validate_keys

        validate_keys(self.AUTH_TOTP_ENCRYPTION_KEYS, "AUTH_TOTP_ENCRYPTION_KEYS")
        return self


# Global auth settings instance
auth_settings = AuthConfig()
