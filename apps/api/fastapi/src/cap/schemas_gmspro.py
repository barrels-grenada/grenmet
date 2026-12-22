"""Response bodies of the GMS Pro warnings read: what a list row needs, nothing more.

No staff fields (who created or approved), no notes, addresses or webhook data.
"""

from src.cap.models import CapCertainty, CapUrgency
from src.hazard_library.cap_codes import CapCategory, CapSeverity
from src.models import BaseModel, UtcDateTime


class GmsProWarning(BaseModel):
    identifier: str
    sent: UtcDateTime
    event: str
    headline: str
    description: str
    instruction: str | None = None
    severity: CapSeverity
    urgency: CapUrgency
    certainty: CapCertainty
    categories: list[CapCategory]
    #: True for an aviation event of the hazard catalogue (aircraft accident,
    #: airport emergency, aviation public safety hazard); false for a public warning.
    aviation: bool
    effective: UtcDateTime | None = None
    onset: UtcDateTime | None = None
    expires: UtcDateTime | None = None
    areas: list[str]


class GmsProWarningList(BaseModel):
    data: list[GmsProWarning]
