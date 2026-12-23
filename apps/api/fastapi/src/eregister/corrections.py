"""How a corrected observation is labelled (#4107, owner decision 16 Dec 2026).

A corrected METAR or SPECI carries the report modifier ``COR`` (ICAO Annex 3
Appendix 3). A corrected bulletin carries the BBB indicator ``CCA``, ``CCB`` and so
on in its abbreviated heading (WMO-No. 386, Manual on the GTS), one letter per
correction of the same report. The register keeps every earlier row: the chain is
``supersedes_id``, and the sequence is the number of rows a correction replaces. The
email counts only the replaced reports that went out (``sends.count_sent``), so an entry
that replaced a draft nobody received carries no label there.
"""

from typing import Final

COR_MODIFIER: Final = "COR"
_LAST_LETTER: Final = 26


def bbb_indicator(sequence: int) -> str | None:
    """``CCA`` for the first correction, ``CCB`` for the second; None for an original.

    The indicator stops at ``CCZ``: later corrections reuse it, as the heading
    has no letters left.
    """
    if sequence < 1:
        return None
    return "CC" + chr(ord("A") + min(sequence, _LAST_LETTER) - 1)
