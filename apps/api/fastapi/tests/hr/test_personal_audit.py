"""Whose value is it in the audit trail of a record that moved (``redact_while_held``)."""

import uuid
from typing import Any

import pytest

from src.hr.personal_audit import redact_while_held

A, B, C = (uuid.UUID(int=n) for n in (1, 2, 3))
GONE = "[redacted]"
Trail = list[list[tuple[str, Any, Any]]]


def _after(trail: Trail, person: uuid.UUID, holder: uuid.UUID | None) -> list[Any]:
    """``(old, new)`` of the phone in every row, once the person's values are cleared."""
    rows = [
        (
            uuid.UUID(int=100 + n),
            [{"field": field, "old": old, "new": new} for field, old, new in changes],
        )
        for n, changes in enumerate(trail)
    ]
    changed = dict(
        redact_while_held(
            rows,
            person=person,
            holder=holder,
            goes=lambda field, _value: field == "phone",
        )
    )
    return [
        (change["old"], change["new"])
        for entry_id, changes in rows
        for change in changed.get(entry_id, changes)
        if change["field"] == "phone"
    ]


def _moves(*holders: uuid.UUID) -> Trail:
    """One row for each holder in turn; the phone is "1", "2", "3" and so on."""
    trail: Trail = []
    before, phone_before = None, None
    for n, holder in enumerate(holders, start=1):
        trail.append(
            [("phone", phone_before, str(n)), ("user_id", before, str(holder))]
        )
        before, phone_before = str(holder), str(n)
    return trail


@pytest.mark.parametrize(
    ("person", "phones"),
    [
        (A, [(None, GONE), (GONE, "2"), ("2", "3")]),
        (B, [(None, "1"), ("1", GONE), (GONE, "3")]),
        (C, [(None, "1"), ("1", "2"), ("2", GONE)]),
    ],
)
def test_several_moves(person: uuid.UUID, phones: list[Any]) -> None:
    assert _after(_moves(A, B, C), person, C) == phones


@pytest.mark.parametrize(
    ("person", "phones"),
    [
        (A, [(None, GONE), (GONE, "2"), ("2", GONE)]),
        (B, [(None, "1"), ("1", GONE), (GONE, "3")]),
    ],
)
def test_a_move_there_and_back(person: uuid.UUID, phones: list[Any]) -> None:
    assert _after(_moves(A, B, A), person, A) == phones


@pytest.mark.parametrize(
    ("holder", "phones"),
    [(A, [(GONE, GONE)]), (B, [("1", "2")]), (None, [("1", "2")])],
)
def test_a_trail_that_names_no_holder(
    holder: uuid.UUID | None, phones: list[Any]
) -> None:
    """The record is older than its trail: who holds it today decides, and when the record
    is gone too, nothing is taken."""
    assert _after([[("phone", "1", "2")]], A, holder) == phones
