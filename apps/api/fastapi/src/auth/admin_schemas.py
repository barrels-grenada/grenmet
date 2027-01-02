"""Schemas for the admin-zone roles, role grants and people routes (ADR-0070)."""

import uuid
from typing import Literal

from pydantic import ConfigDict, Field

from src.auth.schemas import RolePublic
from src.models import BaseModel, UtcDateTime

PersonStatus = Literal["active", "inactive", "pending"]


class AdminRolePublic(RolePublic):
    """A role definition with what the roles screen shows beside it."""

    permission_keys: list[str]
    holder_count: int


class AdminRoleHolderGrant(BaseModel):
    """Result of granting or revoking a plain role link."""

    user_id: uuid.UUID
    role_id: uuid.UUID
    granted: bool


class AdminPersonOrganisation(BaseModel):
    organisation_id: str
    name: str
    membership_role: str
    membership_status: str


class AdminPersonPublic(BaseModel):
    """One person row for the admin people screen. Contains no secrets, password
    hashes, phone numbers or authenticator data."""

    id: uuid.UUID
    full_name: str
    email: str
    status: PersonStatus
    is_superuser: bool
    organisations: list[AdminPersonOrganisation] = Field(default_factory=list)
    role_names: list[str] = Field(default_factory=list)
    created_at: UtcDateTime
    last_login_at: UtcDateTime | None = None


class AdminPersonRoleLink(BaseModel):
    """A plain role link (no organisation) held by one person."""

    role_id: uuid.UUID
    role_name: str


class AdminPersonAssignment(BaseModel):
    """A live organisation role assignment held by one person."""

    id: uuid.UUID
    role_id: uuid.UUID
    role_name: str
    organisation_id: str
    organisation_name: str | None = None
    since: UtcDateTime


class AdminPersonDetail(AdminPersonPublic):
    """One person with the plain role links and live assignments behind role_names."""

    role_links: list[AdminPersonRoleLink] = Field(default_factory=list)
    assignments: list[AdminPersonAssignment] = Field(default_factory=list)


class AdminRoleHolder(BaseModel):
    """One holder of a role. ``assignment_id`` and the organisation are set for
    organisation assignments; a plain link has neither and no recorded date."""

    user_id: uuid.UUID
    full_name: str
    email: str
    organisation_id: str | None = None
    organisation_name: str | None = None
    assignment_id: uuid.UUID | None = None
    since: UtcDateTime | None = None


class AdminOrganisationOption(BaseModel):
    """Only superusers see whether an appointment is available."""

    id: str
    name: str
    has_hr_admin: bool | None = None


class FirstHrAdmin(BaseModel):
    model_config = ConfigDict(extra="forbid")
    user_id: uuid.UUID
