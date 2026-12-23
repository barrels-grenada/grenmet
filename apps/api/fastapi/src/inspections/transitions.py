"""Every status write of the inspections tables (#1881).

Template version: draft, published, retired. Inspection: in_progress and paused
swap, either may finish, finished is locked. Finding: open, work_ordered, solved,
accepted; the last two are final.
"""

from .exceptions import InspectionConflictError
from .models import (
    Finding,
    FindingStatus,
    Inspection,
    InspectionStatus,
    TemplateVersion,
    VersionStatus,
)

VERSION_TRANSITIONS: dict[str, frozenset[str]] = {
    VersionStatus.DRAFT.value: frozenset({VersionStatus.PUBLISHED.value}),
    VersionStatus.PUBLISHED.value: frozenset({VersionStatus.RETIRED.value}),
    VersionStatus.RETIRED.value: frozenset(),
}
INSPECTION_TRANSITIONS: dict[str, frozenset[str]] = {
    InspectionStatus.IN_PROGRESS.value: frozenset(
        {InspectionStatus.PAUSED.value, InspectionStatus.FINISHED.value}
    ),
    InspectionStatus.PAUSED.value: frozenset(
        {InspectionStatus.IN_PROGRESS.value, InspectionStatus.FINISHED.value}
    ),
    InspectionStatus.FINISHED.value: frozenset(),
}
FINDING_TRANSITIONS: dict[str, frozenset[str]] = {
    FindingStatus.OPEN.value: frozenset(
        {
            FindingStatus.WORK_ORDERED.value,
            FindingStatus.SOLVED.value,
            FindingStatus.ACCEPTED.value,
        }
    ),
    # Back to open when work orders refuses or cancels, or the check fails.
    FindingStatus.WORK_ORDERED.value: frozenset(
        {
            FindingStatus.OPEN.value,
            FindingStatus.SOLVED.value,
            FindingStatus.ACCEPTED.value,
        }
    ),
    FindingStatus.SOLVED.value: frozenset(),
    FindingStatus.ACCEPTED.value: frozenset(),
}


def move_version(version: TemplateVersion, target: VersionStatus) -> None:
    if target.value not in VERSION_TRANSITIONS.get(version.status, frozenset()):
        raise InspectionConflictError(
            f"A {version.status} version cannot move to {target.value}"
        )
    version.status = target.value


def move_inspection(inspection: Inspection, target: InspectionStatus) -> None:
    if target.value not in INSPECTION_TRANSITIONS.get(inspection.status, frozenset()):
        raise InspectionConflictError(
            f"An inspection that is {inspection.status} cannot move to {target.value}"
        )
    inspection.status = target.value


def move_finding(finding: Finding, target: FindingStatus) -> None:
    if target.value not in FINDING_TRANSITIONS.get(finding.status, frozenset()):
        raise InspectionConflictError(
            f"A {finding.status} finding cannot move to {target.value}"
        )
    finding.status = target.value
