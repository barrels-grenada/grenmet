"""The stored state of one person as HR Setup shows it, as a short opaque version.

A page sends back the version of the row it showed; ``save_staff`` refuses the
save when the stored state has moved on since (409). One function builds the
version for the list and for the check, so the two cannot drift apart.
"""

import hashlib
import json

from src.staff.models import EmploymentRecord, StaffCredential

_EMPLOYMENT_FIELDS = (
    "department_id",
    "grade_id",
    "employee_number",
    "employment_type",
    "start_date",
    "continuous_service_date",
    "probation_end_date",
    "probation_completed_date",
    "service_details_source",
    "supervisor_id",
)

STALE_MESSAGE = (
    "Somebody changed this person after the page was read. "
    "Look at the new values, then save again."
)


def _plain(value: object) -> str | None:
    if value is None:
        return None
    return str(getattr(value, "value", value))


def staff_version(
    employment: EmploymentRecord | None, credential: StaffCredential | None
) -> str:
    """Hash of what the two HR Setup forms can change, from stored values only.

    Status, approval and roles are not in it. A person without an employment has
    a version too."""
    state = {
        "employment": None
        if employment is None
        else {name: _plain(getattr(employment, name)) for name in _EMPLOYMENT_FIELDS},
        "mailbox_ready": None if credential is None else credential.mailbox_ready,
    }
    encoded = json.dumps(state, sort_keys=True).encode()
    return hashlib.sha256(encoded).hexdigest()[:16]
