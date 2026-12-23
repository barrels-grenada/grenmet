"""Request emails as cards (``src.email_layout``). Pure: no database, no I/O.

No card repeats what the sender typed: anybody can enter somebody else's address on
a public form, so the mail must not carry a stranger's words. The staff notice holds
the kind and the reference only; the details stay behind sign-in.
"""

from src import email_layout as layout

from .models import RequestKind, RequestState

KIND_LABELS: dict[str, str] = {
    RequestKind.LOST_PROPERTY.value: "Lost property",
    RequestKind.ASSISTANCE.value: "Passenger assistance",
    RequestKind.FEEDBACK.value: "Feedback or compliment",
    RequestKind.FILMING.value: "Filming and photography",
    RequestKind.LATE_OPENING.value: "Late opening",
    RequestKind.COLD_STORAGE.value: "Cold storage",
}
_OUTCOMES: dict[str, str] = {
    RequestState.WAITING_FOR_SENDER.value: "We have a question about your request",
    RequestState.DONE.value: "Your request is done",
    RequestState.DECLINED.value: "Your request was declined",
}
_HOW_TO_ANSWER = (
    "To answer, use the contact form on our website and give this reference."
)


def _rows(kind: str, reference: str) -> tuple[layout.Row, ...]:
    return (
        layout.Row("Reference", reference),
        layout.Row("Request", KIND_LABELS[kind]),
    )


def received(*, site_name: str, kind: str, reference: str) -> layout.EmailCard:
    card = layout.EmailCard(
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


def for_staff(*, kind: str, reference: str) -> layout.EmailCard:
    card = layout.EmailCard(
        title="New request",
        rows=_rows(kind, reference),
        paragraphs=("Sign in to read it. This email holds no personal details.",),
        footer="Automatic notice for the requests inbox.",
    )
    return layout.with_subject(f"New request {reference}: {KIND_LABELS[kind]}", card)


def answer(
    *, organisation_name: str, kind: str, reference: str, state: str, text: str | None
) -> layout.EmailCard:
    waiting = state == RequestState.WAITING_FOR_SENDER.value
    lines = tuple(line.strip() for line in (text or "").splitlines() if line.strip())
    card = layout.EmailCard(
        eyebrow=organisation_name,
        title=_OUTCOMES[state],
        rows=_rows(kind, reference),
        paragraphs=(*lines, _HOW_TO_ANSWER) if waiting else lines,
        footer=(
            "You are getting this email because this address was used on a request form."
        ),
    )
    return layout.with_subject(f"{_OUTCOMES[state]}: {reference}", card)
