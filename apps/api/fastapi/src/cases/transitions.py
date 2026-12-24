"""The moves of the two case-engine status columns (ADR-0069). Every status write
is here.

Case: reported, assessing, investigating, actions, monitoring, closed. A case
moves forward, may skip the investigation, may go back from monitoring to actions,
and may close from any stage (the rules for closing are checked in
``service.py``). A closed case reopens into assessing. Action: open, done,
verified; a done or verified action can be sent back to open. Investigation:
draft, submitted, approved, not_needed. A reopened case returns its investigation
to draft (from any of the other three).
"""

import uuid

from src.utils.datetime import utc_now

from .exceptions import CaseConflictError
from .hazard_models import (
    ControlStatus,
    Hazard,
    HazardControl,
    HazardStatus,
    PublicReport,
    ReportStatus,
)
from .models import (
    Case,
    CaseAction,
    CaseActionStatus,
    CaseInvestigation,
    CaseStatus,
    InvestigationStatus,
)

_S = CaseStatus
CASE_TRANSITIONS: dict[str, frozenset[str]] = {
    _S.REPORTED.value: frozenset({_S.ASSESSING.value, _S.CLOSED.value}),
    _S.ASSESSING.value: frozenset(
        {_S.INVESTIGATING.value, _S.ACTIONS.value, _S.CLOSED.value}
    ),
    _S.INVESTIGATING.value: frozenset({_S.ACTIONS.value, _S.CLOSED.value}),
    _S.ACTIONS.value: frozenset({_S.MONITORING.value, _S.CLOSED.value}),
    _S.MONITORING.value: frozenset({_S.ACTIONS.value, _S.CLOSED.value}),
    _S.CLOSED.value: frozenset({_S.ASSESSING.value}),
}

_A = CaseActionStatus
ACTION_TRANSITIONS: dict[str, frozenset[str]] = {
    _A.OPEN.value: frozenset({_A.DONE.value}),
    _A.DONE.value: frozenset({_A.VERIFIED.value, _A.OPEN.value}),
    _A.VERIFIED.value: frozenset({_A.OPEN.value}),
}


def move_case(
    case: Case,
    target: CaseStatus,
    *,
    actor_id: uuid.UUID,
    no_risk: bool = False,
    reason: str | None = None,
) -> None:
    """Move ``case`` to ``target`` and stamp what the move implies."""
    if target.value not in CASE_TRANSITIONS.get(case.status, frozenset()):
        raise CaseConflictError(f"A {case.status} case cannot move to {target.value}")
    if target is CaseStatus.CLOSED:
        case.closed_at = utc_now()
        case.closed_by = actor_id
        case.closed_no_risk = no_risk
        case.close_reason = reason
    elif case.status == CaseStatus.CLOSED.value:
        case.reopened_at = utc_now()
        case.closed_at = None
        case.closed_by = None
        case.closed_no_risk = False
        case.close_reason = None
    case.status = target.value


def involved(action: CaseAction) -> set[str]:
    """Everybody who ever owned the action, by mistake or not, or marked it done."""
    return {
        str(action.owner_user_id),
        *(action.doer_ids or []),
        *(said["user_id"] for said in action.owner_corrections or []),
    }


def _keep_doers(action: CaseAction, *people: str) -> None:
    """Add to ``doer_ids``. A correction holds only while whoever said it has no part
    in the action: after that its person counts as an earlier owner again, until
    somebody else says it."""
    action.doer_ids = sorted({*(action.doer_ids or []), *people})
    said_by = {
        said["user_id"]: said["corrected_by"] for said in action.owner_corrections or []
    }
    lapsed = {person for person, actor in said_by.items() if actor in involved(action)}
    action.doer_ids = sorted({*action.doer_ids, *lapsed})


def change_owner(action: CaseAction, owner_id: uuid.UUID) -> None:
    """``doer_ids`` keeps every owner."""
    earlier = str(action.owner_user_id)
    action.owner_user_id = owner_id
    _keep_doers(action, earlier)


def move_action(
    action: CaseAction, target: CaseActionStatus, *, actor_id: uuid.UUID
) -> None:
    if target.value not in ACTION_TRANSITIONS.get(action.status, frozenset()):
        raise CaseConflictError(
            f"A {action.status} action cannot move to {target.value}"
        )
    now = utc_now()
    if target is CaseActionStatus.DONE:
        action.done_at = now
        action.done_by = actor_id
        worked = {str(actor_id), str(action.owner_user_id)}
        _keep_doers(action, *worked)
        action.worker_ids = sorted({*(action.worker_ids or []), *worked})
    elif target is CaseActionStatus.VERIFIED:
        action.verified_at = now
        action.verified_by = actor_id
    else:
        # Whoever did this work stays in ``worker_ids``, whatever wrote the row.
        worked = {
            str(action.done_by or action.owner_user_id),
            str(action.owner_user_id),
        }
        action.worker_ids = sorted({*(action.worker_ids or []), *worked})
        action.done_at = None
        action.done_by = None
        action.verified_at = None
        action.verified_by = None
    action.status = target.value


_H = HazardStatus
#: A hazard is open or retired; retiring and reopening both need a reason.
HAZARD_TRANSITIONS: dict[str, frozenset[str]] = {
    _H.OPEN.value: frozenset({_H.RETIRED.value}),
    _H.RETIRED.value: frozenset({_H.OPEN.value}),
}

_K = ControlStatus
#: A control that ended stays ended; a new control replaces it.
CONTROL_TRANSITIONS: dict[str, frozenset[str]] = {
    _K.IN_USE.value: frozenset({_K.ENDED.value}),
    _K.ENDED.value: frozenset(),
}

_R = ReportStatus
#: A public report waits to sort and is sorted once; every other state is final.
REPORT_TRANSITIONS: dict[str, frozenset[str]] = {
    _R.TO_SORT.value: frozenset(
        {_R.MADE_CASE.value, _R.LINKED_INCIDENT.value, _R.CLOSED.value}
    ),
    _R.MADE_CASE.value: frozenset(),
    _R.LINKED_INCIDENT.value: frozenset(),
    _R.CLOSED.value: frozenset(),
}


def move_hazard(
    hazard: Hazard, target: HazardStatus, *, actor_id: uuid.UUID, reason: str
) -> None:
    """Retire or reopen a hazard; the reason of the move is kept on the row."""
    if target.value not in HAZARD_TRANSITIONS.get(hazard.status, frozenset()):
        raise CaseConflictError(
            f"A {hazard.status} hazard cannot move to {target.value}"
        )
    hazard.status = target.value
    hazard.status_reason = reason
    hazard.status_changed_by = actor_id
    hazard.status_changed_at = utc_now()


def move_control(
    control: HazardControl,
    target: ControlStatus,
    *,
    actor_id: uuid.UUID,
    reason: str,
) -> None:
    if target.value not in CONTROL_TRANSITIONS.get(control.status, frozenset()):
        raise CaseConflictError(
            f"A control that is {control.status} cannot move to {target.value}"
        )
    control.status = target.value
    control.end_reason = reason
    control.ended_by = actor_id
    control.ended_at = utc_now()


def move_report(
    report: PublicReport,
    target: ReportStatus,
    *,
    actor_id: uuid.UUID,
    case_id: str | None = None,
    incident_id: str | None = None,
    reason: str | None = None,
) -> None:
    """Sort a public report: into a case, onto an incident, or closed with a reason."""
    if target.value not in REPORT_TRANSITIONS.get(report.status, frozenset()):
        raise CaseConflictError(
            "This report is already sorted. Open the case or incident it became."
        )
    report.status = target.value
    report.case_id = case_id
    report.incident_id = incident_id
    report.close_reason = reason
    report.sorted_by = actor_id
    report.sorted_at = utc_now()


_I = InvestigationStatus
INVESTIGATION_TRANSITIONS: dict[str, frozenset[str]] = {
    _I.DRAFT.value: frozenset({_I.SUBMITTED.value, _I.NOT_NEEDED.value}),
    _I.SUBMITTED.value: frozenset({_I.APPROVED.value, _I.DRAFT.value}),
    _I.APPROVED.value: frozenset({_I.DRAFT.value}),
    _I.NOT_NEEDED.value: frozenset({_I.DRAFT.value}),
}


def keep_submitter(investigation: CaseInvestigation) -> None:
    """``editor_ids`` keeps everybody who worked on it; ``submitted_by`` is the last."""
    if investigation.submitted_by is not None:
        investigation.editor_ids = sorted(
            {*(investigation.editor_ids or []), str(investigation.submitted_by)}
        )


def move_investigation(
    investigation: CaseInvestigation,
    target: InvestigationStatus,
    *,
    actor_id: uuid.UUID,
    reason: str | None = None,
) -> None:
    """Move an investigation and stamp what the move implies. ``reason`` is kept
    for a not-needed decision and for a return; a reopening passes none."""
    if target.value not in INVESTIGATION_TRANSITIONS.get(
        investigation.status, frozenset()
    ):
        raise CaseConflictError(
            f"An investigation that is {investigation.status} cannot move to "
            f"{target.value}"
        )
    now = utc_now()
    if target is InvestigationStatus.SUBMITTED:
        keep_submitter(investigation)
        investigation.submitted_by = actor_id
        investigation.submitted_at = now
    elif target is InvestigationStatus.APPROVED:
        investigation.decided_by = actor_id
        investigation.decided_at = now
    elif target is InvestigationStatus.NOT_NEEDED:
        investigation.no_investigation_reason = reason
        investigation.decided_by = actor_id
        investigation.decided_at = now
    else:
        if reason is not None:
            investigation.return_reason = reason
            investigation.returned_by = actor_id
            investigation.returned_at = now
        investigation.decided_by = None
        investigation.decided_at = None
    investigation.status = target.value
