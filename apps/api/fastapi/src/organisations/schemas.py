import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal, Self

from pydantic import (
    EmailStr,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from src.auth.onboarding_schemas import AdminReasonText
from src.models import BaseModel, UtcDateTime
from src.organisations.models import (
    GrantInactiveReason,
    JoinRequestStatus,
    MembershipRole,
    MembershipStatus,
    OrganisationKind,
    OrganisationStatus,
    PushAgentPurpose,
    TurnstileMode,
)
from src.utils.datetime import device_timestamp, utc_now
from src.utils.reserved_names import is_reserved


class OrganisationSummary(BaseModel):
    id: str
    slug: str
    name: str
    kind: OrganisationKind
    status: OrganisationStatus
    verified_at: UtcDateTime | None = None


class MyMembershipPublic(BaseModel):
    membership_id: str
    role: MembershipRole
    status: MembershipStatus
    joined_at: UtcDateTime
    organisation: OrganisationSummary


class CurrentOrganisationPublic(BaseModel):
    """The organisation resolved from ``X-Barrels-Organisation`` and the caller's role."""

    organisation: OrganisationSummary
    role: MembershipRole


class MemberPublic(BaseModel):
    membership_id: str
    user_id: uuid.UUID
    email: str
    full_name: str
    role: MembershipRole
    joined_at: UtcDateTime


class MemberListPublic(BaseModel):
    data: list[MemberPublic]
    count: int
    page: int
    size: int


class MemberEventsAccessRevokedPublic(BaseModel):
    """Answer to an Events app session's removal: only Events access ended.

    The membership stays (``DELETE .../members/{membership_id}`` answers 204 for an
    account session, which removes it from the whole organisation)."""

    membership_id: str
    scope: Literal["events"] = "events"
    # Live events-* role grants the person held, now ended.
    grants_revoked: int
    # Events grants the person had issued to others, now ended.
    issued_grants_revoked: int


class MemberRoleUpdate(BaseModel):
    role: MembershipRole


class PlatformMemberAdd(BaseModel):
    """Superuser adds a person (by account id or email) as a member, with a reason."""

    user_id: uuid.UUID | None = None
    email: EmailStr | None = None
    role: MembershipRole = MembershipRole.MEMBER
    reason: AdminReasonText

    @model_validator(mode="after")
    def _exactly_one_target(self) -> Self:
        if (self.user_id is None) == (self.email is None):
            raise ValueError("give exactly one of user_id or email")
        return self


class PlatformMemberRoleUpdate(BaseModel):
    role: MembershipRole
    reason: AdminReasonText


class PlatformMemberRemove(BaseModel):
    reason: AdminReasonText


class InvitationCreate(BaseModel):
    email: EmailStr
    role: MembershipRole = MembershipRole.MEMBER


class InvitationPublic(BaseModel):
    """A pending offer. The token is only ever emailed, never returned."""

    id: str
    email: str
    role: MembershipRole
    expires_at: UtcDateTime
    created_at: UtcDateTime
    invited_by_user_id: uuid.UUID | None = None


class InvitationAccept(BaseModel):
    token: str = Field(min_length=10, max_length=200)


class JoinRequestCreate(BaseModel):
    organisation: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=2, max_length=120)
    ] = Field(description="The organisation's name, or its code.")
    app: str | None = Field(
        default=None,
        max_length=50,
        description="Key of the app the person could not open. Unknown keys are ignored.",
    )


class MyJoinRequestPublic(BaseModel):
    """The person's own request. It repeats what they typed and never says whether an
    organisation was found."""

    id: str
    typed_name: str
    app_label: str | None = None
    status: JoinRequestStatus
    created_at: UtcDateTime


class JoinRequestPublic(BaseModel):
    """One open request, as the organisation's owners and admins see it."""

    id: str
    user_id: uuid.UUID
    full_name: str | None = None
    email: str
    app_label: str | None = None
    #: Set for a staff app, which a yes does not open: what is still to do, in words
    #: to show as they are.
    staff_setup_note: str | None = None
    #: Where to do it, when one page can.
    staff_setup_url: str | None = None
    already_member: bool
    created_at: UtcDateTime


class JoinRequestAdminPublic(JoinRequestPublic):
    """Control-plane row: also what was typed, and the organisation when one was found."""

    typed_name: str
    organisation: OrganisationSummary | None = None


class JoinRequestDecide(BaseModel):
    accept: bool


class OrganisationAdminPublic(OrganisationSummary):
    """Control-plane row (superuser only): the summary plus size and dates."""

    active_member_count: int
    created_at: UtcDateTime
    updated_at: UtcDateTime


class OrganisationAppPublic(BaseModel):
    app_key: str
    enabled: bool


class AppOptionPublic(BaseModel):
    """An app in the registry that an entitlement can be set for."""

    key: str
    label: str


class OrganisationAdminDetail(OrganisationAdminPublic):
    apps: list[OrganisationAppPublic]
    available_apps: list[AppOptionPublic]


class OrganisationAdminListPublic(BaseModel):
    data: list[OrganisationAdminPublic]
    count: int
    page: int
    size: int


SLUG_PATTERN = r"^[a-z0-9]+(?:-[a-z0-9]+)*$"

OrganisationName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)
]


def _slug_not_reserved(value: str | None) -> str | None:
    if value is not None and is_reserved(value):
        raise ValueError("That slug is reserved")
    return value


class PlatformOrganisationCreate(BaseModel):
    name: OrganisationName
    kind: OrganisationKind
    slug: str | None = Field(
        default=None,
        max_length=100,
        pattern=SLUG_PATTERN,
        description="Defaults to the name. A platform reserved name is refused (422).",
    )

    _check_slug = field_validator("slug")(_slug_not_reserved)


class PlatformOrganisationUpdate(BaseModel):
    """Only the fields sent change. At least one is required."""

    name: OrganisationName | None = None
    slug: str | None = Field(default=None, max_length=100, pattern=SLUG_PATTERN)
    status: OrganisationStatus | None = None
    kind: OrganisationKind | None = None
    # No reserved-name validator here: an unchanged slug that predates the
    # reserved list must stay editable. service._ensure_slug_free checks changes.


class VerificationDecision(BaseModel):
    reason: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=3, max_length=500)
    ]


class AppEntitlementUpdate(BaseModel):
    enabled: bool


SITE_KEY_PATTERN = r"^[a-z0-9]+(?:-[a-z0-9]+)*$"
SiteName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)
]
SiteUrl = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, max_length=255, pattern=r"^https?://[^/\s?#]+$"
    ),
]


class PublicSitePublic(BaseModel):
    """What a public website needs to render its forms. Never holds a secret."""

    key: str
    name: str
    accepts_contact: bool
    accepts_subscriptions: bool
    turnstile_site_key: str | None = None


class PublicSiteAdmin(BaseModel):
    """A public site's settings for organisation admins and the control plane.

    The Turnstile secret is write-only: only whether it is set is returned.
    """

    id: str
    organisation_id: str
    key: str
    name: str
    site_url: str | None = None
    contact_recipient: str | None = None
    accepts_contact: bool
    accepts_subscriptions: bool
    turnstile_mode: TurnstileMode
    turnstile_site_key: str | None = None
    turnstile_secret_set: bool
    created_at: UtcDateTime
    updated_at: UtcDateTime


class PublicSiteCreate(BaseModel):
    organisation_id: str = Field(min_length=1, max_length=100)
    key: str = Field(min_length=1, max_length=40, pattern=SITE_KEY_PATTERN)
    name: SiteName
    site_url: SiteUrl | None = Field(
        default=None, description="Origin only, e.g. https://barrels.gd"
    )
    contact_recipient: EmailStr | None = None
    accepts_contact: bool = False
    accepts_subscriptions: bool = False
    turnstile_mode: TurnstileMode = TurnstileMode.INHERIT
    turnstile_site_key: str | None = Field(default=None, max_length=255)
    turnstile_secret: str | None = Field(default=None, min_length=1, max_length=255)


class PublicSiteUpdate(BaseModel):
    """Only the fields sent change. Send ``null`` to clear a nullable setting,
    including ``turnstile_secret``. The key and owner never change."""

    name: SiteName | None = None
    site_url: SiteUrl | None = None
    contact_recipient: EmailStr | None = None
    accepts_contact: bool | None = None
    accepts_subscriptions: bool | None = None
    turnstile_mode: TurnstileMode | None = None
    turnstile_site_key: str | None = Field(default=None, max_length=255)
    turnstile_secret: str | None = Field(default=None, min_length=1, max_length=255)


class PublicSiteListPublic(BaseModel):
    data: list[PublicSiteAdmin]
    count: int


# ── People report (ADR-0088 step 1, #3806) ──────────────────────────────────


class OrganisationPeoplePublic(BaseModel):
    """Counts and account ids for one organisation; no name, email or contact id."""

    organisation_id: str
    active_memberships: int
    inactive_memberships: int
    employment_records: int
    live_employment_records: int
    employment_without_membership: int
    employment_without_membership_user_ids: list[uuid.UUID]
    leavers_with_active_membership: int
    leavers_with_active_membership_user_ids: list[uuid.UUID]
    contacts_linked: int
    contacts_unlinked: int
    assignments: int
    assignments_without_membership: int
    assignments_without_employment: int
    assignments_without_employment_user_ids: list[uuid.UUID]


class PeopleReportPublic(BaseModel):
    data: list[OrganisationPeoplePublic]
    count: int


# ── API keys (PF5, ADR-0029) ─────────────────────────────────────────────────

ApiKeyName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
]


class ApiKeyCreate(BaseModel):
    name: ApiKeyName
    scopes: list[str] = Field(
        min_length=1,
        max_length=20,
        description="Scopes such as `bookings.read`; see the scope catalogue.",
    )
    expires_in_days: int = Field(
        default=90, ge=1, le=365, description="Lifetime in days (at most one year)."
    )


class ApiKeyRotate(BaseModel):
    overlap_hours: int = Field(
        default=24,
        ge=0,
        le=720,
        description="How long the old key keeps working. 0 revokes it immediately.",
    )
    expires_in_days: int = Field(
        default=90, ge=1, le=365, description="Lifetime of the new key in days."
    )


class ApiKeyPublic(BaseModel):
    id: str
    organisation_id: str
    name: str
    key_prefix: str
    scopes: list[str]
    created_by_user_id: uuid.UUID | None = None
    expires_at: UtcDateTime | None = None
    last_used_at: UtcDateTime | None = None
    revoked_at: UtcDateTime | None = None
    rotated_from_id: str | None = None
    created_at: UtcDateTime


class ApiKeyCreated(ApiKeyPublic):
    secret: str = Field(
        description="The full key. Shown once; only its hash is stored."
    )


class ApiKeyListPublic(BaseModel):
    data: list[ApiKeyPublic]
    count: int
    page: int
    size: int


class ApiKeyScopeCatalogue(BaseModel):
    scopes: list[str]


class ApiKeyInfoPublic(BaseModel):
    organisation_id: str
    key_id: str
    name: str
    key_prefix: str
    scopes: list[str]
    expires_at: UtcDateTime | None = None


class RoleBundlePublic(BaseModel):
    """A role bundle an organisation may hand out (entitled products only)."""

    role_key: str
    label: str
    description: str
    product: str
    permissions: list[str]
    grantable: bool  # the caller holds every key and the product's team-manage key
    #: Giving or ending it is refused until the caller's session has two-step sign-in.
    needs_two_step: bool


class MembershipGrantCreate(BaseModel):
    role_key: Annotated[str, StringConstraints(min_length=1, max_length=60)]
    expires_at: UtcDateTime | None = None  # UTC; must be in the future


class MembershipGrantPublic(BaseModel):
    """A role a member holds. Display names only; never email addresses."""

    id: str
    membership_id: str
    member_name: str
    role_key: str
    granted_by_name: str | None = None
    granted_at: UtcDateTime
    expires_at: UtcDateTime | None = None
    revoked_at: UtcDateTime | None = None
    # False when the granter is no longer an active member: the grant gives no access
    # while it is paused (#1501). Additive; true for every grant that is live.
    active: bool = True
    inactive_reason: GrantInactiveReason | None = None


class GrantRevokePublic(MembershipGrantPublic):
    """The revoked grant and how many other grants the cascade ended (#527)."""

    cascaded_revocations: int = 0


class TeamMemberGrantPublic(BaseModel):
    """A live role on the roster. Only products the caller manages are listed."""

    id: str
    role_key: str
    granted_by_name: str | None = None  # display name; None if the giver is gone
    granted_at: UtcDateTime
    expires_at: UtcDateTime | None = None
    # False when the giver is no longer an active member (#1501): listed, but no access.
    active: bool = True
    inactive_reason: GrantInactiveReason | None = None


class TeamMemberPublic(BaseModel):
    """A roster row for team managers. Display name only; never an email."""

    membership_id: str
    name: str
    role: MembershipRole
    is_self: bool  # the row belongs to the caller
    grants: list[TeamMemberGrantPublic]


class TeamMemberListPublic(BaseModel):
    data: list[TeamMemberPublic]
    count: int
    page: int
    size: int


class TeamCapabilitiesPublic(BaseModel):
    """What the caller may do on the Team screen."""

    role: MembershipRole
    managed_products: list[str]  # products whose team.manage the caller holds
    is_admin_or_owner: bool
    # Holds events.door.scan here (Events hides Open Scan without it, #4044).
    can_scan_doors: bool


# ── On-site push agents (#1314) ──────────────────────────────────────────────────

PushAgentLabel = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
]
PushAgentBindingId = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=64,
        # It goes into the upload address, so it has a station id's form.
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]*$",
    ),
]
PushAgentVersion = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=40, pattern=r"^[\w.+-]+$"
    ),
]


class PushAgentPairingCodeCreate(BaseModel):
    organisation_id: str = Field(max_length=100)
    label: PushAgentLabel = Field(
        description="What the device is, for example `Terminal 1, arrivals hall`."
    )
    purpose: PushAgentPurpose | None = None
    binding_id: PushAgentBindingId | None = Field(
        default=None, description="Station id for station_readings."
    )
    expires_in_minutes: int = Field(
        default=60,
        ge=5,
        le=2880,
        description="How long the code works, in minutes (at most 48 hours).",
    )

    @model_validator(mode="after")
    def _complete_binding(self) -> Self:
        if (self.purpose is None) != (self.binding_id is None):
            raise ValueError("Give purpose and binding_id together")
        return self


class PushAgentPairingCodePublic(BaseModel):
    id: str
    organisation_id: str
    label: str
    purpose: PushAgentPurpose | None = None
    binding_id: str | None = None
    created_by_user_id: uuid.UUID | None = None
    expires_at: UtcDateTime
    created_at: UtcDateTime


class PushAgentPairingCodeCreated(PushAgentPairingCodePublic):
    code: str = Field(
        description="The one-time pairing code. Shown once; only its hash is stored."
    )


class PushAgentPairingCodeListPublic(BaseModel):
    data: list[PushAgentPairingCodePublic]
    count: int
    page: int
    size: int


class PushAgentPairingCodeCancelled(BaseModel):
    id: str
    cancelled_at: UtcDateTime


class PushAgentPairingRequest(BaseModel):
    code: str = Field(min_length=1, max_length=128)
    agent_version: PushAgentVersion | None = None
    purpose: PushAgentPurpose | None = Field(
        default=None,
        description=(
            "What the agent can do. A code for anything else is refused (412) and "
            "stays unused. `organisation_id` and `binding_id` work the same way."
        ),
    )
    organisation_id: str | None = Field(default=None, max_length=100)
    binding_id: PushAgentBindingId | None = None


class PushAgentPaired(BaseModel):
    device_id: str
    organisation_id: str
    label: str
    purpose: PushAgentPurpose | None = None
    binding_id: str | None = None
    device_token: str = Field(
        description=(
            "The device credential, sent as `Authorization: Bearer <token>`. "
            "Shown once; only its hash is stored."
        )
    )
    expires_at: UtcDateTime
    heartbeat_interval_seconds: int


class PushAgentHeartbeatRequest(BaseModel):
    agent_version: PushAgentVersion | None = None
    pending_count: int | None = Field(default=None, strict=True, ge=0, le=1_000_000)
    oldest_pending_at: UtcDateTime | None = Field(
        default=None,
        description=(
            "Time with a zone, from the year 2000 to ten minutes ahead. "
            "Send null to clear."
        ),
    )

    @field_validator("oldest_pending_at", mode="before")
    @classmethod
    def _pending_time(cls, value: object) -> datetime | None:
        if value is None:
            return None
        try:
            instant = device_timestamp(value).astimezone(UTC).replace(tzinfo=None)
        except OverflowError:
            raise ValueError("Time outside the supported range") from None
        if instant > utc_now() + timedelta(minutes=10):
            raise ValueError("Time is more than ten minutes ahead")
        if instant.year < 2000:
            raise ValueError("Time is before the year 2000")
        return instant


class PushAgentHeartbeatPublic(BaseModel):
    device_id: str
    organisation_id: str
    received_at: UtcDateTime
    heartbeat_interval_seconds: int


class PushAgentDevicePublic(BaseModel):
    id: str
    organisation_id: str
    label: str
    purpose: PushAgentPurpose | None = None
    binding_id: str | None = None
    token_prefix: str
    agent_version: str | None = None
    paired_by_user_id: uuid.UUID | None = None
    expires_at: UtcDateTime
    last_heartbeat_at: UtcDateTime | None = None
    last_upload_at: UtcDateTime | None = None
    pending_count: int | None = None
    oldest_pending_at: UtcDateTime | None = None
    revoked_at: UtcDateTime | None = None
    revoked_by_user_id: uuid.UUID | None = None
    created_at: UtcDateTime


class PushAgentDeviceListPublic(BaseModel):
    data: list[PushAgentDevicePublic]
    count: int
    page: int
    size: int
