"""Code-table constants shared by the rules, the public view and the encoders.

Pure data and one pure function; no imports from the rest of the domain, so the
encoders (``encoders/``) read these without reaching into ``rules`` or ``public``.
``rules`` and ``public`` re-export the names they used to define (#3003).
"""

# Fixed digit widths of keyed groups: ff/dd/hh, TTT/fff/ppp, snTTT/PPPP/RRRR.
TWO_DIGIT_GROUP = 2
THREE_DIGIT_GROUP = 3
FOUR_DIGIT_GROUP = 4

# Group 8NsChshs height code: 00..50 are 30 m steps, 56..80 are 300 m steps (WMO Code table 1677).
LAYER_HEIGHT_30M_MAX = 50
LAYER_HEIGHT_300M_MIN = 56
LAYER_HEIGHT_300M_MAX = 80
# 81..88: 10 500 m upward in 1500 m steps; 89 is above 21 000 m (lower bound used).
LAYER_HEIGHT_1500M_MIN = 81
LAYER_HEIGHT_1500M_MAX = 89

# WMO code table 4019 (tR): hours covered by the section 1 precipitation group.
RAIN_PERIOD_HOURS = {
    "1": 6,
    "2": 12,
    "3": 18,
    "4": 24,
    "5": 1,
    "6": 2,
    "7": 3,
    "8": 9,
    "9": 15,
}


def layer_height_metres(code: int) -> float | None:
    if code <= LAYER_HEIGHT_30M_MAX:
        return code * 30
    if LAYER_HEIGHT_300M_MIN <= code <= LAYER_HEIGHT_300M_MAX:
        return (code - 50) * 300
    if LAYER_HEIGHT_1500M_MIN <= code <= LAYER_HEIGHT_1500M_MAX:
        return 10500 + (min(code, 88) - 81) * 1500
    return None
