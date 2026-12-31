"""Readable text on Security forms, measured in Unicode code points."""

import pytest
from pydantic import TypeAdapter, ValidationError

from src.guarding import schemas as s


@pytest.mark.parametrize(
    ("field", "limit"),
    [
        (s.Name, 80),
        (s.Place, 120),
        (s.Reason, 500),
        (s.DutyNote, 1000),
        (s.ShiftNote, 2000),
        (s.LongText, 5000),
    ],
)
def test_readable_text(field: type[str], limit: int) -> None:
    adapter = TypeAdapter(field)
    for text in ("", "   ", "...", "\u115f\u3164", "A\0", "a" * (limit + 1)):
        with pytest.raises(ValidationError):
            adapter.validate_python(text)
    for text in ("文", "١", "𐐀" * limit):
        assert adapter.validate_python(text) == text
    assert "letter or" in adapter.json_schema()["description"]
