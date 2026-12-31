"""The emails about a request to join, as cards (``src.email_layout``). Pure."""

from src import email_layout as layout

_FOOTER = "You are getting this email because you asked to join an organisation."


def asked_subject(organisation: str) -> str:
    """Also what the daily limit counts (``join_requests._may_send``)."""
    return f"Somebody asks to join {organisation}"


def asked(
    *,
    person: str,
    email: str,
    organisation: str,
    app_label: str | None,
    url: str,
    by_barrels: bool = False,
) -> layout.EmailCard:
    """To the people who may answer: the organisation's own, or Barrels' administrators
    (``by_barrels``) where it has none. The address is a verified one. The name is not
    checked and can be a web address or a sentence, so it stays out of the subject."""
    subject = asked_subject(organisation)
    rows = [layout.Row("Name", person), layout.Row("Email", email)]
    if app_label:
        rows.append(layout.Row("App", app_label))
    why = (
        f"{organisation} has no active owner or administrator, so Barrels answers"
        if by_barrels
        else f"you manage {organisation} on Barrels"
    )
    card = layout.EmailCard(
        title=subject,
        paragraphs=(
            "They have no access until you say yes. Then they are a member, and see "
            "what every member sees, such as the customer list where you use Bookings. "
            "If you do not know this person, decline the request.",
        ),
        rows=tuple(rows),
        primary=layout.Action("Answer the request", url),
        footer=f"You are getting this email because {why}.",
    )
    return layout.with_subject(subject, card)


def accepted(*, organisation: str, url: str) -> layout.EmailCard:
    """To the person who asked: they are a member now."""
    subject = f"You are now part of {organisation}"
    card = layout.EmailCard(
        title=subject,
        paragraphs=(
            "You can open what the organisation shares with its members. If an app "
            "still says no, ask your administrator to switch it on for you.",
        ),
        primary=layout.Action("Open your organisations", url),
        footer=_FOOTER,
    )
    return layout.with_subject(subject, card)


def declined(*, typed_name: str) -> layout.EmailCard:
    """To the person who asked. It repeats their own words and names no organisation:
    a "no" must not tell a stranger that the organisation exists."""
    subject = "Your request to join was not accepted"
    card = layout.EmailCard(
        title=subject,
        paragraphs=(
            "If you think this is a mistake, check the name with the organisation, or "
            "ask it for its code.",
        ),
        rows=(layout.Row("You asked for", typed_name),),
        footer=_FOOTER,
    )
    return layout.with_subject(subject, card)
