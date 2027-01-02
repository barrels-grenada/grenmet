"""Tell the account holder when their sign-in security changes (#2918, ASVS audit).

One notice for each of: the password was changed or set, two-step verification was
switched on or off, the recovery codes were replaced, a copy of the person's data was
downloaded (#2921). Whoever made the change (the holder, a reset link or an
administrator), the holder learns of it, so a stolen session or a hijacked reset cannot
change the sign-in, or take the data, quietly.

``notify`` only queues the email in the caller's transaction (the notifications
outbox, transactional so a marketing opt-out or suppression never holds it back); the
worker sends it. Call it just before the commit that saves the change, and never on a
failed attempt: a refused change raises before it. The text carries no secret and no
detail beyond what happened. The "secure your account" button points at the Security
page of the account site (``ACCOUNT_APP_URL``); when that URL is not usable the notice
goes without a link. Nothing is logged with the address.

Callers: ``service.set_password`` (signed-in change and reset link), ``update_user``
(administrator, to the address held before the save), the password setup and
activation links ("set" wording when ``password_setup_pending`` was true),
``activate_totp`` (privileged accounts get the authenticator-added alert instead),
``disable_totp``, recovery-code replacement and
``personal_export.make_download``. No bell item: the notifications event
registry needs a per-event setting. Tests: ``tests/auth/test_account_change_notices.py``.
"""

from enum import Enum

from sqlalchemy.ext.asyncio import AsyncSession

from src import email_layout as layout
from src import recipients
from src.auth.config import auth_settings
from src.notifications import service as notification_service

SECURITY_PATH = "/security"
SECURE_LABEL = "Secure your account"


class Change(str, Enum):
    PASSWORD_CHANGED = "password_changed"
    PASSWORD_SET = "password_set"
    TWO_STEP_ON = "two_step_on"
    TWO_STEP_OFF = "two_step_off"
    RECOVERY_CODES = "recovery_codes"
    PASSKEY_ADDED = "passkey_added"
    PASSKEY_REMOVED = "passkey_removed"
    # A passkey sign-in was refused because its counter went backwards or its
    # backup flag changed (a possible copy); the passkey may have been disabled.
    PASSKEY_REFUSED = "passkey_refused"
    DATA_DOWNLOADED = "data_downloaded"


SUBJECTS = {
    Change.PASSWORD_CHANGED: "Your password was changed",
    Change.PASSWORD_SET: "A password was set on your account",
    Change.TWO_STEP_ON: "Two-step verification was turned on",
    Change.TWO_STEP_OFF: "Two-step verification was turned off",
    Change.RECOVERY_CODES: "Your recovery codes were replaced",
    Change.PASSKEY_ADDED: "A passkey was added to your account",
    Change.PASSKEY_REMOVED: "A passkey was removed from your account",
    Change.PASSKEY_REFUSED: "A passkey sign-in was refused",
    Change.DATA_DOWNLOADED: "Your data was downloaded",
}
WHAT_HAPPENED = {
    Change.PASSWORD_CHANGED: "The password on your Barrels account was changed.",
    Change.PASSWORD_SET: "A password was set on your Barrels account.",
    Change.TWO_STEP_ON: "Two-step verification was turned on for your Barrels account.",
    Change.TWO_STEP_OFF: (
        "Two-step verification was turned off for your Barrels account."
    ),
    Change.RECOVERY_CODES: (
        "The recovery codes for your Barrels account were replaced. "
        "Your old codes no longer work."
    ),
    Change.PASSKEY_ADDED: "A passkey was added to your Barrels account.",
    Change.PASSKEY_REMOVED: "A passkey was removed from your Barrels account.",
    Change.PASSKEY_REFUSED: (
        "A sign-in with one of your passkeys was refused because it looked like a "
        "copy of the passkey was used. The passkey may have been turned off. Sign in "
        "another way, such as an emailed code, and contact the Barrels team if you "
        "need help with your passkeys."
    ),
    Change.DATA_DOWNLOADED: (
        "A copy of the data that the Barrels products hold about you was downloaded "
        "from your Barrels account."
    ),
}
IF_YOU_DID = "If this was you, there is nothing to do."
IF_NOT_YOU = (
    "If this was not you, secure your account now: change your password and sign out "
    "your other sessions on the Security page of your Barrels account."
)

#: A password change never removes a passkey and removing a passkey never ends the
#: sessions already open, so the passkey notice asks for both.
IF_NOT_YOU_PASSKEY = (
    "If this was not you, secure your account now. On the Security page of your "
    "Barrels account, remove the passkey you do not recognise (or contact the Barrels "
    "team to have it removed), then sign out your other sessions and, if your "
    "password may be compromised, change it. Removing the passkey alone does not "
    "end a session that is already signed in, and changing your password does not "
    "remove a passkey, so do all of these."
)
_IF_NOT_YOU_BY_CHANGE = {Change.PASSKEY_ADDED: IF_NOT_YOU_PASSKEY}


def security_url() -> str | None:
    """The account site's Security page, or None when the setting is not a usable URL."""
    base = layout.safe_url((auth_settings.ACCOUNT_APP_URL or "").strip().rstrip("/"))
    return f"{base}{SECURITY_PATH}" if base else None


def card(change: Change, *, closed: bool = False) -> layout.EmailCard:
    subject = SUBJECTS[change]
    if closed and change == Change.DATA_DOWNLOADED:
        from src.auth.closure_emails import restore_url

        return layout.with_subject(
            subject,
            layout.EmailCard(
                title=subject,
                paragraphs=(
                    WHAT_HAPPENED[change],
                    "The download did not reopen your account.",
                    "If this was not you, email support@barrels.gd straight away.",
                ),
                primary=layout.Action("Review your closed account", restore_url()),
                footer="This email is about the security of your account.",
            ),
        )
    url = security_url()
    return layout.with_subject(
        subject,
        layout.EmailCard(
            title=subject,
            paragraphs=(
                WHAT_HAPPENED[change],
                IF_YOU_DID,
                _IF_NOT_YOU_BY_CHANGE.get(change, IF_NOT_YOU),
            ),
            primary=layout.Action(SECURE_LABEL, url) if url else None,
            footer=(
                "You are getting this email because it is about the security of your "
                "account."
            ),
        ),
    )


def password_change(*, was_pending: bool) -> Change:
    """First-time set (no password before) or a change of an existing one."""
    return Change.PASSWORD_SET if was_pending else Change.PASSWORD_CHANGED


def notify(
    session: AsyncSession,
    *,
    email: str,
    change: Change,
    kind: recipients.EmailKind,
    closed: bool = False,
) -> None:
    """Queue the notice to ``email`` in the caller's transaction (it does not commit).

    ``kind`` is ``requested`` for a change the holder made, or a try to get into their
    account, and ``broadcast`` for one that somebody else made for them."""
    built = card(change, closed=closed)
    notification_service.enqueue_email(
        session=session,
        kind=kind,
        to_email=email,
        subject=built.subject,
        transactional=True,
        template=layout.CARD_TEMPLATE,
        props=layout.to_props(built),
    )


def notify_staff_added(
    session: AsyncSession, *, email: str, department: str, roles: tuple[str, ...]
) -> None:
    """Queue the one "you were added as staff" email (Add staff, #3237)."""
    from src.auth import email_cards

    built = email_cards.staff_added(department=department, roles=roles)
    notification_service.enqueue_email(
        session=session,
        kind="broadcast",
        to_email=email,
        subject=built.subject,
        transactional=True,
        template=layout.CARD_TEMPLATE,
        props=layout.to_props(built),
    )


def notify_staff_invited(
    session: AsyncSession,
    *,
    email: str,
    organisation: str,
    department: str,
    job: str | None,
    invited_by: str | None,
    roles: tuple[str, ...],
    url: str,
) -> None:
    """Queue the invitation: the first email to somebody who is new in the organisation.

    Its kind stays ``broadcast``, as for the notice above: the receiver did not ask for
    it, so a test environment holds it for everybody outside its list.
    """
    from src.auth import email_cards

    built = email_cards.staff_invited(
        organisation=organisation,
        department=department,
        job=job,
        invited_by=invited_by,
        roles=roles,
        url=url,
    )
    notification_service.enqueue_email(
        session=session,
        kind="broadcast",
        to_email=email,
        subject=built.subject,
        transactional=True,
        template=layout.CARD_TEMPLATE,
        props=layout.to_props(built),
    )
