"""Event catalogue. Modules register what they can notify about; HR Setup tunes it.

Titles and bodies are Jinja templates rendered in a sandbox with the variables an
event documents. Keep them to a summary: emails leave the portal, so reasons,
medical details and approver comments must never be template variables.
"""

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from jinja2 import TemplateSyntaxError
from jinja2.sandbox import SandboxedEnvironment
from sqlalchemy.ext.asyncio import AsyncSession

from src import recipients

# (session, the receiver, the ``entity_id`` of the notice)
AskedFor = Callable[[AsyncSession, uuid.UUID, str | None], Awaitable[bool]]


@dataclass(frozen=True)
class Audience:
    """Who can ever receive an event: the rule its sender uses, coarsely (#2362).

    A person may receive the event when any part holds. Preferences list only
    the events a person can receive; superusers can receive every event.
    """

    # Any signed-in person (Events members, ticket holders).
    everyone: bool = False
    # A live employment record in any organisation (HR forms, stores).
    employees: bool = False
    # A live employment record in one of these HR departments (GMS staff).
    departments: frozenset[str] = frozenset()
    # A live role carrying one of these permission keys.
    permissions: tuple[str, ...] = ()
    # A live role with one of these names (an event's configurable roles).
    roles: tuple[str, ...] = ()
    # An active member of a platform organisation (organisation products).
    organisation_members: bool = False


EVERYONE = Audience(everyone=True)
EMPLOYEES = Audience(employees=True)
ORGANISATION_MEMBERS = Audience(organisation_members=True)


@dataclass(frozen=True)
class EventDef:
    key: str
    label: str
    description: str
    # Who is told, in words, for the settings screen (the code decides who).
    audience: str
    title: str
    body: str
    variables: tuple[str, ...]
    # Who can receive it at all; the preferences list is filtered by it (#2362).
    receivers: Audience
    # False for events a person must not silence (e.g. "approval waiting").
    email_mutable: bool = True
    # Extra roles HR may add or remove, e.g. ("hr-admin",).
    default_roles: tuple[str, ...] = ()
    # Tunable numbers shown in HR Setup, e.g. {"remind_after_days": 2}.
    default_params: dict[str, Any] = field(default_factory=dict)
    # Urgent events always reach the bell, whatever a person chose.
    urgent: bool = False
    # Repeats of a grouped event fold into the recipient's unread notification
    # (a count goes up) instead of adding another row or email.
    grouped: bool = False
    # What a person gets before they choose: the bell and the email.
    default_bell: bool = True
    default_email: bool = True
    # Did this person ask for the email? The roles that an organisation adds hear of the
    # event too and did not. Without it nobody did: outside production the email goes to
    # the test list only.
    asked_for: AskedFor | None = None
    # Goes to people outside the organisation, so the organisation cannot write its
    # text: what is saved is refused, and what was saved is not used.
    fixed_text: bool = False


Sweep = Callable[[AsyncSession], Awaitable[int]]

_events: dict[str, EventDef] = {}
_sweeps: list[Sweep] = []
_environment = SandboxedEnvironment(autoescape=False)


def register(event: EventDef) -> None:
    _events[event.key] = event


def register_sweep(sweep: Sweep) -> None:
    """Add a daily reminder job (expiries, overdue approvals, ...)."""
    if sweep not in _sweeps:
        _sweeps.append(sweep)


def get(key: str) -> EventDef:
    return _events[key]


async def email_kind(
    session: AsyncSession, key: str, *, receiver: uuid.UUID, entity_id: str | None
) -> recipients.EmailKind:
    """What the email of a notice is to its receiver. Read outside production only."""
    event = _events.get(key)
    if (
        event
        and event.asked_for
        and await event.asked_for(session, receiver, entity_id)
    ):
        return "requested"
    return "broadcast"


def all_events() -> list[EventDef]:
    return list(_events.values())


def sweeps() -> list[Sweep]:
    return list(_sweeps)


def render(template: str, context: dict[str, Any]) -> str:
    return _environment.from_string(template).render(**context).strip()


def validate_template(template: str, variables: tuple[str, ...]) -> str | None:
    """Return an error message when an HR-edited template cannot render."""
    try:
        render(template, {name: f"<{name}>" for name in variables})
    except TemplateSyntaxError as exc:
        return f"Template error on line {exc.lineno}: {exc.message}"
    except Exception as exc:
        return f"Template error: {exc}"
    return None
