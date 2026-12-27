"""What a save may write when two people had the same page open."""

import pytest

from src import seen


@pytest.mark.parametrize(
    ("now", "shown", "wanted", "written"),
    [
        ("Hangar 1", "Hangar 1", "Hangar 2", {"place": "Hangar 2"}),
        ("Hangar 1", "Hangar 1", "Hangar 1", {}),
        # Only spaces were changed: written while nobody else changed the text.
        ("Hangar  1", "Hangar  1", "Hangar 1", {"place": "Hangar 1"}),
        # Somebody else did, so the newer text stays.
        ("Tower", "Hangar  1", "Hangar 1", {}),
        ("Tower", "Hangar\r\n1", "Hangar\n1", {}),
    ],
)
def test_a_change_of_spaces_never_replaces_a_newer_value(
    now: str, shown: str, wanted: str, written: dict[str, str]
) -> None:
    values = ({"place": now}, {"place": shown}, {"place": wanted})
    assert seen.overtaken(*values) == []
    assert seen.changes(*values) == written


def test_two_different_changes_of_one_field_are_refused() -> None:
    values = ({"place": "Tower"}, {"place": "Hangar 1"}, {"place": "Hangar 2"})
    assert seen.overtaken(*values) == ["place"]
