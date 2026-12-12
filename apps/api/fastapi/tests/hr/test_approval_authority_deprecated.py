"""#3244: the can_approve_* flags are leftovers; nothing reads them, nothing writes them."""

import re
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.baseline.console_guard import TRUSTED
from src.hr import service
from src.hr.models import ApprovalAuthority
from src.hr.schemas import (
    ApprovalAuthorityPublic,
    ApprovalAuthorityUpdate,
    EmploymentAdminUpdate,
    UserProfilePublic,
)
from tests.factories import make_department, make_employee, make_user

SRC = Path(__file__).resolve().parents[2] / "src"
FLAGS = re.compile(
    r"can_approve_(leave|shift_swap|timesheets|absentee_reports|parking)"
)
# The model column, its schemas and the one read that fills the deprecated
# response field are the only places a flag may be named.
ALLOWED = {"hr/models.py", "hr/schemas.py", "hr/service.py"}


def test_no_approval_path_reads_the_flags() -> None:
    users = {
        str(path.relative_to(SRC))
        for path in SRC.rglob("*.py")
        if FLAGS.search(path.read_text())
    }
    assert users <= ALLOWED, users - ALLOWED


def test_service_only_copies_flags_into_the_deprecated_response() -> None:
    lines = [
        line
        for line in (SRC / "hr/service.py").read_text().splitlines()
        if FLAGS.search(line)
    ]
    assert lines
    assert all(
        re.match(r"\s+can_approve_\w+=approval_authority\.", line) for line in lines
    )


def test_flags_are_deprecated_in_the_schema() -> None:
    for model in (ApprovalAuthorityPublic, ApprovalAuthorityUpdate):
        for field in model.model_fields.values():
            assert field.deprecated
    assert UserProfilePublic.model_fields["approval_authority"].deprecated
    assert EmploymentAdminUpdate.model_fields["approval_authority"].deprecated
    schema = ApprovalAuthorityPublic.model_json_schema()
    assert all(p["deprecated"] for p in schema["properties"].values())


async def test_writing_the_flags_is_accepted_and_changes_nothing(
    db_async: AsyncSession,
) -> None:
    superuser = await make_user(db_async, superuser=True)
    department = await make_department(db_async, "approval_flags_dept")
    target = await make_user(db_async)
    await make_employee(db_async, user=target, department_id=department.id)
    payload = EmploymentAdminUpdate.model_validate(
        {
            "approval_authority": {
                "can_approve_leave": True,
                "can_approve_timesheets": True,
            }
        }
    )
    assert payload.employment is None

    await service.update_employment_for_user(
        session=db_async,
        current_user=superuser,
        target_user_id=target.id,
        employment_update=payload.employment,
        console_guard=TRUSTED,
    )
    profile = await service.read_profile_for_user(session=db_async, current_user=target)

    row = await db_async.scalar(
        select(ApprovalAuthority).where(ApprovalAuthority.user_id == target.id)
    )
    assert row is not None
    assert not row.can_approve_leave
    assert not row.can_approve_timesheets
    flags = profile.model_dump()["approval_authority"]
    assert flags["can_approve_leave"] is False
    assert flags["can_approve_timesheets"] is False
