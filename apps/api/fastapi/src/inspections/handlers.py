"""Consumer of ``workorders.order_changed``: what the finding shows of its order.

A handler never commits (``src/integration_events.py``). Only newer news of the
current request changes the order shown. Newer news of the request a finding was
reopened on can still name the repairer. A refusal or a cancelled order puts the
finding back to open, so it can be asked for again.
"""

import uuid

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.auth import account_deletion
from src.integration_events import IntegrationEvent
from src.organisations import grants

from . import findings
from .messages import (
    CANCELLED_STATUS,
    DONE_STATUSES,
    FINDING_KIND,
    REFUSED_STATUS,
    WorkOrderChanged,
)
from .models import Finding, FindingStatus
from .transitions import move_finding

#: After these nobody repairs any more, or who did is known.
_ENDED = DONE_STATUSES | {CANCELLED_STATUS, REFUSED_STATUS}


async def work_order_changed(session: AsyncSession, event: IntegrationEvent) -> None:
    try:
        payload = WorkOrderChanged.model_validate(event.data.model_dump(mode="json"))
    except ValidationError:
        # ``from None``: a validation error quotes the payload (ADR-0037).
        raise outbox.TerminalFailure(f"{event.name} is not valid") from None
    if payload.source_kind != FINDING_KIND:
        return
    organisation_id = event.organisation_id
    if organisation_id is None or payload.organisation_id != organisation_id:
        raise outbox.TerminalFailure(f"{event.name} needs one organisation")
    if payload.status == CANCELLED_STATUS and payload.completions:
        payload.repaired_by = payload.completions[-1].by
    assignee = payload.assigned_to
    if assignee is not None:
        # Deletion takes this lock before clearing findings. Whichever runs last
        # either clears the assignment or sees that the account is gone.
        await grants.hold_accounts(session, assignee)
        if not await account_deletion.account_exists(session, assignee):
            payload.assigned_to = None
    finding = await session.scalar(
        select(Finding)
        .where(
            Finding.id == payload.source_id,
            Finding.organisation_id == organisation_id,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if finding is None:
        raise outbox.TerminalFailure("work order news names no finding here")
    if payload.request_id != finding.work_order_request_id:
        await _late(session, finding, payload)
        return
    if payload.status == REFUSED_STATUS:
        _refused(finding, payload.reason)
    else:
        await _changed(session, finding, payload)


async def _late(
    session: AsyncSession, finding: Finding, payload: WorkOrderChanged
) -> None:
    unheard = payload.request_id == finding.work_order_unheard_id
    previous = payload.request_id == finding.previous_order_request_id
    closed_on_it = (unheard or previous) and finding.work_order_request_id is None
    version = payload.version
    stored = finding.previous_order_version
    if (
        (unheard or previous)
        and (payload.repaired_by is not None or payload.status == CANCELLED_STATUS)
        and version is not None
        and (not previous or stored is None or version > stored)
        and finding.work_order_version is None
        and (closed_on_it or not finding.repairer_unknown)
    ):
        finding.previous_order_request_id = payload.request_id
        finding.previous_order_version = version
        if payload.repaired_by is not None:
            _repaired(finding, payload.repaired_by)
    if (
        unheard
        and closed_on_it
        and finding.status == FindingStatus.SOLVED.value
        and version is not None
        and payload.status != CANCELLED_STATUS
    ):
        await findings.tell_solved(
            session, finding, again=f"{payload.request_id}:{version}"
        )
    if unheard and payload.status in _ENDED:
        finding.work_order_unheard_id = None


def _repaired(finding: Finding, by: uuid.UUID) -> None:
    finding.work_order_repaired_by = by
    finding.repairer_unknown = False


def _refused(finding: Finding, reason: str | None) -> None:
    # A refusal that arrives after an order was heard of is old news.
    if finding.work_order_version is not None:
        return
    finding.work_order_status = REFUSED_STATUS
    finding.work_order_reason = reason
    if finding.status == FindingStatus.WORK_ORDERED.value:
        move_finding(finding, FindingStatus.OPEN)


async def _changed(
    session: AsyncSession, finding: Finding, payload: WorkOrderChanged
) -> None:
    if finding.work_order_id not in (None, payload.order_id):
        return
    stored, before = finding.work_order_version, finding.work_order_status
    if stored is not None and (payload.version or 0) <= stored:
        return
    finding.work_order_id = payload.order_id
    finding.work_order_number = (
        None if payload.order_number is None else str(payload.order_number)[:40]
    )
    finding.work_order_status = payload.status
    finding.work_order_version = payload.version
    finding.work_order_reason = payload.reason
    if payload.repaired_by is not None:
        _repaired(finding, payload.repaired_by)
    finding.work_order_assigned_to = payload.assigned_to
    finding.work_order_team = payload.team
    if payload.status == CANCELLED_STATUS:
        findings.nobody_has_the_order(finding)
        finding.work_order_id = None
        finding.work_order_number = None
        if finding.status == FindingStatus.WORK_ORDERED.value:
            move_finding(finding, FindingStatus.OPEN)
        return
    if finding.status == FindingStatus.OPEN.value:
        move_finding(finding, FindingStatus.WORK_ORDERED)
    # News can arrive out of order. After a gap the order may have been closed, and
    # deaf, without a word here; it leaves out what it knows already.
    working = payload.status not in DONE_STATUSES
    gap = stored is not None and (payload.version or 0) > stored + 1
    if stored is not None and not gap and not (before in DONE_STATUSES and working):
        return
    # What happened to the finding while no order heard of it.
    again = f"{finding.work_order_request_id}:{payload.version}"
    if finding.status == FindingStatus.ACCEPTED.value:
        await findings.tell_accepted(session, finding, again=again)
    elif finding.status == FindingStatus.SOLVED.value and (stored is None or working):
        await findings.tell_solved(session, finding, again=again)
    elif finding.work_order_changes and finding.status in findings.UNSOLVED:
        await findings.tell_the_order(session, finding, again=again)
