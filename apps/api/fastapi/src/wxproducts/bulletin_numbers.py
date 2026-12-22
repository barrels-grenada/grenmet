"""Compare a preview with the published alerts of the same kind."""

from collections.abc import Iterable, Mapping
from datetime import datetime, timedelta
from typing import NamedTuple
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.product_values import local_time, number

from .filenames import PRODUCT_TITLES
from .models import AuthoredProduct


class NumberCheck(NamedTuple):
    expected: int
    warnings: list[str]


def check_numbers(
    kind: str,
    values: dict[str, str],
    others: Iterable[Mapping[str, str | None]],
) -> NumberCheck:
    """Count by issue time. Check for reuse across the whole validity period."""
    try:
        issued = local_time(values["issuedAt"])
        start = max(issued, local_time(values["validFrom"]))
        end = local_time(values["validTo"])
    except KeyError, ValueError:
        return NumberCheck(1, [])

    entered = values.get("bulletinNumber", "").strip()
    entered_number = number(entered)
    previous = None
    duplicate = None
    for other in others:
        try:
            at = local_time(other.get("issuedAt") or "")
            until = local_time(other.get("validTo") or "")
        except ValueError:
            continue
        label = (other.get("bulletinNumber") or "").strip()
        if at <= issued and (previous is None or at > previous[0]):
            previous = (at, until, other)
        if (
            not entered
            or not label
            or (entered != label and entered_number != number(label))
        ):
            continue
        try:
            valid_from = other.get("validFrom")
            since = local_time(valid_from) if valid_from else at
        except ValueError:
            continue
        if max(start, at, since) < min(end, until) and (
            duplicate is None or at > duplicate[0]
        ):
            duplicate = (at, other)

    warnings = []
    expected = 1
    if previous is not None:
        at, until, other = previous
        notice = (other.get("notice") or "").strip()
        last = number(other.get("bulletinNumber") or "")
        if notice != "All clear" and until >= issued and last.is_integer() and last > 0:
            expected = int(last) + 1
            if entered_number != expected:
                title = PRODUCT_TITLES[kind].removesuffix(" Bulletin")
                if duplicate is not None and duplicate[1] is other:
                    reason = (
                        f"Number {entered} is already used by the {title} bulletin "
                        f"issued {at:%-d %b %Y %H:%M}."
                    )
                    duplicate = None
                else:
                    reason = (
                        f"{title} bulletin {int(last)}, issued {at:%-d %b %Y %H:%M}, "
                        "is still in force."
                    )
                warnings.append(f"{reason} This one should be number {expected}.")
    if duplicate is not None:
        warnings.append(
            f"Number {entered} is already used by the bulletin issued "
            f"{duplicate[0]:%-d %b %Y %H:%M}."
        )
    return NumberCheck(expected, warnings)


async def preview_warnings(
    session: AsyncSession,
    kind: str,
    values: dict[str, str],
    issued: datetime,
    exclude_id: UUID | None,
) -> list[str]:
    published = AuthoredProduct.published["values"]
    at = published["issuedAt"].astext
    try:
        lower = (issued - timedelta(days=30)).isoformat(timespec="minutes")[:16]
    except OverflowError:
        lower = "0001-01-01T00:00"
    upper = (issued + timedelta(days=7)).isoformat(timespec="minutes")[:16]
    # Local times sort as text. A bad date in an old snapshot cannot fail a cast.
    statement = select(
        at.label("issuedAt"),
        published["validFrom"].astext.label("validFrom"),
        published["validTo"].astext.label("validTo"),
        published["notice"].astext.label("notice"),
        published["bulletinNumber"].astext.label("bulletinNumber"),
    ).where(
        AuthoredProduct.kind == kind,
        AuthoredProduct.published.is_not(None),
        at.between(lower, upper),
    )
    if exclude_id is not None:
        statement = statement.where(AuthoredProduct.id != exclude_id)
    rows = await session.execute(
        statement.order_by(at.desc(), AuthoredProduct.id.desc()).limit(200)
    )
    return check_numbers(kind, values, (row._asdict() for row in rows)).warnings
