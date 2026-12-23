"""Which text block of a warning people read first.

A warning can hold several blocks: other languages, or other areas with their own
level and end. Every public text that has room for one block takes it from here, so
a weaker or ended block never stands in for a stronger one that still runs.
"""

from collections.abc import Sequence
from datetime import datetime

from src.cap.common import _as_naive
from src.cap.models import CapInfo
from src.cap.schemas import CapInfoPublic
from src.hazard_library.cap_codes import CapSeverity

SEVERITY_ORDER = {
    CapSeverity.EXTREME: 0,
    CapSeverity.SEVERE: 1,
    CapSeverity.MODERATE: 2,
    CapSeverity.MINOR: 3,
    CapSeverity.UNKNOWN: 4,
}


def has_started(info: CapInfo | CapInfoPublic, instant: datetime) -> bool:
    return info.effective is None or _as_naive(info.effective) <= instant


def has_ended(info: CapInfo | CapInfoPublic, instant: datetime) -> bool:
    return info.expires is not None and _as_naive(info.expires) <= instant


def leading_info[Info: (CapInfo, CapInfoPublic)](
    infos: Sequence[Info], instant: datetime
) -> Info | None:
    """In effect at ``instant`` (naive UTC) first, then English, then most severe.

    An All Clear block for one area comes after the blocks that still warn, as in the
    pictures and the PDF.
    """
    return min(
        infos,
        key=lambda info: (
            has_ended(info, instant),
            not has_started(info, instant),
            "AllClear" in info.response_types,
            not info.language.lower().startswith("en"),
            SEVERITY_ORDER[info.severity],
            info.sequence,
            str(info.id),
        ),
        default=None,
    )
