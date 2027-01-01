from __future__ import annotations

import uuid
from datetime import date, datetime
from enum import Enum
from typing import Any

from pydantic import BaseModel as PydanticBaseModel
from pydantic import EmailStr
from sqlalchemy import (
    JSON,
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    String,
    text,
)
from sqlalchemy.dialects.postgresql import ENUM
from sqlalchemy.orm import Mapped, mapped_column, relationship, validates

from src.orm import Base
from src.utils.datetime import utc_now

#: Every character ``str.strip()`` removes (``usernames.normalise``), as one PostgreSQL
#: string: ``btrim(x)`` alone removes U+0020 only. A stored username or held name may
#: not start or end with one (#2693). The trimming migration carries its own copy;
#: ``tests/auth/test_trim_usernames_migration.py`` keeps the two and Python equal.
USERNAME_WHITESPACE = (
    r"E'\t\n\x0B\f\r\x1C\x1D\x1E\x1F \u0085\u00A0\u1680"
    r"\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A"
    r"\u2028\u2029\u202F\u205F\u3000'"
)


class RoleAssignmentScope(str, Enum):
    SELF = "SELF"
    DEPARTMENT = "DEPARTMENT"
    ALL = "ALL"


class Title(str, Enum):
    """Honorific prefix for a person's name (used on official bylines)."""

    MR = "MR"
    MRS = "MRS"
    MS = "MS"
    MISS = "MISS"
    DR = "DR"


class AddressParish(str, Enum):
    """Grenada's six parishes plus its two island dependencies, for the person's own
    postal address (#3427). Same values as the HR address parish; auth is a platform
    module and does not import HR."""

    SAINT_GEORGE = "SAINT_GEORGE"
    SAINT_ANDREW = "SAINT_ANDREW"
    SAINT_DAVID = "SAINT_DAVID"
    SAINT_JOHN = "SAINT_JOHN"
    SAINT_MARK = "SAINT_MARK"
    SAINT_PATRICK = "SAINT_PATRICK"
    CARRIACOU = "CARRIACOU"
    PETITE_MARTINIQUE = "PETITE_MARTINIQUE"


# Shared properties
class UserBase(PydanticBaseModel):
    email: EmailStr
    username: str
    title: Title | None = None
    first_name: str
    middle_name: str | None = None
    last_name: str
    is_active: bool = True
    is_superuser: bool = False


# Database model, database table inferred from class name
class User(Base):
    """Canonical source for identity and name; other modules (e.g. HR) extend by user_id."""

    __tablename__ = "user"
    __table_args__ = (
        CheckConstraint(
            "cms_access IN ('none', 'writer', 'publisher')", name="ck_user_cms_access"
        ),
        CheckConstraint(
            "cms_signal_access IN ('none', 'writer', 'publisher')",
            name="ck_user_cms_signal_access",
        ),
        # Usernames are unique ignoring case (#2680).
        Index("uq_user_username_lower", text("lower(username)"), unique=True),
        # Emails are unique ignoring case (#4008) and stored lower-case.
        Index("uq_user_email_lower", text("lower(email)"), unique=True),
        # No outer whitespace (#2693): a candidate is trimmed before it is compared,
        # so an untrimmed stored name would let a look-alike be chosen.
        CheckConstraint(
            f"username = btrim(username, {USERNAME_WHITESPACE})",
            name="ck_user_username_trimmed",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True)

    @validates("email")
    def _store_email_lower_case(self, _key: str, value: str) -> str:
        """Every ORM write of the address stores it trimmed and lower-case (#4008)."""
        return value.strip().lower()

    username: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    # Null until the person picks their own name (#2680); every sign-up and every
    # account that existed before the feature starts null, so each gets one free choice.
    username_chosen_at: Mapped[datetime | None] = mapped_column(nullable=True)
    # Changes made after the first choice; one self-serve change is allowed.
    username_change_count: Mapped[int] = mapped_column(default=0, server_default="0")
    title: Mapped[Title | None] = mapped_column(
        ENUM(Title, name="title", create_type=False), nullable=True
    )
    first_name: Mapped[str] = mapped_column(String(100), nullable=False)
    middle_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    last_name: Mapped[str] = mapped_column(String(100), nullable=False)
    is_active: Mapped[bool] = mapped_column(default=True)
    is_superuser: Mapped[bool] = mapped_column(default=False)
    # The weather content of the CMS; Grenada Signal has its own grant.
    cms_access: Mapped[str] = mapped_column(
        String(16), default="none", server_default="none"
    )
    cms_signal_access: Mapped[str] = mapped_column(
        String(16), default="none", server_default="none"
    )
    hashed_password: Mapped[str]
    email_verified_at: Mapped[datetime | None]
    # Optional sign-in factor for app-scoped apps (ADR-0016); E.164, unique.
    phone_e164: Mapped[str | None] = mapped_column(
        String(20), unique=True, index=True, nullable=True
    )
    phone_verified_at: Mapped[datetime | None]
    # The number a person typed into their own profile (E.164). A contact detail
    # only: not unique, never verified, never a sign-in factor (that is phone_e164).
    contact_phone: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # Optional date of birth (ADR-0085 s5, #3425). Visible only to the person and to
    # holders of ``user.date_of_birth.read``; never public, never in telemetry or the
    # audit payload. Null means the kid-safe defaults.
    date_of_birth: Mapped[date | None] = mapped_column(nullable=True)
    # True once a date was ever set. Holds no date and the person cannot clear it:
    # a re-add after removal is staff-only.
    date_of_birth_ever_set: Mapped[bool] = mapped_column(
        default=False, server_default="false"
    )
    # The person's own postal address in Grenada (#3427). Own data only: only the
    # person reads it back (no admin route returns it); never public, never in
    # telemetry, and the audit row records that it changed, never the text. Cleared
    # when the account is deleted. The country is always Grenada and is not stored.
    address_line_1: Mapped[str | None] = mapped_column(String(255), nullable=True)
    address_line_2: Mapped[str | None] = mapped_column(String(255), nullable=True)
    address_town: Mapped[str | None] = mapped_column(String(100), nullable=True)
    address_parish: Mapped[str | None] = mapped_column(String(24), nullable=True)
    # What the account app greets the person by (#3427). Own data: shown only to the
    # person; never public and never in telemetry. Cleared when the account is deleted.
    preferred_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # Set when the person skipped the profile set-up, so it holds on every device.
    onboarding_skipped_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    email_verification_required: Mapped[bool] = mapped_column(default=False)
    password_setup_pending: Mapped[bool] = mapped_column(default=False)
    registration_pending: Mapped[bool] = mapped_column(default=False)
    # Set when an account asks for staff access (ADR-0017); only these, and
    # approved staff, appear in staff setup and the approval queue.
    staff_access_requested_at: Mapped[datetime | None]
    mfa_recovery_hashes: Mapped[list[str]] = mapped_column(
        JSON, nullable=False, default=list
    )
    # Versioned Fernet ciphertext; legacy plaintext is read only during rollout.
    totp_secret: Mapped[str | None] = mapped_column(String(512), nullable=True)
    totp_enabled: Mapped[bool] = mapped_column(default=False)
    #: The last authenticator time step accepted; a code at or before it is a
    #: replay (#2917). Cleared when a new authenticator is set up.
    totp_last_step: Mapped[int | None] = mapped_column(nullable=True)
    last_login_at: Mapped[datetime | None]
    # Null until the password is next changed, reset or set up after this
    # column shipped; the account page says so rather than guessing.
    password_changed_at: Mapped[datetime | None]
    # Browser/OS families seen at sign-in (src/auth/devices.py).
    known_device_keys: Mapped[list[str]] = mapped_column(
        JSON, nullable=False, default=list
    )
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now)

    # Relationships
    user_image: Mapped[UserImage | None] = relationship(
        back_populates="user",
        uselist=False,
        cascade="all, delete-orphan",
        lazy="selectin",
    )
    roles: Mapped[list[Role]] = relationship(
        back_populates="users", secondary="user_role", lazy="selectin"
    )
    sessions: Mapped[list[Session]] = relationship(
        back_populates="user", cascade="all, delete-orphan", lazy="raise"
    )

    @property
    def full_name(self) -> str:
        """Compute full name from first_name and last_name."""
        if self.first_name and self.last_name:
            return f"{self.first_name} {self.last_name}"
        if self.first_name:
            return self.first_name
        if self.last_name:
            return self.last_name
        return ""


# User Image model
class UserImageBase(PydanticBaseModel):
    alt_text: str | None = None
    object_key: str


class UserImage(Base):
    __tablename__ = "user_image"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    alt_text: Mapped[str | None] = mapped_column(String(255), nullable=True)
    object_key: Mapped[str] = mapped_column(String(500), nullable=False)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now)

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), unique=True
    )
    user: Mapped[User] = relationship(back_populates="user_image", lazy="raise")


# Role model
class RoleBase(PydanticBaseModel):
    name: str
    description: str = ""


class Role(Base):
    __tablename__ = "role"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(100), unique=True, nullable=False)
    description: Mapped[str] = mapped_column(String(500), default="")
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now)

    users: Mapped[list[User]] = relationship(
        back_populates="roles", secondary="user_role", lazy="raise"
    )
    permissions: Mapped[list[Permission]] = relationship(
        back_populates="roles", secondary="role_permission", lazy="selectin"
    )


# Permission model
class PermissionBase(PydanticBaseModel):
    key: str
    action: str
    entity: str
    access: str
    description: str = ""


class Permission(Base):
    __tablename__ = "permission"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    key: Mapped[str] = mapped_column(String(120), unique=True, index=True)
    action: Mapped[str] = mapped_column(String(50))
    entity: Mapped[str] = mapped_column(String(50))
    access: Mapped[str] = mapped_column(String(50))
    description: Mapped[str] = mapped_column(String(500), default="")
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now)

    roles: Mapped[list[Role]] = relationship(
        back_populates="permissions", secondary="role_permission", lazy="raise"
    )


# Session model for user sessions
class SessionBase(PydanticBaseModel):
    # Stores the SHA-256 hash of the opaque session secret; raw tokens are never persisted.
    session_token: str
    expires_at: datetime
    client_type: str = "web"
    app_name: str | None = None
    user_agent: str | None = None
    ip_address: str | None = None
    last_used_at: datetime = utc_now()
    revoked_at: datetime | None = None


class Session(Base):
    __tablename__ = "session"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    session_token: Mapped[str] = mapped_column(String(500), unique=True)
    mfa_verified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    # When the person last re-proved an authenticator code for a high-impact admin action
    # (ADR-0070 section 3). Set only by the step-up endpoint; carried through rotation.
    step_up_verified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    # When the person last passed "Confirm it's you" (#3083): ``confirm_identity`` writes
    # it, and nothing else does (not the admin step-up, not a passkey). Changing the
    # email or password, turning two-step off and new recovery codes need it fresh.
    identity_confirmed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    # How the two-step stamp was given ("totp" or "passkey") and which passkey gave each
    # stamp (ADR-0082 decision 7), so removing or disabling a passkey takes back exactly
    # the stamps it gave. Carried through rotation like the stamps themselves.
    mfa_method: Mapped[str | None] = mapped_column(String(20), nullable=True)
    mfa_credential_id: Mapped[uuid.UUID | None] = mapped_column(
        nullable=True, index=True
    )
    step_up_credential_id: Mapped[uuid.UUID | None] = mapped_column(
        nullable=True, index=True
    )
    # What the step-up approved (#4247): "view_pay" or "other_admin"; NULL when the
    # stamp named no action, which stays session-wide. ``require_step_up`` compares it.
    step_up_action: Mapped[str | None] = mapped_column(String(20), nullable=True)
    # The passkey whose sign-in opened this session, whether or not it gave a stamp, so
    # removing or disabling that passkey ends the session.
    sign_in_credential_id: Mapped[uuid.UUID | None] = mapped_column(
        nullable=True, index=True
    )
    # When an emailed code opened this session (ADR-0059 rule 2). Naive UTC like
    # expires_at and revoked_at (src.utils.datetime.utc_now). Set only by the
    # email-code sign-in paths and copied unchanged to the app session a handoff opens;
    # password, Google and rotated sessions leave it empty.
    email_code_verified_at: Mapped[datetime | None] = mapped_column(nullable=True)
    # The original sign-in, carried through every refresh (ADR-0061). Naive UTC. NULL
    # on rows from before the column; code falls back to created_at for those.
    signed_in_at: Mapped[datetime | None] = mapped_column(nullable=True)
    # The browser this session is in (ADR-0086, sign-out): made up at a sign-in, carried
    # to every app opened from it, through every refresh, and to the same person's next
    # sign-in there. Says nothing about the device. NULL on rows from before the column.
    browser_id: Mapped[uuid.UUID | None] = mapped_column(nullable=True)
    # The person holds privileged access (``privileged_mfa.is_privileged``), so the
    # privileged lifetimes apply to this session whatever its app (#2915). Stamped at
    # creation; ``sessions.sync_privilege`` raises it when a role is gained.
    privileged: Mapped[bool] = mapped_column(
        default=False, server_default=text("false")
    )
    expires_at: Mapped[datetime]
    client_type: Mapped[str] = mapped_column(String(50), default="web")
    app_name: Mapped[str | None] = mapped_column(String(100), nullable=True, index=True)
    user_agent: Mapped[str | None] = mapped_column(String(500), nullable=True)
    ip_address: Mapped[str | None] = mapped_column(String(64), nullable=True)
    last_used_at: Mapped[datetime] = mapped_column(default=utc_now)
    revoked_at: Mapped[datetime | None]
    # The session rotation created from this one (#2193). Kept after revocation so a
    # replay of this secret can find the chain's live end; SET NULL if that row goes.
    replaced_by_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("session.id", ondelete="SET NULL"), nullable=True, index=True
    )
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now)

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"))
    user: Mapped[User] = relationship(back_populates="sessions", lazy="raise")


class SuperuserInvitation(Base):
    """A one-time invitation for a Barrels superuser (ADR-0059 rule 1).

    Only the SHA-256 hash of the token is stored. ``email`` is the normalised
    address the invitation was sent to. Accepted and revoked rows stay for audit."""

    __tablename__ = "superuser_invitation"
    __table_args__ = (
        # One open invitation per address; accepted and revoked rows fall outside it.
        Index(
            "superuser_invitation_open_email_uq",
            "email",
            unique=True,
            postgresql_where=text("accepted_at IS NULL AND revoked_at IS NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    email: Mapped[str] = mapped_column(String(320))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    reason: Mapped[str] = mapped_column(String(500))
    # Nulled if the inviter's account is ever deleted; such an invitation is then refused.
    invited_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id", ondelete="SET NULL"), index=True, nullable=True
    )
    # Naive UTC, like every other timestamp here (``utc_now``).
    expires_at: Mapped[datetime]
    accepted_at: Mapped[datetime | None]
    revoked_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


# Link tables for many-to-many relationships
class UserRoleLink(Base):
    __tablename__ = "user_role"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"), primary_key=True)
    role_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("role.id"), primary_key=True)


class AppConnection(Base):
    """A person's connection to one self-service app (ADR-0072 decision 1, #2539).

    Written on Join, on the first sign-in to the app, and by the backfill; Leave
    sets ``removed_at``. Access is still the ``app.<key>.access`` role link, so this
    row only records when and how the app was connected. One open row per person and
    app (partial unique index); closed rows stay as history.
    """

    __tablename__ = "app_connection"
    __table_args__ = (
        Index(
            "uq_app_connection_open",
            "user_id",
            "app_key",
            unique=True,
            postgresql_where=text("removed_at IS NULL"),
        ),
        CheckConstraint(
            "source IN ('sign_in', 'store', 'invite', 'account', 'backfill')",
            name="ck_app_connection_source",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"))
    app_key: Mapped[str] = mapped_column(String(64))
    connected_at: Mapped[datetime] = mapped_column(default=utc_now)
    removed_at: Mapped[datetime | None] = mapped_column(nullable=True)
    source: Mapped[str] = mapped_column(String(20))
    #: What the consent screen showed when the person last agreed (ADR-0072 decision
    #: 2, #2541): the version, the registry revision and the field list
    #: (``"1:name,email,photo"``). Null until the person has agreed on this
    #: connection; any other current version asks again, and grants count only
    #: under the version they were given with.
    consent_fields: Mapped[str | None] = mapped_column(String(200), nullable=True)
    consented_at: Mapped[datetime | None] = mapped_column(nullable=True)


class AppFieldGrant(Base):
    """One field a person let an app read, on one connection (ADR-0072, #2541).

    Granted on the consent screen; withdrawn by a later consent that leaves it out,
    by Leave and by account deletion (``withdrawn_at``). Re-connecting writes a new
    connection, so earlier grants are never restored. One open row per connection
    and field (partial unique index); withdrawn rows stay as history.
    """

    __tablename__ = "app_field_grant"
    __table_args__ = (
        Index(
            "uq_app_field_grant_open",
            "connection_id",
            "field",
            unique=True,
            postgresql_where=text("withdrawn_at IS NULL"),
        ),
        CheckConstraint(
            "field IN ('email', 'photo', 'phone')",
            name="ck_app_field_grant_field",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    connection_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("app_connection.id"))
    field: Mapped[str] = mapped_column(String(20))
    granted_at: Mapped[datetime] = mapped_column(default=utc_now)
    withdrawn_at: Mapped[datetime | None] = mapped_column(nullable=True)


class HeldUsername(Base):
    """An old username kept out of circulation for 90 days after a change (#2680).

    ``username_lower`` is the trimmed, lower-cased name (``usernames.normalise``); the
    database refuses outer whitespace (#2693). A row past ``held_until`` is ignored and
    replaced the next time that name is held.
    """

    __tablename__ = "held_username"
    __table_args__ = (
        CheckConstraint(
            f"username_lower = btrim(username_lower, {USERNAME_WHITESPACE})",
            name="ck_held_username_trimmed",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    username_lower: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), index=True
    )
    held_until: Mapped[datetime]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class DeletedUsernameHold(Base):
    """A username kept out of circulation for 90 days after its account was deleted
    (#2685).

    The row has no user id, no name and no creation time. ``name_hash`` is
    ``utils.email_hash.hash_username`` (keyed HMAC-SHA256 of the lower-cased name).
    ``held_until`` has week granularity (``usernames.deleted_hold_until``: a Monday,
    00:00 UTC), so it shows the seven-day window of the deletion, not its day or time. What a
    copy of the database with and without the key reveals: docs/security.md,
    Data retention.
    """

    __tablename__ = "deleted_username_hold"

    name_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    held_until: Mapped[datetime]


class UsernameRename(Base):
    """The original username of an account a migration renamed: it clashed with another
    ignoring case (#2680), or it had outer whitespace (#2693, trimmed, with a suffix on
    a clash). Kept so the #2680 rename can be reversed; account deletion removes it."""

    __tablename__ = "username_rename"

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), primary_key=True
    )
    original_username: Mapped[str] = mapped_column(String(255))
    renamed_to: Mapped[str] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class TermsAcceptance(Base):
    """One agreement to the Terms and the Privacy Notice (#3419).

    Append-only: a new version adds a row, the newest row is the account's current
    acceptance, and older rows stay as evidence (Electronic Transactions Act).
    ``source`` says where the agreement was given: ``sign_up`` or ``re_accept``.
    The row holds versions and a time only. The key is RESTRICT: account deletion
    anonymises and never removes the user row, so the evidence survives.
    """

    __tablename__ = "terms_acceptance"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="RESTRICT"), index=True
    )
    terms_version: Mapped[str] = mapped_column(String(20))
    privacy_version: Mapped[str] = mapped_column(String(20))
    source: Mapped[str] = mapped_column(String(20))
    accepted_at: Mapped[datetime] = mapped_column(default=utc_now)


class RolePermissionLink(Base):
    __tablename__ = "role_permission"

    role_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("role.id"), primary_key=True)
    permission_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("permission.id"), primary_key=True
    )


class UserRoleAssignment(Base):
    __tablename__ = "user_role_assignment"
    __table_args__ = (
        ForeignKeyConstraint(
            ["department_id", "organisation_id"],
            ["hr.department.id", "hr.department.organisation_id"],
            name="fk_role_assignment_department_org",
        ),
    )

    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("hr.organisation.id"), index=True
    )
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"), index=True)
    role_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("role.id"), index=True)
    scope: Mapped[RoleAssignmentScope] = mapped_column(
        ENUM(RoleAssignmentScope, name="roleassignmentscope", create_type=False),
        default=RoleAssignmentScope.SELF,
    )
    department_id: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # Retain provenance after revocation; an absent source disables this grant.
    authority_assignment_id: Mapped[uuid.UUID | None] = mapped_column(index=True)
    # The line of the job's role list this grant was confirmed from (ADR-0055); None for
    # a grant given by hand. A plain id: the list belongs to baseline.
    grade_template_id: Mapped[uuid.UUID | None]
    effective_from: Mapped[datetime] = mapped_column(default=utc_now)
    effective_to: Mapped[datetime | None]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now)


class AccessReview(Base):
    """One administrator decision to retain or revoke a role assignment (#2873: from baseline)."""

    __tablename__ = "access_review"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    assignment_id: Mapped[uuid.UUID] = mapped_column(index=True)
    subject_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"))
    reviewer_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"))
    decision: Mapped[str] = mapped_column(String(20))
    reason: Mapped[str] = mapped_column(String(1000))
    snapshot: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
