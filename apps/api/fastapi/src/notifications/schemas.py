import uuid
from typing import Literal

from pydantic import Field, RootModel

from src.exceptions import AppException
from src.models import ApiError, BaseModel, UtcDateTime


class NotificationPublic(BaseModel):
    id: uuid.UUID
    event_key: str
    title: str
    body: str
    link_path: str | None
    entity_type: str | None
    entity_id: str | None
    # How many occurrences a grouped notification stands for.
    repeat_count: int = 1
    # Urgent events always show in the bell.
    urgent: bool = False
    read_at: UtcDateTime | None
    created_at: UtcDateTime


class UnreadCountPublic(BaseModel):
    count: int


class NotificationPreferencePublic(BaseModel):
    event_key: str
    label: str
    description: str
    # False for notifications a person must receive by email (e.g. approvals).
    email_mutable: bool
    email_enabled: bool
    push_enabled: bool = False
    # False for urgent events: they always appear in the bell.
    bell_mutable: bool = True
    bell_enabled: bool = True
    urgent: bool = False


class NotificationPreferenceUpdate(BaseModel):
    """Leave a channel out (null) to keep the person's current choice."""

    event_key: str
    email_enabled: bool | None = None
    push_enabled: bool | None = None
    bell_enabled: bool | None = None


class NotificationParams(BaseModel):
    """Tunable timings. Each event uses only the ones it lists as defaults."""

    remind_after_days: int | None = Field(default=None, ge=1, le=365)
    escalate_after_days: int | None = Field(default=None, ge=1, le=365)
    # Days before an expiry date to send a reminder, e.g. [30, 7].
    expiry_days_before: list[int] | None = Field(
        default=None, min_length=1, max_length=5
    )


class NotificationSettingPublic(BaseModel):
    event_key: str
    label: str
    description: str
    audience: str
    variables: list[str]
    email_mutable: bool
    fixed_text: bool = False
    enabled: bool
    email_enabled: bool
    recipient_roles: list[str]
    # An urgent event (snoozable false) always tells its default roles: they cannot be removed.
    default_roles: list[str]
    title_template: str
    body_template: str
    default_title_template: str
    default_body_template: str
    params: NotificationParams
    # True once HR has saved this event for the organisation.
    customised: bool
    # False for an urgent event: it cannot be snoozed (#4207).
    snoozable: bool


class NotificationSettingUpdate(BaseModel):
    enabled: bool
    email_enabled: bool
    recipient_roles: list[str] = Field(default_factory=list, max_length=10)
    title_template: str | None = Field(default=None, max_length=200)
    body_template: str | None = Field(default=None, max_length=1000)
    params: NotificationParams = Field(default_factory=NotificationParams)


class UnreachableRecipientPublic(BaseModel):
    user_id: uuid.UUID
    name: str
    email: str


class NotificationSettingsPublic(BaseModel):
    organisation_id: str
    # Empty means email may go to any domain.
    allowed_domains: list[str]
    events: list[NotificationSettingPublic]
    # Staff whose address is outside allowed_domains; they only see in-app.
    unreachable: list[UnreachableRecipientPublic]


class NotificationSnoozeCreate(BaseModel):
    event_key: str = Field(max_length=80)
    # Leave both empty to silence the whole event for the organisation.
    entity_type: str | None = Field(default=None, max_length=60)
    entity_id: str | None = Field(default=None, max_length=100)
    until: UtcDateTime
    reason: str = Field(default="", max_length=300)


SnoozeRefusalCode = Literal["urgent_event_not_snoozable"]
SNOOZE_URGENT: SnoozeRefusalCode = "urgent_event_not_snoozable"


class SnoozeRefusalBody(ApiError):
    """The 409 body of an urgent-event refusal: the readable ``detail`` plus a code."""

    code: SnoozeRefusalCode = Field(
        description="Stable reason. Match on this, never on detail."
    )


class SnoozeRefused(AppException):
    """A refused snooze (409 Conflict) that carries a stable machine code beside ``detail``."""

    def __init__(self, message: str, code: SnoozeRefusalCode) -> None:
        super().__init__(message, 409)
        self.extra["code"] = code


class NotificationSnoozePublic(BaseModel):
    id: uuid.UUID
    event_key: str
    entity_type: str | None
    entity_id: str | None
    until: UtcDateTime
    reason: str
    created_at: UtcDateTime


class NotificationPreferenceUpdateList(RootModel[list[NotificationPreferenceUpdate]]):
    """The bare JSON array of preference changes (the wire format is unchanged)."""


class NoticeCreate(BaseModel):
    """A notice to a department, a role, or a role within a department."""

    title: str = Field(min_length=1, max_length=120)
    message: str = Field(min_length=1, max_length=1000)
    department_id: str | None = Field(default=None, max_length=100)
    role: str | None = Field(default=None, max_length=100)


class NoticeSentPublic(BaseModel):
    recipients: int


class NoticeDepartmentOption(BaseModel):
    id: str
    name: str
    recipients: int = Field(description="People a notice to it would reach now")


class NoticeRoleOption(BaseModel):
    key: str = Field(description="The value to send as `role`")
    name: str
    recipients: int = Field(description="People a notice to it would reach now")


class NoticeTargetsPublic(BaseModel):
    """What the caller may name in a notice."""

    departments: list[NoticeDepartmentOption]
    roles: list[NoticeRoleOption]
