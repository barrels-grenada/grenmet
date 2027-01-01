"""The three questions about the parts of a warning, from the table the web apps read too.

``packages/gms/src/warning-parts.cases.json`` holds the cases; the web side of the same
table is ``packages/gms/src/warning-parts.test.ts``.
"""

import json
from datetime import datetime
from pathlib import Path
from typing import Any
from uuid import NAMESPACE_URL, UUID, uuid5

import pytest

from src.cap import leading
from src.cap.models import CapInfo
from src.cap.schemas import CapAreaPublic, CapInfoPublic

TABLE = (
    Path(__file__).resolve().parents[5] / "packages/gms/src/warning-parts.cases.json"
)
CASES: list[dict[str, Any]] = json.loads(TABLE.read_text(encoding="utf-8"))["cases"]


def at(clock: str) -> datetime:
    return datetime.fromisoformat(f"2026-10-18T{clock}:00")


def ident(name: str) -> UUID:
    return uuid5(NAMESPACE_URL, name)


def part(row: dict[str, Any], sequence: int) -> CapInfoPublic:
    info = CapInfoPublic(
        id=ident(row["id"]),
        sequence=sequence,
        event="Heavy rain",
        headline=row["id"],
        description="Made up.",
        language=row.get("language", "en"),
        severity=row["severity"],
        effective=f"2026-10-18T{row['from']}:00Z" if "from" in row else None,
        expires=f"2026-10-18T{row['until']}:00Z" if "until" in row else None,
        areas=[
            CapAreaPublic(id=ident(f"{row['id']} {name}"), sequence=n, area_desc=name)
            for n, name in enumerate(row["areas"])
        ],
    )
    # Old rows can hold null where the schema now has a list.
    info.response_types = row.get("responses", [])
    return info


def parts(rows: list[dict[str, Any]]) -> list[CapInfoPublic]:
    return [part(row, sequence) for sequence, row in enumerate(rows)]


def name(info: CapInfoPublic | None) -> str | None:
    return info.headline if info else None


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_each_question_has_its_own_answer(case: dict[str, Any]) -> None:
    now = at(case["now"])
    infos = parts(case["parts"])
    told = leading.part_to_tell(infos, now)

    assert name(leading.part_in_effect(infos, now)) == case["inEffect"]
    assert name(told) == case["toTell"]
    assert name(leading.part_withdrawn(infos, now)) == case["withdrawn"]
    others = [name(p) for p in leading.other_parts(infos, told, now)]
    assert others == case["others"]


def test_a_warning_without_parts_has_no_answer() -> None:
    now = at("14:00")
    assert leading.part_in_effect([], now) is None
    assert leading.part_to_tell([], now) is None
    assert leading.part_withdrawn([], now) is None
    assert leading.other_parts([], None, now) == []


@pytest.mark.parametrize(
    ("onset", "shown"),
    [
        ("11:59:59", False),
        ("12:00:45", False),
        ("12:01:00", True),
    ],
)
def test_expected_from_uses_the_issue_minute_with_an_earlier_effective_time(
    onset: str, shown: bool
) -> None:
    start = datetime.fromisoformat(f"2026-10-18T{onset}")
    info = CapInfo(effective=at("11:00"), onset=start, response_types=[])

    assert leading.expected_from(info, at("12:00")) == (start if shown else None)


def test_a_stored_part_without_response_types_is_read() -> None:
    """The database lets the column be null; the mail and push jobs read such rows."""
    stored = CapInfo(headline="Old row", language="en", severity="Severe", sequence=0)
    stored.response_types = None  # type: ignore[assignment]
    assert leading.part_to_tell([stored], at("14:00")) is stored
