"""Registry of apps that keep their own sessions (ADR-0016, ADR-0017).

Two scopes:

- ``app`` (self-service, e.g. Events): described below.
- ``staff`` (GMS Admin, Barrels admin, the CAP warning desk, Barrels HR): sessions come only from the auth.barrels.gd
  handoff, require an approved staff account, and mint ordinary staff tokens
  so existing staff routes keep working. "Join" asks for staff access; an
  administrator approves it.

Every app asks "Join <app>?" once. Self-service apps join instantly; CMS is
granted by a superuser and cannot be joined. The account app (ADR-0057) asks
no question: its default role is granted on first sign-in.

An app-scoped session belongs to one app: its access tokens carry an ``app``
claim, only that app's routes accept them, and staff (legacy) routes refuse
them. Access to an app is the permission ``app.<key>.access``; finer module
permissions come from the app's roles. See ADR-0016.
"""

from dataclasses import dataclass, field
from datetime import timedelta
from typing import TYPE_CHECKING, Literal
from urllib.parse import urlsplit

from src.auth.config import auth_settings
from src.auth.constants import SCANNER_APP_NAME
from src.exceptions import AppException
from src.feature_flags.keys import ADMIN_CONSOLE_ROLES

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from src.auth.models import User

SignInMethod = Literal["email_code", "password", "google", "phone"]
Scope = Literal["app", "staff"]
#: Fields an app may ask a person for beyond the default id, name and email
#: (ADR-0072 decision 2, #2541). A fixed menu: no app may declare anything else.
ProfileField = Literal["photo", "phone"]
PROFILE_FIELD_MENU: tuple[ProfileField, ...] = ("photo", "phone")


#: The scanner, and a staff route called with an account session: the sign-in must be
#: this recent (10 minutes). Staff apps: ``AppDefinition.fresh_login_seconds``.
FRESH_LOGIN_SECONDS = 600
FRESH_LOGIN_REQUIRED_CODE = "fresh_login_required"


@dataclass(frozen=True)
class AppDefinition:
    key: str
    label: str
    url: str
    #: Whether anyone may create an account from this app's sign-in pages.
    self_signup: bool
    #: Role granted on self-service sign-up (must exist in DEFAULT_ROLES).
    default_role: str
    google_redirect_uri: str
    methods: frozenset[SignInMethod]
    #: Secret the app's web server presents to redeem a single sign-on code
    #: (ADR-0017). Empty means the app does not take part in single sign-on.
    client_secret: str = field(default="", repr=False)
    #: Path on ``url`` that redeems a handoff code.
    callback_path: str = "/auth/callback"
    scope: Scope = "app"
    #: Staff-scope apps only: also require ``is_superuser`` (Barrels control plane).
    superuser_only: bool = False
    #: Staff-scope apps with ``superuser_only``: the permission key whose holders are
    #: also admitted (ADR-0070 step 5), while ``access_flag`` is on. Superusers are
    #: always admitted. None keeps the app superuser-only.
    access_key: str | None = None
    #: Feature flag that switches ``access_key`` admission on. Off, or unknown, the
    #: app is superuser-only exactly as before.
    access_flag: str | None = None
    #: Longest a session of this app may last, counted from the original sign-in and
    #: carried through every refresh (ADR-0061). None keeps the normal session length.
    max_session_hours: int | None = None
    #: Step-up (ADR-0086 amendment, item 2, OIDC ``max_age``): the account session that hands
    #: off to this app must have been signed in with a credential this recently
    #: (``auth_time``). None keeps the "Continue as" convenience. Staff-scope apps
    #: default to the length of a work session, see ``fresh_login_seconds``.
    fresh_login_max_age_seconds: int | None = None

    #: Longest a session of this app may sit unused before it ends. Only ever
    #: shortens the idle timeout the session policy gives it (ADR-0086).
    max_idle_minutes: int | None = None
    #: Sign-in refuses a person with no enrolled authenticator (ADR-0061). A person
    #: with one still passes the authenticator check and gets ``mfa_verified_at``.
    require_authenticator: bool = False
    #: Holders of this app's access are treated as privileged for authenticator
    #: enrolment: the first authenticator needs an emailed code and a new enrolment
    #: ends their other sessions (ADR-0061). Sign-in enforcement is unchanged.
    privileged_members: bool = False
    #: Whether a sign-in from a person without access asks "Join <app>?" first.
    #: Off for the account app: every person belongs to it (ADR-0057), so its
    #: default role is granted on first sign-in. Access rules are unchanged.
    join_prompt: bool = True
    #: This app has a database of its own with the name and address of the people who
    #: opened it (the CMS), so its server may ask which of them deleted their account
    #: (``deleted_accounts.py``). No other app has a reason to ask.
    keeps_account_copies: bool = False
    #: Whether this app's sign-in form shows the agreement line and sends the
    #: terms and privacy versions (#3695). Any other app ignores versions sent to
    #: its email-code start, so a request cannot write a consent record for a
    #: form that never asked.
    shows_agreement: bool = False
    #: A public client has no server to keep a secret (a phone app, ADR-0086). It
    #: takes part in single sign-on with PKCE (S256) instead of ``client_secret``,
    #: and only returns to one of ``redirect_uris``, compared exactly.
    public_client: bool = False
    #: Exact return addresses of a public client (https, no fragment).
    redirect_uris: tuple[str, ...] = ()
    #: Fields from ``PROFILE_FIELD_MENU`` this app may ask for (ADR-0072 decision 2,
    #: #2541). Self-service apps only. A person sees them on the consent screen
    #: before first use, and again whenever this list changes; the app receives only
    #: the ones the person granted. Empty: the app gets the default id, name and
    #: email, and nobody is asked.
    profile_fields: tuple[ProfileField, ...] = ()
    #: Raised by one every time ``profile_fields`` changes, never lowered (#2541). It
    #: is part of the consent version, so a field removed and later added back is
    #: asked for again instead of reviving an old grant. ``tests/auth/
    #: test_app_consent.py`` (``FIELD_HISTORY``) pins every list each app has had.
    profile_fields_revision: int = 1

    def __post_init__(self) -> None:
        self._check_profile_fields()
        if not self.public_client:
            return
        if self.client_secret:
            raise ValueError("A public client has no client secret")
        if self.scope != "app":
            raise ValueError("A public client cannot be a staff app")
        if not self.redirect_uris:
            raise ValueError("A public client needs registered redirect URIs")
        app_origin = urlsplit(self.url)
        for uri in self.redirect_uris:
            parsed = urlsplit(uri)
            loopback = parsed.hostname in {"localhost", "127.0.0.1"}
            if parsed.username is not None or parsed.password is not None:
                raise ValueError(f"Redirect URI must not carry credentials: {uri}")
            if parsed.fragment or parsed.query or not parsed.hostname:
                raise ValueError(f"Redirect URI must be https with no query: {uri}")
            if loopback and parsed.scheme == "http":
                # Local development only; never registered in staging or production.
                if auth_settings.ENVIRONMENT != "local":
                    raise ValueError(f"Redirect URI must be https: {uri}")
            elif parsed.scheme != "https" or (
                (parsed.scheme, parsed.netloc) != (app_origin.scheme, app_origin.netloc)
            ):
                raise ValueError(
                    f"Redirect URI must be https on the app's own origin: {uri}"
                )

    def _check_profile_fields(self) -> None:
        for field_name in self.profile_fields:
            if field_name not in PROFILE_FIELD_MENU:
                raise ValueError(f"Profile field {field_name!r} is not on the menu")
        if len(set(self.profile_fields)) != len(self.profile_fields):
            raise ValueError("A profile field is declared twice")
        if self.profile_fields_revision < 1:
            raise ValueError("profile_fields_revision starts at 1")
        if self.profile_fields and self.scope == "staff":
            raise ValueError("A staff app keeps its projection and asks for no fields")

    async def admits(self, *, session: AsyncSession, user: User) -> bool:
        """Whether this app's own rule admits an otherwise staff-eligible user.

        A superuser is always admitted. A ``superuser_only`` app admits no one else,
        unless ``access_key`` and ``access_flag`` are set and the flag is on: then an
        active holder of the key, through ``effective_roles`` (live assignments and
        plain links, so ended employment ends it), is admitted too. The account gate
        (``is_staff_eligible``) and the authenticator rules are separate checks.
        """
        if user.is_superuser or not self.superuser_only:
            return True
        if self.access_key is None or self.access_flag is None or not user.is_active:
            return False
        from src.feature_flags import service as flag_service

        if not await flag_service.is_enabled(
            session, self.access_flag, user_id=user.id
        ):
            return False
        from src.auth.access import org_wide_permission_keys

        return self.access_key.lower() in await org_wide_permission_keys(session, user)

    def authenticator_required_of(self, user: User) -> bool:
        """Whether this person must have an enrolled authenticator to use the app.

        ``require_authenticator`` for everyone, and every non-superuser admitted
        through ``access_key`` (a console role holder, ADR-0070). Superusers of such
        an app keep the privileged-MFA rule (``privileged_mfa.require_privileged_mfa``)
        they have always had, so the flag-off path is unchanged.
        """
        return self.require_authenticator or (
            self.access_key is not None and not user.is_superuser
        )

    @property
    def fresh_login_seconds(self) -> int | None:
        """How recent the credential check behind a handoff must be, or None.

        One sign-in opens every staff app for as long as a work session lasts, never
        the 30 days of an ordinary account session; ``_require_fresh_login`` also asks
        that it was used within the idle timeout. ``fresh_login_max_age_seconds`` (the
        Events Scanner) asks for a more recent one. This is the app side of the check;
        the sign-in page only makes it convenient."""
        if self.fresh_login_max_age_seconds is not None:
            return self.fresh_login_max_age_seconds
        if self.scope != "staff":
            return None
        return auth_settings.SESSION_PRIVILEGED_ABSOLUTE_HOURS * 3600

    @property
    def access_permission(self) -> str:
        return f"app.{self.key}.access"

    @property
    def sso(self) -> bool:
        return bool(self.client_secret) or self.public_client

    @property
    def callback_url(self) -> str:
        return f"{self.url}{self.callback_path}"


#: Self-service apps whose sign-in grants the default role without a "Join" step.
#: Only ``account``: it is every person's home (ADR-0057). Nothing else belongs here.
_NO_JOIN_PROMPT = frozenset({"account"})


#: App keys retired by issue #2851, mapped to the key that replaced them. Lookups
#: read the old name through this map, so a stale ``printix`` reference still resolves.
RETIRED_APP_KEYS: dict[str, str] = {"printix": "ticketing"}


def _canonical_app(key: str | None) -> str | None:
    if key is None:
        return None
    return RETIRED_APP_KEYS.get(key, key)


def _lookup(key: str | None) -> AppDefinition | None:
    if key is None:
        return None
    return _apps().get(RETIRED_APP_KEYS.get(key, key))


def _public_redirect_uris(app_url: str, dev_port: int) -> tuple[str, ...]:
    """A phone app's exact return addresses: its own address (so staging's API names
    the staging app) and, only when the API runs locally, the dev server. These apps
    have one page, so the path is ``/``."""
    uris = [f"{app_url.rstrip('/')}/"]
    if auth_settings.ENVIRONMENT == "local":
        uris.append(f"http://localhost:{dev_port}/")
    return tuple(uris)


def _ticketing_redirect_uris() -> tuple[str, ...]:
    """The Events Scanner's exact return addresses: the organiser screens at
    ``/organiser`` (the gate's ``/`` has no sign-in), on its own address
    (``TICKETING_APP_URL``) and, only when the API runs locally, the dev server."""
    uris = [f"{auth_settings.TICKETING_APP_URL.rstrip('/')}/organiser"]
    if auth_settings.ENVIRONMENT == "local":
        uris.append("http://localhost:3064/organiser")
    return tuple(uris)


def _salesbus_redirect_uris() -> tuple[str, ...]:
    return _public_redirect_uris(auth_settings.SALESBUS_APP_URL, 3030)


def _shopkeeper_redirect_uris() -> tuple[str, ...]:
    return _public_redirect_uris(auth_settings.SHOPKEEPER_APP_URL, 3043)


def _janitor_redirect_uris() -> tuple[str, ...]:
    return _public_redirect_uris(auth_settings.JANITOR_APP_URL, 3061)


def _bus_redirect_uris() -> tuple[str, ...]:
    return _public_redirect_uris(auth_settings.BUS_APP_URL, 3062)


def _carpark_redirect_uris() -> tuple[str, ...]:
    return _public_redirect_uris(auth_settings.CARPARK_APP_URL, 3039)


def _apps() -> dict[str, AppDefinition]:
    methods: set[SignInMethod] = {"email_code", "password"}
    if auth_settings.GOOGLE_CLIENT_ID and auth_settings.EVENTS_GOOGLE_REDIRECT_URI:
        methods.add("google")
    if auth_settings.PHONE_OTP_PROVIDER != "disabled":
        methods.add("phone")
    events = AppDefinition(
        key="events",
        label="Barrels Events",
        url=auth_settings.EVENTS_APP_URL.rstrip("/"),
        self_signup=auth_settings.ALLOW_PUBLIC_SIGNUP,
        default_role="events-member",
        google_redirect_uri=auth_settings.EVENTS_GOOGLE_REDIRECT_URI,
        methods=frozenset(methods),
        client_secret=auth_settings.EVENTS_SSO_CLIENT_SECRET.get_secret_value(),
        shows_agreement=True,
    )
    # Staff apps: no sign-in methods of their own; access is staff approval.
    gaa_admin = AppDefinition(
        key="gaa-admin",
        label="GMS Admin",
        url=auth_settings.GAA_ADMIN_APP_URL.rstrip("/"),
        self_signup=False,
        default_role="",
        google_redirect_uri="",
        methods=frozenset(),
        client_secret=auth_settings.GAA_ADMIN_SSO_CLIENT_SECRET.get_secret_value(),
        scope="staff",
    )
    cms = AppDefinition(
        key="cms",
        label="GMS content",
        url=auth_settings.CMS_APP_URL.rstrip("/"),
        self_signup=False,
        default_role="",
        google_redirect_uri="",
        methods=frozenset(),
        client_secret=auth_settings.CMS_SSO_CLIENT_SECRET.get_secret_value(),
        scope="app",
        keeps_account_copies=True,
    )
    # Barrels control plane: staff-scope token (superuser routes keep working).
    # Superusers sign in; so do holders of ``app.barrels-admin.access`` (the console-*
    # roles) while the ``admin-console-roles`` flag is on (ADR-0070 step 5, apps/web/admin).
    barrels_admin = AppDefinition(
        key="barrels-admin",
        label="Barrels admin",
        url=auth_settings.BARRELS_ADMIN_APP_URL.rstrip("/"),
        self_signup=False,
        default_role="",
        google_redirect_uri="",
        methods=frozenset(),
        client_secret=auth_settings.BARRELS_ADMIN_SSO_CLIENT_SECRET.get_secret_value(),
        scope="staff",
        superuser_only=True,
        access_key="app.barrels-admin.access",
        access_flag=ADMIN_CONSOLE_ROLES,
        privileged_members=True,
    )
    # CAP warning desk (apps/web/cap, pages under /desk). Staff tokens keep every
    # /api/v1/cap/* permission check unchanged; the desk itself asks for
    # cap.alert.read before showing anything.
    cap_desk = AppDefinition(
        key="cap",
        label="CAP warning desk",
        url=auth_settings.CAP_APP_URL.rstrip("/"),
        self_signup=False,
        default_role="",
        google_redirect_uri="",
        methods=frozenset(),
        client_secret=auth_settings.CAP_SSO_CLIENT_SECRET.get_secret_value(),
        scope="staff",
    )
    # Operations picture desk (apps/web/ops, #3783). Staff scope on purpose: the
    # organisation routes it reads (``/opspicture/org/picture``, ``/organisations/mine``)
    # refuse an app-scoped token, and take the ordinary token a staff app gets. Who sees
    # which picture is still decided by FastAPI on every call (organisation membership,
    # the ``opspicture`` entitlement, ``opspicture.read``).
    ops = AppDefinition(
        key="ops",
        label="Operations picture",
        url=auth_settings.OPS_APP_URL.rstrip("/"),
        self_signup=False,
        default_role="",
        google_redirect_uri="",
        methods=frozenset(),
        client_secret=auth_settings.OPS_SSO_CLIENT_SECRET.get_secret_value(),
        scope="staff",
    )
    hr = AppDefinition(
        key="hr",
        label="Barrels HR",
        url=auth_settings.HR_APP_URL.rstrip("/"),
        self_signup=False,
        default_role="",
        google_redirect_uri="",
        methods=frozenset(),
        client_secret=auth_settings.HR_SSO_CLIENT_SECRET.get_secret_value(),
        scope="staff",
    )
    # Events Scanner organiser (ADR-0060 organiser amendment, ADR-0061, ADR-0086): a
    # public client (PKCE, no secret, exact return addresses) since #3753. Sign-in is at
    # auth.barrels.gd, and the enrolled authenticator is the second factor, checked
    # there. It stays privileged: 12-hour sessions, an authenticator required, app
    # scope (a public client can never be staff scope). No self sign-up: a Barrels
    # admin gives the ticketing-member role.
    ticketing = AppDefinition(
        key="ticketing",
        label=f"{SCANNER_APP_NAME}",
        url=auth_settings.TICKETING_APP_URL.rstrip("/"),
        self_signup=False,
        default_role="ticketing-member",
        google_redirect_uri="",
        methods=frozenset({"email_code"}),
        client_secret="",
        scope="app",
        # No per-app cap (#3757): members get the everyday rule unless privileged.
        fresh_login_max_age_seconds=FRESH_LOGIN_SECONDS,
        require_authenticator=True,
        privileged_members=True,
        public_client=True,
        redirect_uris=_ticketing_redirect_uris(),
    )
    # Shop Keeper (ADR-0063 section 5): browser-only, no client secret. Sign-in is by
    # emailed code (and, since #3750, the PKCE handoff), sessions follow
    # the everyday rule (#3757), and a Barrels admin gives the shopkeeper-member role
    # (no self sign-up).
    shopkeeper = AppDefinition(
        key="shopkeeper",
        label="Shop Keeper",
        url=auth_settings.SHOPKEEPER_APP_URL.rstrip("/"),
        self_signup=False,
        default_role="shopkeeper-member",
        google_redirect_uri="",
        methods=frozenset({"email_code"}),
        client_secret="",
        scope="app",
        # No per-app session cap (owner decision, 15 Dec 2026, #3757): the everyday
        # rule applies (ADR-0086).
        # ADR-0086 step 2 (#3749): a public client for the PKCE handoff.
        public_client=True,
        redirect_uris=_shopkeeper_redirect_uris(),
    )
    # Salesbus (ADR-0063, #2670): the van driver's app. Since ADR-0086 step 2 (#3611) it
    # signs in at auth.barrels.gd as a public client (PKCE, no secret, exact return
    # addresses) and keeps everyday session lengths (30 days, 14 idle).
    salesbus = AppDefinition(
        key="salesbus",
        label="Salesbus",
        url=auth_settings.SALESBUS_APP_URL.rstrip("/"),
        self_signup=False,
        default_role="salesbus-member",
        google_redirect_uri="",
        methods=frozenset({"email_code"}),
        client_secret="",
        scope="app",
        public_client=True,
        redirect_uris=_salesbus_redirect_uris(),
    )
    # Janitor (ADR-0079 decision 2, #2891): the cleaner's phone app, browser-only. Since
    # ADR-0086 step 2 (#3751) it signs in at auth.barrels.gd as a public client (PKCE, no
    # secret, exact return addresses). No per-app session cap (#3757): the everyday
    # rule applies, as for Shop Keeper.
    # A contractor admin or a Barrels admin gives the janitor-member role.
    janitor = AppDefinition(
        key="janitor",
        label="Janitor",
        url=auth_settings.JANITOR_APP_URL.rstrip("/"),
        self_signup=False,
        default_role="janitor-member",
        google_redirect_uri="",
        methods=frozenset({"email_code"}),
        client_secret="",
        scope="app",
        public_client=True,
        redirect_uris=_janitor_redirect_uris(),
    )
    # Bus (ADR-0079 decision 2, #2894): the drivers' and riders' phone app, the same
    # kind of app as Janitor. A Barrels admin gives the bus-member role.
    bus = AppDefinition(
        key="bus",
        label="Bus",
        url=auth_settings.BUS_APP_URL.rstrip("/"),
        self_signup=False,
        default_role="bus-member",
        google_redirect_uri="",
        methods=frozenset({"email_code"}),
        client_secret="",
        scope="app",
        public_client=True,
        redirect_uris=_bus_redirect_uris(),
    )
    # Barrels Parking: a phone app, a public client (PKCE, no secret, ADR-0086). No self
    # sign-up: an administrator gives the carpark-member role. No sign-in method of its
    # own: people sign in at auth.barrels.gd, which also checks the current terms.
    carpark_app = AppDefinition(
        key="carpark",
        label="Barrels Parking",
        url=auth_settings.CARPARK_APP_URL.rstrip("/"),
        self_signup=False,
        default_role="carpark-member",
        google_redirect_uri="",
        methods=frozenset(),
        client_secret="",
        scope="app",
        public_client=True,
        redirect_uris=_carpark_redirect_uris(),
    )
    sites = [
        AppDefinition(
            key=key,
            label=label,
            url=url.rstrip("/"),
            self_signup=True,
            default_role=f"{key}-member",
            google_redirect_uri="",
            methods=frozenset(),
            client_secret=secret,
            join_prompt=key not in _NO_JOIN_PROMPT,
        )
        for key, label, url, secret in (
            (
                "weather",
                "Grenada Meteorological Service",
                auth_settings.WEATHER_APP_URL,
                auth_settings.WEATHER_SSO_CLIENT_SECRET.get_secret_value(),
            ),
            (
                "mbia",
                "Grenada Airports Authority",
                auth_settings.MBIA_APP_URL,
                auth_settings.MBIA_SSO_CLIENT_SECRET.get_secret_value(),
            ),
            (
                "signal",
                "Grenada Signal",
                auth_settings.SIGNAL_APP_URL,
                auth_settings.SIGNAL_SSO_CLIENT_SECRET.get_secret_value(),
            ),
            (
                "docs",
                "GMS Documentation",
                auth_settings.DOCS_APP_URL,
                auth_settings.DOCS_SSO_CLIENT_SECRET.get_secret_value(),
            ),
            (
                "gmsdash",
                "GMS Pro",
                auth_settings.GMSDASH_APP_URL,
                auth_settings.GMSDASH_SSO_CLIENT_SECRET.get_secret_value(),
            ),
            (
                "bookings",
                "Barrels Bookings",
                auth_settings.BOOKINGS_APP_URL,
                auth_settings.BOOKINGS_SSO_CLIENT_SECRET.get_secret_value(),
            ),
            (
                "account",
                "Barrels account",
                auth_settings.ACCOUNT_APP_URL,
                auth_settings.ACCOUNT_SSO_CLIENT_SECRET.get_secret_value(),
            ),
        )
    ]
    return {
        app.key: app
        for app in (
            events,
            gaa_admin,
            barrels_admin,
            cap_desk,
            ops,
            hr,
            cms,
            ticketing,
            shopkeeper,
            salesbus,
            janitor,
            bus,
            carpark_app,
            *sites,
        )
    }


def registered_apps() -> list[AppDefinition]:
    """Apps that take part in single sign-on, in display order."""
    return [app for app in _apps().values() if app.sso]


def all_apps() -> list[AppDefinition]:
    """Every registered app, single sign-on or not, in registry order."""
    return list(_apps().values())


def is_registered(app_name: str | None) -> bool:
    """Whether a session belongs to a registered app rather than the account."""
    return app_name is not None and _lookup(app_name) is not None


def is_app_scoped(app_name: str | None) -> bool:
    """Sessions whose tokens carry an ``app`` claim (self-service apps only).

    Legacy sessions carry free-form app names, and staff-app sessions mint
    ordinary staff tokens, so neither is scoped.
    """
    app = _lookup(app_name) if app_name is not None else None
    return app is not None and app.scope == "app"


def session_cap(app_name: str | None) -> timedelta | None:
    """The session cap of a registered app (ADR-0061), or None when it has none."""
    if app_name is None:
        return None
    app = _lookup(app_name)
    if app is None or app.max_session_hours is None:
        return None
    return timedelta(hours=app.max_session_hours)


def find_app(key: str | None) -> AppDefinition | None:
    """The registered app with this key, or None (sessions may name no app)."""
    return _lookup(key) if key is not None else None


#: Stable ``code`` in the 403 body when an app requires an authenticator (ADR-0061).
AUTHENTICATOR_REQUIRED_CODE = "authenticator_required"


def fresh_login_required_error(app: AppDefinition) -> AppException:
    """403 when the account session's sign-in is older than the app allows. The stable
    ``code`` lets auth.barrels.gd send the person to sign in again."""
    error = AppException(
        f"Sign in again to open {app.label}: it asks for a fresh sign-in.", 403
    )
    error.extra = {"code": FRESH_LOGIN_REQUIRED_CODE}
    return error


def staff_fresh_login_error() -> AppException:
    """403 when an account session's sign-in is too old for a staff route (#3842).

    The same stable ``code`` as the handoff refusal, so a client signs in again."""
    error = AppException(
        "Sign in again to use staff tools: they ask for a fresh sign-in.", 403
    )
    error.extra = {"code": FRESH_LOGIN_REQUIRED_CODE}
    return error


def authenticator_required_error(
    app: AppDefinition, *, verify_again: bool = False
) -> AppException:
    """403 for an app that requires an authenticator. The sentence is for people;
    the stable code travels in the body's ``code`` field.

    ``verify_again`` is the handoff case: the person has an authenticator but the
    account session did not pass it, so they must sign in there with it again.
    """
    if verify_again:
        message = (
            f"Sign in on auth.barrels.gd with your authenticator, then open "
            f"{app.label} again."
        )
    else:
        message = (
            f"Add an authenticator at account.barrels.gd/security to sign in to "
            f"{app.label}."
        )
    error = AppException(message, 403)
    error.extra = {"code": AUTHENTICATOR_REQUIRED_CODE}
    return error


def get_app(key: str) -> AppDefinition:
    app = _lookup(key)
    if app is None:
        raise AppException("Unknown app", 404)
    return app


class SignInMethodUnavailableError(AppException):
    """503: the app does not offer this sign-in method (a setting, not an outage)."""

    report_to_sentry = False

    def __init__(self) -> None:
        super().__init__("This sign-in method is not available", 503)


def require_method(app: AppDefinition, method: SignInMethod) -> None:
    if method not in app.methods:
        raise SignInMethodUnavailableError()
