import math
import re
import uuid
from datetime import date
from enum import Enum
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit

from pydantic import (
    AwareDatetime,
    Field,
    ValidationInfo,
    field_validator,
    model_validator,
)
from pydantic_core import PydanticCustomError

from src.cap.models import (
    CapAreaKind,
    CapCertainty,
    CapIntegrationStatus,
    CapLifecycleState,
    CapMessageType,
    CapResponseType,
    CapScope,
    CapStatus,
    CapUrgency,
)
from src.hazard_library.cap_codes import CapCategory, CapSeverity
from src.models import BaseModel, UtcDateTime

# Largest import (and feed entry) we read, in bytes; the import request caps its text to match.
MAX_IMPORT_CHARS = 5 * 1024 * 1024

# XML 1.0 Char production: what a CAP document may carry at all.
WMO_OID = re.compile(r"2\.49\.0\.1\.\d+\.\d+")
# CAP 1.2: an identifier and a sender hold no spaces, commas, "<" or "&".
_CAP_NAME = re.compile(r"[^\s,<&]+")


def cap_name_problem(value: str, field: str) -> str | None:
    """Why ``value`` cannot be a CAP identifier or sender; ``None`` when it can."""
    if _CAP_NAME.fullmatch(value):
        return None
    return f"{field} must follow the CAP character rules: no spaces, commas, < or &"


def _xml_char(char: str) -> bool:
    """True for characters the XML 1.0 Char production allows."""
    code = ord(char)
    return (
        code in (0x9, 0xA, 0xD)
        or 0x20 <= code <= 0xD7FF
        or 0xE000 <= code <= 0xFFFD
        or 0x10000 <= code <= 0x10FFFF
    )


def clean_xml_text(value: str, field: str) -> str:
    """Return ``value`` ready for CAP XML, or raise a 422 that names ``field``.

    Vertical tab and form feed (what Word writes for soft breaks) become newlines,
    so they are not an error. Any other character XML 1.0 forbids is refused here,
    on save, rather than failing at publish.
    """
    value = value.replace("\x0b", "\n").replace("\x0c", "\n")
    bad = next((char for char in value if not _xml_char(char)), None)
    if bad is not None:
        raise ValueError(
            f"{field} contains a character that CAP XML cannot carry "
            f"(U+{ord(bad):04X}). Remove it."
        )
    return value


class CapTextInput(BaseModel):
    """Text a forecaster types. Every string field must be carriable in CAP XML."""

    @field_validator("*", mode="after")
    @classmethod
    def _xml_carriable_text(cls, value: Any, info: ValidationInfo) -> Any:
        # Enum members are str subclasses: pass them through, so they keep their type.
        name = info.field_name or "field"
        if isinstance(value, Enum):
            return value
        if isinstance(value, str):
            return clean_xml_text(value, name)
        if isinstance(value, list) and value and all(type(v) is str for v in value):
            return [clean_xml_text(v, name) for v in value]
        return value


def _all_finite(value: object) -> bool:
    if isinstance(value, bool):
        return True
    if isinstance(value, (int, float)):
        return math.isfinite(value)
    if isinstance(value, dict):
        return all(_all_finite(item) for item in value.values())
    if isinstance(value, (list, tuple)):
        return all(_all_finite(item) for item in value)
    return True


class CapNameValue(CapTextInput):
    value_name: str = Field(min_length=1, max_length=255)
    value: str = Field(min_length=1, max_length=1000)


class CapResourceBase(BaseModel):
    resource_desc: str = Field(min_length=1, max_length=255)
    mime_type: str = Field(min_length=1, max_length=120)
    size: int | None = Field(default=None, ge=0)
    uri: str | None = Field(default=None, max_length=1000)
    deref_uri: str | None = None
    digest: str | None = Field(default=None, max_length=255)


class CapResourceCreate(CapResourceBase, CapTextInput):
    pass


class CapResourcePublic(CapResourceBase):
    id: uuid.UUID
    sequence: int


class CapAreaBase(BaseModel):
    kind: CapAreaKind = CapAreaKind.AREA
    area_desc: str = Field(min_length=1, max_length=1000)
    predefined_area_id: uuid.UUID | None = None
    polygons: list[list[list[float]]] = Field(default_factory=list)
    multipolygons: list[list[list[list[float]]]] = Field(default_factory=list)
    circles: list[dict[str, float]] = Field(default_factory=list)
    geocodes: list[CapNameValue] = Field(default_factory=list)
    geometry: dict[str, Any] | None = None
    altitude: float | None = None
    ceiling: float | None = None


class CapAreaCreate(CapAreaBase, CapTextInput):
    """Save-time checks: a height and every coordinate must be a finite number."""

    @field_validator("altitude", "ceiling")
    @classmethod
    def _finite_height(cls, value: float | None, info: ValidationInfo) -> float | None:
        if value is not None and not math.isfinite(value):
            raise ValueError(f"{info.field_name} must be a finite number")
        return value

    @field_validator("polygons", "multipolygons", "circles")
    @classmethod
    def _finite_geometry(cls, value: Any, info: ValidationInfo) -> Any:
        if not _all_finite(value):
            raise ValueError(f"{info.field_name} must contain only finite numbers")
        return value


class CapAreaPublic(CapAreaBase):
    id: uuid.UUID
    sequence: int
    geocodes: list[CapNameValue] = Field(default_factory=list)


class CapInfoBase(BaseModel):
    language: str = Field(default="en", min_length=2, max_length=35)
    categories: list[CapCategory] = Field(default_factory=lambda: [CapCategory.MET])
    event: str = Field(min_length=1, max_length=255)
    event_codes: list[CapNameValue] = Field(default_factory=list)
    response_types: list[str] = Field(default_factory=list)
    urgency: CapUrgency = CapUrgency.EXPECTED
    severity: CapSeverity = CapSeverity.MODERATE
    certainty: CapCertainty = CapCertainty.LIKELY
    audience: str | None = Field(default=None, max_length=500)
    effective: UtcDateTime | None = None
    onset: UtcDateTime | None = None
    expires: UtcDateTime | None = None
    sender_name: str | None = Field(default=None, max_length=255)
    headline: str = Field(min_length=1, max_length=255)
    description: str = Field(min_length=1, max_length=4000)
    instruction: str | None = Field(default=None, max_length=4000)
    web: str | None = Field(default=None, max_length=500)
    contact: str | None = Field(default=None, max_length=500)
    parameters: list[CapNameValue] = Field(default_factory=list)

    @model_validator(mode="after")
    def _validate_time_order(self) -> CapInfoBase:
        if self.effective and self.onset and self.onset < self.effective:
            raise ValueError("onset must be on or after effective")
        if self.onset and self.expires and self.expires <= self.onset:
            raise ValueError("expires must be after onset")
        if self.effective and self.expires and self.expires <= self.effective:
            raise ValueError("expires must be after effective")
        return self


class CapInfoCreate(CapInfoBase, CapTextInput):
    """Save-time checks. They run on what a forecaster types, not on stored rows."""

    effective: Annotated[UtcDateTime, AwareDatetime()] | None = None
    onset: Annotated[UtcDateTime, AwareDatetime()] | None = None
    expires: Annotated[UtcDateTime, AwareDatetime()] | None = None
    resources: list[CapResourceCreate] = Field(default_factory=list)
    areas: list[CapAreaCreate] = Field(default_factory=list)

    @field_validator("response_types")
    @classmethod
    def _response_types_are_cap_values(cls, values: list[str]) -> list[str]:
        allowed = [item.value for item in CapResponseType]
        bad = [value for value in values if value not in allowed]
        if bad:
            raise ValueError(
                f"responseType {', '.join(repr(value) for value in bad)} is not a CAP "
                f"response type. Use one or more of: {', '.join(allowed)}."
            )
        return values

    @field_validator("language")
    @classmethod
    def _language_is_a_language_tag(cls, value: str) -> str:
        if not re.fullmatch(r"[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*", value):
            raise ValueError(
                f"language {value!r} is not a language tag such as en or en-GD."
            )
        return value

    @field_validator("web")
    @classmethod
    def _web_is_one_address(cls, value: str | None) -> str | None:
        if value is not None and re.search(r"\s|[<>\"]", value):
            raise ValueError(
                "web must be one web address with no spaces, quotes or angle brackets."
            )
        return value


class CapInfoPublic(CapInfoBase):
    id: uuid.UUID
    sequence: int
    resources: list[CapResourcePublic] = Field(default_factory=list)
    areas: list[CapAreaPublic] = Field(default_factory=list)


class CapReferenceBase(BaseModel):
    sender: str = Field(min_length=1, max_length=255)
    identifier: str = Field(min_length=1, max_length=255)
    sent: UtcDateTime


class CapReferenceCreate(CapReferenceBase, CapTextInput):
    sent: Annotated[UtcDateTime, AwareDatetime()]


class CapReferencePublic(CapReferenceBase):
    id: uuid.UUID
    sequence: int


class CapAlertBase(BaseModel):
    identifier: str | None = Field(default=None, max_length=255)
    sender: str | None = Field(default=None, max_length=255)
    sent: UtcDateTime | None = None
    status: CapStatus = CapStatus.DRAFT
    msg_type: CapMessageType = CapMessageType.ALERT
    source: str | None = Field(default=None, max_length=255)
    scope: CapScope = CapScope.PUBLIC
    restriction: str | None = Field(default=None, max_length=500)
    addresses: list[str] = Field(default_factory=list)
    codes: list[str] = Field(default_factory=list)
    note: str | None = Field(default=None, max_length=2000)
    references: list[CapReferenceCreate] = Field(default_factory=list)
    incidents: list[str] = Field(default_factory=list)
    info: list[CapInfoCreate] = Field(default_factory=list)

    @field_validator("addresses", "codes", "incidents")
    @classmethod
    def _strip_list_values(cls, values: list[str]) -> list[str]:
        return [value.strip() for value in values if value.strip()]

    @model_validator(mode="after")
    def _validate_scope_and_references(self) -> CapAlertBase:
        if self.scope == CapScope.RESTRICTED and not self.restriction:
            raise ValueError("restriction is required when scope is Restricted")
        if self.scope == CapScope.PRIVATE and not self.addresses:
            raise ValueError("addresses are required when scope is Private")
        if self.msg_type != CapMessageType.ALERT and not self.references:
            raise ValueError(
                "references are required for Update, Cancel, Ack, and Error"
            )
        return self


class CapAlertCreate(CapAlertBase, CapTextInput):
    sent: Annotated[UtcDateTime, AwareDatetime()] | None = None


class CapAlertImportRequest(BaseModel):
    source: Literal["url", "xml"] = "xml"
    value: str = Field(min_length=1, max_length=MAX_IMPORT_CHARS)


class CapFeedImportCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    url: str = Field(min_length=1, max_length=1000)


class CapFeedImportUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    url: str | None = Field(default=None, min_length=1, max_length=1000)
    status: CapIntegrationStatus | None = None


class CapFeedImportPublic(BaseModel):
    id: uuid.UUID
    name: str
    url: str
    status: CapIntegrationStatus
    last_checked_at: UtcDateTime | None = None
    last_error: str | None = None
    # Plain-http feeds only. `insecure_since` is when the feed was first flagged;
    # the feed keeps working until `grace_ends_at`, then it is no longer fetched.
    insecure_since: UtcDateTime | None = None
    grace_ends_at: UtcDateTime | None = None
    grace_expired: bool = False
    created_at: UtcDateTime
    updated_at: UtcDateTime


class CapAlertUpdate(CapTextInput):
    identifier: str | None = Field(default=None, max_length=255)
    sender: str | None = Field(default=None, max_length=255)
    sent: Annotated[UtcDateTime, AwareDatetime()] | None = None
    status: CapStatus | None = None
    msg_type: CapMessageType | None = None
    source: str | None = Field(default=None, max_length=255)
    scope: CapScope | None = None
    restriction: str | None = Field(default=None, max_length=500)
    addresses: list[str] | None = None
    codes: list[str] | None = None
    note: str | None = Field(default=None, max_length=2000)
    references: list[CapReferenceCreate] | None = None
    incidents: list[str] | None = None
    info: list[CapInfoCreate] | None = None


class CapAlertPublic(BaseModel):
    id: uuid.UUID
    identifier: str
    sender: str
    # False for an imported alert that does not fully follow the CAP 1.2 schema.
    schema_conformant: bool = True
    schema_error: str | None = None
    # "feed" or "manual" for an imported alert; None for one authored here.
    import_source: str | None = None
    sent: UtcDateTime
    status: CapStatus
    msg_type: CapMessageType
    source: str | None = None
    scope: CapScope
    restriction: str | None = None
    addresses: list[str] = Field(default_factory=list)
    codes: list[str] = Field(default_factory=list)
    note: str | None = None
    lifecycle_state: CapLifecycleState
    # Actions the current lifecycle_state allows (names from cap/transitions.py).
    # Computed from the state alone: permissions and approval policy are still
    # enforced when the action is requested.
    allowed_actions: list[str] = Field(default_factory=list)
    created_by_user_id: uuid.UUID
    updated_by_user_id: uuid.UUID | None = None
    submitted_at: UtcDateTime | None = None
    approved_at: UtcDateTime | None = None
    published_at: UtcDateTime | None = None
    expired_at: UtcDateTime | None = None
    # Desk detail read only (``GET /cap/alerts/{id}``): the creator and everyone who
    # saved an edit. Each counts as an author for self-approval and for review.
    author_user_ids: list[uuid.UUID] = Field(default_factory=list)
    # Desk detail read only: whether today's approval policy lets an author approve
    # their own warning. False on every other read. For showing the right buttons;
    # ``approve_alert`` reads the policy again and decides.
    self_approval_allowed: bool = False
    # The author approved their own warning (ADR-0023 amendment 2026-12-20).
    self_approved: bool = False
    # Self-approved and no colleague has marked it reviewed yet.
    review_pending: bool = False
    reviewed_by_user_id: uuid.UUID | None = None
    reviewed_at: UtcDateTime | None = None
    created_at: UtcDateTime
    updated_at: UtcDateTime
    content_version: str | None = Field(
        default=None,
        description=(
            "Which text this is: it changes when the warning is edited, not when it "
            "is submitted, approved or reviewed. Send it back as "
            "`expected_content_version`. Null in lists."
        ),
    )
    references: list[CapReferencePublic] = Field(default_factory=list)
    incidents: list[str] = Field(default_factory=list)
    info: list[CapInfoPublic] = Field(default_factory=list)
    xml_url: str | None = None
    replaced_by_identifier: str | None = None
    # Desk reads only (``GET /cap/alerts/{id}``): the Cancel message that
    # withdrew this alert, whatever its status and scope.
    cancelled_by_identifier: str | None = None
    cancellation_reason: str | None = None
    # ADR-0089: true when the published XML carries a verified XMLDSig signature.
    signed: bool = False
    # ADR-0089: signing is configured but failed, so this emergency publish or
    # cancellation went out unsigned. Trust it only from this origin or the
    # V2-signed webhook body; the XML never carries a marker.
    signing_failed: bool = False


class CapAlertListPublic(BaseModel):
    data: list[CapAlertPublic]
    count: int
    page: int = 1
    size: int = 100


class CapAlertPublicView(BaseModel):
    """An alert as the anonymous public sees it.

    Staff-only fields are left out: the schema check result, the imported marker,
    and who created or last changed the alert. The note is kept on purpose: the
    public XML publishes it as ``<note>``.
    """

    id: uuid.UUID
    identifier: str
    sender: str
    sent: UtcDateTime
    status: CapStatus
    msg_type: CapMessageType
    source: str | None = None
    scope: CapScope
    restriction: str | None = None
    addresses: list[str] = Field(default_factory=list)
    codes: list[str] = Field(default_factory=list)
    lifecycle_state: CapLifecycleState
    submitted_at: UtcDateTime | None = None
    approved_at: UtcDateTime | None = None
    published_at: UtcDateTime | None = None
    expired_at: UtcDateTime | None = None
    created_at: UtcDateTime
    updated_at: UtcDateTime
    references: list[CapReferencePublic] = Field(default_factory=list)
    incidents: list[str] = Field(default_factory=list)
    info: list[CapInfoPublic] = Field(default_factory=list)
    xml_url: str | None = None
    replaced_by_identifier: str | None = None
    cancellation_reason: str | None = None
    # ADR-0089: true when the published XML carries a verified XMLDSig signature.
    signed: bool = False
    # ADR-0089: signing is configured but failed, so this emergency publish or
    # cancellation went out unsigned. Trust it only from this origin or the
    # V2-signed webhook body; the XML never carries a marker.
    signing_failed: bool = False
    # Published in the CAP XML too (alert_to_cap_xml writes <note>), so public.
    note: str | None = None


class CapAlertListPublicView(BaseModel):
    data: list[CapAlertPublicView]
    count: int
    page: int = 1
    size: int = 100


class CapWithdrawAction(CapTextInput):
    """Cancel or expire. A published text cannot be edited, so no version is compared."""

    note: str | None = Field(default=None, max_length=2000)


ExpectedContentVersion = Annotated[
    str | None,
    Field(
        max_length=64,
        description=(
            "The `content_version` that was read with the warning. When the saved "
            "warning says something else, the answer is 409 with the code "
            "`CAP_ALERT_CHANGED` and nothing changes. Without it nothing is compared."
        ),
    ),
]


class CapAlertAction(CapWithdrawAction):
    """Submit or approve."""

    expected_content_version: ExpectedContentVersion = None


class CapPublishAction(CapAlertAction):
    """Publish request. An imported alert needs ``confirm_imported`` (409 without it)."""

    confirm_imported: bool = False


class CapReviewRecord(BaseModel):
    """An optional colleague review (owner decision 2026-10-23); never blocks."""

    outcome: Literal["reviewed", "changes_requested"]
    note: str | None = Field(default=None, max_length=2000)


class CapEmergencyPublish(CapTextInput):
    reason: str = Field(min_length=1, max_length=2000)
    confirm_imported: bool = False
    # Never required here, also if the other steps ask for it one day: a client that
    # could not read the version must still get a warning out.
    expected_content_version: ExpectedContentVersion = None


class CapValidationResult(BaseModel):
    is_valid: bool
    errors: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)


class CapSnapshotPublic(BaseModel):
    id: uuid.UUID
    alert_id: uuid.UUID
    identifier: str
    content_hash: str
    generated_at: UtcDateTime
    signed_at: UtcDateTime | None = None
    signing_key_ref: str | None = None
    # Set only when an emergency publish went out although the XML does not
    # follow the CAP 1.2 schema: the first problem found. The same text is in
    # the audit entry (``schema_mismatch``) and the duty supervisor is notified.
    schema_mismatch: str | None = None
    # Set only when signing is configured but failed and an emergency publish went
    # out unsigned (ADR-0089): the class of problem, never key material. The same
    # text is in the ``signing_failed`` audit entry.
    signing_failed: str | None = None


class CapPublishPublic(BaseModel):
    alert: CapAlertPublic
    snapshot: CapSnapshotPublic


DisseminationChannel = Literal[
    "sms",
    "email",
    "radio",
    "television",
    "social_media",
    "phone",
    "disaster_agency",
    "airport",
    "website",
    "other",
]


class CapOfficeToTell(BaseModel):
    """An office the service tells of every warning, and how it usually does."""

    name: str = Field(
        min_length=1,
        max_length=200,
        description="A role or office, never a person's name or a phone number.",
    )
    channel: DisseminationChannel

    @field_validator("name", mode="before")
    @classmethod
    def _one_line(cls, value: object) -> object:
        return " ".join(value.split()) if isinstance(value, str) else value


class CapSettingsPublic(BaseModel):
    id: uuid.UUID
    sender: str
    sender_name: str
    wmo_oid: str | None = None
    web: str | None = None
    contact: str | None = None
    feed_limit: int
    signing_enabled: bool
    signing_certificate_ref: str | None = None
    offices_to_tell: list[CapOfficeToTell] | None = Field(
        default=None,
        description="Always sent. Optional, so a client that is newer than the API "
        "still reads the other settings.",
    )
    created_at: UtcDateTime
    updated_at: UtcDateTime


class CapSettingsUpdate(BaseModel):
    sender: str | None = Field(default=None, min_length=1, max_length=255)
    sender_name: str | None = Field(default=None, min_length=1, max_length=255)
    wmo_oid: str | None = Field(
        default=None,
        max_length=120,
        description="WMO OID of the form 2.49.0.1.<country>.<authority>, digits and dots only. Empty clears it.",
    )
    web: str | None = Field(
        default=None,
        max_length=500,
        description="Public web address of the service, https only. Empty clears it.",
    )
    contact: str | None = Field(
        default=None,
        max_length=500,
        description="Plain-text contact details: no control characters or angle brackets. Empty clears it.",
    )
    feed_limit: int | None = Field(default=None, ge=1, le=500)
    signing_enabled: bool | None = None
    signing_certificate_ref: str | None = Field(default=None, max_length=255)
    offices_to_tell: list[CapOfficeToTell] | None = Field(
        default=None,
        max_length=50,
        description="Replaces the whole list. An empty list clears it; null is refused. "
        "Needs `offices_to_tell_before`.",
    )
    offices_to_tell_before: list[CapOfficeToTell] | None = Field(
        default=None,
        max_length=50,
        description="The list as it was read before the change. The save is refused "
        "(409) when the stored list is another one by now.",
    )

    @model_validator(mode="after")
    def _offices_with_the_list_they_replace(self) -> CapSettingsUpdate:
        if self.offices_to_tell is not None and self.offices_to_tell_before is None:
            raise ValueError("Send the list of offices as it was before the change.")
        return self

    @field_validator("offices_to_tell")
    @classmethod
    def _each_office_once(
        cls, value: list[CapOfficeToTell] | None
    ) -> list[CapOfficeToTell]:
        """The desk matches log entries to offices by name, so a name counts once."""
        if value is None:
            raise ValueError("Send an empty list to clear the offices.")
        names = [office.name.casefold() for office in value]
        if len(set(names)) != len(names):
            raise ValueError("Each office can be on the list only once.")
        return value

    @field_validator("sender")
    @classmethod
    def _sender_follows_cap(cls, value: str | None) -> str | None:
        """Every message carries it, and every later message repeats it."""
        if value is not None and (problem := cap_name_problem(value, "sender")):
            raise ValueError(problem)
        return value

    @field_validator("web")
    @classmethod
    def _web_is_https_address(cls, value: str | None) -> str | None:
        """An https web address with a host and no credentials, spaces or quotes."""
        if value is None or not value.strip():
            return None
        value = value.strip()
        if re.search(r"[\s\x00-\x1f\x7f\"<>]", value):
            raise ValueError(
                "web must be one https web address with no spaces, quotes or angle brackets."
            )
        try:
            parts = urlsplit(value)
            _ = parts.port  # raises ValueError for a bad port
        except ValueError as exc:
            raise ValueError("web must be a valid https web address.") from exc
        if parts.scheme.lower() != "https" or not parts.hostname:
            raise ValueError("web must be an https web address with a host.")
        if parts.username or parts.password:
            raise ValueError("web must not contain a username or password.")
        return value

    @field_validator("contact")
    @classmethod
    def _contact_is_plain_text(cls, value: str | None) -> str | None:
        """Plain text: no control characters or line breaks, no angle brackets."""
        if value is None or not value.strip():
            return None
        value = value.strip()
        if re.search(r"[\x00-\x1f\x7f<>]", value):
            raise ValueError(
                "contact must be plain text: no control characters, line breaks or angle brackets."
            )
        return value

    @field_validator("wmo_oid")
    @classmethod
    def _wmo_oid_form(cls, value: str | None) -> str | None:
        """WMO form 2.49.0.1.<country>.<authority>, digits and dots only. Empty clears it."""
        if value is None or not value.strip():
            return None
        value = value.strip()
        if not WMO_OID.fullmatch(value):
            raise ValueError(
                "wmo_oid must be a WMO OID of the form 2.49.0.1.<country>.<authority>, "
                "digits and dots only, for example 2.49.0.1.308.1."
            )
        return value


class CapCatalogsPublic(BaseModel):
    categories: list[str]
    response_types: list[str]
    urgencies: list[str]
    severities: list[str]
    certainties: list[str]
    statuses: list[str]
    message_types: list[str]
    scopes: list[str]
    languages: list[str]


class CapHazardGroupPublic(BaseModel):
    label: str
    categories: list[CapCategory]
    events: list[str]


class CapParishPublic(BaseModel):
    id: str
    iso_code: str
    name: str
    short_name: str


class CapProductRulePublic(BaseModel):
    key: str
    label: str
    needs_colour: bool


class CapColourRulePublic(BaseModel):
    key: str
    label: str
    awareness_code: int
    severity: CapSeverity


class CapCategoryLabelPublic(BaseModel):
    """One CAP category and the name the desk shows for it (a closed set)."""

    key: CapCategory
    label: str


class GmsCataloguePublic(BaseModel):
    """GMS warning catalogue: hazard list, parish geocodes, product and colour rules."""

    hazard_groups: list[CapHazardGroupPublic]
    category_labels: list[CapCategoryLabelPublic]
    parishes: list[CapParishPublic]
    products: list[CapProductRulePublic]
    colours: list[CapColourRulePublic]
    geocode_name: str


class CapEventIconShape(BaseModel):
    """One drawing element of an OCHA event icon; every attribute is a plain string."""

    tag: Literal["path", "circle", "rect"]
    attributes: dict[str, str]


class CapEventIcon(BaseModel):
    """An OCHA Humanitarian Icon as data. Draw it with ``fill="currentColor"``."""

    view_box: str
    shapes: list[CapEventIconShape]


class CapEventIconItem(BaseModel):
    """The OASIS event term of one warning event and its icon, when it has one."""

    event: str = Field(description="Event name in lower case, as in the GMS catalogue")
    code: str = Field(description="OET code, e.g. OET-042")
    term: str
    icon: CapEventIcon | None = Field(
        default=None, description="Null when no OCHA icon exists for the term"
    )


class CapEventIconsPublic(BaseModel):
    """Event icons for the desk and public pages; empty while the flag is off."""

    enabled: bool
    credit: str
    credit_url: str
    items: list[CapEventIconItem]
    fallback: CapEventIconItem | None = Field(
        default=None, description="Used for an event that is not in the catalogue"
    )


class CapPredefinedAreaCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    area_desc: str = Field(min_length=1, max_length=1000)
    geometry: dict[str, Any] | None = None
    polygons: list[list[list[float]]] = Field(default_factory=list)
    multipolygons: list[list[list[list[float]]]] = Field(default_factory=list)
    circles: list[dict[str, float]] = Field(default_factory=list)
    geocodes: list[CapNameValue] = Field(default_factory=list)
    is_active: bool = True


class CapPredefinedAreaUpdate(BaseModel):
    """Partial edit. Only the fields sent change; explicit nulls on the non-clearable fields are refused."""

    name: str | None = Field(default=None, min_length=1, max_length=255)
    area_desc: str | None = Field(default=None, min_length=1, max_length=1000)
    geometry: dict[str, Any] | None = None
    polygons: list[list[list[float]]] | None = None
    multipolygons: list[list[list[list[float]]]] | None = None
    circles: list[dict[str, float]] | None = None
    geocodes: list[CapNameValue] | None = None
    is_active: bool | None = None

    @model_validator(mode="after")
    def _only_geometry_may_be_cleared(self) -> CapPredefinedAreaUpdate:
        for field in self.model_fields_set:
            if field != "geometry" and getattr(self, field) is None:
                raise ValueError(f"{field} cannot be cleared")
        return self


class CapPredefinedAreaPublic(CapPredefinedAreaCreate):
    id: uuid.UUID
    created_at: UtcDateTime
    updated_at: UtcDateTime


class CapIntegrationPublic(BaseModel):
    id: uuid.UUID
    name: str
    status: CapIntegrationStatus
    created_at: UtcDateTime
    updated_at: UtcDateTime


class CapWebhookCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    url: str = Field(min_length=1, max_length=1000)


class CapWebhookUpdate(BaseModel):
    """Disable a webhook with ``status: INACTIVE``. The signing secret is never changed here."""

    name: str | None = Field(default=None, min_length=1, max_length=255)
    url: str | None = Field(default=None, min_length=1, max_length=1000)
    status: CapIntegrationStatus | None = None


class CapWebhookPublic(BaseModel):
    """A webhook as staff see it. The signing secret is not part of this shape."""

    id: uuid.UUID
    name: str
    url: str
    status: CapIntegrationStatus
    created_at: UtcDateTime
    updated_at: UtcDateTime
    # Set while a rotation overlap runs: the previous secret still verifies until then.
    previous_secret_expires_at: UtcDateTime | None = None


class CapWebhookRotate(BaseModel):
    """How long the previous secret keeps working after a rotation."""

    # 0 cuts the previous secret off at once (a leaked secret).
    overlap_hours: int = Field(default=72, ge=0, le=720)


class CapWebhookRotated(CapWebhookPublic):
    """Returned once by rotate. ``signing_secret`` is the new secret, shown then and never again."""

    signing_secret: str


class CapWebhookCreated(CapWebhookPublic):
    """Returned once by create. ``signing_secret`` is shown to staff then and never again."""

    signing_secret: str


class CapAuditEventPublic(BaseModel):
    id: uuid.UUID
    alert_id: uuid.UUID | None = None
    actor_user_id: uuid.UUID | None = None
    action: str
    previous_state: str | None = None
    next_state: str | None = None
    note: str | None = None
    payload: dict[str, Any] = Field(default_factory=dict)
    created_at: UtcDateTime


class CapAuditEventListPublic(BaseModel):
    data: list[CapAuditEventPublic]
    count: int
    page: int = 1
    size: int = 100


class PublicWarning(BaseModel):
    identifier: str
    event: str
    headline: str
    areas: list[str]
    expires: UtcDateTime | None
    severity: CapSeverity
    status: CapStatus
    # GMS product and impact colour (src/cap/levels.py); null for alerts that
    # predate the model or came from an imported feed.
    product: Literal["Outlook", "Watch", "Warning", "Advisory"] | None = None
    colour: Literal["green", "yellow", "orange", "red"] | None = None


class PublicWarningGroup(BaseModel):
    name: str
    alerts: list[PublicWarning]


class PublicWarningLater(PublicWarning):
    group: str = Field(description="Name of its hazard group")
    starts: UtcDateTime


class PublicWarnings(BaseModel):
    as_of: UtcDateTime
    groups: list[PublicWarningGroup]
    activeCount: int = Field(ge=0)
    later: list[PublicWarningLater] = Field(
        default=[],
        description=(
            "Warnings with a part that starts later, the next one to start first; that "
            "of a warning in effect too. They are not in `activeCount`: show them only "
            "with their start."
        ),
    )


class CapEscalationCreate(BaseModel):
    """Raise a saved GMS alert revision to a CAP warning (ADR-0051)."""

    product_id: uuid.UUID
    revision: int = Field(ge=1, le=1_000_000)
    awareness_level: Literal["yellow", "orange", "red"]
    # Required when the colour differs from the matrix's suggestion for the saved
    # likelihood and impact (WMO impact-based matrix); recorded on the draft.
    override_reason: str | None = Field(default=None, max_length=1000)


class CapEscalationSource(BaseModel):
    product_id: uuid.UUID
    revision: int
    kind: str


class CapEscalationLookup(BaseModel):
    """The CAP warning raised from a GMS alert, if one is open or published."""

    alert_id: uuid.UUID | None = None
    lifecycle_state: CapLifecycleState | None = None


class CapEscalationPublic(BaseModel):
    alert_id: uuid.UUID
    created: bool
    source: CapEscalationSource


class CapStatisticsBucket(BaseModel):
    """One row of a warning statistics table: a stable key, a label and a count."""

    key: str
    label: str
    count: int = Field(ge=0)


class CapStatisticsPublic(BaseModel):
    """Counts of published warnings by hazard, colour, parish and month.

    A warning counts once in ``total`` and once in ``by_colour``, at its highest
    colour across its information blocks (red, orange, yellow, green, then
    unassigned), so the colour table adds up to ``total``. ``by_hazard`` counts a
    warning once for each CAP event one of its information blocks has, and
    ``by_parish`` once for each parish it covers, so those tables can add up to
    more than ``total``.
    """

    start: date
    end: date
    hazard: str | None = None
    total: int = Field(ge=0)
    by_hazard: list[CapStatisticsBucket]
    by_colour: list[CapStatisticsBucket]
    by_parish: list[CapStatisticsBucket]
    by_month: list[CapStatisticsBucket]


class CapDisseminationCreate(BaseModel):
    """One channel the warning went out on, with when and to whom."""

    channel: DisseminationChannel
    disseminated_at: AwareDatetime
    recipient: str | None = Field(default=None, max_length=200)
    note: str | None = Field(default=None, max_length=2000)


class CapDisseminationEntryPublic(BaseModel):
    id: uuid.UUID
    channel: DisseminationChannel
    disseminated_at: UtcDateTime
    recipient: str | None = None
    note: str | None = None
    recorded_by_user_id: uuid.UUID | None = None
    recorded_by_name: str | None = Field(
        default=None,
        description="Name of the person who recorded it, never an email address or "
        'username. "Former staff member" for a deleted account; null when no name is '
        "known.",
    )
    created_at: UtcDateTime


class CapPostEventReviewCreate(BaseModel):
    body: str = Field(
        min_length=1, max_length=4000, description="A blank note is refused."
    )

    @field_validator("body", mode="before")
    @classmethod
    def _not_blank(cls, value: object) -> object:
        # Before the length check, so an empty note gets the same plain words.
        if isinstance(value, str) and not value.strip():
            raise PydanticCustomError("blank_note", "Write the note first.")
        return value


class CapPostEventReviewPublic(BaseModel):
    id: uuid.UUID
    body: str
    recorded_by_user_id: uuid.UUID | None = None
    recorded_by_name: str | None = Field(
        default=None,
        description="Name of the person who wrote it, never an email address or "
        'username. "Former staff member" for a deleted account; null when no name is '
        "known.",
    )
    created_at: UtcDateTime


class CapDisseminationLogPublic(BaseModel):
    """The dissemination checklist and post-event review notes of one warning."""

    alert_id: uuid.UUID
    entries: list[CapDisseminationEntryPublic]
    offices_to_tell: list[CapOfficeToTell] | None = Field(
        default=None,
        description="The service's own list from the CAP settings, the same for every "
        "warning. Empty until the service fills it in. Always sent; optional, so a "
        "client that is newer than the API still reads the entries.",
    )
    reviews: list[CapPostEventReviewPublic]


CapDeliveryStatus = Literal[
    "not_queued",
    "queued",
    "running",
    "succeeded",
    "failed",
    "skipped",
    "not_configured",
]


class CapDeliveryRecipientsPublic(BaseModel):
    """Email counts. Accepted means the mail service accepted the email."""

    waiting: int
    accepted: int
    failed: int
    skipped: int


class CapDeliveryChannelPublic(BaseModel):
    """One delivery channel of one warning. Only a successful email job has
    counts. If it queued mail and retention removed all rows, recipients is
    null and the status stays succeeded. Errors show only the class name."""

    key: str
    label: str
    status: CapDeliveryStatus
    recipients: CapDeliveryRecipientsPublic | None = None
    attempts: int = 0
    last_error_class: str | None = None
    queued_at: UtcDateTime | None = None
    updated_at: UtcDateTime | None = None
    next_retry_at: UtcDateTime | None = None


CapChannelState = Literal["connected", "not_connected"]


class CapChannelStatusPublic(BaseModel):
    """Last publish times of one outbound channel, desk-wide. A time exists only
    when a delivery really succeeded or failed; "not_connected" has none.
    Never carries URLs, recipients or provider text."""

    key: str
    label: str
    state: CapChannelState
    last_success_at: UtcDateTime | None = None
    last_failure_at: UtcDateTime | None = None
    last_error_class: str | None = None


class CapChannelStatusListPublic(BaseModel):
    channels: list[CapChannelStatusPublic]


class CapDeliveryViewPublic(BaseModel):
    alert_id: uuid.UUID
    channels: list[CapDeliveryChannelPublic]
