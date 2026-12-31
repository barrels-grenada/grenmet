"""The four choices the airport can change, each in one place.

* which kinds there are, and which team each goes to: ``TEAMS``;
* who of a team gets the notice: ``Hears`` of its row. "Something else" goes to the duty
  manager on shift. When no published roster names one, everybody with the duty manager's
  role hears, so no name stands here and none is missed unseen;
* who sees a ticket: ``access.may_open``;
* how long a closed ticket stays: ``KEEP_CLOSED_DAYS``.

Cleaning and Building and equipment come later: they go to the lists those teams have.
"""

from dataclasses import dataclass
from enum import Enum

from .models import TicketKind

#: A closed ticket goes, with everything written on it, after two years.
KEEP_CLOSED_DAYS = 730
#: "It is still broken" within a month; after that it is a new ticket.
REOPEN_DAYS = 30


class Hears(str, Enum):
    EVERYBODY = "everybody"
    ON_SHIFT = "on_shift"


@dataclass(frozen=True)
class Team:
    #: The permission key its people hold, for the whole organisation.
    key: str
    #: What the bell calls the kind.
    label: str
    hears: Hears


TEAMS: dict[TicketKind, Team] = {
    TicketKind.COMPUTERS: Team(
        "staff_tickets.computers.handle", "Computers and phones", Hears.EVERYBODY
    ),
    TicketKind.OTHER: Team(
        "staff_tickets.other.handle", "Something else", Hears.ON_SHIFT
    ),
}
