"""Request emails as cards (``src.email_layout``). Pure: no database, no I/O.

No card repeats what the sender typed: anybody can enter somebody else's address on
a public form, so the mail must not carry a stranger's words. The staff notice holds
neither kind nor reference: its inbox may be read by people who may not see assistance
requests, and naming the other kinds would give those away.
"""

from src import email_layout as layout
from src.email_colour import CLIENT_ACCENT

from .models import RequestAction, RequestKind

KIND_LABELS: dict[str, str] = {
    RequestKind.LOST_PROPERTY.value: "Lost property",
    RequestKind.ASSISTANCE.value: "Passenger assistance",
    RequestKind.NOISE.value: "Noise complaint",
    RequestKind.FOOTAGE.value: "Camera footage request",
    RequestKind.FEEDBACK.value: "Feedback or compliment",
    RequestKind.FILMING.value: "Filming and photography",
    RequestKind.LATE_OPENING.value: "Late opening",
    RequestKind.COLD_STORAGE.value: "Cold storage",
}
_TITLES: dict[RequestAction, str] = {
    RequestAction.WAITING: "We have a question about your request",
    RequestAction.COMPLETED: "Your request is done",
    RequestAction.APPROVED: "Your request was approved",
    RequestAction.DECLINED: "Your request was declined",
    RequestAction.REFUSED: "Your request was declined",
    RequestAction.REOPENED: "We are looking at your request again",
}
_HOW_TO_ANSWER = (
    "To answer, use the contact form on our website and give this reference."
)
#: The contact form's messages go to an inbox that people without
#: ``requests.assistance.read`` can open, and are kept longer than a request.
_HOW_TO_ANSWER_ASSISTANCE = (
    "Please answer in the way the question asks. Do not use the contact form on our "
    "website for this: other staff can read its messages."
)


def _rows(kind: str, reference: str) -> tuple[layout.Row, ...]:
    return (
        layout.Row("Reference", reference),
        layout.Row("Request", KIND_LABELS[kind]),
    )


def received(*, site_name: str, kind: str, reference: str) -> layout.EmailCard:
    card = layout.EmailCard(
        accent=CLIENT_ACCENT,
        eyebrow=site_name,
        title="We received your request",
        rows=_rows(kind, reference),
        paragraphs=(
            "Keep this reference. With it and this email address you can look up "
            "the state of the request on our website.",
        ),
        footer=(
            "You are getting this email because this address was used on a request "
            "form. If that was not you, you can ignore it."
        ),
    )
    return layout.with_subject(f"We received your request {reference}", card)


def for_staff() -> layout.EmailCard:
    """No reference: a reader who then does not find it in the inbox would know that it
    is a request for assistance."""
    card = layout.EmailCard(
        accent=CLIENT_ACCENT,
        title="New request",
        paragraphs=("Sign in to read it. This email holds no personal details.",),
        footer="Automatic notice for the requests inbox.",
    )
    return layout.with_subject("New request", card)


def answer(
    *,
    organisation_name: str,
    kind: str,
    reference: str,
    action: RequestAction,
    text: str | None,
) -> layout.EmailCard:
    waiting = action is RequestAction.WAITING
    how = (
        _HOW_TO_ANSWER_ASSISTANCE
        if kind == RequestKind.ASSISTANCE.value
        else _HOW_TO_ANSWER
    )
    lines = tuple(line.strip() for line in (text or "").splitlines() if line.strip())
    card = layout.EmailCard(
        accent=CLIENT_ACCENT,
        eyebrow=organisation_name,
        title=_TITLES[action],
        rows=_rows(kind, reference),
        paragraphs=(*lines, how) if waiting else lines,
        footer=(
            "You are getting this email because this address was used on a request form."
        ),
    )
    return layout.with_subject(f"{_TITLES[action]}: {reference}", card)
