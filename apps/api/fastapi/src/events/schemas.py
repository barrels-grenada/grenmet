"""API shapes for Barrels Events. Datetimes are UTC; clients render Grenada time."""

import uuid
from datetime import date
from typing import Annotated, Literal

from pydantic import (
    ConfigDict,
    EmailStr,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from src.contacts import social
from src.email_colour import normalise_hex
from src.models import BaseModel, UtcDateTime
from src.payments.models import IntentStatus, ProviderKey
from src.utils.phone import blank_to_none, normalise_phone

from .refund_policy import CUTOFF_HOURS_MAX
from .refund_policy import FeeType as FeeTypeName
from .refund_policy import RefundPolicy as RefundPolicyName
from .urls import normalise_https_url

Category = Literal[
    "fete",
    "music",
    "food",
    "sport",
    "business",
    "tech",
    "culture",
    "faith",
    "family",
    "wellness",
]
Parish = Literal[
    "st-george",
    "st-andrew",
    "st-david",
    "st-patrick",
    "st-mark",
    "st-john",
    "carriacou",
]
Admission = Literal["free", "rsvp", "ticketed"]
ListingType = Literal["event", "experience", "class", "attraction", "service"]
AccessType = Literal["public", "private"]
PricingType = Literal["free", "paid", "donation"]
BookingMode = Literal["rsvp", "tickets", "slots", "enquiry", "none", "external"]
Intent = Literal[
    "making-friends", "hiring", "looking-for-work", "collaborating", "mentoring"
]
ConnectionState = Literal["self", "none", "connected", "sent", "received", "blocked"]
When = Literal["tonight", "weekend", "week", "month"]
#: Listing lifecycle (src/events/transitions.py ListingStatus).
ListingStatusName = Literal["draft", "published", "cancelled"]

HANDLE_PATTERN = r"^[a-z0-9][a-z0-9-]{1,29}$"
SLUG_PATTERN = r"^[a-z0-9][a-z0-9-]{1,79}$"


class PersonChip(BaseModel):
    handle: str
    display_name: str


class TierPublic(BaseModel):
    id: uuid.UUID
    name: str
    price_minor: int
    currency: Literal["XCD", "USD"]
    allocation: int
    #: Most valid tickets one account may hold for this tier.
    per_account_limit: int = 4
    #: Tickets still available (allocation minus valid tickets).
    remaining: int = 0
    #: Valid tickets the signed-in viewer holds for this tier (0 when signed out).
    held: int = 0


class ListingCard(BaseModel):
    id: uuid.UUID
    slug: str
    title: str
    summary: str
    #: Null when the organiser left the listing uncategorised (#810).
    category: Category | None
    parish: Parish
    venue: str
    starts_at: UtcDateTime
    ends_at: UtcDateTime
    admission: Admission
    price_from_minor: int | None
    currency: Literal["XCD", "USD"]
    recurrence: str | None
    tags: list[str]
    featured: bool
    #: Stored cover image; render through the public storage redirect.
    image_file_id: uuid.UUID | None = None
    organiser_slug: str
    going_count: int
    going_preview: list[PersonChip]
    #: Null for anonymous visitors.
    viewer_going: bool | None = None
    viewer_saved: bool | None = None
    # Catalogue classification (ADR-0046); additive, with defaults.
    listing_type: ListingType = "event"
    access_type: AccessType = "public"
    pricing_type: PricingType = "free"
    booking_mode: BookingMode = "none"
    category_slug: str | None = None
    subcategory_slug: str | None = None
    #: Where to buy tickets when `booking_mode` is `external` (https only).
    external_ticket_url: str | None = None


class ListingCardList(BaseModel):
    data: list[ListingCard]
    count: int


class OrganiserPublic(BaseModel):
    id: uuid.UUID
    slug: str
    name: str
    bio: str
    verified: bool
    organisation_id: str | None = None
    #: Stored logo; render through the public storage redirect.
    logo_file_id: uuid.UUID | None = None
    #: Accent colour for the organiser's mail (`#rrggbb`), null for the Barrels blue.
    brand_color: str | None = None
    #: The organiser's own site, an https address.
    website_url: str | None = None
    #: Public contact email for buyers.
    public_email: str | None = None
    #: Public contact phone in E.164 (`+14734401234`).
    public_phone: str | None = None
    #: WhatsApp number as digits with the country code, for `https://wa.me/<digits>`.
    whatsapp: str | None = None
    #: Instagram handle without `@`, for `https://www.instagram.com/<handle>`.
    instagram: str | None = None
    #: Facebook username, or a numeric profile id (`profile.php?id=<id>`).
    facebook: str | None = None
    #: TikTok handle without `@`, for `https://www.tiktok.com/@<handle>`.
    tiktok: str | None = None
    follower_count: int
    viewer_following: bool | None = None


class GroupSummary(BaseModel):
    id: uuid.UUID
    slug: str
    name: str
    tagline: str
    category: Category
    parish: Parish
    join_policy: Literal["open", "approval"]
    member_count: int
    next_listing_starts_at: UtcDateTime | None = None
    viewer_status: Literal["host", "member", "pending"] | None = None


class AnnouncementPublic(BaseModel):
    id: uuid.UUID
    author: PersonChip | None
    body: str
    posted_at: UtcDateTime


class GroupMemberPublic(PersonChip):
    headline: str
    role: Literal["host", "member"]


class GroupDetail(GroupSummary):
    about: str
    announcements: list[AnnouncementPublic]
    members: list[GroupMemberPublic]
    upcoming: list[ListingCard]
    chat_thread_id: uuid.UUID | None = None


class ListingDetail(ListingCard):
    description: str
    capacity: int
    organiser: OrganiserPublic
    group: GroupSummary | None
    tiers: list[TierPublic]
    #: The refund terms buyers see before they buy (refund_policy.py).
    refund_policy: RefundPolicyName
    #: The organiser's own cutoff in hours; null means the platform default.
    refund_cutoff_hours: int | None
    #: The cutoff in force, with the platform default resolved (the web never hard-codes it).
    refund_cutoff_hours_effective: int
    cancellation_fee_type: FeeTypeName
    #: Minor units per ticket for a fixed fee, a whole percent for a percent fee, else 0.
    cancellation_fee_value: int


class PersonSuggestion(PersonChip):
    headline: str
    intents: list[Intent]


class ProfilePublic(BaseModel):
    handle: str
    display_name: str
    headline: str
    parish: Parish
    #: True when visibility hides details from this viewer.
    restricted: bool
    bio: str | None
    interests: list[Category]
    intents: list[Intent]
    groups: list[GroupSummary]
    connection_state: ConnectionState
    can_message: bool
    direct_thread_id: uuid.UUID | None = None


class MyProfile(BaseModel):
    handle: str
    display_name: str
    headline: str
    bio: str
    parish: Parish
    interests: list[Category]
    intents: list[Intent]
    visibility: Literal["public", "connections"]


class ProfileUpdate(BaseModel):
    handle: str | None = Field(default=None, pattern=HANDLE_PATTERN)
    display_name: str | None = Field(default=None, min_length=1, max_length=80)
    headline: str | None = Field(default=None, max_length=120)
    bio: str | None = Field(default=None, max_length=1000)
    parish: Parish | None = None
    interests: list[Category] | None = Field(default=None, max_length=10)
    intents: list[Intent] | None = Field(default=None, max_length=5)
    visibility: Literal["public", "connections"] | None = None


class PlansPublic(BaseModel):
    going: list[ListingCard]
    saved: list[ListingCard]
    groups: list[GroupSummary]
    following: list[OrganiserPublic]


class ConnectionPublic(BaseModel):
    id: uuid.UUID
    person: PersonChip
    headline: str
    state: Literal["connected", "sent", "received"]


class NetworkPublic(BaseModel):
    connections: list[ConnectionPublic]
    suggestions: list[PersonSuggestion]


class ConnectionCreate(BaseModel):
    handle: str = Field(pattern=HANDLE_PATTERN)


class ReportCreate(BaseModel):
    subject_type: Literal["profile", "message", "group", "listing"]
    subject_id: str = Field(min_length=1, max_length=100)
    reason: str = Field(min_length=3, max_length=1000)


class MessagePublic(BaseModel):
    id: uuid.UUID
    author: PersonChip | None
    body: str
    sent_at: UtcDateTime
    mine: bool


class ThreadSummary(BaseModel):
    id: uuid.UUID
    kind: Literal["direct", "group"]
    title: str
    group_slug: str | None
    last_message: str | None
    last_sent_at: UtcDateTime | None


class ThreadDetail(BaseModel):
    id: uuid.UUID
    kind: Literal["direct", "group"]
    title: str
    group_slug: str | None
    participants: list[PersonChip]
    messages: list[MessagePublic]
    can_send: bool


class ThreadCreate(BaseModel):
    handle: str = Field(pattern=HANDLE_PATTERN)


class MessageCreate(BaseModel):
    body: str = Field(min_length=1, max_length=4000)


class SuggestionCreate(BaseModel):
    title: str = Field(min_length=3, max_length=160)
    event_date: date
    start_time: str | None = Field(default=None, pattern=r"^\d{2}:\d{2}$")
    venue: str = Field(min_length=2, max_length=160)
    category: Category
    parish: Parish
    source: str = Field(default="", max_length=300)
    notes: str = Field(default="", max_length=1000)


class SuggestionPublic(SuggestionCreate):
    id: uuid.UUID
    status: Literal["pending", "approved", "rejected"]
    created_at: UtcDateTime


class SuggestionUpdate(BaseModel):
    status: Literal["approved", "rejected"]


class ReportPublic(ReportCreate):
    id: uuid.UUID
    status: Literal["open", "actioned", "dismissed"]
    created_at: UtcDateTime


class ReportUpdate(BaseModel):
    status: Literal["actioned", "dismissed"]


class TierInput(BaseModel):
    #: Existing tier to update in place; omit to add one. Tiers with tickets
    #: issued keep their identity across saves.
    id: uuid.UUID | None = None
    name: str = Field(min_length=1, max_length=60)
    price_minor: int = Field(ge=0, le=10_000_000)
    currency: Literal["XCD", "USD"] = "XCD"
    allocation: int = Field(ge=0, le=1_000_000)
    per_account_limit: int = Field(default=4, ge=1, le=50)


class ListingUpsert(BaseModel):
    title: str = Field(min_length=3, max_length=160)
    summary: str = Field(min_length=10, max_length=160)
    description: str = Field(default="", max_length=8000)
    category: Category | None = Field(
        default=None,
        description=(
            "A listing's category can be changed but not cleared (owner decision, "
            "29 Nov 2026): send a category to change it and omit the field to keep "
            "the current one. Do not send null. The API currently accepts null and "
            "clears the category; do not rely on it."
        ),
    )
    parish: Parish
    venue: str = Field(min_length=2, max_length=160)
    starts_at: UtcDateTime
    ends_at: UtcDateTime
    admission: Admission
    capacity: int = Field(ge=0, le=1_000_000)
    recurrence: str | None = Field(default=None, max_length=80)
    tags: list[str] = Field(default_factory=list, max_length=10)
    visibility: Literal["public", "unlisted"] = "public"
    status: Literal["draft", "published", "cancelled"] = "draft"
    group_slug: str | None = Field(default=None, pattern=SLUG_PATTERN)
    tiers: list[TierInput] = Field(default_factory=list, max_length=20)
    #: A completed `listing-image` upload of this organiser; null clears it.
    image_file_id: uuid.UUID | None = None
    # Catalogue classification (ADR-0046). Omitted fields keep the listing's
    # current value (new listings: event / public / derived from `admission`).
    listing_type: ListingType | None = None
    access_type: AccessType | None = None
    pricing_type: PricingType | None = None
    booking_mode: BookingMode | None = None
    #: Top-level category slug; `subcategory_slug` must belong to it.
    category_slug: str | None = Field(default=None, pattern=SLUG_PATTERN)
    subcategory_slug: str | None = Field(default=None, pattern=SLUG_PATTERN)
    # Refund terms. Omitted keeps the listing's current value (new listings:
    # refundable, platform cutoff, no fee). A fee type travels with its value.
    refund_policy: RefundPolicyName | None = None
    #: Hours before the start; null uses the platform default.
    refund_cutoff_hours: int | None = Field(default=None, ge=0, le=CUTOFF_HOURS_MAX)
    cancellation_fee_type: FeeTypeName | None = None
    #: Minor units per ticket (fixed) or a whole percent 0-100 (percent).
    cancellation_fee_value: int | None = Field(default=None, ge=0, le=10_000_000)

    @model_validator(mode="before")
    @classmethod
    def _no_staff_ticket_link(cls, data: object) -> object:
        # The external ticket link is set by Barrels staff (ADR-0048); there is no
        # curation route yet, so it is refused here rather than declared.
        if isinstance(data, dict) and "external_ticket_url" in data:
            raise ValueError(
                "external_ticket_url is set by Barrels staff, not organisers"
            )
        return data

    @model_validator(mode="after")
    def _refund_terms(self) -> ListingUpsert:
        if "cancellation_fee_value" in self.model_fields_set and (
            self.cancellation_fee_type is None
        ):
            raise ValueError("cancellation_fee_value needs cancellation_fee_type")
        fee_type = self.cancellation_fee_type
        fee_value = self.cancellation_fee_value
        if fee_type in ("fixed", "percent") and fee_value is None:
            raise ValueError(
                "cancellation_fee_value is needed with a fixed or percent fee"
            )
        if fee_type == "none" and fee_value:
            raise ValueError("a cancellation fee of type none must have value 0")
        if fee_type == "percent" and fee_value is not None and fee_value > 100:
            raise ValueError("a percent cancellation fee can be at most 100")
        if fee_type == "fixed" and fee_value and self.admission == "ticketed":
            # A fixed fee is per ticket, so it may not exceed the cheapest paid ticket.
            paid = [tier.price_minor for tier in self.tiers if tier.price_minor > 0]
            if paid and fee_value > min(paid):
                raise ValueError(
                    "a fixed cancellation fee can't be more than the lowest paid ticket price"
                )
        return self

    @field_validator("booking_mode")
    @classmethod
    def _reserved_modes(cls, value: BookingMode | None) -> BookingMode | None:
        if value == "slots":
            raise ValueError("booking_mode 'slots' is reserved")
        if value == "external":
            raise ValueError(
                "booking_mode 'external' is set by Barrels staff, not organisers"
            )
        return value


class ManagedListing(ListingDetail):
    status: Literal["draft", "published", "cancelled"]
    visibility: Literal["public", "unlisted"]


class OrganiserOption(BaseModel):
    id: uuid.UUID
    slug: str
    name: str
    organisation_id: str | None = None
    verified: bool = False


class OrganiserCreate(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    slug: str | None = Field(default=None, pattern=SLUG_PATTERN, max_length=60)
    bio: str = Field(default="", max_length=500)


class OrganiserLogoUpdate(BaseModel):
    #: A completed `organiser-logo` upload of this organiser; null clears it.
    file_id: uuid.UUID | None = None


class OrganiserProfileUpdate(BaseModel):
    """Partial edit of an approved organiser's public profile: send only what changes.

    The slug is not editable here, so an unknown field (such as ``slug``) is a 422.
    Null is refused for name and bio; leave a field out to keep it. Null or blank
    clears ``brand_color`` and each public link. Links are stored normalised (see
    ``src.utils.social``), so a changed spelling of the same handle is no change."""

    model_config = ConfigDict(extra="forbid")

    name: (
        Annotated[
            str, StringConstraints(strip_whitespace=True, min_length=2, max_length=80)
        ]
        | None
    ) = None
    # Trimmed, so a bio of spaces is stored as an empty bio (which clears it).
    bio: (
        Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] | None
    ) = None
    #: `#rrggbb`. Unlike name and bio, null (or blank) clears it: Barrels blue is the default.
    brand_color: str | None = Field(default=None, max_length=7)
    # Public links (#1623). Like brand_color, null or blank clears each one.
    website_url: str | None = Field(
        default=None,
        max_length=500,
        description="The organiser's own site; https only.",
    )
    public_email: EmailStr | None = Field(
        default=None, max_length=254, description="Public contact email for buyers."
    )
    public_phone: str | None = Field(
        default=None,
        max_length=32,
        description="Public contact phone with its country code; stored in E.164.",
    )
    whatsapp: str | None = Field(
        default=None,
        max_length=32,
        description="WhatsApp number with its country code; stored as digits.",
    )
    instagram: str | None = Field(
        default=None,
        max_length=200,
        description="Instagram handle, with or without @, or an https instagram.com "
        "profile address; stored as the handle.",
    )
    facebook: str | None = Field(
        default=None,
        max_length=200,
        description="Facebook username or an https facebook.com profile address; "
        "stored as the username (or the numeric id of a profile.php address).",
    )
    tiktok: str | None = Field(
        default=None,
        max_length=200,
        description="TikTok handle, with or without @, or an https tiktok.com/@ "
        "address; stored as the handle.",
    )

    @field_validator("name", "bio")
    @classmethod
    def _no_null(cls, value: str | None) -> str | None:
        if value is None:
            raise ValueError("Send a value, or leave the field out to keep it")
        return value

    @field_validator("brand_color", mode="before")
    @classmethod
    def _brand_color(cls, value: object) -> str | None:
        return normalise_hex(value)

    @field_validator("website_url", mode="before")
    @classmethod
    def _website(cls, value: object) -> str | None:
        text = blank_to_none(value)
        return None if text is None else normalise_https_url(text)

    @field_validator("public_email", mode="before")
    @classmethod
    def _email(cls, value: object) -> str | None:
        return blank_to_none(value)

    @field_validator("public_phone", mode="before")
    @classmethod
    def _phone(cls, value: object) -> str | None:
        return normalise_phone(value)

    @field_validator("whatsapp", mode="before")
    @classmethod
    def _whatsapp(cls, value: object) -> str | None:
        return social.normalise_whatsapp(value)

    @field_validator("instagram", mode="before")
    @classmethod
    def _instagram(cls, value: object) -> str | None:
        return social.normalise_instagram(value, schemes=("https",))

    @field_validator("facebook", mode="before")
    @classmethod
    def _facebook(cls, value: object) -> str | None:
        return social.normalise_facebook(value)

    @field_validator("tiktok", mode="before")
    @classmethod
    def _tiktok(cls, value: object) -> str | None:
        return social.normalise_tiktok(value)


class OrganiserReview(BaseModel):
    verified: bool


class ManagedOrganiser(OrganiserPublic):
    organisers: list[OrganiserOption]
    listings: list[ManagedListing]


class ActivityEntry(BaseModel):
    id: uuid.UUID
    action: str
    entity_type: str
    entity_id: str
    actor_id: uuid.UUID
    #: Display name from the actor's current profile; null once they have none.
    actor_name: str | None = None
    #: `staff` when Barrels staff acted for the organiser, else `member`.
    actor_capacity: Literal["member", "staff"] = "member"
    summary: dict[str, object]
    created_at: UtcDateTime


class OrderItemInput(BaseModel):
    tier_id: uuid.UUID
    quantity: int = Field(ge=1, le=50)


class OrderCreate(BaseModel):
    items: list[OrderItemInput] = Field(min_length=1, max_length=10)
    #: Cloudflare Turnstile response token. Required while the API has
    #: EVENTS_TURNSTILE_ENABLED, except on a replay of an order already started
    #: with the same Idempotency-Key; see src.turnstile.
    turnstile_token: str | None = Field(default=None, max_length=2048)


class TicketSummary(BaseModel):
    id: uuid.UUID
    #: Opaque code printed under the QR, for manual entry at the door.
    code: str
    status: Literal["valid", "cancelled", "refunded"]
    tier_name: str
    listing_slug: str
    listing_title: str
    venue: str
    parish: Parish
    starts_at: UtcDateTime
    ends_at: UtcDateTime
    #: Valid, the event has not started and the holder has not been admitted.
    can_cancel: bool
    #: Set once door staff admit the ticket.
    admitted_at: UtcDateTime | None = None


class TicketDetail(TicketSummary):
    #: Signed token to render as the ticket's QR code. Carries no personal data.
    qr_token: str


class OrderPublic(BaseModel):
    id: uuid.UUID
    listing_slug: str
    total_minor: int
    currency: Literal["XCD", "USD"]
    created_at: UtcDateTime
    #: Empty while a paid order is ``pending_payment``; issued once it is paid.
    tickets: list[TicketSummary]
    #: ``pending_payment`` holds the tickets until ``payment_expires_at``;
    #: ``expired`` released them; ``refunded`` was paid and handed back.
    status: Literal["confirmed", "pending_payment", "expired", "refunded"] = "confirmed"
    #: True while the order waits for money.
    payment_required: bool = False
    #: Hosted checkout for the buyer. Null when staff record the payment (the
    #: manual rail) or when nothing is owed.
    checkout_url: str | None = None
    payment_expires_at: UtcDateTime | None = None


class AdmissionCreate(BaseModel):
    #: The scanned QR token, or a ticket code typed or read by a keyboard scanner.
    code: str = Field(min_length=1, max_length=200)
    #: Client-generated key; a retry with the same key replays its own success.
    idempotency_key: str | None = Field(default=None, min_length=1, max_length=64)


class AdmissionPublic(BaseModel):
    ticket_id: uuid.UUID
    code: str
    tier_name: str
    #: Ticket holder's display name; null when they have no Events profile.
    holder_name: str | None = None
    admitted_at: UtcDateTime
    admitted_by_name: str | None = None
    #: True when this response replays an earlier scan with the same key.
    repeat: bool = False


class ManifestRow(BaseModel):
    ticket_id: uuid.UUID
    code: str
    holder_name: str | None = None
    tier_name: str
    admitted_at: UtcDateTime | None = None
    #: "online" (member claim) or "outlet" (cash sale by staff).
    channel: Literal["online", "outlet"] = "online"


class Manifest(BaseModel):
    listing_id: uuid.UUID
    title: str
    starts_at: UtcDateTime
    generated_at: UtcDateTime
    #: Valid tickets (cancelled ones are not expected at the door).
    issued: int
    admitted: int
    waiting: int
    cancelled: int
    rows: list[ManifestRow]


class RefundCreate(BaseModel):
    amount_minor: int = Field(ge=1, le=100_000_000)
    method: Literal["cash", "bank"]
    #: Bank transfer reference; required for bank refunds.
    reference: str | None = Field(default=None, max_length=120)


class PostponeResult(BaseModel):
    listing_id: uuid.UUID
    starts_at: UtcDateTime
    ends_at: UtcDateTime


class RefundPublic(BaseModel):
    id: uuid.UUID
    ticket_id: uuid.UUID
    code: str
    tier_name: str
    amount_minor: int
    method: Literal["cash", "bank"]
    reference: str | None = None
    refunded_by_name: str | None = None
    refunded_at: UtcDateTime
    till_session_id: uuid.UUID | None = None


# --- Outlet cash sales (E3) -------------------------------------------------------------

Currency = Literal["XCD", "USD"]


class OutletItemInput(BaseModel):
    tier_id: uuid.UUID
    quantity: int = Field(ge=1, le=50)


class OutletSaleCreate(BaseModel):
    items: list[OutletItemInput] = Field(min_length=1, max_length=10)
    #: Cash taken, in minor units of the tier currency. Must equal the price total.
    amount_collected_minor: int = Field(ge=0, le=100_000_000)
    buyer_name: str | None = Field(default=None, max_length=120)
    buyer_phone: str | None = Field(default=None, max_length=40)
    #: Client-generated key; a retried sale replays the original instead of selling twice.
    idempotency_key: str | None = Field(default=None, min_length=1, max_length=64)


class OutletTicket(BaseModel):
    id: uuid.UUID
    code: str
    #: Signed token to print as the ticket's QR code. Carries no personal data.
    qr_token: str
    tier_name: str
    price_minor: int
    status: Literal["valid", "cancelled", "refunded"]
    admitted_at: UtcDateTime | None = None
    #: Refund recorded for this ticket, if any.
    refund: RefundPublic | None = None
    #: A cash outlet ticket that can still be refunded.
    can_refund: bool = False


class OutletSale(BaseModel):
    order_id: uuid.UUID
    listing_id: uuid.UUID
    listing_title: str
    venue: str
    starts_at: UtcDateTime
    currency: Currency
    total_minor: int
    collected_minor: int
    buyer_name: str | None = None
    buyer_phone: str | None = None
    sold_by_name: str | None = None
    till_session_id: uuid.UUID | None = None
    created_at: UtcDateTime
    #: True when this response replays an earlier sale with the same key.
    repeat: bool = False
    tickets: list[OutletTicket]


class TillOpen(BaseModel):
    opening_float_minor: int = Field(ge=0, le=100_000_000)


class TillClose(BaseModel):
    counted_minor: int = Field(ge=0, le=1_000_000_000)
    note: str | None = Field(default=None, max_length=300)


class TillPublic(BaseModel):
    id: uuid.UUID
    staff_id: uuid.UUID
    staff_name: str | None = None
    #: Grenada calendar day the till was opened.
    day: date
    status: Literal["open", "closed"]
    opening_float_minor: int
    opened_at: UtcDateTime
    closed_at: UtcDateTime | None = None
    sales_count: int
    tickets_sold: int
    collected_minor: int
    #: Cash handed back as refunds from this till.
    cash_refunds_minor: int = 0
    #: Float plus takings minus cash refunds.
    expected_minor: int
    counted_minor: int | None = None
    #: Counted minus expected once closed (negative is short, positive is over).
    difference_minor: int | None = None
    close_note: str | None = None


class OutletTierStock(BaseModel):
    id: uuid.UUID
    name: str
    price_minor: int
    currency: Currency
    allocation: int
    sold: int
    remaining: int


class OutletOverview(BaseModel):
    listing_id: uuid.UUID
    title: str
    starts_at: UtcDateTime
    status: Literal["draft", "published", "cancelled"]
    #: Whether the event can still be sold (published, ticketed, not ended).
    selling: bool
    tiers: list[OutletTierStock]
    #: The caller's till for the current open session or today's closed one.
    till: TillPublic | None = None
    #: Recent outlet sales for the event, newest first.
    sales: list[OutletSale]


# --- Settlement (E4) ----------------------------------------------------------------------


class SettlementCounts(BaseModel):
    """Ticket counts. ``claimed`` is issued minus cancelled and refunded."""

    issued: int
    claimed: int
    admitted: int
    #: Claimed but not yet admitted.
    waiting: int
    cancelled: int
    refunded: int
    #: Face value of claimed tickets, in minor units.
    value_minor: int


class SettlementChannel(SettlementCounts):
    channel: Literal["online", "outlet_cash"]
    #: Money taken: cash at the outlet, or the online payments captured.
    collected_minor: int
    #: Refunds recorded against this channel's tickets.
    refunded_minor: int


class SettlementTier(BaseModel):
    id: uuid.UUID
    name: str
    price_minor: int
    allocation: int
    online: int
    outlet: int
    admitted: int
    remaining: int


class SettlementCash(BaseModel):
    """Cash across every till. Difference counts closed tills only."""

    collected_minor: int
    cash_refunds_minor: int
    #: Takings after cash refunds, excluding opening floats.
    net_sales_minor: int
    expected_minor: int
    counted_minor: int
    difference_minor: int
    open_tills: int
    closed_tills: int


class SettlementIssue(BaseModel):
    kind: Literal[
        "till_short",
        "till_over",
        "till_open",
        "refund_without_till",
        "online_ledger_mismatch",
    ]
    message: str
    till_id: uuid.UUID | None = None
    amount_minor: int | None = None


class SettlementOnlinePayments(BaseModel):
    """Online (paid tier) orders against the payments ledger (N4b).

    The Events side comes from the orders; the ledger side is the sum of the
    ``events.order`` intents for this event in the payments ledger (charges and
    refunds). Orders and the payments ledger are compared, not joined.
    """

    orders_paid: int
    #: Orders waiting for money; their stock is held but nothing is collected.
    orders_pending: int
    pending_minor: int
    collected_minor: int
    refunded_minor: int
    #: Kept by organiser cancels under the refund terms: retained revenue, not owed
    #: to buyers. Already inside collected minus refunded; shown for the breakdown.
    cancellation_fee_kept_minor: int = 0
    #: From the payments ledger; null when the ledger could not be read.
    ledger_collected_minor: int | None = None
    ledger_refunded_minor: int | None = None
    #: True when both sides agree; null when the ledger could not be read.
    reconciled: bool | None = None


class Settlement(BaseModel):
    listing_id: uuid.UUID
    title: str
    starts_at: UtcDateTime
    ends_at: UtcDateTime
    status: Literal["draft", "published", "cancelled"]
    currency: Literal["XCD", "USD"]
    generated_at: UtcDateTime
    totals: SettlementCounts
    channels: list[SettlementChannel]
    tiers: list[SettlementTier]
    tills: list[TillPublic]
    cash: SettlementCash
    discrepancies: list[SettlementIssue]
    refunds: list[RefundPublic]
    online_payments: SettlementOnlinePayments | None = None


class SettlementSummary(BaseModel):
    listing_id: uuid.UUID
    title: str
    starts_at: UtcDateTime
    status: Literal["draft", "published", "cancelled"]
    #: Every ticket issued, including cancelled and refunded ones (unchanged).
    issued: int
    claimed: int
    admitted: int
    cancelled: int
    #: Tickets refunded (refund recorded); these also count in ``issued``.
    refunded: int
    cash_collected_minor: int
    cash_expected_minor: int
    cash_counted_minor: int
    #: Online payments captured for the event (paid tiers).
    online_collected_minor: int = 0
    issues: int


class SettlementOverview(BaseModel):
    organiser_name: str
    listings: list[SettlementSummary]


# --- Cancel, postpone and refund (E5) ---------------------------------------------------


#: What happens to money already paid when an order is cancelled. ``full`` hands
#: everything back, ``none`` keeps it (an organiser must give a reason), and
#: ``follow_policy`` applies the event's refund terms to a buyer-initiated cancel.
#: An organiser-initiated cancel under ``follow_policy`` is refunded in full.
#: An event that is cancelled is always refunded in full, whatever is sent here.
RefundChoice = Literal["full", "none", "follow_policy"]

#: Event cancels always refund in full (Grenada Consumer Protection Act, Schedule
#: IV(f)): the choice is accepted for compatibility and ignored.
EVENT_REFUND_CHOICES_NOTE = (
    "Money already paid for online orders is always refunded in full when the event "
    "is cancelled. This field is accepted for compatibility and ignored."
)


class CancelEvent(BaseModel):
    #: Must be true; guards against an accidental call.
    confirm: Literal[True]
    refund: RefundChoice = Field(default="none", description=EVENT_REFUND_CHOICES_NOTE)


class OrgEventCancel(BaseModel):
    #: Must be true; guards against an accidental call.
    confirm: Literal[True]
    refund: RefundChoice = Field(
        default="follow_policy", description=EVENT_REFUND_CHOICES_NOTE
    )


class CancelResult(BaseModel):
    listing_id: uuid.UUID
    status: Literal["cancelled"]
    #: Valid tickets cancelled with the event (holders are notified).
    tickets_cancelled: int
    #: Paid manual-rail orders refunded in full inside this cancel.
    orders_refunded: int = 0
    #: Paid provider-rail orders whose refund was queued; it is sent by the
    #: platform outbox with retries. Follow it on each order's `refund_status`.
    orders_queued: int = 0
    #: Paid online orders whose money was kept (refund choice ``none``).
    orders_kept: int = 0
    #: Manual-rail refunds that failed inside this cancel; refund them from the orders page.
    refunds_failed: int = 0
    #: Unpaid orders released because the event is off.
    orders_released: int = 0
    #: Paid orders whose earlier organiser refund is still waiting for the payment
    #: provider. Not failed and not queued again; follow each order's refund status.
    orders_pending: int = 0


class PostponeEvent(BaseModel):
    starts_at: UtcDateTime
    ends_at: UtcDateTime


# --- Organiser verification cases (admin moderation) ------------------------------------

VerificationStatusName = Literal["pending", "approved", "rejected"]


class VerificationCase(BaseModel):
    organisation_id: str
    organiser_id: uuid.UUID
    organiser_slug: str
    name: str
    verification_status: VerificationStatusName
    requested_at: UtcDateTime
    decided_at: UtcDateTime | None = None


class VerificationCaseList(BaseModel):
    data: list[VerificationCase]
    count: int
    page: int
    size: int


class VerificationCaseOwner(BaseModel):
    name: str
    role: Literal["owner", "admin"]


class VerificationCaseEvent(BaseModel):
    action: str
    reason: str | None = None
    actor_name: str
    at: UtcDateTime


class VerificationCaseDetail(VerificationCase):
    bio: str
    logo_file_id: uuid.UUID | None = None
    verification_reason: str | None = None
    owners: list[VerificationCaseOwner]
    listing_counts: dict[str, int]
    history: list[VerificationCaseEvent]


class VerificationApproval(BaseModel):
    reason: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=3, max_length=500)
    ] = "Approved by moderation"


class VerificationRejection(BaseModel):
    reason: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=3, max_length=500)
    ]


# --- Organiser orders (org zone) ----------------------------------------------------

OrgOrderStatus = Literal["confirmed", "pending_payment", "expired", "refunded"]
OrgTicketStatus = Literal["valid", "cancelled", "refunded"]


class OrgOrderRow(BaseModel):
    id: uuid.UUID
    listing_id: uuid.UUID
    status: OrgOrderStatus
    channel: Literal["online", "outlet"]
    payment_method: Literal["none", "cash_outlet", "online"]
    buyer_name: str | None
    total_minor: int
    currency: str
    collected_minor: int
    refunded_minor: int
    #: All tickets on the order, including cancelled and refunded ones.
    ticket_count: int
    #: Tickets that still work (valid): 0 after a cancel that kept the money.
    active_ticket_count: int
    created_at: UtcDateTime
    paid_at: UtcDateTime | None


class OrgOrderItem(BaseModel):
    tier_id: uuid.UUID
    tier_name: str
    quantity: int
    unit_price_minor: int


class OrgOrderTicket(BaseModel):
    id: uuid.UUID
    code: str
    status: OrgTicketStatus
    tier_name: str
    admitted_at: UtcDateTime | None


class OrgOrderPayment(BaseModel):
    intent_id: uuid.UUID
    provider: ProviderKey
    status: IntentStatus
    captured_minor: int
    refunded_minor: int
    #: What can still be handed back through the payments core.
    refundable_minor: int


class OrgOrderDetail(OrgOrderRow):
    listing_title: str
    #: The buyer's Barrels account email (online orders). Shown only to admins and
    #: owners of the organising organisation; never logged or put in activity.
    buyer_email: str | None
    #: Phone the buyer gave when the staff took the order (outlet sales).
    buyer_phone: str | None
    #: Where a refund stands: `queued` is waiting for the payment provider (it
    #: retries), `failed` gave up and needs a manual refund.
    refund_status: Literal["none", "queued", "partial", "refunded", "failed"]
    payment_expires_at: UtcDateTime | None
    #: Kept by an organiser cancel under the refund terms (a fee, or the whole amount
    #: under no_refunds or inside the cutoff). Not owed to the buyer; still part of
    #: the ledger amount, so `payment.refundable_minor` can include it.
    cancellation_fee_kept_minor: int = 0
    items: list[OrgOrderItem]
    tickets: list[OrgOrderTicket]
    payment: OrgOrderPayment | None


class OrgAttendee(BaseModel):
    ticket_id: uuid.UUID
    order_id: uuid.UUID
    code: str
    status: OrgTicketStatus
    tier_id: uuid.UUID
    tier_name: str
    holder_name: str | None
    channel: Literal["online", "outlet"]
    admitted_at: UtcDateTime | None


class OrgManualPaymentCreate(BaseModel):
    method: Literal["cash", "bank_transfer"]
    reference: str | None = Field(
        default=None, max_length=200, description="Receipt or transfer number."
    )


class OrgOrderRefundCreate(BaseModel):
    amount_minor: int | None = Field(
        default=None,
        ge=1,
        le=1_000_000_000,
        description="Defaults to everything still refundable.",
    )
    reason: str = Field(min_length=3, max_length=500)


class OrgOrderCancel(BaseModel):
    reason: str | None = Field(
        default=None,
        max_length=300,
        description="Required when the organiser keeps money on this order.",
    )
    refund: RefundChoice = Field(
        default="follow_policy",
        description=(
            "What to do with money already paid for this order. `follow_policy` applies "
            "the event's refund terms only for a buyer-initiated cancel; an "
            "organiser-initiated cancel is refunded in full."
        ),
    )
    #: Who asked for the cancel. Only a buyer's cancel is subject to the refund terms.
    initiated_by: Literal["buyer", "organiser"] = Field(
        default="organiser",
        description="Who asked for this cancel. Only a buyer's cancel follows the terms.",
    )


class OrgOrderCancelResult(BaseModel):
    order: OrgOrderDetail
    #: ``refunded`` money went back, ``queued`` the provider refund was handed to
    #: the outbox, ``kept`` it was not refunded, ``not_due`` nothing was paid.
    refund_outcome: Literal["refunded", "queued", "kept", "not_due"]


class EventCategorySub(BaseModel):
    slug: str
    name: str
    applies_to: list[ListingType]
    sort_order: int
    #: Upcoming published public listings in this subcategory.
    listing_count: int


class EventCategoryNode(EventCategorySub):
    children: list[EventCategorySub]


class EventCategoryTree(BaseModel):
    data: list[EventCategoryNode]


class StaffEventRow(BaseModel):
    """One event in the Barrels staff picker. No personal data."""

    listing_id: uuid.UUID
    title: str
    status: ListingStatusName
    starts_at: UtcDateTime
    organiser_id: uuid.UUID
    organiser_name: str
    #: Send as `X-Barrels-Organisation` on the org-zone routes to act for it.
    organisation_id: str


class StaffOrganiserRow(BaseModel):
    """One organiser that staff can act for. No personal data."""

    organiser_id: uuid.UUID
    name: str
    organisation_id: str
