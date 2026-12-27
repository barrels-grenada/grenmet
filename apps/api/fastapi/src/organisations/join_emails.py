"""The two emails about a request to join, as cards (``src.email_layout``). Pure."""

from src import email_layout as layout


def asked(
    *, person: str, email: str, organisation: str, app_label: str | None, url: str
) -> layout.EmailCard:
    """To the people who may answer. The address is a verified one."""
    subject = f"{person} asks to join {organisation}"
    rows = [layout.Row("Name", person), layout.Row("Email", email)]
    if app_label:
        rows.append(layout.Row("App", app_label))
    card = layout.EmailCard(
        title=subject,
        paragraphs=(
            "They have no access until you say yes. If you do not know this person, "
            "decline the request.",
        ),
        rows=tuple(rows),
        primary=layout.Action("Answer the request", url),
        footer=(
            f"You are getting this email because you manage {organisation} on Barrels."
        ),
    )
    return layout.with_subject(subject, card)


def answered(*, organisation: str, accepted: bool, url: str) -> layout.EmailCard:
    """To the person who asked."""
    subject = (
        f"You are now part of {organisation}"
        if accepted
        else f"{organisation} did not accept your request"
    )
    card = layout.EmailCard(
        title=subject,
        paragraphs=(
            (
                "You can open what the organisation shares with its members. If an "
                "app still says no, ask your administrator to switch it on for you."
            )
            if accepted
            else "If you think this is a mistake, speak to the organisation directly.",
        ),
        primary=layout.Action("Open your organisations", url) if accepted else None,
        footer="You are getting this email because you asked to join an organisation.",
    )
    return layout.with_subject(subject, card)
