"""Audited, additive repair of GMS reference data; never imports staff accounts."""

import json
from pathlib import Path

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.service import stage_setup_entry
from src.auth.models import User
from src.baseline import service, setup_hooks
from src.baseline.models import ApprovalPolicy
from src.baseline.schemas import CataloguePreview
from src.exceptions import AppException
from src.staff.departments import is_gms_department
from src.staff.models import Department, Grade

GRADE_SPECS = json.loads(Path(__file__).with_name("gms-grades.json").read_text())


async def _department_organisation_id(
    session: AsyncSession, department_id: str
) -> str | None:
    department = await session.get(Department, department_id)
    return department.organisation_id if department else None


async def _require_department_scope(
    session: AsyncSession,
    actor: User,
    department_id: str,
    key: str = service.HR_SETUP_KEY,
) -> None:
    """The caller may set up this department's organisation (issue #1080)."""
    department = await session.get(Department, department_id)
    await service.require_setup_organisation(
        session, actor, department.organisation_id if department else None, key=key
    )


async def preview(
    session: AsyncSession,
    actor: User,
    department_id: str,
    key: str = service.HR_SETUP_KEY,
) -> CataloguePreview:
    await _require_department_scope(session, actor, department_id, key)
    if not is_gms_department(department_id) or not await session.get(
        Department, department_id
    ):
        raise AppException(
            "Choose existing department gms or meteorological_department; create new GMS departments with ID gms",
            400,
        )
    result = CataloguePreview(
        department_id=department_id,
        missing_grade_ids=[],
        missing_policy_keys=[],
        missing_workflow_types=[],
        conflicts=[],
    )
    for spec in GRADE_SPECS:
        grade_id = f"GMS_{spec['code']}"
        grade = await session.get(Grade, grade_id)
        same_code = (
            (
                await session.execute(
                    select(Grade).where(
                        Grade.department_id == department_id, Grade.code == spec["code"]
                    )
                )
            )
            .scalars()
            .first()
        )
        if grade and grade.department_id != department_id:
            result.conflicts.append(f"{grade_id} belongs to another department")
        elif same_code and same_code.id != grade_id:
            result.conflicts.append(
                f"Grade code {spec['code']} already uses ID {same_code.id}"
            )
        elif grade and grade.code != spec["code"]:
            result.conflicts.append(
                f"{grade_id} has a different code; review the existing grade"
            )
        elif grade is None:
            result.missing_grade_ids.append(grade_id)
        elif not grade.is_active:
            result.conflicts.append(
                f"{grade_id} is inactive; review activation separately"
            )
    workflows = setup_hooks.department_workflows()
    if workflows is not None:
        for kind in workflows.kinds:
            key = f"hr:{department_id}:{kind}"
            if not await session.get(ApprovalPolicy, key):
                result.missing_policy_keys.append(key)
    if not await session.get(ApprovalPolicy, "cap"):
        result.missing_policy_keys.append("cap")
    if workflows is not None:
        missing, conflicts = await workflows.preview(session, department_id)
        result.missing_workflow_types.extend(missing)
        result.conflicts.extend(conflicts)
    return result


async def apply(
    session: AsyncSession, actor: User, department_id: str
) -> CataloguePreview:
    await _require_department_scope(
        session, actor, department_id, service.HR_CATALOGUE_APPLY_KEY
    )
    await session.execute(text("SELECT pg_advisory_xact_lock(73190506)"))
    before = await preview(
        session, actor, department_id, service.HR_CATALOGUE_APPLY_KEY
    )
    if before.conflicts:
        raise AppException(
            "Resolve catalogue conflicts before importing: "
            + "; ".join(before.conflicts),
            409,
        )
    for spec in GRADE_SPECS:
        grade_id = f"GMS_{spec['code']}"
        if grade_id in before.missing_grade_ids:
            session.add(Grade(id=grade_id, department_id=department_id, **spec))
    for key in before.missing_policy_keys:
        session.add(
            ApprovalPolicy(
                # CAP: the author may approve and a colleague reviews after
                # publication (ADR-0023 amendment, 2026-12-20). HR keeps two people.
                key=key,
                allow_self_approval=key == "cap",
                require_distinct_approvers=True,
            )
        )
    workflows = setup_hooks.department_workflows()
    if workflows is not None and before.missing_workflow_types:
        await workflows.apply(session, department_id, before.missing_workflow_types)
    if (
        before.missing_grade_ids
        or before.missing_policy_keys
        or before.missing_workflow_types
    ):
        stage_setup_entry(
            session,
            actor_id=actor.id,
            organisation_id=await _department_organisation_id(session, department_id),
            action="catalogue.import",
            details=before.model_dump(),
        )
    await session.commit()
    return await preview(session, actor, department_id, service.HR_CATALOGUE_APPLY_KEY)
