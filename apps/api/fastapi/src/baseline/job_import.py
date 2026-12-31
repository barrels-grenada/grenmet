"""Adds the jobs of the airport structure to its departments (ADR-0055).

A job is a department's grade. Only the ones a person chose are added, and only while
they are missing: nothing that exists is changed, switched on or removed. No
department, person or role is made here, and post counts stay in the structure file.
"""

import re
import uuid
from collections.abc import Sequence
from difflib import SequenceMatcher

from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.service import stage_setup_entry
from src.auth.models import User
from src.baseline.organisation import CATALOGUE, department_mapping
from src.baseline.schemas import (
    JobImportApply,
    JobImportDepartment,
    JobImportJob,
    JobImportPreview,
    TypedJob,
)
from src.exceptions import AppException
from src.staff.models import Department, Grade, Organisation

#: The structure is this organisation's own (``gaa-organisation.json``).
STRUCTURE_ORGANISATION = "gaa"
#: The Met Office has its own import, with fixed ids (``catalogue.py``).
_OWN_IMPORT = "gms"
#: Names at least this alike are asked about. A heuristic: it only unticks a box.
_ALIKE = 0.8
_SHORT = {
    "asst": "assistant",
    "snr": "senior",
    "admin": "administrative",
    "supv": "supervisor",
    "mgr": "manager",
}
STALE = "These jobs have changed since you opened the list. Check the new list."


def _plain(label: str) -> str:
    words = re.findall(r"[a-z0-9]+", label.lower())
    return " ".join(sorted(_SHORT.get(word, word) for word in words))


def _maybe_same(code: str, title: str, grade: Grade) -> bool:
    if code.replace("_", "") == re.sub(r"[^A-Z0-9]", "", grade.code.upper()):
        return True
    ratio = SequenceMatcher(None, _plain(title), _plain(grade.label)).ratio()
    return ratio >= _ALIKE


def _typed(grade: Grade) -> TypedJob:
    return TypedJob(code=grade.code, label=grade.label, is_active=grade.is_active)


def _compare(
    department: Department, unit_id: str, grades: Sequence[Grade]
) -> JobImportDepartment:
    positions = [p for p in CATALOGUE.positions if p.unit_id == unit_id]
    codes = {p.grade_code for p in positions}
    present = {g.code: g for g in grades}
    # Only a job that the structure does not know can be one of its jobs under
    # another code; CO1 and CO2 are alike and both known.
    others = [g for g in grades if g.code not in codes]
    return JobImportDepartment(
        department_id=department.id,
        name=department.name,
        missing=[
            JobImportJob(
                code=p.grade_code,
                label=p.title,
                maybe_same=[
                    _typed(g) for g in others if _maybe_same(p.grade_code, p.title, g)
                ],
            )
            for p in positions
            if p.grade_code not in present
        ],
        present=sum(code in present for code in codes),
        switched_off=[_typed(g) for g in grades if g.code in codes and not g.is_active],
        not_in_structure=[_typed(g) for g in others],
    )


async def _grades(session: AsyncSession, department_id: str) -> Sequence[Grade]:
    statement = (
        select(Grade)
        .where(Grade.department_id == department_id)
        .order_by(Grade.rank, Grade.label)
    )
    return (await session.scalars(statement)).all()


async def preview(session: AsyncSession, organisation_id: str) -> JobImportPreview:
    """What could be added to each department. Changes nothing."""
    if await session.get(Organisation, organisation_id) is None:
        raise AppException("Organisation not found", 404)
    if organisation_id != STRUCTURE_ORGANISATION:
        return JobImportPreview(departments=[], missing_departments=[])
    mapping = await department_mapping(session)
    result = JobImportPreview(
        source_date=CATALOGUE.source_date, departments=[], missing_departments=[]
    )
    for unit in CATALOGUE.units:
        if unit.id == _OWN_IMPORT:
            continue
        department = await session.get(Department, mapping[unit.id])
        if department is None:
            result.missing_departments.append(unit.name)
            continue
        grades = await _grades(session, department.id)
        result.departments.append(_compare(department, unit.id, grades))
    return result


async def apply(session: AsyncSession, actor: User, body: JobImportApply) -> int:
    """Add the chosen jobs of one department, all of them or none. Flushes only."""
    # The same lock as the other imports of the structure.
    await session.execute(text("SELECT pg_advisory_xact_lock(73190506)"))
    department = await session.get(Department, body.department_id)
    if department is None or department.organisation_id != STRUCTURE_ORGANISATION:
        raise AppException("Department not found", 404)
    mapping = await department_mapping(session)
    unit_id = next((u for u, d in mapping.items() if d == department.id), None)
    if unit_id is None or unit_id == _OWN_IMPORT:
        raise AppException("The structure has no jobs to import here", 400)
    positions = [p for p in CATALOGUE.positions if p.unit_id == unit_id]
    wanted = set(body.codes)
    if wanted - {p.grade_code for p in positions}:
        raise AppException("The structure does not have one of these jobs", 400)
    if wanted & {g.code for g in await _grades(session, department.id)}:
        raise AppException(STALE, 409)
    added = [
        # The structure lists each department from the top down.
        Grade(
            id=str(uuid.uuid4()),
            department_id=department.id,
            code=p.grade_code,
            label=p.title,
            rank=rank,
        )
        for rank, p in enumerate(positions, start=1)
        if p.grade_code in wanted
    ]
    session.add_all(added)
    stage_setup_entry(
        session,
        actor_id=actor.id,
        organisation_id=department.organisation_id,
        action="jobs.import",
        details={
            "department_id": department.id,
            "structure": CATALOGUE.version,
            "jobs": {grade.code: grade.id for grade in added},
        },
    )
    try:
        await session.flush()
    except IntegrityError as exc:  # Somebody typed the same code a moment ago.
        await session.rollback()
        raise AppException(STALE, 409) from exc
    return len(added)
