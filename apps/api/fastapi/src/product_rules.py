"""Per-kind validation and schedule rules a product module installs (#3001).

wxproducts validates and stores every weather product. A product module that owns
one kind's rules (``climate_bulletins``) registers them here from its manifest's
``registrations``; wxproducts asks this module without knowing who answers, so
the two never import each other (same shape as ``src/sheet_renderers.py``).

Plain data in, plain data out. A kind in wxproducts' ``MODULE_KINDS`` with no
registered rules is refused by wxproducts, never saved unchecked.
"""

from collections.abc import Callable
from dataclasses import dataclass

#: ``(values)`` after wxproducts' common stamping to the values with the kind's
#: schedule and dropped legacy keys applied.
Normalize = Callable[[dict[str, str]], dict[str, str]]
#: ``(values, publish=..., issue=..., labels=...)`` to error messages. ``issue``
#: is the issue time as epoch seconds (NaN when unreadable); ``labels`` maps each
#: field key of the kind to its label.
Errors = Callable[..., list[str]]


@dataclass(frozen=True)
class KindRules:
    normalize: Normalize
    errors: Errors
    #: Long free-text (textarea) fields may contain the word "example" when
    #: publishing: ordinary prose, not placeholder wording.
    prose_may_say_example: bool = False


_rules: dict[str, KindRules] = {}


def register(kind: str, rules: KindRules) -> None:
    """Install the one rule set of ``kind``; a second, different one is an error."""
    if _rules.get(kind, rules) != rules:
        raise ValueError(f"Product kind {kind!r} already has rules")
    _rules[kind] = rules


def rules(kind: str) -> KindRules | None:
    return _rules.get(kind)
