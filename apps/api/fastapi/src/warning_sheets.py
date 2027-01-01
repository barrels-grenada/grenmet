"""The PDF of a CAP warning, drawn by the module that draws the weather sheets.

``cap`` publishes the warnings; ``wxproducts`` owns the look of the weather PDFs. Both
are products and products never import one another (ADR-0077), so they meet here:
``wxproducts`` registers its drawing from its manifest's ``registrations``, and ``cap``
asks this module without knowing who answers. With nobody registered ``cap`` writes its
plain PDF.
"""

from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import datetime

WITHDRAWN = "All Clear withdrawn"
CHECK = "Check the warnings now in force"
MIXED = f"Warning cancelled, {WITHDRAWN}"


def withdrawal_label(all_clear: Iterable[bool]) -> str:
    kinds = set(all_clear)
    if True not in kinds:
        return ""
    return MIXED if False in kinds else WITHDRAWN


def withdrawn_headline(event: str) -> str:
    return f"{WITHDRAWN}: {event}"


Ring = list[tuple[float, float]]


@dataclass(frozen=True)
class WarningMap:
    """Outlines as longitude and latitude, and the part of the world to show."""

    land: list[Ring]
    areas: list[Ring]
    west: float
    south: float
    east: float
    north: float
    credit: str
    # Some of the area lies beyond the map.
    beyond: bool = False


@dataclass(frozen=True)
class WarningPart:
    """One CAP info block. Times are aware."""

    event: str
    headline: str
    description: str = ""
    instruction: str = ""
    product: str = ""
    # green, yellow, orange, red, or empty when the warning declares none.
    colour: str = ""
    likelihood: str = ""
    impact: str = ""
    severity: str = ""
    urgency: str = ""
    certainty: str = ""
    language: str = "en"
    # Official effective time and the time shown at the start of the period.
    effective: datetime | None = None
    starts: datetime | None = None
    ends: datetime | None = None
    areas: tuple[str, ...] = ()
    all_clear: bool = False
    # Whom to ask; only for a warning of another service.
    contact: str = ""
    web: str = ""
    map: WarningMap | None = None
    expected_from: datetime | None = None


@dataclass(frozen=True)
class Issuer:
    """The service that wrote a warning which was only passed on here."""

    name: str


@dataclass(frozen=True)
class PublishedWarning:
    identifier: str
    sent: datetime
    # CAP words: Actual, Test, Exercise...; Alert, Update, Cancel...
    status: str = "Actual"
    message: str = "Alert"
    # Why a warning was cancelled, or what an Ack or Error says of another message.
    reason: str = ""
    # Hazard and areas of what a Cancel ended, when its parts are a text of its own.
    ended: tuple[str, ...] = ()
    # The parts are those of what a Cancel ended, because it has no text of its own.
    borrowed: bool = False
    # What a Cancel ended was an All Clear, so nothing says the danger is over.
    withdraws_all_clear: bool = False
    mixed_withdrawal: bool = False
    parts: tuple[WarningPart, ...] = field(default_factory=tuple)
    # Only for an imported warning; ours carries our own name and contacts.
    issuer: Issuer | None = None

    @property
    def mixed(self) -> bool:
        return self.mixed_withdrawal or (
            self.borrowed and withdrawal_label(p.all_clear for p in self.parts) == MIXED
        )

    @property
    def withdrawal(self) -> str:
        if self.mixed:
            return MIXED
        return WITHDRAWN if self.withdraws_all_clear else ""

    def withdrawn(self, part: WarningPart) -> bool:
        return part.all_clear if self.borrowed else self.withdraws_all_clear


Draw = Callable[[PublishedWarning], bytes]
_draw: Draw | None = None


def register(draw: Draw) -> None:
    """Install the one drawing."""
    global _draw
    if _draw is not None and _draw is not draw:
        raise ValueError("Warnings already have a sheet")
    _draw = draw


def draw(warning: PublishedWarning) -> bytes | None:
    """The PDF, or None with nobody registered."""
    return _draw(warning) if _draw else None
