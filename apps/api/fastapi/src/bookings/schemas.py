import itertools
import uuid
from datetime import date, time
from enum import Enum
from typing import Annotated, Literal, Self
from urllib.parse import urlsplit

from pydantic import (
    EmailStr,
    Field,
    RootModel,
    field_validator,
    model_validator,
)

from src.email_colour import normalise_hex
from src.models import BaseModel, UtcDateTime
from src.organisations.models import MembershipRole
from src.payments.config import host_is_listed, payments_settings
from src.payments.schemas import ManualPaymentCreate
from src.utils.timezones import is_valid_timezone

from . import contact
from .availability import MAX_CLOSURE_DAYS
from .models import (
    BookingBusinessType,
    BookingDepositCollection,
    BookingDepositMode,
    BookingDepositReceivedMethod,
    BookingEventReason,
    BookingExceptionKind,
    BookingPaymentMode,
    BookingSource,
    BookingStatus,
)

Name = Annotated[str, Field(min_length=1, max_length=120)]
Slug = Annotated[str, Field(pattern=r"^[a-z0-9](?:[a-z0-9-]{1,58}[a-z0-9])$")]
Minutes = Annotated[int, Field(ge=0, le=1440)]
Minor = Annotated[int, Field(ge=0, le=100_000_000)]
Currency = Annotated[str, Field(pattern=r"^[A-Z]{3}$")]
AddOnCategories = Annotated[
    list[Annotated[str, Field(min_length=1, max_length=80)]] | None,
    Field(max_length=20),
]
FirstVisitLeadDays = Annotated[int, Field(ge=0, le=60)] | None
#: Days after a visit to remind a customer who asked to book again (1 to 365).
RebookAfterDays = Annotated[int, Field(ge=1, le=365)] | None
#: Path words of this domain's public routes that a business may not take as its
#: slug: ``/bookings/public/businesses`` is the home page listing, not a storefront.
LISTING_PATH_WORDS = frozenset({"businesses"})


# --- caller's organisations -------------------------------------------------------


class BookingMyOrganisation(BaseModel):
    """An organisation the caller can open in the studio, with their role in it."""

    id: str
    name: str
    slug: str
    role: MembershipRole
    paused_at: UtcDateTime | None = Field(
        default=None, description="Set while the business is paused (ADR-0066)."
    )


#: The starter template keys (``templates.STARTER_TEMPLATES``; a test keeps them equal).
BookingSignupTemplate = Literal[
    "hair-salon",
    "barber",
    "nails",
    "lashes-brows",
    "massage-spa",
    "braids-locs",
    "makeup-artist",
    "waxing-threading",
    "skincare",
    "fitness-coach",
    "tutor",
    "tour-operator",
    "photographer",
    "blank",
]


class BookingSignupCreate(BaseModel):
    """A business signs itself up (ADR-0066): it starts closed and unlisted, on a trial."""

    name: Name = Field(description="The business name, as its customers know it.")
    business_type: BookingBusinessType
    town: Annotated[str, Field(min_length=1, max_length=80)] | None = Field(
        default=None, description="Town or city for the home page card."
    )
    template: BookingSignupTemplate | None = Field(
        default=None,
        description="Starter services for the business type; null starts with none.",
    )
    turnstile_token: str | None = Field(default=None, max_length=2048)


class BookingSignupReceipt(BaseModel):
    """What a sign-up created. ``name_flagged`` means staff will review the name."""

    organisation_id: str
    slug: str
    public_slug: str
    display_name: str
    business_type: BookingBusinessType
    template: BookingSignupTemplate | None
    trial_ends_at: UtcDateTime
    name_flagged: bool


class BookingBusinessSignupStatus(BaseModel):
    """Whether a business can sign itself up right now (ADR-0066). Public, so the home
    page and the Studio can offer the sign-up only while it works."""

    enabled: bool = Field(
        description=(
            "True while self sign-up is switched on "
            "(`POST /bookings/me/organisations` answers). False: Barrels staff set "
            "businesses up."
        )
    )
    trial_days: int = Field(description="Length of the free trial a new business gets.")


class BookingStarterTemplateService(BaseModel):
    name: str
    duration_min: int
    price_minor: int = Field(description="Suggested price in XCD minor units (cents).")


class BookingStarterTemplate(BaseModel):
    key: BookingSignupTemplate
    label: str
    business_type: BookingBusinessType
    services: list[BookingStarterTemplateService]


# --- the signed-in person's bookings ----------------------------------------------


class BookingMyBooking(BaseModel):
    """One of the caller's bookings, with the business it is with. Carries no
    stored manage token, notes, or other customers' details; ``manage_url`` is a
    freshly signed link to the booking's manage page, the same kind the booking
    email carries."""

    id: uuid.UUID
    reference: str | None = Field(
        default=None,
        description=(
            "The short reference the business quotes, such as BBB-1001. It does not "
            "open the booking; `manage_url` does."
        ),
    )
    status: BookingStatus
    starts_at: UtcDateTime
    ends_at: UtcDateTime
    service_name: str
    business_name: str
    business_slug: str
    payment: BookingPaymentSummary | None = Field(
        default=None,
        description=(
            "What was paid when booking; null when nothing was due at booking "
            "(pay at the business)."
        ),
    )
    manage_url: str | None = Field(
        default=None,
        description=(
            "The booking's manage page (Reschedule, Cancel, Add to calendar), "
            "with a signed link that works until a week after the booking ends. "
            "Null once that window has passed or the stored link was cleared."
        ),
    )


class BookingMyChoice(BaseModel):
    """A service the caller booked with this business, and the provider they had
    for it most recently. Ids only: the page matches them to its own storefront."""

    service_id: uuid.UUID
    provider_id: uuid.UUID
    last_booked_at: UtcDateTime = Field(
        description=(
            "The start time of the latest such booking (when the appointment "
            "was, or is), not when it was made."
        )
    )


class BookingMyChoices(BaseModel):
    """What the caller's own earlier bookings with one business suggest for the
    next one. Built only from bookings whose contact is linked to the caller."""

    phone: str | None = Field(
        description=(
            "The phone number this business has on record for the caller, else "
            "the one on their account; null when neither exists. When more than "
            "one contact record is linked, the most recently booked one with a "
            "number wins."
        )
    )
    recent: list[BookingMyChoice] = Field(
        description=(
            "Up to three distinct services, most recently booked first, each with "
            "the provider used for it last. Only pending, confirmed and "
            "completed bookings count: cancelled (which includes declined and "
            "expired), no-show and unpaid-deposit ones are left out."
        )
    )


class BookingMyBookingList(BaseModel):
    data: list[BookingMyBooking]
    count: int
    page: int
    size: int


class BookingClaimable(BaseModel):
    """A booking the caller can claim, past or upcoming: it was made with the caller's verified
    email address and its business contact is not linked to any account. Carries
    no address, name, phone, notes or link: only what identifies the visit."""

    id: uuid.UUID
    status: BookingStatus
    starts_at: UtcDateTime
    ends_at: UtcDateTime
    service_name: str
    business_name: str
    business_slug: str


class BookingClaimableList(BaseModel):
    data: list[BookingClaimable]
    count: int
    page: int
    size: int


CLAIM_MAX_BOOKINGS = 100


class BookingClaimCreate(BaseModel):
    booking_ids: list[uuid.UUID] = Field(
        min_length=1,
        max_length=CLAIM_MAX_BOOKINGS,
        description=(
            "Bookings from `GET /bookings/me/claimable`. Claiming a booking links "
            "the business's record of the caller to the account, so every booking "
            "the business holds under the same address then appears in My bookings."
        ),
    )


class BookingClaimOutcome(str, Enum):
    CLAIMED = "claimed"
    ALREADY_CLAIMED = "already_claimed"
    NOT_CLAIMABLE = "not_claimable"


class BookingClaimItem(BaseModel):
    booking_id: uuid.UUID
    outcome: BookingClaimOutcome = Field(
        description=(
            "`claimed`: linked now. `already_claimed`: the account already held it, "
            "nothing changed. `not_claimable`: refused, with no reason given: not "
            "the caller's verified address, erased, or held by another account; an "
            "unknown id answers the same."
        ),
    )


class BookingClaimResult(BaseModel):
    results: list[BookingClaimItem] = Field(
        description="One entry per requested booking id, in request order."
    )
    claimed: int = Field(description="How many requested bookings were linked now.")


# --- profile ---------------------------------------------------------------------

_PAYMENT_LINK_MAX = 2000


def link_host_allowed(link: str | None) -> bool:
    """True when a payment link is blank or on the provider allowlist (#1671 item 1,
    ``PAYMENTS_PAYMENT_LINK_HOSTS``). Read at each call, so a config change applies."""
    if not link:
        return True
    if any(
        character == "\\" or ord(character) < 0x20 or ord(character) == 0x7F
        for character in link
    ):
        # Browsers read a backslash as a slash, and strip or split on control
        # characters, so the host they reach can differ from the one checked (#2145).
        return False
    try:
        parts = urlsplit(link)
        port = parts.port
    except ValueError:
        return False
    if (
        parts.scheme != "https"
        or parts.username is not None
        or parts.password is not None
    ):
        return False
    if parts.netloc.endswith(":"):
        # An empty port (``paypal.me:/x``) is still a port the URL names.
        return False
    # Only the default https door: a port of another number reaches a different service
    # on the listed name, and an address literal is never a listed provider host.
    if port not in (None, 443):
        return False
    return host_is_listed(parts.hostname, payments_settings.payment_link_hosts)


def normalise_payment_link(value: object) -> str | None:
    """The business's deposit payment link: https only, no spaces, no login in the
    address, a real host. Blank clears it (21 Nov 2026). The provider allowlist is
    checked when a link is saved (``service._require_payment_link_provider``), not
    here: this runs on stored profiles too, and a stored link must still load."""
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("A payment link is text")
    text = value.strip()
    if not text:
        return None
    if len(text) > _PAYMENT_LINK_MAX:
        raise ValueError("A payment link is at most 2000 characters")
    if any(character.isspace() for character in text):
        raise ValueError("A payment link must not contain spaces")
    parts = urlsplit(text)
    if parts.scheme != "https" or not parts.hostname:
        raise ValueError("A payment link must be an https address")
    if parts.username is not None or parts.password is not None:
        raise ValueError("A payment link must not contain a login")
    return text


def normalise_policy(value: object) -> object:
    """A booking policy as plain text: line endings become ``\\n``, control
    characters go (tabs and line breaks stay), and the ends are trimmed. Blank is
    None. Nothing is interpreted as HTML; every surface renders it as text."""
    if not isinstance(value, str):
        return value
    text = value.replace("\r\n", "\n").replace("\r", "\n")
    kept = "".join(ch for ch in text if ch in "\n\t" or ch.isprintable())
    return kept.strip() or None


#: The reminder lead times a business can choose (#1377); 24 is the default.
ReminderLeadHours = Literal[2, 12, 24, 48]


class BookingProfileUpdate(BaseModel):
    """Create or replace the organisation's booking profile."""

    public_slug: Slug = Field(
        description=(
            "Address under the bookings host. A new or changed address must not "
            "be a platform reserved name such as studio, signin, auth or api "
            "(docs/ports.md); a reserved name is refused with 422. The address "
            "the profile already has is kept even if it was reserved later."
        )
    )
    display_name: Name
    enabled: bool = False
    timezone: str = "America/Grenada"
    currency: Currency = "XCD"
    slot_step_min: Annotated[int, Field(ge=5, le=240)] = 30
    lead_time_min: Minutes = 120
    horizon_days: Annotated[int, Field(ge=1, le=365)] = 60
    cancel_cutoff_hours: Annotated[int, Field(ge=0, le=720)] = 24
    requires_confirmation: bool = False
    pending_expiry_hours: Annotated[int, Field(ge=1, le=168)] | None = Field(
        default=24,
        description=(
            "Hours a booking request waits for the business to confirm it before it "
            "expires (the customer is told and the slot is released). Null means it "
            "expires only at its start time. A request whose start has passed always "
            "expires. Left out, the stored value is kept."
        ),
    )
    max_open_per_customer: Annotated[int, Field(ge=1, le=20)] = Field(
        default=3,
        description=(
            "How many future bookings (requested, awaiting payment or confirmed) one "
            "customer may hold with this business. A public booking beyond it is "
            "refused with 409. Staff entries are not refused. Left out, the stored "
            "value is kept."
        ),
    )
    reminder_lead_hours: ReminderLeadHours = Field(
        default=24,
        description=(
            "Hours before the appointment the customer's reminder email goes out: "
            "2, 12, 24 or 48 (anything else is 422). Confirmed and pending bookings "
            "are reminded once; a booking already reminded is not reminded again "
            "when this changes. Left out, the stored value is kept."
        ),
    )
    notify_email: EmailStr | None = None
    manage_url_template: (
        Annotated[
            str,
            Field(
                max_length=500,
                pattern=r"^https://[^\s]+\{token\}[^\s]*$",
                description=(
                    "HTTPS page on the business's own frontend that manages a "
                    "booking; must contain {token}."
                ),
            ),
        ]
        | None
    ) = None
    contact_phone: str | None = Field(
        default=None,
        max_length=40,
        description=(
            "Phone number customers can call, with its country code. Stored in "
            "E.164 form (+14734401234); blank clears it."
        ),
    )
    contact_whatsapp: str | None = Field(
        default=None,
        max_length=40,
        description=(
            "WhatsApp number with its country code. Stored as digits only "
            "(14734401234) for wa.me links; blank clears it."
        ),
    )
    contact_instagram: str | None = Field(
        default=None,
        max_length=200,
        description=(
            "Instagram handle, with or without @, or an instagram.com profile "
            "address. Stored as the handle without @; blank clears it."
        ),
    )
    contact_email: EmailStr | None = Field(
        default=None,
        max_length=254,
        description="Email address customers can write to; blank clears it.",
    )
    add_ons_enabled: bool = Field(
        default=False,
        description=(
            "Offer add-on services (for example a brow wax with a lash set) on the "
            "booking page. Off by default; while off, add-ons are neither shown nor "
            "accepted. Left out, the stored value is kept."
        ),
    )
    payment_at_booking: BookingPaymentMode = Field(
        default=BookingPaymentMode.DEPOSIT,
        description=(
            "What an online booking pays when it is made. `deposit`: each "
            "service's own deposit (none when it is 0). `full_price`: the service "
            "price by card, only while online card payments are available on the "
            "platform; otherwise it acts as `deposit`. Left out, the stored value "
            "is kept."
        ),
    )
    deposit_mode: BookingDepositMode = Field(
        default=BookingDepositMode.NONE,
        description=(
            "Business-wide deposit rule, used for a service only when its own "
            "deposit is 0. `none`: no rule (the default). `percent`: "
            "`deposit_percent` of the price, rounded up to whole currency units. "
            "`fixed`: `deposit_fixed_minor` per booking. Never more than the price. "
            "Left out, the stored value is kept."
        ),
    )
    deposit_percent: Annotated[int, Field(ge=1, le=100)] | None = Field(
        default=None,
        description="The percentage for `deposit_mode` `percent` (1 to 100).",
    )
    deposit_fixed_minor: Annotated[int, Field(ge=1, le=100_000_000)] | None = Field(
        default=None,
        description="The amount in minor units for `deposit_mode` `fixed`.",
    )
    deposit_min_price_minor: Annotated[int, Field(ge=1, le=100_000_000)] | None = Field(
        default=None,
        description=(
            "The lowest service price (minor units) that takes the business-wide "
            "deposit rule. Cheaper services take no deposit from it. Null means no "
            "minimum. A service's own deposit is never affected. Left out, the stored "
            "value is kept."
        ),
    )
    deposit_non_refundable: bool = Field(
        default=False,
        description=(
            "When true, a paid deposit is kept when the booking is cancelled, by the "
            "customer or by the business without a refund choice. A move keeps it "
            "with the booking. Declines still refund. Left out, the stored value is kept."
        ),
    )
    booking_policy: Annotated[str, Field(max_length=1000)] | None = Field(
        default=None,
        description=(
            "Plain-text booking policy, such as a late fee, up to 1000 characters. "
            "Shown on the booking page before the customer confirms and in the "
            "confirmation. Never HTML; line breaks are kept. Blank clears it. Left out, "
            "the stored value is kept."
        ),
    )
    about: Annotated[str, Field(max_length=1000)] | None = Field(
        default=None,
        description=(
            "What the business says about itself, up to 1000 characters of plain "
            "text. Shown above the services on its public booking page. Never HTML; "
            "line breaks are kept. Blank clears it. Left out, the stored value is "
            "kept."
        ),
    )
    deposit_collection: BookingDepositCollection = Field(
        default=BookingDepositCollection.ONLINE,
        description=(
            "Who collects the deposit. `online` (the default): Barrels, through "
            "payments, as before. `business`: the customer pays the business by hand "
            "(PayPal, bank transfer, cash), outside Barrels. Booking then shows the "
            "amount and `deposit_instructions`, takes no online payment and needs no "
            "payments entitlement. The amount follows the usual deposit rules. Left "
            "out, the stored value is kept."
        ),
    )
    deposit_hold_minutes: Annotated[int, Field(ge=1, le=10080)] | None = Field(
        default=None,
        description=(
            "How long an unpaid deposit holds the slot, in minutes (1 to 10080, seven "
            "days), for payment-link and manual deposits such as a bank transfer. An "
            "online card checkout is held at most 120 minutes whatever is set. Null "
            "means 30 minutes. Business-collected deposits are never held, so it has "
            "no effect there. Left out, the stored value is kept."
        ),
    )
    deposit_instructions: Annotated[str, Field(max_length=500)] | None = Field(
        default=None,
        description=(
            "Plain text, up to 500 characters: how the customer pays the deposit to "
            "the business (a payment link, bank details, cash). Shown on the booking "
            "page, the confirmation and the request and confirmation emails when a "
            "deposit is due to the business. Never HTML; line breaks are kept. Blank "
            "clears it. Left out, the stored value is kept."
        ),
    )
    late_fee_minor: Annotated[int, Field(ge=1, le=100_000_000)] | None = Field(
        default=None,
        description=(
            "The fee in minor units for arriving late, paid at the appointment. Null "
            "means no late fee. Left out, the stored value is kept."
        ),
    )
    late_grace_min: Annotated[int, Field(ge=0, le=240)] | None = Field(
        default=None,
        description=(
            "Minutes of lateness allowed before `late_fee_minor` applies (0 to 240). "
            "Null counts as 0. Left out, the stored value is kept."
        ),
    )
    brand_color: str | None = Field(
        default=None,
        max_length=7,
        description=(
            "The business's accent colour in its emails, as `#rrggbb`. Blank clears "
            "it. Mail uses the Barrels navy instead when the colour is too pale for "
            "white text. Left out, the stored value is kept."
        ),
    )
    logo_file_id: uuid.UUID | None = Field(
        default=None,
        description=(
            "A completed `booking-logo` upload of this business (see "
            "`POST /storage/uploads`), shown at the top of its emails. Null clears "
            "it: the old file stops opening within about an hour and is permanently "
            "deleted within 25 hours. Left out, the stored logo is kept."
        ),
    )
    cover_file_id: uuid.UUID | None = Field(
        default=None,
        description=(
            "A completed `booking-cover` upload of this business (see "
            "`POST /storage/uploads`): the wide photo on its home page card and "
            "storefront. Null clears it: the old file stops opening within about an hour "
            "and is permanently deleted within 25 hours. Left out, the stored photo "
            "is kept."
        ),
    )
    business_type: BookingBusinessType | None = Field(
        default=None,
        description=(
            "The business's type for the home page filter: one of a fixed list "
            "(beauty, hair, health, fitness, auto, home_services, lessons, "
            "professional, tours, events, other). Null clears it. Left out, the stored "
            "value is kept."
        ),
    )
    listed: bool = Field(
        default=False,
        description=(
            "Show this business on the Barrels Bookings home page. Off by default. "
            "Only an enabled business that is open for booking is listed. Left out, "
            "the stored value is kept."
        ),
    )
    category: str | None = Field(
        default=None,
        max_length=80,
        description=(
            "Short category for the home page, such as Hair or Nails; it is the "
            "filter chip a visitor taps. Blank clears it. Left out, the stored value "
            "is kept."
        ),
    )
    short_description: str | None = Field(
        default=None,
        max_length=160,
        description=(
            "One line for the home page card. Blank clears it. Left out, the stored "
            "value is kept."
        ),
    )
    city: str | None = Field(
        default=None,
        max_length=80,
        description=(
            "Town or city for the home page card. Blank clears it. Left out, the "
            "stored value is kept."
        ),
    )

    @field_validator("brand_color", mode="before")
    @classmethod
    def _brand_color(cls, value: object) -> str | None:
        return normalise_hex(value)

    @field_validator("category", "short_description", "city", mode="before")
    @classmethod
    def _listing_text(cls, value: object) -> object:
        if isinstance(value, str):
            return value.strip() or None
        return value

    deposit_payment_link: str | None = Field(
        default=None,
        max_length=_PAYMENT_LINK_MAX,
        description=(
            "The business's own https payment link (for example a bank's e-commerce "
            "page or a PayPal.me address). Used as the deposit checkout while no online "
            "provider is ready; staff record the payment when it arrives. Blank clears "
            "it; left out, the stored link is kept."
        ),
    )

    @field_validator("deposit_payment_link", mode="before")
    @classmethod
    def _payment_link(cls, value: object) -> str | None:
        return normalise_payment_link(value)

    @field_validator("booking_policy", "deposit_instructions", "about", mode="before")
    @classmethod
    def _policy_text(cls, value: object) -> object:
        return normalise_policy(value)

    @field_validator("contact_phone", mode="before")
    @classmethod
    def _phone(cls, value: object) -> str | None:
        return contact.normalise_phone(value)

    @field_validator("contact_whatsapp", mode="before")
    @classmethod
    def _whatsapp(cls, value: object) -> str | None:
        return contact.normalise_whatsapp(value)

    @field_validator("contact_instagram", mode="before")
    @classmethod
    def _instagram(cls, value: object) -> str | None:
        return contact.normalise_instagram(value)

    @field_validator("contact_email", mode="before")
    @classmethod
    def _email(cls, value: object) -> str | None:
        return contact.normalise_email(value)

    @field_validator("timezone")
    @classmethod
    def _known_timezone(cls, value: str) -> str:
        if not is_valid_timezone(value):
            raise ValueError("Unknown IANA timezone")
        return value

    @model_validator(mode="after")
    def _deposit_rule_has_its_amount(self) -> Self:
        if (
            self.deposit_mode is BookingDepositMode.PERCENT
            and self.deposit_percent is None
        ):
            raise ValueError("A percentage deposit needs deposit_percent (1 to 100)")
        if (
            self.deposit_mode is BookingDepositMode.FIXED
            and self.deposit_fixed_minor is None
        ):
            raise ValueError("A fixed deposit needs deposit_fixed_minor (above 0)")
        return self


class BookingProfilePublic(BookingProfileUpdate):
    id: uuid.UUID
    organisation_id: str
    paused_at: UtcDateTime | None = Field(
        default=None,
        description=(
            "Set while the business is paused (ADR-0066): public booking is refused "
            "until its subscription is in order; Studio writes stay allowed in this "
            "slice."
        ),
    )
    created_at: UtcDateTime
    updated_at: UtcDateTime

    payment_link_host_allowed: bool = Field(
        default=True,
        description=(
            "False when the stored payment link fails the accepted-provider check (it was "
            "saved before the allowlist, the list changed, or it is not https on the "
            "default port). The link is kept for Studio, but customers are never offered "
            "it: the deposit is taken another way until the business replaces it. True "
            "when there is no link or it passes the check."
        ),
    )

    @model_validator(mode="after")
    def _flag_payment_link(self) -> Self:
        # Read from the stored link when the response is built (no input field).
        self.payment_link_host_allowed = link_host_allowed(self.deposit_payment_link)
        return self


# --- gallery ---------------------------------------------------------------------


class BookingGalleryPhotoCreate(BaseModel):
    """Add one photograph of the business's work to its gallery."""

    file_id: uuid.UUID = Field(
        description=(
            "A completed `booking-gallery` upload of this business (see "
            "`POST /storage/uploads`). Adding the same file twice answers the row "
            "that is already there."
        )
    )


class BookingGalleryPhotoPublic(BaseModel):
    """One gallery photograph as the studio sees it."""

    id: uuid.UUID
    file_id: uuid.UUID
    sort_order: int = Field(
        description="The position the business arranged, from 0, with no gaps."
    )
    created_at: UtcDateTime


# --- services --------------------------------------------------------------------


class BookingServiceCreate(BaseModel):
    name: Name
    category: Annotated[str, Field(max_length=80)] | None = None
    description: Annotated[str, Field(max_length=2000)] | None = None
    duration_min: Annotated[int, Field(ge=5, le=720)]
    buffer_before_min: Annotated[int, Field(ge=0, le=240)] = 0
    buffer_after_min: Annotated[int, Field(ge=0, le=240)] = 0
    price_minor: Minor = 0
    price_varies: bool = Field(
        default=False,
        description=(
            'The price is a starting price ("From EC$150"): length, size or style can '
            "make it higher. Display only: deposits and rules still use `price_minor`."
        ),
    )
    deposit_minor: Minor = 0
    active: bool = True
    sort_order: Annotated[int, Field(ge=0, le=10_000)] = 0
    is_add_on: bool = Field(
        default=False,
        description="An add-on is booked with a main service, never alone.",
    )
    also_add_on: bool = Field(
        default=False,
        description=(
            "A main service that is also offered as an add-on: bookable alone, and "
            "attachable to other services (see `add_on_categories`). Ignored when "
            "`is_add_on` is true."
        ),
    )
    add_on_categories: AddOnCategories = Field(
        default=None,
        description=(
            "For an add-on or an `also_add_on` service: offer it only with main "
            "services in these categories. Null or empty means any main service. "
            "Ignored for any other main service."
        ),
    )
    new_clients_only: bool = Field(
        default=False,
        description=(
            "Every public booking of this service is a request the business "
            "confirms (`pending`); one from a returning client (a confirmed or "
            "completed booking with the business) is flagged for staff only. Cannot "
            "be combined with `is_add_on` or `also_add_on`. Staff bookings are "
            "never held or flagged."
        ),
    )
    first_visit_lead_days: FirstVisitLeadDays = Field(
        default=None,
        description=(
            "Only with `new_clients_only`: book at least this many days before the "
            "first appointment in `first_visit_categories` (0 to 60). Shown to "
            "customers; not enforced."
        ),
    )
    first_visit_categories: AddOnCategories = Field(
        default=None,
        description="Categories the lead time refers to. Only with `new_clients_only`.",
    )
    rebook_after_days: RebookAfterDays = Field(
        default=None,
        description=(
            "Offer customers who book this service one email reminder to book "
            "again this many days after the visit (1 to 365). Null: no offer. "
            "Ignored for an add-on."
        ),
    )

    @model_validator(mode="after")
    def _deposit_within_price(self) -> Self:
        if self.deposit_minor > self.price_minor:
            raise ValueError("The deposit cannot exceed the price")
        return self


class BookingServiceUpdate(BaseModel):
    name: Name | None = None
    category: Annotated[str, Field(max_length=80)] | None = None
    description: Annotated[str, Field(max_length=2000)] | None = None
    duration_min: Annotated[int, Field(ge=5, le=720)] | None = None
    buffer_before_min: Annotated[int, Field(ge=0, le=240)] | None = None
    buffer_after_min: Annotated[int, Field(ge=0, le=240)] | None = None
    price_minor: Minor | None = Field(
        default=None, description="Leave it out to keep it; null is refused (422)."
    )
    price_varies: bool | None = None
    deposit_minor: Minor | None = Field(
        default=None, description="Leave it out to keep it; null is refused (422)."
    )
    active: bool | None = None
    sort_order: Annotated[int, Field(ge=0, le=10_000)] | None = None
    is_add_on: bool | None = None
    also_add_on: bool | None = None
    add_on_categories: AddOnCategories = None
    new_clients_only: bool | None = None
    first_visit_lead_days: FirstVisitLeadDays = None
    first_visit_categories: AddOnCategories = None
    rebook_after_days: RebookAfterDays = Field(
        default=None,
        description="Null switches the offer off; leave it out to keep it.",
    )

    @field_validator(
        "active",
        "is_add_on",
        "also_add_on",
        "new_clients_only",
        "price_varies",
        "price_minor",
        "deposit_minor",
    )
    @classmethod
    def _not_null[T](cls, value: T | None) -> T:
        # Leaving a field out keeps it; an explicit null would write NULL to a
        # NOT NULL column (or fail the deposit-versus-price check with a 500).
        if value is None:
            raise ValueError("Leave the field out to keep it; null is not allowed")
        return value


class BookingServicePublic(BaseModel):
    id: uuid.UUID
    name: str
    category: str | None
    description: str | None
    duration_min: int
    buffer_before_min: int
    buffer_after_min: int
    price_minor: int
    price_varies: bool = False
    deposit_minor: int
    active: bool
    sort_order: int
    is_add_on: bool = False
    also_add_on: bool = False
    add_on_categories: list[str] | None = None
    new_clients_only: bool = False
    first_visit_lead_days: int | None = None
    first_visit_categories: list[str] | None = None
    rebook_after_days: int | None = None


# --- providers and hours ---------------------------------------------------------


class BookingProviderCreate(BaseModel):
    name: Name
    user_id: uuid.UUID | None = None
    active: bool = True
    sort_order: Annotated[int, Field(ge=0, le=10_000)] = 0
    service_ids: list[uuid.UUID] = Field(default_factory=list, max_length=200)


class BookingProviderUpdate(BaseModel):
    name: Name | None = None
    active: bool | None = None
    sort_order: Annotated[int, Field(ge=0, le=10_000)] | None = None
    service_ids: Annotated[list[uuid.UUID], Field(max_length=200)] | None = None


class BookingProviderOfferUpdate(BaseModel):
    """A provider's own price and length for one service (#2054). A null field uses
    the service's own value; both null clears the offer."""

    price_minor: Minor | None = Field(
        default=None,
        description="This provider's price in minor units, or null for the service's.",
    )
    duration_min: Annotated[int, Field(ge=5, le=720)] | None = Field(
        default=None,
        description="This provider's length in minutes, or null for the service's.",
    )


class BookingProviderOffer(BaseModel):
    """An override a provider has set for a service, with the values bookings use."""

    provider_id: uuid.UUID
    service_id: uuid.UUID
    price_minor: int | None = Field(
        description="The override, or null when the service's own price applies."
    )
    duration_min: int | None = Field(
        description="The override, or null when the service's own length applies."
    )
    effective_price_minor: int
    effective_duration_min: int


class BookingProviderPublic(BaseModel):
    id: uuid.UUID
    name: str
    user_id: uuid.UUID | None
    active: bool
    sort_order: int
    service_ids: list[uuid.UUID]


class BookingWorkingPeriodIn(BaseModel):
    weekday: Annotated[int, Field(ge=0, le=6, description="Monday = 0")]
    start_time: time
    end_time: time

    @model_validator(mode="after")
    def _ordered(self) -> Self:
        if self.end_time <= self.start_time:
            raise ValueError("end_time must be after start_time")
        return self


class BookingWorkingHoursUpdate(BaseModel):
    """The provider's complete weekly plan; replaces what was there."""

    periods: Annotated[list[BookingWorkingPeriodIn], Field(max_length=70)]

    @model_validator(mode="after")
    def _no_overlap(self) -> Self:
        by_day: dict[int, list[BookingWorkingPeriodIn]] = {}
        for period in self.periods:
            by_day.setdefault(period.weekday, []).append(period)
        for periods in by_day.values():
            periods.sort(key=lambda p: p.start_time)
            for earlier, later in itertools.pairwise(periods):
                if later.start_time < earlier.end_time:
                    raise ValueError("Working periods on the same day overlap")
        return self


class BookingWorkingPeriodPublic(BaseModel):
    weekday: int
    start_time: time
    end_time: time


class BookingExceptionCreate(BaseModel):
    kind: BookingExceptionKind
    starts_at: UtcDateTime
    ends_at: UtcDateTime
    reason: Annotated[str, Field(max_length=200)] | None = None

    @model_validator(mode="after")
    def _ordered(self) -> Self:
        if self.ends_at <= self.starts_at:
            raise ValueError("ends_at must be after starts_at")
        return self


class BookingExceptionPublic(BaseModel):
    id: uuid.UUID
    provider_id: uuid.UUID
    kind: BookingExceptionKind
    starts_at: UtcDateTime
    ends_at: UtcDateTime
    reason: str | None


class BookingClosureCreate(BaseModel):
    starts_on: date = Field(description="First closed day, the business's local date.")
    ends_on: date = Field(description="Last closed day, inclusive, local date.")
    reason: Annotated[str, Field(max_length=200)] | None = None

    @field_validator("reason")
    @classmethod
    def _blank_reason_is_none(cls, value: str | None) -> str | None:
        return (value or "").strip() or None

    @model_validator(mode="after")
    def _period(self) -> Self:
        if self.ends_on < self.starts_on:
            raise ValueError("ends_on must not be before starts_on")
        if (self.ends_on - self.starts_on).days + 1 > MAX_CLOSURE_DAYS:
            raise ValueError(f"A closure covers at most {MAX_CLOSURE_DAYS} days")
        return self


class BookingCalendarFeedStatus(BaseModel):
    """Whether the business has a calendar feed. The URL is never shown again."""

    enabled: bool
    created_at: UtcDateTime | None = None
    rotated_at: UtcDateTime | None = None


class BookingCalendarFeedLink(BaseModel):
    url: str = Field(
        description=(
            "The private https address to subscribe to (webcal:// opens it in "
            "Apple Calendar). Returned once: keep it, rotating ends it."
        ),
    )
    created_at: UtcDateTime
    rotated_at: UtcDateTime | None = None


class BookingClosurePublic(BaseModel):
    id: uuid.UUID
    starts_on: date
    ends_on: date
    reason: str | None
    created_at: UtcDateTime


class BookingClosureAffected(BaseModel):
    """An existing booking inside a new closure: for the studio's follow-up only."""

    id: uuid.UUID
    starts_at: UtcDateTime
    customer_first_name: str | None = Field(
        description="First name only. No email or phone is sent."
    )


class BookingClosureCreated(BookingClosurePublic):
    affected_bookings: list[BookingClosureAffected] = Field(
        default_factory=list,
        description=(
            "Active bookings (pending, confirmed, awaiting deposit) that fall inside "
            "the closure, earliest first. They are NOT cancelled: follow them up."
        ),
    )


# --- organisation agenda -----------------------------------------------------------


class BookingDepositRoute(str, Enum):
    """Which rail takes a booking's deposit online (``deposit_payments`` module
    rules): the business's WiPay account, the Stripe test rail, the business's own
    payment link (staff record the payment), or none (paid at the business)."""

    WIPAY = "wipay"
    STRIPE_TEST = "stripe_test"
    PAYMENT_LINK = "payment_link"
    NONE = "none"


class BookingPaymentKind(str, Enum):
    DEPOSIT = "deposit"
    PAYMENT = "payment"


_PAYMENT_KIND_DESCRIPTION = (
    "`deposit` when the booking asks for part of the price at booking, `payment` "
    'when it asks for all of it (full-price mode). Studio screens say "Deposit" '
    'or "Payment" by it.'
)


class BookingAgendaItem(BaseModel):
    id: uuid.UUID
    reference: str | None = Field(
        default=None,
        description="The short reference, such as BBB-1001 (null before backfill).",
    )
    provider_id: uuid.UUID
    service_id: uuid.UUID
    service_name: str
    customer_id: uuid.UUID
    customer_name: str
    starts_at: UtcDateTime
    ends_at: UtcDateTime
    status: BookingStatus
    source: BookingSource
    price_minor: int
    price_varies: bool = Field(
        default=False,
        description=(
            'The price is a starting price: show it as "From <price>". The final '
            "amount can be higher and is agreed at the business."
        ),
    )
    deposit_minor: int
    deposit_to_business_minor: int = Field(
        default=0,
        description=(
            "The deposit the customer pays the business by hand (`deposit_collection` "
            "`business`), 0 otherwise. Unpaid until `deposit_received_at` is set. "
            "Show it as due only while `status` is `pending` or `confirmed`: the UI "
            "must check the status too, since a cancelled booking owes nothing."
        ),
    )
    payment_kind: BookingPaymentKind = Field(description=_PAYMENT_KIND_DESCRIPTION)
    currency: str
    add_on_names: list[str] = Field(default_factory=list)
    deposit_received_at: UtcDateTime | None = Field(
        default=None,
        description="When staff marked the deposit paid to the business as received.",
    )
    pay_after_acceptance: bool = Field(
        default=False,
        description=(
            "A request paid by card only after the business accepts it. While "
            "`status` is `pending` nothing has been asked or paid and `deposit_minor` "
            "is what becomes due when the business accepts."
        ),
    )
    accepted_at: UtcDateTime | None = Field(
        default=None,
        description=(
            "When the business accepted the request. With `pay_after_acceptance` and "
            "`status` `pending_payment`: accepted, waiting for the customer to pay."
        ),
    )
    returning_client: bool = Field(
        default=False,
        description=(
            "Staff only: a returning client requested a new-clients-only service."
        ),
    )
    deposit_captured_minor: int = Field(
        default=0,
        description=(
            "Money actually taken online for the deposit, in minor units; the same "
            "meaning as on the booking detail. 0 for a booking with no online deposit "
            "(none due, or paid to the business by hand). With "
            "`deposit_refunded_minor` it tells staff, without opening the booking, "
            "whether a cancelled booking still holds a customer's money."
        ),
    )
    deposit_refunded_minor: int = Field(
        default=0,
        description=(
            "Money already returned to the customer, in minor units. Captured and "
            "not fully refunded on a cancelled booking means the business still "
            "holds the money; that is not always a refund owed, since a cancellation "
            "inside the cutoff or a no-show may keep the deposit."
        ),
    )
    expires_at: UtcDateTime | None = Field(
        default=None,
        description=(
            "For a request waiting for confirmation (`pending`): when it cancels "
            "itself if not confirmed, the earlier of `pending_expiry_hours` after "
            "it was made and its start. Null for any other status."
        ),
    )
    hold_expires_at: UtcDateTime | None = Field(
        default=None,
        description=(
            "While `status` is `pending_payment`: when the unpaid deposit hold releases "
            "the slot if the payment has not arrived. Null otherwise."
        ),
    )
    hold_expires_soon: bool = Field(
        default=False,
        description=(
            "True for a booking waiting for its deposit whose hold releases within two "
            "hours of now. Staff use it to see who to chase; the action is the same."
        ),
    )


class BookingAgendaDay(BaseModel):
    day: date = Field(description="Local date in the profile's timezone.")
    bookings: list[BookingAgendaItem]


class BookingAgenda(BaseModel):
    """Bookings grouped by local day. `total` counts every match so a client
    can page with `limit` and `offset`; days arrive in order and only days with
    bookings are listed."""

    timezone: str
    from_date: date
    to_date: date
    total: int
    limit: int
    offset: int
    days: list[BookingAgendaDay]


# --- studio customers ----------------------------------------------------------------


class BookingCustomerListItem(BaseModel):
    """One customer of the business, with the facts its bookings give."""

    id: uuid.UUID
    name: str = Field(description="As the contact book holds it; empty when unknown.")
    email: str | None = None
    phone: str | None = Field(
        default=None, description="As it was typed when booking; not normalised."
    )
    bookings_count: int = Field(
        description="Every booking of this customer except cancelled ones."
    )
    last_visit_at: UtcDateTime | None = Field(
        default=None,
        description=(
            "Start of the latest past booking that was kept (`confirmed` or "
            "`completed`). Null before the first visit."
        ),
    )
    next_booking_at: UtcDateTime | None = Field(
        default=None,
        description=(
            "Start of the next booking still to come (`pending_payment`, `pending` "
            "or `confirmed`). Null when nothing is booked."
        ),
    )
    returning: bool = Field(
        description="True when the customer has more than one counted booking."
    )


class BookingRetentionCounts(BaseModel):
    """Customers per retention state (counts only, never a customer)."""

    new: int
    current: int
    at_risk: int
    dormant: int
    resurrected: int


class BookingRetentionSummary(BaseModel):
    """The headline Bookings metric (ADR-0075 decision 7): how many customers
    are in each retention state. `total` is the sum of the counts."""

    total: int
    counts: BookingRetentionCounts


class BookingCustomerList(BaseModel):
    """One page of the business's customers. `total` counts every match so a
    client can page with `limit` and `offset`."""

    total: int
    limit: int
    offset: int
    customers: list[BookingCustomerListItem]
    #: Only when asked for with `retention=true`.
    retention: BookingRetentionSummary | None = None


#: Longest private customer note, after line endings are normalised.
STAFF_NOTES_MAX = 2000


class BookingCustomerNotes(BaseModel):
    """The business's private notes about one customer (#2054). Staff only: never
    on a public page, an API-key read or an email."""

    customer_id: uuid.UUID
    staff_notes: str | None = Field(
        description="Plain text; render it as text with its line breaks, never as HTML."
    )
    updated_at: UtcDateTime | None = Field(
        description="When the notes last changed; null when there are none."
    )
    updated_by_name: str | None = Field(
        default=None,
        description=(
            "Who last saved them, as their account names them; null when there are "
            "no notes, the last change was a merge, or that account has no name or "
            "was deleted."
        ),
    )


class BookingNoteSource(str, Enum):
    """How a version of a customer's notes came about."""

    EDIT = "edit"
    MERGE = "merge"


class BookingCustomerNoteVersion(BaseModel):
    staff_notes: str | None = Field(
        description="The text as saved; null when the notes were cleared."
    )
    source: BookingNoteSource = Field(
        description="`edit`: a team member saved it. `merge`: two customers were joined."
    )
    changed_by_name: str | None = Field(
        description="Who saved it; null for a merge, or a deleted or unnamed account."
    )
    changed_at: UtcDateTime


class BookingCustomerNoteHistory(BaseModel):
    """Every saved version of a customer's notes, newest first (at most 50)."""

    customer_id: uuid.UUID
    versions: list[BookingCustomerNoteVersion]


class BookingCustomerNotesUpdate(BaseModel):
    staff_notes: str | None = Field(
        max_length=STAFF_NOTES_MAX,
        description=(
            "Colour formula, allergies, preferences: anything staff should know. "
            "Plain text: line endings become `\\n`, control characters are dropped, "
            "blank clears it."
        ),
    )

    @field_validator("staff_notes", mode="before")
    @classmethod
    def _plain(cls, value: object) -> object:
        return normalise_policy(value)


# --- studio actions (B5) -------------------------------------------------------------


class BookingManualDepositCreate(ManualPaymentCreate):
    """How a deposit taken outside Stripe was paid (``method``, optional receipt
    or transfer ``reference``)."""


class BookingDepositReceivedCreate(BaseModel):
    """A deposit paid to the business by hand arrived. ``received_at`` defaults to
    now and may not be in the future."""

    method: BookingDepositReceivedMethod
    reference: str | None = Field(
        default=None,
        max_length=100,
        description="An optional receipt or transfer reference. Staff only.",
    )
    received_at: UtcDateTime | None = Field(
        default=None,
        description="When it arrived; defaults to now. Must not be in the future.",
    )


class BookingStudioDecline(BaseModel):
    reason: str = Field(
        min_length=1,
        max_length=300,
        description="Why the request is declined. Shown to the customer in the email.",
    )
    reason_code: BookingEventReason | None = Field(
        default=None,
        description=(
            "The reason for the business's history, from a fixed list. Staff only; "
            "the customer does not see it. Left out, the history has no reason."
        ),
    )


class BookingStudioReschedule(BaseModel):
    starts_at: UtcDateTime = Field(
        description=(
            "The new start time. Staff are not held to opening hours, lead time or "
            "the booking horizon (as when entering a booking by hand); the time "
            "must be in the future and free for the booking's provider."
        )
    )


class BookingStudioCancel(BaseModel):
    reason: str = Field(
        min_length=1,
        max_length=300,
        description="Why the booking is cancelled. Shown to the customer in the email.",
    )
    reason_code: BookingEventReason | None = Field(
        default=None,
        description=(
            "The reason for the business's history, from a fixed list. Staff only; "
            "the customer does not see it. Left out, the history has no reason."
        ),
    )
    refund_deposit: bool | None = Field(
        default=None,
        description=(
            "Whether to refund a captured deposit. Left out, the business policy "
            "applies: refunded when the booking starts at least "
            "`cancel_cutoff_hours` from now, kept inside the cutoff."
        ),
    )


class BookingStudioCustomer(BaseModel):
    id: uuid.UUID
    name: str
    email: str | None
    phone: str | None
    gets_mail: bool = Field(
        description=(
            "False when there is no address to write to. If `email` is set, it is an "
            "earlier address that is not in use any more: show it, never write to it."
        )
    )


class BookingStudioEvent(BaseModel):
    from_status: BookingStatus | None
    to_status: BookingStatus
    actor_user_id: uuid.UUID | None = Field(
        description="The member who acted; null for the customer, an API key or the system."
    )
    note: str | None
    reason: BookingEventReason | None = Field(
        default=None,
        description="Why staff declined or cancelled, from a fixed list; null when not given.",
    )
    created_at: UtcDateTime


class BookingStudioDetail(BaseModel):
    """A booking as the business sees it, with the customer's contact details."""

    id: uuid.UUID
    reference: str | None = Field(
        default=None,
        description="The short reference, such as BBB-1001 (null before backfill).",
    )
    status: BookingStatus
    source: BookingSource
    service_id: uuid.UUID
    service_name: str
    provider_id: uuid.UUID
    provider_name: str
    customer: BookingStudioCustomer
    starts_at: UtcDateTime
    ends_at: UtcDateTime
    timezone: str
    rebook_reminder: bool = Field(
        default=False,
        description="The customer asked to be emailed a reminder to book again.",
    )
    price_minor: int
    price_varies: bool = Field(
        default=False,
        description=(
            'The price is a starting price: show it as "From <price>". The final '
            "amount can be higher and is agreed at the business."
        ),
    )
    deposit_minor: int
    deposit_to_business_minor: int = Field(
        default=0,
        description=(
            "The deposit the customer was told to pay the business by hand, outside "
            "Barrels (0 = none)."
        ),
    )
    deposit_non_refundable: bool = Field(
        default=False,
        description=(
            "This booking's deposit terms: true when a confirmed booking keeps its "
            "deposit on cancellation. Set when the booking was made; later profile "
            "changes do not change it."
        ),
    )
    returning_client: bool = Field(
        default=False,
        description=(
            "A returning client (a confirmed or completed booking with the business) "
            "requested a new-clients-only service. Staff only; never shown to the "
            "customer."
        ),
    )
    deposit_received_at: UtcDateTime | None = Field(
        default=None,
        description="When staff marked the deposit paid to the business as received.",
    )
    pay_after_acceptance: bool = Field(
        default=False,
        description=(
            "A request paid by card only after the business accepts it. While "
            "`status` is `pending` nothing has been asked or paid and `deposit_minor` "
            "is what becomes due when the business accepts."
        ),
    )
    accepted_at: UtcDateTime | None = Field(
        default=None,
        description=(
            "When the business accepted the request. With `pay_after_acceptance` and "
            "`status` `pending_payment`: accepted, waiting for the customer to pay."
        ),
    )
    deposit_received_method: BookingDepositReceivedMethod | None = None
    deposit_received_reference: str | None = None
    payment_kind: BookingPaymentKind = Field(description=_PAYMENT_KIND_DESCRIPTION)
    balance_at_salon_minor: int = Field(
        description="The price less the deposit: what is still to pay at the business."
    )
    currency: str
    notes: str | None
    cancel_reason: str | None
    cancelled_at: UtcDateTime | None
    created_at: UtcDateTime
    accepted_without_payment: bool = Field(
        default=False,
        description=(
            "True only in the response to Confirm on a request that was to be paid "
            "online, when online payment was off by then (the payments entitlement "
            "or the collection changed). The booking is confirmed with no payment "
            "requested; the business agrees how the deposit is paid."
        ),
    )
    deposit_payment_link: bool = Field(
        default=False,
        description=(
            "True while the deposit has an open online checkout the customer can "
            "pay through. False for an accepted request means no pay link could be "
            "made: the business has to tell the customer how to pay."
        ),
    )
    deposit_route: BookingDepositRoute = Field(
        description=(
            "How this booking's deposit is taken online right now, for its currency "
            "and business: `wipay`, `stripe_test`, `payment_link` (the business's own "
            "link; staff mark the deposit received) or `none`. Read-only."
        ),
    )
    deposit_intent_id: uuid.UUID | None = Field(
        description="The payments intent for the deposit, to record a manual payment."
    )
    deposit_provider: str | None = Field(
        default=None,
        description=(
            "The provider of the deposit's payment (`wipay`, `stripe`, `manual`), when "
            "there is one. Staff record a WiPay dashboard refund only for `wipay`."
        ),
    )
    deposit_captured_minor: int
    deposit_refunded_minor: int
    events: list[BookingStudioEvent]
    add_ons: list[BookingAddOnLine] = Field(default_factory=list)


# --- public ------------------------------------------------------------------------


class BookingPublicService(BaseModel):
    id: uuid.UUID
    name: str
    category: str | None
    description: str | None
    duration_min: int = Field(
        description="The shortest length, or the only one (see `duration_max_min`)."
    )
    duration_max_min: int | None = Field(
        default=None,
        description="The longest length when the providers differ, else null.",
    )
    duration_varies: bool = Field(
        default=False,
        description=(
            'The length differs between providers: show it as "From <length>". '
            "`duration_min` is the shortest."
        ),
    )
    price_minor: int = Field(
        description="The lowest price across the providers, or the only price."
    )
    price_max_minor: int | None = Field(
        default=None,
        description="The highest price when the providers differ, else null.",
    )
    price_varies: bool = Field(
        default=False,
        description=(
            'The price is a starting price: show it as "From <price>". The final '
            "amount can be higher and is agreed at the business."
        ),
    )
    deposit_minor: int
    deposit_to_business_minor: int = Field(
        default=0,
        description=(
            "With `deposit_collection` `business`: the deposit the customer pays the "
            "business by hand for this service (0 = none). Always 0 otherwise."
        ),
    )
    due_at_booking_minor: int = Field(
        default=0,
        description=(
            "What an online booking of this service pays when it is made: the "
            "deposit, the full price (business setting, card payments on), or 0. "
            "More than 0 means the emailed-code step comes first."
        ),
    )
    new_clients_only: bool = Field(
        default=False,
        description="First-time clients only: every booking of it is a request the business confirms.",
    )
    pay_after_acceptance: bool = Field(
        default=False,
        description=(
            "A booking of this service is a request the business accepts by hand, "
            "and any payment (`due_at_booking_minor` by card, or "
            "`deposit_to_business_minor` to the business) is made only after it "
            "accepts: nothing is asked when the request is made."
        ),
    )
    first_visit_lead_days: int | None = Field(
        default=None,
        description=(
            "With `new_clients_only`: book at least this many days before the first "
            "appointment in `first_visit_categories`. Informational."
        ),
    )
    first_visit_categories: list[str] | None = None
    rebook_after_days: int | None = Field(
        default=None,
        description=(
            "Set when the business offers a reminder to book again: the booking "
            "form shows an unticked box (`rebook_reminder`) for an email this many "
            "days after the visit."
        ),
    )


class BookingPublicAddOn(BaseModel):
    """An add-on a customer can add to one of the main services it follows."""

    id: uuid.UUID
    name: str
    description: str | None
    duration_min: int = Field(description="Minutes added to the main service.")
    price_minor: int = Field(description="Added to the main service's price.")
    service_ids: list[uuid.UUID] = Field(
        description="The main services this add-on can be booked with."
    )


class BookingAddOnLine(BaseModel):
    """An add-on on a booking, as it was priced and timed when booked."""

    name: str
    duration_min: int
    price_minor: int


class BookingPublicProvider(BaseModel):
    id: uuid.UUID
    name: str
    service_ids: list[uuid.UUID]


class BookingBusinessContact(BaseModel):
    """How a customer reaches the business by hand. Each is null when the
    business has not set it; show only the ones that are set."""

    phone: str | None = Field(description="E.164, for a tel: link.")
    whatsapp: str | None = Field(
        description="Digits with the country code, for https://wa.me/<digits>."
    )
    instagram: str | None = Field(
        description="Handle without @, for https://instagram.com/<handle>."
    )
    email: str | None = Field(description="For a mailto: link.")


class BookingLateFee(BaseModel):
    """The business's late-arrival rule: the fee, paid at the appointment, applies
    once the customer is more than `grace_min` minutes late."""

    amount_minor: int
    grace_min: int = Field(description="Minutes of lateness allowed first (0 = none).")


class BookingGalleryImage(BaseModel):
    """One photograph of the business's work, in the order it arranged them. The
    photographs are decorative: there is no caption and no alternative text."""

    id: uuid.UUID
    url: str = Field(
        description="Public https address of the photograph. Load it as an image."
    )


class BookingStorefront(BaseModel):
    """What a client site needs to render its booking page."""

    waitlist_enabled: bool = Field(
        default=False,
        description=(
            "True while the business takes waitlist requests for a fully booked day "
            "(#2054). Offer 'join the waitlist' on an empty day only then; while false "
            "the page offers no waitlist at all."
        ),
    )
    accepting_bookings: bool = Field(
        default=True,
        description=(
            "False while the business is paused (ADR-0066): show its `contact` and no "
            "booking form; availability and booking answer 409 `BUSINESS_PAUSED`."
        ),
    )
    slug: str
    display_name: str
    timezone: str
    currency: str
    cancel_cutoff_hours: int
    deposit_non_refundable: bool = Field(
        default=False,
        description="True when a paid deposit is never refunded on cancellation.",
    )
    booking_policy: str | None = Field(
        default=None,
        description="The business's plain-text booking policy, or null when it has none.",
    )
    about: str | None = Field(
        default=None,
        description=(
            "What the business says about itself, as plain text, or null when it has "
            "written nothing. Show it above the services, with its line breaks kept "
            "and escaped as text; it is never HTML."
        ),
    )
    gallery: list[BookingGalleryImage] = Field(
        default_factory=list,
        description=(
            "The business's photographs of its work, at most 12, in its own order. "
            "Empty when it has uploaded none: show no gallery at all then."
        ),
    )
    deposit_collection: BookingDepositCollection = Field(
        default=BookingDepositCollection.ONLINE,
        description=(
            "`business`: the deposit is paid to the business by hand, outside "
            "Barrels; show each service's `deposit_to_business_minor` and "
            "`deposit_instructions`, and take no online payment for it."
        ),
    )
    deposit_instructions: str | None = Field(
        default=None,
        description="Plain text: how to pay the deposit to the business, or null.",
    )
    late_fee: BookingLateFee | None = Field(
        default=None, description="The late-arrival fee rule, or null when none."
    )
    contact: BookingBusinessContact
    brand_color: str | None = Field(
        description=(
            "The business's accent colour as `#rrggbb`, or null when it has not set "
            "one. Not checked for contrast: the page decides how to use it."
        ),
    )
    logo_url: str | None = Field(
        description=(
            "Public https address of the business logo, or null when there is no "
            "logo or no public API address is configured. Load it as an image."
        ),
    )
    cover_url: str | None = Field(
        default=None,
        description=(
            "Public https address of the cover photo, or null when there is no "
            "complete booking-cover upload or no public API address is configured."
        ),
    )
    business_type: BookingBusinessType | None = Field(
        default=None,
        description="The business's type for the home page filter, or null.",
    )
    services: list[BookingPublicService]
    providers: list[BookingPublicProvider]
    add_ons: list[BookingPublicAddOn] = Field(
        default_factory=list,
        description="Empty unless the business offers add-ons.",
    )


class BookingFeaturedService(BaseModel):
    """A service shown on a home page card. Public fields only."""

    id: uuid.UUID
    name: str
    price_minor: int = Field(description="The service price in minor units.")
    price_varies: bool = Field(
        default=False,
        description=(
            'The price is a starting price: show it as "From <price>". The final '
            "amount can be higher and is agreed at the business."
        ),
    )
    currency: str = Field(description="The business's currency, such as `XCD`.")
    duration_min: int = Field(
        description="The shortest length across the providers, or the only one."
    )
    duration_varies: bool = Field(
        default=False,
        description='The length differs between providers: show it as "From <length>".',
    )


class BookingPublicBusiness(BaseModel):
    """One card on the Barrels Bookings home page. Public fields only: no contact
    details, owner data or emails."""

    slug: str = Field(description="The business's booking page is /<slug>.")
    name: str
    category: str | None
    short_description: str | None
    city: str | None
    brand_color: str | None = Field(
        description="The business's accent as `#rrggbb`, or null."
    )
    logo_url: str | None = Field(
        description=(
            "Public https address of the logo, or null when there is no finished logo "
            "upload or no public API address is configured. Load it as an image."
        ),
    )
    cover_url: str | None = Field(
        default=None,
        description=(
            "Public https address of the cover photo, or null when there is no "
            "finished booking-cover upload or no public API address is configured."
        ),
    )
    business_type: BookingBusinessType | None = Field(
        default=None,
        description="The business's type (the `type` filter), or null when not chosen.",
    )
    featured_services: list[BookingFeaturedService] = Field(
        default_factory=list,
        description=(
            "Up to three bookable services (active, not add-ons) in the order the "
            "business's booking page lists them; empty when it has none."
        ),
    )


class BookingPublicBusinessPage(BaseModel):
    items: list[BookingPublicBusiness]
    page: int = Field(ge=1)
    has_more: bool = Field(description="True when a later page holds more businesses.")
    categories: list[str] = Field(
        description=(
            "The distinct categories of every listed business, case folded, for the "
            "filter chips. Not narrowed by the search."
        ),
    )
    types_available: list[BookingBusinessType] = Field(
        default_factory=list,
        description=(
            "The business types that at least one listed business has, in the fixed "
            "list's order. Counts the same businesses the list shows; not narrowed by "
            "the search, category or type."
        ),
    )


class BookingSlotOffer(BaseModel):
    """One provider who can take the slot, with their own price and length (#2054)."""

    provider_id: uuid.UUID
    ends_at: UtcDateTime = Field(
        description="When this provider's appointment would end (add-ons included)."
    )
    price_minor: int = Field(
        description=(
            "This provider's price for the main service, in minor units, before any "
            "add-ons. Add-on prices are added at booking."
        ),
    )
    duration_min: int = Field(
        description="This provider's length for the main service, before add-ons."
    )


class BookingSlot(BaseModel):
    starts_at: UtcDateTime
    ends_at: UtcDateTime = Field(
        description=(
            "The earliest end among `offers` (each provider's own end is in `offers`)."
        ),
    )
    provider_ids: list[uuid.UUID]
    offers: list[BookingSlotOffer] = Field(
        default_factory=list,
        description="The providers who can take this slot, each with their own price.",
    )


class BookingAvailability(BaseModel):
    timezone: str
    service_id: uuid.UUID
    slots: list[BookingSlot]
    due_at_booking_minor: int = Field(
        description=(
            "What booking this service with the `add_on_ids` asked for charges at "
            "booking, in minor units (0 = nothing). Priced on the combined price "
            "with the add-ons, exactly as the booking itself is charged."
        ),
    )
    email_code_required: bool = Field(
        description=(
            "True when an anonymous visitor must pass the emailed-code step "
            "(`email-code` then `email-code/confirm`) before booking. A signed-in, "
            "verified booker whose email matches may skip it, as creating the "
            "booking does. Always false when `due_at_booking_minor` is 0."
        ),
    )


# --- public bookings (B3) ---------------------------------------------------------------


class BookingPublicCreate(BaseModel):
    """A customer's booking request. Sent with an `Idempotency-Key` header."""

    service_id: uuid.UUID
    provider_id: uuid.UUID | None = Field(
        default=None, description="Omit to let the business pick any free provider."
    )
    starts_at: UtcDateTime = Field(
        description="A start time from the availability list."
    )
    customer_name: Name
    customer_email: EmailStr = Field(max_length=254)
    customer_phone: str | None = Field(default=None, max_length=40)
    notes: str | None = Field(default=None, max_length=1000)
    add_on_ids: list[uuid.UUID] = Field(
        default_factory=list,
        max_length=5,
        description=(
            "Add-ons to book with the service, from the storefront's `add_ons`. "
            "Prices and lengths are read on the server."
        ),
    )
    marketing_consent: bool = False
    rebook_reminder: bool = Field(
        default=False,
        description=(
            "The customer ticked the box to be emailed a reminder to book again "
            "(`rebook_after_days` of the service). Ignored when the service offers "
            "none."
        ),
    )
    email_proof: str | None = Field(
        default=None,
        max_length=1024,
        description=(
            "Proof from `confirm-email-code`. Needed when a deposit is due, when the "
            "address is already a contact of the business, or when Cloudflare cannot "
            "be reached (then it is the only check), unless a signed-in account "
            "already vouches for `customer_email`. Bound to this email, service and start time; "
            "single use."
        ),
    )
    turnstile_token: str | None = Field(default=None, max_length=2048)
    # Honeypot. Hidden from people; a bot that fills it is silently dropped.
    website: str | None = Field(default=None, max_length=200)


class BookingEmailCodeRequest(BaseModel):
    """Ask for a code to be emailed before a deposit booking."""

    service_id: uuid.UUID
    starts_at: UtcDateTime = Field(
        description="The slot being booked; the proof is bound to it."
    )
    customer_email: EmailStr = Field(max_length=254)
    add_on_ids: list[uuid.UUID] = Field(
        default_factory=list,
        max_length=5,
        description=(
            "The add-ons the booking will include, so the code is asked for when "
            "the combined price is a deposit. Same ids as the booking's `add_on_ids`."
        ),
    )
    turnstile_token: str | None = Field(default=None, max_length=2048)


class BookingEmailCodeSent(BaseModel):
    required: bool = Field(
        description=(
            "False when no step is needed (no deposit is due, or the signed-in "
            "account already vouches for the email); nothing was sent."
        )
    )
    expires_in_seconds: int = Field(
        default=0, description="Code lifetime; 0 when `required` is false."
    )


class BookingEmailCodeConfirm(BaseModel):
    service_id: uuid.UUID
    starts_at: UtcDateTime
    customer_email: EmailStr = Field(max_length=254)
    code: str = Field(pattern=r"^\d{6}$", description="The 6-digit emailed code.")


class BookingEmailProof(BaseModel):
    proof: str = Field(description="Send as `email_proof` when creating the booking.")
    expires_in_seconds: int


class BookingStudioCreate(BaseModel):
    """A booking the business enters itself: phone, walk-in or a re-entered
    appointment. Sent with an `Idempotency-Key` header."""

    service_id: uuid.UUID
    provider_id: uuid.UUID
    starts_at: UtcDateTime
    customer_name: Name
    customer_email: EmailStr | None = Field(default=None, max_length=254)
    customer_phone: str | None = Field(default=None, max_length=40)
    notes: str | None = Field(default=None, max_length=1000)
    send_confirmation: bool = Field(
        default=False,
        description=(
            "Email the customer a confirmation with a manage link. Needs "
            "`customer_email`; off by default so re-entering existing "
            "appointments does not mail anyone."
        ),
    )


class BookingPublicCancel(BaseModel):
    reason: str | None = Field(default=None, max_length=300)


class BookingPublicReschedule(BaseModel):
    starts_at: UtcDateTime = Field(
        description="A new start time from the availability list."
    )


class BookingPaymentStatus(str, Enum):
    DUE = "due"
    PAID = "paid"
    REFUNDED = "refunded"
    UNPAID = "unpaid"


class BookingPaymentSummary(BaseModel):
    """What the customer paid when booking, as they see it."""

    status: BookingPaymentStatus = Field(
        description=(
            "`due`: the slot is held until the payment arrives. `paid`: received "
            "(`refunded_minor` may show a partial refund). `refunded`: handed back "
            "in full. `unpaid`: the booking closed without a payment."
        )
    )
    amount_minor: int = Field(description="What was due at booking.")
    payment_kind: BookingPaymentKind = Field(
        description=(
            "`deposit` when `amount_minor` is part of the price, `payment` when it is "
            'the full price. Clients say "Pay your deposit" or "Pay now" by it.'
        ),
    )
    paid_minor: int
    refunded_minor: int
    # Clients show balance_at_salon_minor only when status is `paid`.
    balance_at_salon_minor: int = Field(
        description=(
            "What is still to pay at the business once the deposit is paid: the "
            "service price less the deposit. 0 when the whole price was paid online."
        ),
    )
    currency: str
    checkout_url: str | None = Field(
        default=None,
        description=(
            "Hosted page to finish paying, only while `status` is `due` and the "
            "payment is online."
        ),
    )


BookingMyBooking.model_rebuild()


class BookingPublicDetail(BaseModel):
    """A booking as its customer sees it."""

    id: uuid.UUID
    reference: str | None = Field(
        default=None,
        description=(
            "The short reference, such as BBB-1001, to quote to the business. It "
            "does not open the booking."
        ),
    )
    status: BookingStatus
    business_name: str = Field(
        default="",
        description="The business's display name, as its public booking page shows it.",
    )
    service_id: uuid.UUID
    service_name: str
    provider_id: uuid.UUID
    provider_name: str
    starts_at: UtcDateTime
    ends_at: UtcDateTime
    timezone: str
    customer_name: str
    price_minor: int
    price_varies: bool = Field(
        default=False,
        description=(
            'The price is a starting price: show it as "From <price>". The final '
            "amount can be higher and is agreed at the business."
        ),
    )
    deposit_minor: int
    currency: str
    cancel_cutoff_hours: int
    deposit_non_refundable: bool = Field(
        default=False,
        description=(
            "This booking's terms: true when a deposit paid on a confirmed booking is "
            "kept on cancellation. Set when the booking was made."
        ),
    )
    booking_policy: str | None = Field(
        default=None,
        description="The business's plain-text booking policy, or null when it has none.",
    )
    deposit_to_business_minor: int = Field(
        default=0,
        description=(
            "The deposit the customer pays the business by hand, outside Barrels "
            "(0 = none). Set when the booking was made."
        ),
    )
    deposit_instructions: str | None = Field(
        default=None,
        description=(
            "How to pay that deposit (plain text); only set while "
            "`deposit_to_business_minor` is above 0 and it is not yet received."
        ),
    )
    deposit_received: bool = Field(
        default=False,
        description=(
            "The business has confirmed the deposit paid to it by hand "
            "(`deposit_to_business_minor`) arrived. Show it as paid; no method or "
            "reference is shown to the customer."
        ),
    )
    late_fee: BookingLateFee | None = Field(
        default=None, description="The late-arrival fee rule, or null when none."
    )
    can_cancel: bool = Field(
        description="True while the booking is active and before the cancellation cutoff."
    )
    contact: BookingBusinessContact = Field(
        description="How to reach the business when the booking cannot be changed online."
    )
    payment: BookingPaymentSummary | None = Field(
        default=None,
        description="Null when nothing was due at booking (pay at the business).",
    )
    account_invite_url: str | None = Field(
        default=None,
        description=(
            "Where a guest can create a free account or sign in, so this booking "
            "can be listed under My bookings. Null once the booking's contact is linked "
            "to an account."
        ),
    )
    new_clients_only: bool = Field(
        default=False, description="The service is for first-time clients only."
    )
    first_visit_lead_days: int | None = Field(
        default=None,
        description=(
            "Only for a new-clients-only service: it is meant to be booked at least "
            "this many days before the first appointment in `first_visit_categories`."
        ),
    )
    first_visit_categories: list[str] | None = None
    rebook_reminder_days: int | None = Field(
        default=None,
        description=(
            "The customer asked for a reminder to book again: it is emailed about "
            "this many days after the visit. Null when not asked, or the business "
            "has switched the offer off."
        ),
    )
    hold_ends_at: UtcDateTime | None = Field(
        default=None,
        description=(
            "While `status` is `pending_payment`: when the unpaid hold is released "
            "if the payment has not arrived. Null otherwise."
        ),
    )
    hold_minutes: int | None = Field(
        default=None,
        description=(
            "While `status` is `pending_payment`: the length of the hold in minutes "
            "(the business's setting, capped at 120 for an online card checkout made "
            "at booking). Show it as 'Your time is held for N hours until your "
            "deposit is received'. Null otherwise."
        ),
    )
    pay_after_acceptance: bool = Field(
        default=False,
        description=(
            "A request paid by card only after the business accepts it. While "
            "`status` is `pending`: nothing to pay yet, `payment` is null and "
            "`deposit_minor` is what becomes due on acceptance. While `status` is "
            "`pending_payment`: the business accepted, and the customer pays by "
            "`hold_ends_at`."
        ),
    )
    add_ons: list[BookingAddOnLine] = Field(
        default_factory=list,
        description="The add-ons booked with the service. `starts_at`..`ends_at` include them.",
    )


class BookingPublicReceipt(BaseModel):
    """The answer to a new booking. Only the token's hash is stored with the booking."""

    booking: BookingPublicDetail
    manage_token: str = Field(
        description=(
            "Secret for the manage, cancel, reschedule and ICS endpoints, given "
            "once. For a booking with a reference it reads `<REFERENCE>-<secret>` "
            "(such as `BBB-1001-` and 22 characters); the reference alone opens "
            "nothing."
        )
    )
    manage_url: str | None = Field(
        description="The business's own manage page, when it configured one."
    )
    payment_required: bool = Field(
        default=False,
        description=(
            "True when the booking holds the slot but waits for a payment (a "
            "deposit or the full price; `status` is `pending_payment`). It is "
            "cancelled and the slot released if it is not paid in time. False for a "
            "request paid after the business accepts (`booking.pay_after_acceptance`)."
        ),
    )
    checkout_url: str | None = Field(
        default=None,
        description=(
            "Hosted page where the customer pays. Null when no online payment is "
            "available and the business records the payment itself."
        ),
    )


# --- settings screen (A1.2) -------------------------------------------------------------


class BookingOrder(BaseModel):
    """Ids of one kind in the order the business wants them listed."""

    ids: Annotated[list[uuid.UUID], Field(min_length=1, max_length=500)]

    @field_validator("ids")
    @classmethod
    def _unique(cls, value: list[uuid.UUID]) -> list[uuid.UUID]:
        if len(set(value)) != len(value):
            raise ValueError("Each id may appear only once")
        return value


class BookingProviderSettings(BookingProviderPublic):
    working_hours: list[BookingWorkingPeriodPublic]


class BookingSettings(BaseModel):
    """Everything the settings screen renders, in one call."""

    profile: BookingProfilePublic | None = Field(
        description="Null until the business creates its booking profile."
    )
    waitlist_enabled: bool = Field(
        default=False,
        description=(
            "The waitlist switch for a fully booked day (off by default; set with "
            "`PUT /bookings/org/waitlist/settings`)."
        ),
    )
    services: list[BookingServicePublic]
    providers: list[BookingProviderSettings]
    deposits_available: bool = Field(
        description=(
            "False when the organisation lacks the `payments` entitlement: a "
            "service deposit is stored but not collected."
        )
    )
    card_payments_available: bool = Field(
        default=False,
        description=(
            "True when the platform takes card payments online (Stripe, test mode "
            "only). Without it `payment_at_booking: full_price` acts as `deposit`."
        ),
    )


class BookingPublicCancelBody(RootModel[BookingPublicCancel | None]):
    """Optional cancellation request. An absent body and null are both accepted."""


# --- Barrels staff: listing review (ADR-0066) ---------------------------------------


class BookingListingNotShownReason(str, Enum):
    """Why a business is not on the home page. The values are the keys of
    ``service.listing_conditions``."""

    #: The business's own "show my business on the home page" switch is off.
    NOT_LISTED = "not_listed"
    #: Barrels staff have not approved the listing.
    NOT_APPROVED = "not_approved"
    #: Online booking is closed (the profile is not enabled).
    BOOKING_CLOSED = "booking_closed"
    #: The business is paused.
    PAUSED = "paused"
    NO_ACTIVE_SERVICE = "no_active_service"
    #: The organisation does not hold the bookings app.
    NOT_ENTITLED = "not_entitled"
    ORGANISATION_INACTIVE = "organisation_inactive"


class BookingListingReview(BaseModel):
    """Staff view of one business's home page listing and the flags staff review."""

    organisation_id: str
    public_slug: str
    display_name: str
    #: The business asked to appear on the home page.
    listed: bool
    #: Set once staff approved the listing; null while it waits for review.
    listing_approved_at: UtcDateTime | None
    listing_approved_by_user_id: uuid.UUID | None
    #: The business was created by its own account, not by Barrels staff.
    self_created: bool
    #: Set when the last owner of a self-created business deleted their account.
    owner_left_at: UtcDateTime | None
    #: Set when the sign-up name was refused by the sender-name guard (ADR-0066).
    sender_name_flagged_at: UtcDateTime | None = None
    on_home_page: bool = Field(
        default=False,
        description=(
            "True when the business is shown on the public home page now: every "
            "condition of the public listing holds, not only staff approval."
        ),
    )
    not_shown_reasons: list[BookingListingNotShownReason] = Field(
        default_factory=list,
        description="Why the business is not on the home page; empty when it is.",
    )


class BookingListingQueue(str, Enum):
    """Which listings the staff list shows."""

    #: Asked for the home page listing and not approved yet: the work queue.
    PENDING = "pending"
    #: Approved, whether or not the business still asks to be listed.
    APPROVED = "approved"
    #: The owner left, or the sign-up name was refused by the sender-name guard.
    FLAGGED = "flagged"
    ALL = "all"


class BookingListingReviewList(BaseModel):
    """One page of listings for staff review, oldest business first."""

    data: list[BookingListingReview]
    count: int
    page: int
    size: int


# --- Setup checklist (ADR-0066 item 3) ---------------------------------------------


class BookingSetupItemKey(str, Enum):
    SERVICES = "services"
    HOURS = "hours"
    CONTACT = "contact"
    BRANDING = "branding"


class BookingSetupItem(BaseModel):
    """One checklist item. ``services``: at least one active service. ``hours``: an
    active provider with working hours who offers an active service. ``contact``: a
    phone, WhatsApp, Instagram or email. ``branding``: a logo or colour (optional)."""

    key: BookingSetupItemKey
    done: bool
    required: bool


class BookingSetupChecklist(BaseModel):
    """What a business still needs before it can open online booking."""

    items: list[BookingSetupItem]
    #: Required items not done yet, in checklist order; empty when ready.
    missing: list[BookingSetupItemKey]
    #: Every required item is done, so online booking can be opened.
    ready: bool
    #: Online booking is open now (``profile.enabled``).
    live: bool


class BookingWaitlistWindow(str, Enum):
    """The part of the day a waitlist customer will take (local time)."""

    ANY = "any"
    MORNING = "morning"
    AFTERNOON = "afternoon"
    EVENING = "evening"


class BookingWaitlistCodeRequest(BaseModel):
    """Ask for the code that proves the address before joining the waitlist."""

    service_id: uuid.UUID
    wanted_on: date = Field(description="The local date to wait for.")
    customer_email: EmailStr = Field(max_length=254)
    turnstile_token: str | None = Field(default=None, max_length=2048)


class BookingWaitlistCodeConfirm(BaseModel):
    service_id: uuid.UUID
    wanted_on: date
    customer_email: EmailStr = Field(max_length=254)
    code: str = Field(min_length=6, max_length=6, pattern=r"^[0-9]{6}$")


class BookingWaitlistCodeSent(BaseModel):
    """The code request's answer. The same shape for every address."""

    required: bool = Field(
        description=(
            "False only when the signed-in account already vouches for the email (no "
            "code is sent); otherwise a code was emailed."
        )
    )
    expires_in_seconds: int = Field(
        default=0, description="Code lifetime; 0 when `required` is false."
    )


class BookingWaitlistProof(BaseModel):
    """The exchanged code: the proof to send when joining."""

    proof: str = Field(
        description="Send as `email_proof` in the join request. Single use."
    )
    expires_in_seconds: int = Field(
        description="How long the proof can be used (15 minutes)."
    )


class BookingWaitlistJoin(BaseModel):
    """A customer's request to be told when a time opens on one date."""

    service_id: uuid.UUID
    wanted_on: date = Field(description="The local date to wait for.")
    window: BookingWaitlistWindow = BookingWaitlistWindow.ANY
    provider_id: uuid.UUID | None = Field(
        default=None, description="Omit to be told about any provider."
    )
    customer_name: Name
    customer_email: EmailStr = Field(max_length=254)
    customer_phone: str | None = Field(default=None, max_length=40)
    email_proof: str | None = Field(
        default=None,
        max_length=1024,
        description=(
            "Proof from `waitlist/email-code/confirm`, after the code was emailed by "
            "`waitlist/email-code`. Bound to this email, service and date; single "
            "use. A signed-in account that already vouches for `customer_email` needs "
            "none, but only while Cloudflare Turnstile is reachable; otherwise the "
            "proof is always needed."
        ),
    )
    turnstile_token: str | None = Field(default=None, max_length=2048)
    # Honeypot, as on booking. A filled one gets a receipt and nothing is stored.
    website: str | None = Field(default=None, max_length=200)


class BookingWaitlistReceipt(BaseModel):
    id: uuid.UUID
    service_id: uuid.UUID
    wanted_on: date
    window: BookingWaitlistWindow
    provider_id: uuid.UUID | None


class BookingWaitlistEntry(BaseModel):
    """One waitlist entry as staff see it (organisation zone)."""

    id: uuid.UUID
    status: str = Field(description="active, booked, left, removed or expired.")
    customer_name: str | None
    customer_email: str | None
    customer_phone: str | None
    wanted_on: date
    window: BookingWaitlistWindow
    provider_id: uuid.UUID | None
    notify_count: int = Field(
        description="Notices queued for this entry: 'a time opened' mails (at most 3)."
    )
    notified_at: UtcDateTime | None
    created_at: UtcDateTime
    expires_at: UtcDateTime
    closed_at: UtcDateTime | None


class BookingWaitlistList(BaseModel):
    enabled: bool = Field(description="Whether the business takes waitlist requests.")
    entries: list[BookingWaitlistEntry]


class BookingWaitlistSettings(BaseModel):
    enabled: bool


class BookingWaitlistSettingsUpdate(BaseModel):
    enabled: bool


class ExternalCalendarFeedCreate(BaseModel):
    """An external ICS calendar for one provider. ``url`` is a secret: it is stored
    as given and never returned in full."""

    provider_id: uuid.UUID
    url: Annotated[
        str,
        Field(
            min_length=8,
            max_length=2048,
            description="The https address of the provider's calendar (ICS). Treated as a secret.",
        ),
    ]
    enabled: bool = True
    stale_after_minutes: Annotated[int, Field(ge=15, le=1440)] = 60


class ExternalCalendarFeedUpdate(BaseModel):
    enabled: bool | None = None
    stale_after_minutes: Annotated[int, Field(ge=15, le=1440)] | None = None


class ExternalCalendarFeedPublic(BaseModel):
    """Studio's view of a feed. The address shows its host only."""

    id: uuid.UUID
    provider_id: uuid.UUID
    url_masked: str = Field(
        description="The https host; the path and query are hidden."
    )
    enabled: bool
    stale_after_minutes: int
    last_attempt_at: UtcDateTime | None = None
    last_success_at: UtcDateTime | None = None
    last_error: str | None = Field(
        default=None,
        description="Short code: unsafe_url, fetch_failed or not_calendar. Never remote text.",
    )
    recurring_skipped: int = Field(
        description="Recurring series in the last read that could not be expanded in full (an unsupported rule, or the feed's occurrence limit). Their first occurrence still blocks slots; the rest may not."
    )
    invalid_events: int = Field(
        description="Events in the last successful read that could not be used and were skipped (for example a duration too long to hold). Other events still block slots."
    )
    stale: bool = Field(
        description=(
            "True when this enabled feed's last successful read is older than its stale "
            "window, or it has never succeeded. Only enabled feeds can be stale or block "
            "slots; the last known busy time still blocks slots while stale."
        )
    )
    created_at: UtcDateTime


def customer_payment_link(link: str | None) -> str | None:
    """The business's stored deposit link when it still passes ``link_host_allowed``,
    else None. Every customer-facing read of the link goes through this (the route, the
    checkout that is offered, the summaries and the emails), so a stored link that fell
    off the allowlist or was never valid acts as no link. Studio still reads the stored
    value and its ``payment_link_host_allowed`` flag (#2579 security review)."""
    if not link or not link_host_allowed(link):
        return None
    return link
