"""Which columns of the main database can hold a value about a person.

Used by ``test_personal_data_guard.py``. It reads the mapped models only. A column
matches when its type can carry a value (text, character, JSON, bytes, date, network
address) and its name says it may be about a person or holds free text. Links to an
account or a contact are not values and do not match.
"""

import re
from collections import defaultdict
from typing import Any

from sqlalchemy import Column
from sqlalchemy.dialects.postgresql import ARRAY, INET
from sqlalchemy.types import JSON, Date, LargeBinary, String, Text

from src.model_registry import import_all_models
from src.orm import Base

PERSON = re.compile(
    r"(^|_)(name|first_name|last_name|full_name|email|phone|address|line_1|line_2|town|parish|city"
    r"|postal|birth|gender|nationality|ip|user_agent|recipient|sender|contact|whatsapp|handle|bio"
    r"|headline|photo|avatar|signature|signed|emergency|plate|badge|passport|username|display"
    r"|alias|title|image|interests|nickname|subject|visitor|host|escort|officer|representative"
    r"|contacts|typed_name)(_|$)",
    re.I,
)
FREE = re.compile(
    r"(^|_)(note|notes|comment|comments|message|body|reason|description|details|text|remarks?"
    r"|payload|changes|snapshot|answers|data|meta|metadata|props|context|content|summary"
    r"|reply|response|caption|alt|pdf|raw|html|statement|params)(_|$)"
    # What somebody reported or did, as in the staff tickets.
    r"|^what$",
    re.I,
)
#: Free text whose name says nothing: as a pattern it would match many tables.
NAMED = frozenset({"staff_tickets.ticket.place"})
#: Columns whose name says nothing, and that still hold somebody's words or say something
#: about a person. Named one by one, so the patterns stay narrow.
ALSO: dict[str, tuple[str, ...]] = {
    "staff_push_subscription": ("endpoint", "p256dh", "auth"),
    "guarding.patrol": ("points",),
    "guarding.report": ("action_taken", "outcome", "closed_alone", "place"),
    "guarding.shift": ("accepted_alone",),
    "guarding.workplace": ("airport",),
}
#: Columns of these types hold a value; a UUID or integer link does not.
VALUE_TYPES = (String, Text, JSON, LargeBinary, Date, INET)


def _carries_value(column: Column[Any]) -> bool:
    kind = column.type
    if isinstance(kind, VALUE_TYPES):
        return True
    # A list of text is a value too (``events.member_profiles.interests``).
    if isinstance(kind, ARRAY) and isinstance(kind.item_type, (String, Text)):
        return True
    return "JSON" in type(kind).__name__.upper() or "Encrypted" in type(kind).__name__


def person_columns() -> dict[str, list[str]]:
    """``{"schema.table": ["column", ...]}`` for every matching column."""
    import_all_models()
    found: dict[str, list[str]] = defaultdict(list)
    for table in Base.metadata.sorted_tables:
        for column in table.columns:
            if column.foreign_keys or not _carries_value(column):
                continue
            if (
                PERSON.search(column.name)
                or FREE.search(column.name)
                or f"{table.fullname}.{column.name}" in NAMED
                or column.name in ALSO.get(table.fullname, ())
            ):
                found[table.fullname].append(column.name)
    return dict(found)


def value_columns(table: str) -> list[str]:
    """Every column of a table that can carry words, a date or a file, whatever its name."""
    import_all_models()
    return [
        column.name
        for column in Base.metadata.tables[table].columns
        if not column.foreign_keys and _carries_value(column)
    ]


def unplaced(
    columns: list[str], person: tuple[str, ...], not_personal: tuple[str, ...]
) -> list[str]:
    """Columns that are in neither list. For a table whose row is about a person, no
    pattern decides: a column nobody placed is a column nobody thought about."""
    return sorted(set(columns) - set(person) - set(not_personal))
