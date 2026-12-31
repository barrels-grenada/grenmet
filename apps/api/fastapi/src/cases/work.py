"""What waits for one person over all open cases of a programme (route ``/work``).

A decision counts only when the person holds its key and the rules of ``service.py``
would let them take it, so nobody is told to decide on their own work.
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy import (
    ColumnElement,
    Row,
    Select,
    String,
    and_,
    cast,
    func,
    null,
    or_,
    select,
    true,
    union_all,
)
from sqlalchemy.ext.asyncio import AsyncSession

from . import service
from .models import (
    Case,
    CaseAction,
    CaseActionStatus,
    CaseInvestigation,
    CaseRiskBand,
    CaseRiskKind,
    CaseStatus,
    InvestigationStatus,
    Programme,
)
from .schemas import CaseWaitingKind

#: Rows shown per kind; the count is always complete.
SHOWN = 20


@dataclass(frozen=True)
class WaitingGroup:
    kind: str
    count: int
    #: ``case_id``, ``reference``, ``title``, ``action_id``, ``action_title``, ``due_date``.
    rows: Sequence[Row[Any]]


@dataclass(frozen=True)
class Work:
    open_cases: int
    late_actions: int
    groups: Sequence[WaitingGroup]


def _on_action(kind: CaseWaitingKind, *where: ColumnElement[bool]) -> Select[Any]:
    return (
        select(
            cast(kind.value, String).label("kind"),
            Case.id.label("case_id"),
            Case.reference.label("reference"),
            Case.title.label("title"),
            CaseAction.id.label("action_id"),
            CaseAction.title.label("action_title"),
            CaseAction.due_date.label("due_date"),
            Case.created_at.label("created_at"),
        )
        .select_from(Case)
        .join(CaseAction, CaseAction.case_id == Case.id)
        .where(*where)
    )


def _on_case(kind: CaseWaitingKind) -> Select[Any]:
    return select(
        cast(kind.value, String).label("kind"),
        Case.id.label("case_id"),
        Case.reference.label("reference"),
        Case.title.label("title"),
        cast(null(), String).label("action_id"),
        cast(null(), String).label("action_title"),
        cast(null(), CaseAction.due_date.type).label("due_date"),
        Case.created_at.label("created_at"),
    ).select_from(Case)


def _waiting(viewer: service.Viewer, is_open: ColumnElement[bool]) -> list[Select[Any]]:
    me: uuid.UUID = viewer.user_id
    # The owner is responsible for the work whatever their keys are.
    found = [
        _on_action(
            CaseWaitingKind.OWN_ACTION,
            is_open,
            CaseAction.owner_user_id == me,
            CaseAction.status == CaseActionStatus.OPEN.value,
        )
    ]
    with_investigation = CaseInvestigation.case_id == Case.id
    if "cases.write" in viewer.keys:
        found.append(
            _on_case(CaseWaitingKind.RETURNED)
            .join(CaseInvestigation, with_investigation)
            .where(
                is_open,
                CaseInvestigation.status == InvestigationStatus.DRAFT.value,
                CaseInvestigation.return_reason.is_not(None),
                CaseInvestigation.submitted_by == me,
            )
        )
    if service.DECIDE_KEY in viewer.keys:
        # service.may_decide
        found.append(
            _on_case(CaseWaitingKind.APPROVE)
            .join(CaseInvestigation, with_investigation)
            .where(
                is_open,
                Case.status == CaseStatus.INVESTIGATING.value,
                CaseInvestigation.status == InvestigationStatus.SUBMITTED.value,
                CaseInvestigation.created_by != me,
                CaseInvestigation.submitted_by != me,
                ~CaseInvestigation.editor_ids.contains([str(me)]),
            )
        )
    if "risk.accept" in viewer.keys:
        # Only a rating that still stands: rated again, or opened again since, means
        # that accepting the older one would not help the case to close. A newer
        # rating before the measures replaces it only when it is above acceptable
        # (service._check_may_close).
        newest = service.newest_assessment()
        left = service.newest_assessment(CaseRiskKind.RESIDUAL)
        found.append(
            _on_case(CaseWaitingKind.ACCEPT)
            .join(left, true())
            .join(newest, true())
            .where(
                is_open,
                or_(
                    newest.c.id == left.c.id,
                    newest.c.band == CaseRiskBand.ACCEPTABLE.value,
                ),
                left.c.band == CaseRiskBand.TOLERABLE.value,
                left.c.accepted_at.is_(None),
                left.c.assessed_by != me,
                or_(
                    Case.reopened_at.is_(None),
                    left.c.created_at >= Case.reopened_at,
                ),
            )
        )
    if viewer.keys >= service.VERIFY_KEYS:
        # service.may_verify
        found.append(
            _on_action(
                CaseWaitingKind.VERIFY,
                is_open,
                CaseAction.status == CaseActionStatus.DONE.value,
                CaseAction.done_by.is_not(None),
                CaseAction.owner_user_id != me,
                ~CaseAction.doer_ids.contains([str(me)]),
            )
        )
    return found


async def my_work(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    viewer: service.Viewer,
) -> Work:
    is_open = and_(
        Case.organisation_id == organisation_id,
        Case.programme == programme.value,
        Case.status != CaseStatus.CLOSED.value,
    )
    open_cases = await session.scalar(
        select(func.count()).select_from(Case).where(is_open)
    )
    late_actions = await session.scalar(
        select(func.count())
        .select_from(Case)
        .join(CaseAction, CaseAction.case_id == Case.id)
        .where(is_open, service.is_late())
    )
    each = union_all(*_waiting(viewer, is_open)).subquery()
    numbered = select(
        each,
        func.count().over(partition_by=each.c.kind).label("total"),
        func.row_number()
        .over(
            partition_by=each.c.kind,
            order_by=(
                each.c.due_date,
                each.c.created_at,
                each.c.case_id,
                each.c.action_id,
            ),
        )
        .label("place"),
    ).subquery()
    rows = (
        await session.execute(
            select(numbered).where(numbered.c.place <= SHOWN).order_by(numbered.c.place)
        )
    ).all()
    by_kind = {
        kind.value: [row for row in rows if row.kind == kind.value]
        for kind in CaseWaitingKind
    }
    groups = [
        WaitingGroup(kind=kind, count=mine[0].total, rows=mine)
        for kind, mine in by_kind.items()
        if mine
    ]
    return Work(int(open_cases or 0), int(late_actions or 0), groups)
