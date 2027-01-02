"""The mails about a closed account (#5140): closed, a reminder, restored, and the
answer to somebody who tries to sign in to it. None holds a code or a name; the link
only opens the page, where an emailed code is asked for."""

from datetime import datetime

from src import email_layout as layout
from src.auth.config import auth_settings
from src.utils.timezones import GRENADA, utc_to_local

CLOSED_SUBJECT = "Your Barrels account is closed"
REMINDER_SUBJECT = "Your Barrels account will be deleted in 3 days"
RESTORED_SUBJECT = "Your Barrels account is open again"
SIGN_IN_SUBJECT = "Your Barrels account is closed: how to restore it"
SUBJECTS = (CLOSED_SUBJECT, REMINDER_SUBJECT, RESTORED_SUBJECT)

RESTORE_PATH = "/restore"
_HELP = "email support@barrels.gd straight away."
_FOOTER = "You are getting this email because it is about your own Barrels account."


def restore_url() -> str:
    return f"{auth_settings.AUTH_FRONTEND_URL.rstrip('/')}{RESTORE_PATH}"


def final_date(moment: datetime) -> str:
    """For example ``30 January 2027 at 3:15 PM, Grenada time``."""
    local = utc_to_local(moment, GRENADA)
    clock = local.strftime("%I:%M %p").lstrip("0")
    return f"{local.day} {local:%B %Y} at {clock}, Grenada time"


def _restore_action() -> layout.Action:
    return layout.Action(label="Review my closed account", url=restore_url())


def closed(wipe_at: datetime) -> layout.EmailCard:
    card = layout.EmailCard(
        title=CLOSED_SUBJECT,
        paragraphs=(
            "You are signed out everywhere, and other people can no longer see your "
            "profile.",
            f"You can restore the account or download your data until {final_date(wipe_at)}. After that we "
            "delete your personal details, and nobody can bring them back.",
            "To do either, or to delete it now, open the page below. We will send you "
            "a code to make sure it is you.",
            "If you did not close your account, restore it now and choose "
            f"“I did not delete it. Somebody else did”. If that does not work, {_HELP}",
        ),
        primary=_restore_action(),
        footer=_FOOTER,
    )
    return layout.with_subject(CLOSED_SUBJECT, card)


def reminder(wipe_at: datetime) -> layout.EmailCard:
    card = layout.EmailCard(
        title=REMINDER_SUBJECT,
        paragraphs=(
            "You closed your Barrels account. You can restore it or download your data until "
            f"{final_date(wipe_at)}. After that we delete your personal details, and "
            "nobody can bring them back.",
            "If that is what you want, you do not have to do anything. To keep the "
            "account, restore it before then.",
            "Weather warnings and newsletters to this address stop on that date too. If "
            "you still want the warnings, sign up for them again, now or after it.",
        ),
        primary=_restore_action(),
        footer=_FOOTER,
    )
    return layout.with_subject(REMINDER_SUBJECT, card)


def restored() -> layout.EmailCard:
    card = layout.EmailCard(
        title=RESTORED_SUBJECT,
        paragraphs=(
            "Your account was restored, with your details, and you can sign in again.",
            "Access that someone else gave you, such as a staff role or a place in a "
            "business, did not come back. Ask them to add you again.",
            f"If you did not restore your account, {_HELP}",
        ),
        footer=_FOOTER,
    )
    return layout.with_subject(RESTORED_SUBJECT, card)


def sign_in_attempt(
    wipe_at: datetime, *, new_password: bool = False
) -> layout.EmailCard:
    asked, not_sent = (
        ("set a new password for", "link")
        if new_password
        else ("sign in with", "sign-in code")
    )
    card = layout.EmailCard(
        title="Your account is closed",
        paragraphs=(
            f"Someone asked to {asked} this address. The account is closed, so we "
            f"did not send a {not_sent}.",
            f"You can restore the account or download your data until {final_date(wipe_at)}.",
            "If this was not you, you do not have to do anything.",
        ),
        primary=_restore_action(),
        footer=_FOOTER,
    )
    return layout.with_subject(SIGN_IN_SUBJECT, card)
