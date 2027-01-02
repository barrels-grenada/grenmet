"""Booking emails: subject, HTML and plain text. Pure: each builder returns an
``EmailCard`` (``src.email_layout``): the card data, rendered at delivery.

Every value is escaped by the layout. Times are shown in the profile's timezone and
named ("Grenada time"). Links come from the profile's ``manage_url_template``;
nothing here knows a site's address. No ticket codes or QR tokens appear here; the signed manage link is the one token a mail carries.
"""

import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from src import email_layout as layout
from src.email_colour import safe_accent
from src.storage.public_url import public_file_url
from src.utils.timezones import utc_to_local

from .deposit_payments import money_text


def business_logo(name: str, file_id: uuid.UUID | None) -> layout.Logo | None:
    """The business logo for the card header, alt text being the business name.
    None when the business has no logo, or no public API address is configured."""
    url = public_file_url(file_id)
    return layout.Logo(url, alt=name) if url and name else None


@dataclass(frozen=True)
class BookingEmail:
    business: str
    customer_name: str
    service_name: str
    provider_name: str
    starts_at: datetime  # naive UTC
    tz: ZoneInfo
    manage_url: str | None = None
    customer_email: str | None = None
    customer_phone: str | None = None
    notes: str | None = None
    #: Where to create a free account (ADR-0058). Set only for a customer whose
    #: booking is not linked to an account; the mail then invites, never insists.
    account_invite_url: str | None = None
    #: Service length in minutes (the calendar end and "duration" in the When row).
    duration_min: int | None = None
    #: Short booking reference, such as BBB-1001. Older bookings without one show
    #: the first eight characters of the booking id.
    reference: str | None = None
    #: Changes inside this many hours of the start are arranged with the business.
    cancel_cutoff_hours: int | None = None
    #: The business's own contact details, shown in the footer when set.
    business_email: str | None = None
    business_phone: str | None = None
    #: The business's brand: accent (falls back to Barrels blue when too pale) and logo.
    accent: str | None = None
    logo: layout.Logo | None = None
    #: "Deposit paid XCD x, remaining XCD y at the salon." once a deposit is paid.
    payment_line: str | None = None
    #: Names of the add-ons booked with the service, in name order.
    add_ons: tuple[str, ...] = ()
    #: The business's plain-text policy; each line is shown as its own line.
    booking_policy: str | None = None
    #: The booking's own deposit terms: a paid deposit is kept on cancellation once
    #: the booking is confirmed (the mail says so beside the payment).
    deposit_non_refundable: bool = False
    #: The business has confirmed the booking; otherwise the promise waits for it.
    booking_confirmed: bool = False
    #: Display-only deposit the customer pays the business by hand (0 = none), with
    #: the business's plain-text instructions and the booking's currency.
    deposit_to_business_minor: int = 0
    deposit_instructions: str | None = None
    #: The business confirmed the deposit arrived: the mail says so instead.
    deposit_received: bool = False
    currency: str = ""
    #: The late-arrival rule: fee in minor units (None = no fee) and grace minutes.
    late_fee_minor: int | None = None
    late_grace_min: int = 0
    #: A request not yet accepted whose payment is asked only on acceptance.
    pay_after_acceptance: bool = False

    @property
    def when(self) -> str:
        local = utc_to_local(self.starts_at, self.tz)
        return local.strftime("%A %d %B %Y, %I:%M %p").replace(" 0", " ")


def zone_label(tz: ZoneInfo) -> str:
    """How a mail names the business's clock: "Grenada time", else the IANA name."""
    if tz.key == "America/Grenada":
        return "Grenada time"
    return f"{tz.key} time"


#: The row of a card that holds the time (``reminders`` reads it in a queued mail).
WHEN_LABEL = "When"


def _when_line(mail: BookingEmail) -> str:
    value = when_text(mail.starts_at, mail.tz)
    if mail.duration_min:
        value += f" · {layout.duration_label(mail.duration_min)}"
    return value


def _rows(mail: BookingEmail, *extra: layout.Row) -> tuple[layout.Row, ...]:
    rows = [
        layout.Row("What", f"{mail.service_name} with {mail.provider_name}"),
        layout.Row(WHEN_LABEL, _when_line(mail)),
    ]
    if mail.add_ons:
        rows.append(layout.Row("Add-ons", ", ".join(mail.add_ons)))
    if mail.reference:
        rows.append(layout.Row("Reference", mail.reference))
    if mail.payment_line:
        rows.append(layout.Row("Payment", mail.payment_line))
    return (*rows, *extra)


def _deposit_due(mail: BookingEmail) -> tuple[tuple[layout.Row, ...], tuple[str, ...]]:
    """The "Deposit to pay" row and the business's payment instructions, one line each,
    when the customer pays the deposit to the business by hand."""
    if mail.deposit_to_business_minor <= 0:
        return (), ()
    if mail.deposit_received:
        # Paid and confirmed: no instructions any more, only the fact.
        return (
            layout.Row(
                "Deposit received",
                money_text(mail.deposit_to_business_minor, mail.currency),
            ),
        ), ()
    row = layout.Row(
        "Deposit to pay", money_text(mail.deposit_to_business_minor, mail.currency)
    )
    lines = tuple(
        line.strip()
        for line in (mail.deposit_instructions or "").split("\n")
        if line.strip()
    )
    if not lines:
        return (row,), (
            f"{mail.business} will tell you how to pay this deposit directly.",
        )
    # The business wrote these lines: say so, so they never read as a Barrels request.
    lead = (
        f"How to pay your deposit to {mail.business} (paid directly to "
        f"{mail.business}, not through Barrels):"
    )
    return (row,), (lead, *lines)


def _manage(mail: BookingEmail) -> layout.Action | None:
    return layout.Action("Manage booking", mail.manage_url) if mail.manage_url else None


def _calendar(mail: BookingEmail) -> tuple[layout.Action, ...]:
    """Add-to-calendar (Google). Apple and Outlook need an .ics URL, which the mail
    does not have, so no button is offered for them."""
    if not mail.duration_min:
        return ()
    ends = mail.starts_at + timedelta(minutes=mail.duration_min)
    url = layout.google_calendar_url(
        title=f"{mail.service_name} with {mail.business}",
        starts_at=mail.starts_at,
        ends_at=ends,
        details=f"Booking reference {mail.reference}" if mail.reference else None,
    )
    return (layout.Action("Add to Google Calendar", url),)


def _policy(mail: BookingEmail) -> tuple[str, ...]:
    """The cutoff line, the non-refundable line once a deposit is paid, then the
    business's own policy text, one line per line of the text."""
    lines: list[str] = []
    hours = mail.cancel_cutoff_hours
    if hours and hours > 0:
        noun = "hour" if hours == 1 else "hours"
        lines.append(
            f"Changes made less than {hours} {noun} before the start are arranged "
            f"with {mail.business}."
        )
    if mail.deposit_non_refundable and (
        mail.payment_line or mail.deposit_to_business_minor > 0
    ):
        lines.append(_non_refundable_line(hours, mail.booking_confirmed))
    if mail.late_fee_minor:
        fee = money_text(mail.late_fee_minor, mail.currency)
        if mail.late_grace_min > 0:
            lines.append(
                f"Arriving more than {mail.late_grace_min} minutes late adds a "
                f"late fee of {fee}."
            )
        else:
            lines.append(f"Arriving late adds a late fee of {fee}.")
    lines.extend(
        line.strip() for line in (mail.booking_policy or "").split("\n") if line.strip()
    )
    return tuple(lines)


def _non_refundable_line(hours: int | None, confirmed: bool) -> str:
    """The same promise the booking page and manage page make. Before the business
    confirms, the deposit is still refundable, so the sentence says it waits."""
    lead = (
        "Your deposit is non-refundable"
        if confirmed
        else "Your deposit is non-refundable once your booking is confirmed"
    )
    if not hours or hours <= 0:
        return f"{lead}. You can move your booking at any time before it starts; it stays with your booking."
    noun = "hour" if hours == 1 else "hours"
    return (
        f"{lead}. You can move your booking up to {hours} {noun} before; it stays "
        "with your booking."
    )


def _invite(mail: BookingEmail) -> dict[str, object]:
    """The optional invitation, as a quiet paragraph with one link. It promises
    only what the code does: the customer's bookings with this business can be listed
    under My bookings once they are signed in with the same email and book again. The
    link in the mail opens a booking that is missing there."""
    if not mail.account_invite_url:
        return {}
    return {
        "quiet": (
            "Booking never needs an account. If you would like one, it is free. "
            "Once you are signed in with this email address and book with "
            f"{mail.business}, your bookings with them, including this one, can be "
            "listed under My bookings. If one is missing there, open it with the link "
            "in its email."
        ),
        "quiet_link": layout.Action(
            "Create a free account or sign in", mail.account_invite_url
        ),
    }


def _footer(mail: BookingEmail, why: str) -> str:
    contact = [part for part in (mail.business_email, mail.business_phone) if part]
    if contact:
        return f"{why} Contact {mail.business} at {' or '.join(contact)}."
    return f"{why} Contact {mail.business} about this booking."


def _card(mail: BookingEmail, **fields: Any) -> layout.EmailCard:
    """A customer card for this booking; ``fields`` override the defaults."""
    base: dict[str, Any] = {
        "eyebrow": mail.business,
        "accent": safe_accent(mail.accent),
        "logo": mail.logo,
        "greeting": f"Hello {layout.first_name(mail.customer_name)},",
        "rows": _rows(mail),
        "footer": _footer(
            mail, f"You are getting this email because you booked with {mail.business}."
        ),
    }
    base.update(fields)
    return layout.EmailCard(**base)


def verification_code(*, business: str, code: str, minutes: int) -> layout.EmailCard:
    """The code that proves a visitor controls the booking email (deposit step)."""
    card = layout.EmailCard(
        eyebrow=business,
        title="Your booking code",
        paragraphs=(
            "Enter this code on the booking page to confirm your email address.",
            f"It expires in {minutes} minutes.",
        ),
        code=code,
        footer=(
            "If you did not ask for this code, you can ignore this email. "
            f"You are getting it because someone used this address to book with {business}."
        ),
    )
    # Starts with the code so a mail app offers "Copy code".
    return layout.with_subject(f"{code} is your {business} booking code", card)


def _request_lead(mail: BookingEmail) -> str:
    """What a request's mail promises: an answer by email, and, when money is
    involved, that it is paid only after the business accepts."""
    if mail.pay_after_acceptance:
        return f"We will email you when {mail.business} accepts. You pay then."
    if mail.deposit_to_business_minor > 0 and not mail.deposit_received:
        amount = money_text(mail.deposit_to_business_minor, mail.currency)
        return (
            f"We will email you when {mail.business} accepts. Nothing to pay yet: "
            f"you then pay a deposit of {amount} directly to {mail.business}."
        )
    return f"We will email you once {mail.business} confirms it."


def customer_received(mail: BookingEmail, *, confirmed: bool) -> layout.EmailCard:
    if confirmed:
        return layout.with_subject(
            f"Your booking at {mail.business} is confirmed",
            _card(
                mail,
                chip=layout.Chip("Confirmed"),
                title="Your booking is confirmed",
                paragraphs=(
                    f"Thank you for booking with {mail.business}.",
                    *_deposit_due(mail)[1],
                ),
                rows=_rows(mail, *_deposit_due(mail)[0]),
                primary=_manage(mail),
                secondary=_calendar(mail),
                policy=_policy(mail),
                **_invite(mail),
            ),
        )
    return layout.with_subject(
        f"We received your booking request at {mail.business}",
        _card(
            mail,
            chip=layout.Chip("Request received"),
            title="We received your booking request",
            paragraphs=(_request_lead(mail),),
            # A deposit paid to the business is asked for only once it accepts
            # (``customer_confirmed`` carries the amount and how to pay); one the
            # business already marked received is still stated.
            rows=_rows(mail, *(_deposit_due(mail)[0] if mail.deposit_received else ())),
            primary=_manage(mail),
            policy=_policy(mail),
            **_invite(mail),
        ),
    )


def customer_cancelled(mail: BookingEmail) -> layout.EmailCard:
    return layout.with_subject(
        f"Your booking at {mail.business} was cancelled",
        _card(
            mail,
            chip=layout.Chip("Cancelled", layout.ChipTone.MUTED),
            title="Your booking was cancelled",
            paragraphs=("This booking will not go ahead.",),
        ),
    )


def customer_expired(mail: BookingEmail, book_again_url: str) -> layout.EmailCard:
    """A booking request the business did not confirm in time: it did not go ahead.
    No business email is needed; the link opens the business's booking page."""
    return layout.with_subject(
        f"Your booking request at {mail.business} was not confirmed",
        _card(
            mail,
            chip=layout.Chip("Not confirmed", layout.ChipTone.MUTED),
            title="Your booking request was not confirmed",
            paragraphs=(
                f"{mail.business} did not confirm your booking request in time, "
                "so the time has been released.",
                "You are welcome to book again.",
            ),
            primary=layout.Action("Book again", book_again_url),
        ),
    )


def _reason_row(reason: str | None) -> tuple[layout.Row, ...]:
    return (layout.Row("Reason", reason),) if reason else ()


def customer_confirmed(mail: BookingEmail, *, paid: bool = False) -> layout.EmailCard:
    """The business accepted a booking request. ``paid``: it had accepted earlier
    and the booking is confirmed now because the payment arrived."""
    return layout.with_subject(
        f"Your booking at {mail.business} is confirmed",
        _card(
            mail,
            chip=layout.Chip("Confirmed"),
            title="Your booking is confirmed",
            paragraphs=(
                (
                    f"Thank you, your payment arrived. Your booking with "
                    f"{mail.business} is confirmed."
                    if paid
                    else f"{mail.business} has confirmed your booking request."
                ),
                *_deposit_due(mail)[1],
            ),
            rows=_rows(mail, *_deposit_due(mail)[0]),
            primary=_manage(mail),
            secondary=_calendar(mail),
            policy=_policy(mail),
            **_invite(mail),
        ),
    )


def when_text(moment: datetime, tz: ZoneInfo) -> str:
    """ "Friday 27 November 2026, 3:30 PM (Grenada time)" for a naive UTC moment."""
    local = utc_to_local(moment, tz)
    text = local.strftime("%A %d %B %Y, %I:%M %p").replace(" 0", " ")
    return f"{text} ({zone_label(tz)})"


def customer_accepted(
    mail: BookingEmail,
    *,
    amount_minor: int,
    pay_by: datetime,
    pay_url: str | None,
) -> layout.EmailCard:
    """The business accepted a request that is paid after acceptance: how much to
    pay and by when (``pay_by``, naive UTC). ``pay_url`` opens the page with the
    pay button; None when no online payment is available and the business takes
    the payment itself."""
    amount = money_text(amount_minor, mail.currency)
    deadline = when_text(pay_by, mail.tz)
    how = (
        f"Pay {amount} by {deadline} to confirm your booking."
        if pay_url
        else (
            f"{amount} is due by {deadline} to confirm your booking. "
            f"{mail.business} will tell you how to pay."
        )
    )
    return layout.with_subject(
        f"{mail.business} accepted your booking request: pay to confirm",
        _card(
            mail,
            chip=layout.Chip("Accepted"),
            title="Your booking request was accepted",
            paragraphs=(
                f"{mail.business} has accepted your booking request.",
                how,
                "Your time is held until then. If the payment has not arrived by "
                "then, the time is released and the booking is cancelled.",
            ),
            rows=_rows(
                mail,
                layout.Row("To pay", amount),
                layout.Row("Pay by", deadline),
            ),
            primary=layout.Action("Pay now", pay_url) if pay_url else _manage(mail),
            policy=_policy(mail),
        ),
    )


def customer_payment_lapsed(
    mail: BookingEmail, book_again_url: str
) -> layout.EmailCard:
    """An accepted request was not paid in time: the time was released."""
    return layout.with_subject(
        f"Your booking at {mail.business} was not paid in time",
        _card(
            mail,
            chip=layout.Chip("Cancelled", layout.ChipTone.MUTED),
            title="Your booking was not paid in time",
            paragraphs=(
                "The payment did not arrive in time, so the time has been released "
                "and the booking is cancelled. Nothing was charged.",
                "You are welcome to book again.",
            ),
            primary=layout.Action("Book again", book_again_url),
        ),
    )


def customer_declined(mail: BookingEmail, reason: str | None) -> layout.EmailCard:
    """The business could not accept a booking request."""
    return layout.with_subject(
        f"Your booking request at {mail.business} could not be accepted",
        _card(
            mail,
            chip=layout.Chip("Not accepted", layout.ChipTone.MUTED),
            title="We could not accept your booking request",
            paragraphs=(
                f"Sorry, {mail.business} could not accept your booking request.",
            ),
            rows=_rows(mail, *_reason_row(reason)),
        ),
    )


def customer_cancelled_by_studio(
    mail: BookingEmail, reason: str | None
) -> layout.EmailCard:
    """The business cancelled a booking."""
    return layout.with_subject(
        f"Your booking at {mail.business} was cancelled",
        _card(
            mail,
            chip=layout.Chip("Cancelled", layout.ChipTone.MUTED),
            title="Your booking was cancelled",
            paragraphs=(f"{mail.business} had to cancel your booking.",),
            rows=_rows(mail, *_reason_row(reason)),
        ),
    )


def customer_rescheduled(
    mail: BookingEmail, *, confirmed: bool = True
) -> layout.EmailCard:
    """The customer moved their own booking. ``confirmed`` false is a request the
    business has not accepted yet: no calendar button, and the mail says so."""
    waiting: tuple[str, ...] = (
        ()
        if confirmed
        else (
            f"{mail.business} has not confirmed this booking yet. "
            "We will email you as soon as they do.",
        )
    )
    return layout.with_subject(
        f"Your booking at {mail.business} has a new time",
        _card(
            mail,
            chip=layout.Chip("Rescheduled"),
            title="Your booking has a new time",
            paragraphs=("Your booking was moved.", *waiting),
            primary=_manage(mail),
            secondary=_calendar(mail) if confirmed else (),
            policy=_policy(mail),
        ),
    )


def customer_rescheduled_by_studio(
    mail: BookingEmail, *, confirmed: bool = True
) -> layout.EmailCard:
    """The business moved a booking. It carries a signed manage link (the stored
    token is only a hash) but no account invitation: moves carry none.

    ``confirmed`` false is a request the business has not accepted yet; the mail
    says it is still waiting and promises only an email once they decide."""
    waiting: tuple[str, ...] = (
        ()
        if confirmed
        else (
            f"{mail.business} has not confirmed this booking yet. "
            "We will email you as soon as they do.",
        )
    )
    return layout.with_subject(
        f"Your booking at {mail.business} has a new time",
        _card(
            mail,
            chip=layout.Chip("Rescheduled"),
            title="Your booking has a new time",
            paragraphs=(
                f"{mail.business} has moved your booking to a new time.",
                *waiting,
            ),
            primary=_manage(mail),
            secondary=_calendar(mail) if confirmed else (),
            policy=(
                f"If this time does not suit you, please contact {mail.business}.",
            ),
        ),
    )


def customer_reminder(
    mail: BookingEmail, *, confirmed: bool = True
) -> layout.EmailCard:
    """A reminder within a day of the start: the manage link and, for a guest,
    the account invitation (ADR-0058).

    ``confirmed`` false is a request the business has not accepted yet: the
    wording says so and promises only what happens (an email once they decide).
    """
    if confirmed:
        return layout.with_subject(
            f"Reminder: your booking at {mail.business}",
            _card(
                mail,
                chip=layout.Chip("Reminder"),
                title="Your booking is coming up",
                paragraphs=("A reminder of your booking within the next day.",),
                primary=_manage(mail),
                secondary=_calendar(mail),
                policy=_policy(mail),
                **_invite(mail),
            ),
        )
    return layout.with_subject(
        f"Reminder: your booking request at {mail.business}",
        _card(
            mail,
            chip=layout.Chip("Reminder"),
            title="Your booking request is coming up",
            paragraphs=(
                "A reminder of your booking request for the next day. "
                f"{mail.business} has not confirmed it yet. "
                "We will email you as soon as they do."
                + (" You pay then." if mail.pay_after_acceptance else ""),
            ),
            primary=_manage(mail),
            **_invite(mail),
        ),
    )


def interval_text(days: int) -> str:
    """A reminder gap in words: whole weeks as weeks ("6 weeks"), else days."""
    if days % 7 == 0:
        weeks = days // 7
        return "a week" if weeks == 1 else f"{weeks} weeks"
    return "a day" if days == 1 else f"{days} days"


def customer_rebook(
    mail: BookingEmail, *, days: int, book_url: str, stop_url: str | None = None
) -> layout.EmailCard:
    """The one reminder to book again that the customer asked for when booking.
    It links to the business's booking page with the same service chosen; it
    carries no manage link, because the earlier booking is over. ``stop_url`` is
    the page that switches these reminders off (#2075)."""
    return layout.with_subject(
        f"Time to book your next {mail.service_name} at {mail.business}?",
        _card(
            mail,
            chip=layout.Chip("Book again"),
            title=f"Ready for your next {mail.service_name}?",
            paragraphs=(
                f"It has been about {interval_text(days)} since your "
                f"{mail.service_name} with {mail.business}.",
                "When you are ready, choose a time that suits you.",
            ),
            rows=(),
            primary=layout.Action("Book again", book_url),
            quiet=(
                f"Do not want reminders like this from {mail.business}?"
                if stop_url
                else None
            ),
            quiet_link=layout.Action("Stop them", stop_url) if stop_url else None,
            footer=_footer(
                mail,
                "You are getting this email because you asked to be reminded "
                f"when you booked with {mail.business}. We send it only once.",
            ),
        ),
    )


_STUDIO_HEADLINES = {
    "paid": ("Booking paid and confirmed", layout.Chip("Confirmed")),
    "unpaid": (
        "Booking not paid in time",
        layout.Chip("Cancelled", layout.ChipTone.MUTED),
    ),
    "created": ("New booking", layout.Chip("New booking")),
    "requested": ("New booking request", layout.Chip("Request")),
    "cancelled": ("Booking cancelled", layout.Chip("Cancelled", layout.ChipTone.MUTED)),
    "rescheduled": ("Booking moved", layout.Chip("Rescheduled")),
    "refund": (
        "Deposit refund needed",
        layout.Chip("Refund by hand", layout.ChipTone.MUTED),
    ),
}


def studio_notice(mail: BookingEmail, *, event: str) -> layout.EmailCard:
    """``event``: ``created``, ``requested``, ``cancelled``, ``rescheduled``,
    ``paid`` (an accepted request was paid), ``unpaid`` (it was not, in time) or
    ``refund`` (a deposit refund the platform cannot make: the business refunds it by hand)."""
    headline, chip = _STUDIO_HEADLINES[event]
    contact = ", ".join(
        part for part in (mail.customer_email, mail.customer_phone) if part
    )
    rows = _rows(
        mail,
        layout.Row("Customer", mail.customer_name),
        layout.Row("Contact", contact),
        layout.Row("Notes", mail.notes or ""),
    )
    card = layout.EmailCard(
        accent=safe_accent(mail.accent),
        logo=mail.logo,
        eyebrow=mail.business,
        chip=chip,
        title=f"{headline} from {mail.customer_name}",
        rows=rows,
        footer=f"Automatic notice for {mail.business} staff, sent to the booking notice address.",
    )
    return layout.with_subject(
        f"Booking {event}: {mail.customer_name} ({mail.service_name})", card
    )


def waitlist_slot_opened(
    *,
    business: str,
    service_name: str,
    day: date,
    window_text: str,
    book_url: str,
    leave_url: str,
) -> layout.EmailCard:
    """A time opened on a day the customer asked to be told about (#2054). Nothing
    is held: the link opens the business's booking page, and the first to book
    gets the time. Every mail carries the leave link."""
    when = f"{day:%A} {day.day} {day:%B}"
    return layout.with_subject(
        f"A time opened for {service_name} at {business}",
        layout.EmailCard(
            eyebrow=business,
            chip=layout.Chip("Time opened"),
            title=f"A time opened for {service_name}",
            paragraphs=(
                f"A time opened on {when}, {window_text}, for {service_name} with "
                f"{business}.",
                "Times are not held for anyone: the first person to book gets it.",
            ),
            rows=(),
            primary=layout.Action("See open times", book_url),
            quiet="No longer interested?",
            quiet_link=layout.Action("Leave the waitlist", leave_url),
            footer=(
                f"You are getting this email because you asked to be told when a time "
                f"opened with {business}. We send it at most three times for each request."
            ),
        ),
    )
