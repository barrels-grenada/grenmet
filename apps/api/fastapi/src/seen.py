"""A save names what its page showed, so nobody undoes a change they never saw.

Used where two people may change different fields of one record: only a field that both
changed is refused.
"""

from collections.abc import Mapping
from typing import Any


def _plain(value: Any) -> Any:
    """Spaces and line ends as a form sends them are no change; empty is no value."""
    return " ".join(value.split()) or None if isinstance(value, str) else value


def same(one: Any, other: Any) -> bool:
    return bool(_plain(one) == _plain(other))


def overtaken(
    now: Mapping[str, Any], seen: Mapping[str, Any], wanted: Mapping[str, Any]
) -> list[str]:
    """The fields to change that are neither as the page showed them nor as wanted."""
    return [
        field
        for field, value in wanted.items()
        if not same(value, seen[field])
        and not same(now[field], seen[field])
        and not same(now[field], value)
    ]


def changes(
    now: Mapping[str, Any], seen: Mapping[str, Any], wanted: Mapping[str, Any]
) -> dict[str, Any]:
    """What to write: the fields the person changed, unless they are so already.

    A change of spaces only passes ``overtaken``, so it never replaces a newer value."""
    return {
        field: value
        for field, value in wanted.items()
        if value != seen[field]
        and value != now[field]
        and not (same(value, seen[field]) and not same(now[field], seen[field]))
    }
