"""Compare a preview with the published alerts of the same kind.

Advice only: nothing here may stop an alert. The desk offers its number by the same
rule (``proposeBulletinNumber`` in ``packages/gms/src/products.ts``); both read
``bulletin-number-cases.json``.
"""

import logging
from asyncio import timeout
from collections.abc import Iterable, Mapping
from datetime import datetime
from typing import Any, NamedTuple
from uuid import UUID

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.product_values import local_time, number

from .filenames import PRODUCT_TITLES
from .models import AuthoredProduct

logger = logging.getLogger(__name__)

LAST_ALERTS = 20
ALL_CLEAR = "All clear"
# The desk stops waiting for a preview after 15 seconds.
CHECK_SECONDS = 5
NOT_CHECKED = (
    "The number could not be checked. Compare it with the last alert yourself."
)


class NumberCheck(NamedTuple):
    expected: int
    warnings: list[str]


class Issue(NamedTuple):
    at: datetime
    # Two alerts of the same minute: the one saved last is the later one.
    saved: Any
    id: str
    until: datetime
    label: str
    clear: bool
    system: str

    def named(self, title: str) -> str:
        system = f" ({self.system})" if self.system else ""
        return f"{title} bulletin {self.label}{system}"

    @property
    def issued(self) -> str:
        return f"{self.at:%-d %b %Y %H:%M}"


def _issues(others: Iterable[Mapping[str, Any]]) -> list[Issue]:
    """The readable alerts, oldest first."""
    found = []
    for other in others:
        try:
            at = local_time(other.get("issuedAt") or "")
            until = local_time(other.get("validTo") or "")
        except ValueError:
            continue
        found.append(
            Issue(
                at,
                other.get("updatedAt") or "",
                str(other.get("id") or ""),
                until,
                (other.get("bulletinNumber") or "").strip(),
                (other.get("notice") or "").strip() == ALL_CLEAR,
                (other.get("systemName") or "").strip(),
            )
        )
    return sorted(found, key=lambda issue: issue[:3])


def _same_event(
    issues: list[Issue], issued: datetime, end: datetime
) -> tuple[Issue | None, list[Issue]]:
    """The alert before this one, and every alert whose number is in use beside it."""
    earlier: list[Issue] = []
    for issue in issues:
        if issue.at <= issued:
            # The count starts again after an All clear.
            earlier = [] if issue.clear else [*earlier, issue]
    used = [issue for issue in earlier if issue.until >= issued]
    for issue in issues:
        if issue.at <= issued:
            continue
        if issue.at > end:
            break
        used.append(issue)
        if issue.clear:
            break
        end = max(end, issue.until)
    return (earlier[-1] if earlier else None), used


def check_numbers(
    kind: str,
    values: dict[str, str],
    others: Iterable[Mapping[str, Any]],
) -> NumberCheck:
    """The next free number of the event, and what is odd about the entered one."""
    try:
        issued = local_time(values["issuedAt"])
        end = local_time(values["validTo"])
    except KeyError, ValueError:
        return NumberCheck(1, [])

    previous, used = _same_event(_issues(others), issued, end)
    last = number(previous.label) if previous and previous.until >= issued else 0
    counting = last.is_integer() and last > 0
    expected = int(last) + 1 if counting else 1
    taken = {number(issue.label) for issue in used if issue.label}
    while expected in taken:
        expected += 1

    entered = values.get("bulletinNumber", "").strip()
    entered_number = number(entered) if entered else None
    title = PRODUCT_TITLES[kind].removesuffix(" Bulletin")
    advice = f"This one should be number {expected}."
    for issue in reversed(used):
        if issue.label and (
            issue.label == entered or number(issue.label) == entered_number
        ):
            return NumberCheck(
                expected,
                [
                    f"Number {entered} is already used: "
                    f"{issue.named(title)} was issued {issue.issued}. {advice}"
                ],
            )
    if counting and previous and entered_number != expected:
        return NumberCheck(
            expected,
            [
                f"The last one, {previous.named(title)}, was issued "
                f"{previous.issued}. {advice}"
            ],
        )
    return NumberCheck(expected, [])


async def _published(
    session: AsyncSession, kind: str, issued: str, exclude_id: UUID | None
) -> list[Mapping[str, Any]]:
    published = AuthoredProduct.published["values"]
    at = published["issuedAt"].astext
    until = published["validTo"].astext
    notice = published["notice"].astext
    others = [AuthoredProduct.kind == kind, AuthoredProduct.published.is_not(None)]
    if exclude_id is not None:
        others.append(AuthoredProduct.id != exclude_id)
    # The count needs the last alert and the last All clear; the others stand in for
    # unreadable ones. Local times sort as text, so a bad date cannot fail a cast.
    last = (
        select(AuthoredProduct.id)
        .where(*others, at <= issued)
        .order_by(
            at.desc(), AuthoredProduct.updated_at.desc(), AuthoredProduct.id.desc()
        )
        .limit(LAST_ALERTS)
    )
    clears = last.where(func.btrim(notice) == ALL_CLEAR)
    rows = await session.execute(
        select(
            AuthoredProduct.id.label("id"),
            AuthoredProduct.updated_at.label("updatedAt"),
            at.label("issuedAt"),
            until.label("validTo"),
            notice.label("notice"),
            published["bulletinNumber"].astext.label("bulletinNumber"),
            published["systemName"].astext.label("systemName"),
        ).where(
            *others,
            # An alert still running counts whenever it was issued, and none is cut.
            or_(
                AuthoredProduct.id.in_(last),
                AuthoredProduct.id.in_(clears),
                until >= issued,
            ),
        )
    )
    return [row._asdict() for row in rows]


async def preview_warnings(
    session: AsyncSession | None,
    kind: str,
    values: dict[str, str],
    exclude_id: UUID | None,
) -> list[str]:
    """What the forecaster should know about the number. Never raises: it is advice."""
    if session is None:
        return [NOT_CHECKED]
    try:
        async with timeout(CHECK_SECONDS):
            others = await _published(
                session, kind, values.get("issuedAt", ""), exclude_id
            )
        return check_numbers(kind, values, others).warnings
    except Exception:
        logger.exception("The bulletin number could not be checked")
        return [NOT_CHECKED]
