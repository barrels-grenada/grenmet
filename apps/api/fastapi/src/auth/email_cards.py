"""Sign-in setup courtesy notices as cards (``src.email_layout``). Pure. No link is
ever carried: the notice says what happened and what to do if it was not expected."""

from src import email_layout as layout

ISSUED_SUBJECT = "A sign-in link was set up for your account"
COMPLETED_SUBJECT = "Your sign-in password was set up"


def link_issued() -> layout.EmailCard:
    """Sent to the address on file when an administrator issues a sign-in link."""
    card = layout.EmailCard(
        title=ISSUED_SUBJECT,
        paragraphs=("If you did not expect this, contact your administrator.",),
        footer=(
            "You are getting this email because a sign-in was set up for your "
            "account. If this was not you, contact your administrator."
        ),
    )
    return layout.with_subject(ISSUED_SUBJECT, card)


def setup_completed() -> layout.EmailCard:
    """Sent to the address on file when the password is set through the link."""
    card = layout.EmailCard(
        title=COMPLETED_SUBJECT,
        paragraphs=("If this was not you, contact your administrator straight away.",),
        footer=(
            "You are getting this email because a sign-in password was set up for "
            "your account. If this was not you, contact your administrator."
        ),
    )
    return layout.with_subject(COMPLETED_SUBJECT, card)


DELETED_SUBJECT = "Your Barrels account was deleted"


def account_deleted() -> layout.EmailCard:
    """Sent once when an account is deleted (#1629). Carries no link and no name, and
    its delivery-log row is written under the anonymised placeholder, so the mail
    leaves no copy of the address behind."""
    card = layout.EmailCard(
        title=DELETED_SUBJECT,
        paragraphs=(
            "Your account and the personal details in it have been deleted, and you "
            "are signed out everywhere.",
            "Records the law requires us to keep, such as payments, invoices and "
            "employment records, stay for as long as the law says, and nothing more.",
            "If you did not ask for this, email support@barrels.gd straight away.",
        ),
        footer=(
            "You are getting this email because the Barrels account at this address "
            "was deleted. It is the last email we send about that account."
        ),
    )
    return layout.with_subject(DELETED_SUBJECT, card)


STAFF_ADDED_SUBJECT = "You were added as staff"


def staff_added(*, department: str, roles: tuple[str, ...]) -> layout.EmailCard:
    """Sent once when a manager adds someone as staff (#3237). No link and no code:
    the person signs in with an emailed code as usual."""
    paragraphs = [
        f"You were added to {department}. Sign in with your email address and the "
        "code we send you; no password is needed."
    ]
    if roles:
        paragraphs.append("Your access: " + ", ".join(roles) + ".")
    card = layout.EmailCard(
        title=STAFF_ADDED_SUBJECT,
        paragraphs=tuple(paragraphs),
        footer=(
            "You are getting this email because a manager added this address as "
            "staff. If this was not expected, contact your administrator."
        ),
    )
    return layout.with_subject(STAFF_ADDED_SUBJECT, card)


def staff_invited(
    *,
    organisation: str,
    department: str,
    job: str | None,
    invited_by: str | None,
    roles: tuple[str, ...],
    url: str,
) -> layout.EmailCard:
    """The first email to a new member of staff. The link explains; it signs nobody in."""
    subject = f"{invited_by or 'An administrator'} added you to {organisation}"
    rows = [layout.Row("Department", department)]
    if job:
        rows.append(layout.Row("Job", job))
    if roles:
        rows.append(layout.Row("Your access", ", ".join(roles)))
    card = layout.EmailCard(
        title=subject,
        paragraphs=("Set up your work account. It takes about a minute.",),
        rows=tuple(rows),
        primary=layout.Action("Open invitation", url),
        quiet=(
            "The button works for 7 days. After that, sign in with this email address "
            "and the code we send you."
        ),
        footer=(
            f"You are getting this email because an administrator of {organisation} "
            "added this address as staff. Did you not expect this? You can ignore it."
        ),
    )
    return layout.with_subject(subject, card)
