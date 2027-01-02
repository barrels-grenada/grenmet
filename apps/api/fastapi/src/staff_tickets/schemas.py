import uuid
from typing import Annotated

from pydantic import Field, StringConstraints

from src.models import BaseModel, TextInput, UtcDateTime

from .models import TicketAction, TicketKind, TicketState

What = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=3, max_length=2000)
]
Place = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=2, max_length=200)
]
Version = Annotated[int, Field(ge=1, le=2_000_000_000)]


class TicketCreate(TextInput):
    kind: TicketKind
    what: What
    place: Place
    once: uuid.UUID = Field(
        description="Chosen when the form opens. The same value again is the same ticket."
    )


class TicketAssign(BaseModel):
    version: Version
    person_id: uuid.UUID = Field(description="Yourself, or somebody of the team")


class TicketPassOn(TextInput):
    version: Version
    kind: TicketKind
    text: What | None = None


class TicketFinish(TextInput):
    version: Version
    text: What = Field(description="What was done, for the person who reported it")


class TicketReopen(TextInput):
    version: Version
    text: What = Field(description="What is still wrong")


class TicketWithdraw(BaseModel):
    version: Version


class TicketMessageCreate(TextInput):
    kind: TicketKind = Field(
        description="The kind the page showed, so that another team never gets the message"
    )
    text: What
    once: uuid.UUID


class TicketPerson(BaseModel):
    id: uuid.UUID
    #: Null when the account has no name to show; never an email address.
    name: str | None


class TicketRights(BaseModel):
    """What the caller may do with the ticket as it stands."""

    assign: bool
    pass_on: bool
    finish: bool
    withdraw: bool
    reopen: bool
    write: bool


class TicketPublic(BaseModel):
    id: uuid.UUID
    reference: str
    kind: TicketKind
    state: TicketState
    what: str
    place: str
    reporter: TicketPerson
    assignee: TicketPerson | None
    is_mine: bool
    version: int
    reported_at: UtcDateTime
    state_changed_at: UtcDateTime


class TicketListPublic(BaseModel):
    data: list[TicketPublic]
    count: int
    page: int
    size: int


class TicketEventPublic(BaseModel):
    id: uuid.UUID
    action: TicketAction
    author: TicketPerson
    person: TicketPerson | None
    kind: TicketKind | None
    text: str | None
    at: UtcDateTime


class TicketDetailPublic(TicketPublic):
    events: list[TicketEventPublic]
    can: TicketRights


class TicketKindPublic(BaseModel):
    kind: TicketKind
    #: False while nobody has the team's role: nobody would read the ticket.
    open: bool


class TicketTeamPublic(BaseModel):
    kind: TicketKind
    received: int
    in_progress: int


class TicketOptionsPublic(BaseModel):
    kinds: list[TicketKindPublic]
    #: The lists the caller works on, with what waits in each.
    teams: list[TicketTeamPublic]


class TicketTeamPeoplePublic(BaseModel):
    data: list[TicketPerson]
