"""Response bodies of the GMS Pro read routes (slice 2).

Deliberately narrow: the issued text and its times, nothing about who drafted,
checked or issued it and no internal notes.
"""

from src.models import BaseModel, UtcDateTime

from .models import TafMessageType


class GmsProTaf(BaseModel):
    #: ICAO location indicator, upper case.
    aerodrome: str
    #: ``TAF`` or ``AMD``; a withdrawn TAF is not listed.
    message_type: TafMessageType
    issued_at: UtcDateTime
    valid_from: UtcDateTime
    valid_to: UtcDateTime
    #: The TAC text exactly as issued.
    text: str


class GmsProTafList(BaseModel):
    data: list[GmsProTaf]
