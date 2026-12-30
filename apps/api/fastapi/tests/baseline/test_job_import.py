"""Jobs of the airport structure (ADR-0055): shown first, only missing ones are added."""

import json
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import UserRoleAssignment
from src.auth.utils import create_access_token
from src.feature_flags import service as flags
from src.staff.models import Department, Grade
from tests.factories import make_department, make_user

IMPORT = "/api/v1/hr/setup/job-import"
CFR = {"OFFICER_IN_CHARGE", "CFR_OFFICER"}


@pytest.fixture
async def admin(db_async: AsyncSession) -> dict[str, str]:
    for unit in ("cfr", "ats"):
        if await db_async.get(Department, unit) is None:
            await make_department(db_async, unit)
        for grade in await db_async.scalars(
            select(Grade).where(Grade.department_id == unit)
        ):
            await db_async.delete(grade)
    user = await make_user(db_async, superuser=True)
    await db_async.commit()
    return {
        "Authorization": f"Bearer {create_access_token(user.id, timedelta(minutes=5))}"
    }


async def _type(
    db: AsyncSession, unit: str, code: str, label: str, *, active: bool = True
) -> str:
    grade = Grade(
        id=f"typed-{unit}-{code}",
        department_id=unit,
        code=code,
        label=label,
        rank=7,
        is_active=active,
    )
    db.add(grade)
    await db.commit()
    return grade.id


async def _seen(
    client: httpx.AsyncClient, headers: dict[str, str], unit: str = "cfr"
) -> dict:
    response = await client.get(
        IMPORT, headers=headers, params={"organisation_id": "gaa"}
    )
    assert response.status_code == 200, response.text
    return next(d for d in response.json()["departments"] if d["department_id"] == unit)


async def _add(
    client: httpx.AsyncClient, headers: dict[str, str], unit: str, *codes: str
) -> httpx.Response:
    return await client.post(
        IMPORT, headers=headers, json={"department_id": unit, "codes": list(codes)}
    )


async def _codes(db: AsyncSession, unit: str) -> set[str]:
    return set(await db.scalars(select(Grade.code).where(Grade.department_id == unit)))


async def test_shows_first_then_adds_only_what_was_chosen(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    given = select(func.count()).select_from(UserRoleAssignment)
    before = await db_async.scalar(given)
    seen = await _seen(async_client, admin)
    assert {j["code"] for j in seen["missing"]} == CFR
    # The structure also holds post counts; they stay on the server.
    assert "post" not in json.dumps(seen)
    assert await _codes(db_async, "cfr") == set()

    response = await _add(async_client, admin, "cfr", "CFR_OFFICER")

    assert response.json() == {"message": "1 job added."}
    assert await _codes(db_async, "cfr") == {"CFR_OFFICER"}
    seen = await _seen(async_client, admin)
    assert [j["code"] for j in seen["missing"]] == ["OFFICER_IN_CHARGE"]
    assert seen["present"] == 1
    assert await db_async.scalar(given) == before
    entry = (
        await db_async.scalars(
            select(AuditEntry)
            .where(AuditEntry.record_type == "jobs.import")
            .order_by(AuditEntry.created_at.desc())
        )
    ).first()
    assert entry is not None
    assert entry.actor_user_id is not None
    assert entry.organisation_id == "gaa"


async def test_leaves_typed_jobs_alone_and_asks_about_a_similar_one(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    typed = await _type(
        db_async, "ats", "AISSUP", "Aeronautical Information Service Supv"
    )
    off = await _type(db_async, "ats", "ATC_CO1", "Our own words", active=False)
    odd = await _type(db_async, "ats", "TEA", "Tea lady")

    seen = await _seen(async_client, admin, "ats")

    asked = {j["code"]: [t["code"] for t in j["maybe_same"]] for j in seen["missing"]}
    assert asked["AIS_SUPERVISOR"] == ["AISSUP"]
    assert asked["ATC_CO2"] == []
    assert [t["code"] for t in seen["switched_off"]] == ["ATC_CO1"]
    assert {t["code"] for t in seen["not_in_structure"]} == {"AISSUP", "TEA"}

    assert (await _add(async_client, admin, "ats", "ATC_CO2")).status_code == 200
    db_async.expire_all()
    for grade_id, label in (
        (typed, "Aeronautical Information Service Supv"),
        (off, "Our own words"),
        (odd, "Tea lady"),
    ):
        grade = await db_async.get(Grade, grade_id)
        assert grade is not None
        assert (grade.label, grade.rank) == (label, 7)
        assert grade.is_active is (grade_id != off)


async def test_refuses_the_whole_import_when_a_job_exists_by_now(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    await _type(db_async, "cfr", "CFR_OFFICER", "Typed meanwhile")
    response = await _add(async_client, admin, "cfr", *CFR)
    assert response.status_code == 409
    assert await _codes(db_async, "cfr") == {"CFR_OFFICER"}


@pytest.mark.parametrize(
    ("unit", "code", "status"),
    [("cfr", "MADE_UP", 400), ("missing", "CFR_OFFICER", 404)],
)
async def test_refuses_what_the_structure_does_not_have(
    async_client: httpx.AsyncClient,
    admin: dict[str, str],
    unit: str,
    code: str,
    status: int,
) -> None:
    assert (await _add(async_client, admin, unit, code)).status_code == status


async def test_the_met_office_keeps_its_own_import(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    if await db_async.get(Department, "gms") is None:
        await make_department(db_async, "gms")
        await db_async.commit()
    listed = await async_client.get(
        IMPORT, headers=admin, params={"organisation_id": "gaa"}
    )
    names = {d["department_id"] for d in listed.json()["departments"]}
    assert "gms" not in names
    assert (await _add(async_client, admin, "gms", "MANAGER")).status_code == 400


async def test_superusers_only_and_only_while_switched_on(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = await make_user(db_async)
    plain = {
        "Authorization": f"Bearer {create_access_token(user.id, timedelta(minutes=5))}"
    }
    params = {"organisation_id": "gaa"}
    read = await async_client.get(IMPORT, headers=plain, params=params)
    assert read.status_code == 403
    assert (await _add(async_client, plain, "cfr", "CFR_OFFICER")).status_code == 403

    monkeypatch.setattr(flags.settings, "ENVIRONMENT", "production")
    flags.clear_cache()
    read = await async_client.get(IMPORT, headers=admin, params=params)
    assert read.status_code == 404
    assert (await _add(async_client, admin, "cfr", "CFR_OFFICER")).status_code == 404
    assert await _codes(db_async, "cfr") == set()
