"""Weather phenomena in a summary against the coded reports (pure, no I/O).

Two rules, both on words, never on a model call:

- **Invented:** a summary that names a hazard (thunderstorm, cumulonimbus, hail, squall,
  funnel cloud, fog, volcanic ash, wind shear) must find it in the TAF or METAR: by its
  code, or by the word in the report's own remarks.
- **Omitted:** a significant phenomenon the reports state (thunderstorm, cumulonimbus,
  hail, squall, funnel cloud, volcanic ash, wind shear, a heavy ``+`` group, visibility
  under 1000 m, a ceiling under 500 ft) must be named in the summary.

A negated mention ("no thunderstorms", "free of fog") is neither: it neither backs a
claim nor satisfies an omission. A recent phenomenon (``RETS``) backs a mention but is
not required, and fog and mist-level visibility are only required once the visibility
is low. This is a word check, not a decoder: a wrong rejection costs only the summary.
"""

import re

#: Visibility below this many metres, and a ceiling below this many feet, are "low".
LOW_VISIBILITY_M = 1000
LOW_CEILING_FT = 500

# A present-weather group: intensity or proximity, descriptors, then phenomena.
_WEATHER = re.compile(
    r"^(?P<lead>[-+]|VC|RE)?(?P<desc>(?:MI|PR|BC|DR|BL|SH|TS|FZ)*)"
    r"(?P<what>(?:DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PO|SQ|FC|SS|DS)*)$"
)
_CB_CLOUD = re.compile(r"^(?:FEW|SCT|BKN|OVC)\d{3}CB$")
_CB_REMARK = re.compile(r"^CB(?:-|,|$)")
_WIND_SHEAR = re.compile(r"^WS(?:\d{3}/.*|)$")
_VIS_M = re.compile(r"^\d{4}(?:N|NE|E|SE|S|SW|W|NW)?$")
_CEILING = re.compile(r"^(?:BKN|OVC|VV)(\d{3})(?:CB|TCU)?$")

#: What each phenomenon is called in a summary. Order matters only for ``thunder``.
WORDS: dict[str, re.Pattern[str]] = {
    "thunderstorm": re.compile(
        r"\b(?:thunder(?:storms?|showers?|y)?|lightning)\b", re.I
    ),
    "cumulonimbus": re.compile(
        r"\b(?:cumulonimbus|cb|thunderclouds?|thunderheads?)\b", re.I
    ),
    "hail": re.compile(r"\bhail\w*", re.I),
    "squall": re.compile(r"\bsquall\w*", re.I),
    "funnel cloud": re.compile(r"\b(?:funnel\s+clouds?|waterspouts?|tornado\w*)", re.I),
    "fog": re.compile(r"\bfog\w*", re.I),
    "volcanic ash": re.compile(r"\bvolcanic\s+ash\b", re.I),
    "wind shear": re.compile(r"\bwind\s*shear\b", re.I),
    "heavy": re.compile(r"\b(?:heavy|intense|torrential|severe)\b", re.I),
    "low visibility": re.compile(
        r"\b(?:low|poor|reduced|limited|restricted|bad)\s+visibility\b"
        r"|\bvisibility\b[^.;]{0,30}\b(?:low|poor|reduced|limited|restricted|below)\b"
        r"|\b(?:fog\w*|mist\w*)\b",
        re.I,
    ),
    "low ceiling": re.compile(
        r"\b(?:low|lowest)\s+(?:cloud\w*|ceiling)\b|\bceiling\b"
        r"|\b(?:overcast|broken|vertical\s+visibility|obscured)\b",
        re.I,
    ),
}

#: The hazards a summary must not name without the reports stating them.
CLAIMABLE = (
    "thunderstorm",
    "cumulonimbus",
    "hail",
    "squall",
    "funnel cloud",
    "fog",
    "volcanic ash",
    "wind shear",
)

_NEGATION = re.compile(
    r"\b(?:no|not|nil|none|without|free\s+of|clear\s+of|absence\s+of|isn't|aren't"
    r"|neither|nor|never)\b(?:\W+\w+){0,5}\W*$",
    re.I,
)
#: A word after the hazard that says it is not (or no longer) happening.
_NEGATED_AFTER = re.compile(
    r"\b(?:not|never|none|improbable|unlikely|absent|ended|ending|ceased|passed|gone|clearing|cleared"
    r"|no\s+longer|nil)\b|n't\b",
    re.I,
)
_AFTER_BREAK = re.compile(r"[.;,!?\n]|\bbut\b", re.I)
_CLAUSE_BREAK = re.compile(r"[.;:,!?\n]|\bbut\b|\bwith\b|\band\b", re.I)


def _tokens(*reports: str) -> list[str]:
    return [t for report in reports for t in report.upper().replace("=", " ").split()]


def _weather_groups(token: str) -> tuple[str, str, str] | None:
    match = _WEATHER.match(token)
    if match is None or not (match["desc"] or match["what"]):
        return None
    return match["lead"] or "", match["desc"], match["what"]


def stated(*reports: str) -> tuple[set[str], set[str]]:
    """``(present, required)``: phenomena the reports contain, and those a summary must name."""
    present: set[str] = set()
    required: set[str] = set()
    for token in _tokens(*reports):
        found: set[str] = set()
        needed = True
        if groups := _weather_groups(token):
            lead, desc, what = groups
            needed = lead != "RE"  # recent weather backs a mention, is not required
            codes = re.findall("..", what)  # whole two-letter codes, never SGSN as GS
            if "TS" in re.findall("..", desc):
                found.add("thunderstorm")
            for code, name in (
                ("GR", "hail"),
                ("GS", "hail"),
                ("SQ", "squall"),
                ("FC", "funnel cloud"),
                ("VA", "volcanic ash"),
            ):
                if code in codes:
                    found.add(name)
            if "FG" in codes:
                present.add("fog")
            if lead == "+" and needed:
                required.add("heavy")
        if _CB_CLOUD.match(token) or _CB_REMARK.match(token):
            found.add("cumulonimbus")
        if _WIND_SHEAR.match(token):
            found.add("wind shear")
        if _VIS_M.match(token) and int(token[:4]) < LOW_VISIBILITY_M:
            required.add("low visibility")
        if (ceiling := _CEILING.match(token)) and (
            int(ceiling.group(1)) * 100 < LOW_CEILING_FT
        ):
            required.add("low ceiling")
        present |= found
        if needed:
            required |= found
    # Words the report itself uses (remarks in plain language) also back a mention.
    text = " ".join(_tokens(*reports))
    for name in CLAIMABLE:
        if WORDS[name].search(text):
            present.add(name)
    return present, required


def mentions(text: str, name: str) -> bool:
    """Whether ``text`` names the phenomenon in a clause that does not negate it."""
    for match in WORDS[name].finditer(text):
        before = text[: match.start()]
        # Only the clause the mention sits in can negate it.
        breaks = list(_CLAUSE_BREAK.finditer(before))
        clause = before[breaks[-1].end() :] if breaks else before
        after = text[match.end() :]
        if breaks_after := _AFTER_BREAK.search(after):
            after = after[: breaks_after.start()]
        if not _NEGATION.search(clause) and not _NEGATED_AFTER.search(after):
            return True
    return False


def invented(texts: list[str], present: set[str]) -> bool:
    """Whether any text names a hazard that the reports do not state."""
    return any(
        name not in present and mentions(text, name)
        for text in texts
        for name in CLAIMABLE
    )


def omitted(texts: list[str], required: set[str]) -> bool:
    """Whether a significant phenomenon of the reports is named nowhere in the texts."""
    for name in sorted(required):
        # Naming the thunderstorm also covers the cumulonimbus that brings it.
        names = (name, "thunderstorm") if name == "cumulonimbus" else (name,)
        if not any(mentions(text, n) for text in texts for n in names):
            return True
    return False
