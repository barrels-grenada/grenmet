from datetime import timedelta

import pytest
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select

from src.audit.models import AuditEntry
from src.auth.models import User
from src.auth.permissions import seed_permissions_and_roles_async
from src.baseline import product_access
from src.baseline.schemas import ProductAccessInput
from src.hr.models import EmploymentStatus, Grade
from src.staff import service as staff_service
from src.staff.models import StaffCredential
from src.utils import timezones
from src.utils.datetime import utc_now
from tests.baseline.test_baseline import seed


@pytest.mark.asyncio
async def test_grade_policy_changes_apply_immediately_and_stay_product_specific(
    db_async,
):
    await seed_permissions_and_roles_async(db_async)
    await run_in_threadpool(seed, True)
    users = (
        (await db_async.execute(select(User).where(User.username != "admin")))
        .scalars()
        .all()
    )
    admin = next(u for u in users if u.is_superuser)
    staff = next(u for u in users if not u.is_superuser)
    staff.is_active = True
    employment = await staff_service.employment_for(db_async, staff.id)
    for code, allowed in [
        ("MANAGER", True),
        ("ASSISTANT_MANAGER", True),
        ("SENIOR_TECH", True),
        ("MID_TECH", False),
        ("ENTRY_TECH", False),
        ("CADET", False),
    ]:
        employment.grade_id = f"GMS_{code}"
        db_async.add(employment)
        await db_async.flush()
        assert bool(await product_access.allowed_kinds(db_async, staff)) == allowed
        assert (
            "aviation" in await product_access.allowed_kinds(db_async, staff)
        ) == allowed

    employment.grade_id = "GMS_MID_TECH"
    db_async.add(employment)
    await product_access.save_policy(
        db_async, admin, "marine", ProductAccessInput(grade_ids=["GMS_MID_TECH"])
    )
    assert await product_access.allowed_kinds(db_async, staff) == ["marine"]
    await product_access.save_policy(
        db_async, admin, "marine", ProductAccessInput(grade_ids=[])
    )
    assert await product_access.allowed_kinds(db_async, staff) == []
    assert (
        (
            await db_async.execute(
                select(AuditEntry).where(
                    AuditEntry.entity_type == "setup",
                    AuditEntry.record_type == "product.access",
                )
            )
        )
        .scalars()
        .all()
    )
    employment.grade_id = "GMS_SENIOR_TECH"
    await db_async.flush()
    assert "marine" not in await product_access.allowed_kinds(db_async, staff)
    assert "morning" in await product_access.allowed_kinds(db_async, staff)

    credential = await db_async.get(StaffCredential, staff.id)
    credential.revoked_at = utc_now()
    assert await product_access.allowed_kinds(db_async, staff) == []
    credential.revoked_at = None
    employment.status = EmploymentStatus.TERMINATED
    assert await product_access.allowed_kinds(db_async, staff) == []
    employment.status = EmploymentStatus.ACTIVE
    staff.registration_pending = True
    assert await product_access.allowed_kinds(db_async, staff) == []
    staff.registration_pending = False
    grade = await db_async.get(Grade, "GMS_SENIOR_TECH")
    grade.is_active = False
    assert await product_access.allowed_kinds(db_async, staff) == []
    admin.is_active = True
    assert len(await product_access.allowed_kinds(db_async, admin)) == len(
        product_access.PRODUCT_KINDS
    )


@pytest.mark.asyncio
async def test_policy_api_is_admin_only_and_rejects_unknown_products_and_grades(
    async_client, superuser_token_headers_async, normal_user_token_headers_async
):
    url = "/api/v1/hr/setup/product-access"
    denied = await async_client.put(
        url + "/marine", headers=normal_user_token_headers_async, json={"grade_ids": []}
    )
    assert denied.status_code == 403, (denied.status_code, denied.text)
    for kind, grades in [
        ("cap", []),
        ("marine", ["OTHER_MANAGER"]),
        ("marine", ["missing"]),
    ]:
        response = await async_client.put(
            url + "/" + kind,
            headers=superuser_token_headers_async,
            json={"grade_ids": grades},
        )
        assert response.status_code == 400, (
            kind,
            grades,
            response.status_code,
            response.text,
        )
    response = await async_client.get(url, headers=superuser_token_headers_async)
    assert response.status_code == 200
    assert len(response.json()) == len(product_access.PRODUCT_KINDS)
    response = await async_client.get(
        "/api/v1/hr/product-access/me", headers=normal_user_token_headers_async
    )
    assert response.json() == {"allowed_kinds": []}


@pytest.mark.asyncio
async def test_new_kinds_default_to_the_three_senior_grades(db_async):
    saved = {p.kind: p.grade_ids for p in await product_access.policies(db_async)}
    for kind in ("marine-forecast", "climate-bulletin"):
        assert kind in product_access.PRODUCT_KINDS
        assert saved[kind] == list(product_access.DEFAULT_GRADES)
    assert product_access.DEFAULT_GRADES == (
        "GMS_MANAGER",
        "GMS_ASSISTANT_MANAGER",
        "GMS_SENIOR_TECH",
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("days_from_today", "may_author"),
    [
        (-1, False),  # last day was yesterday: no access, even before the nightly job
        (0, True),  # the last day itself is still worked
        (30, True),  # a future end date keeps access until then
        (None, True),  # no end date
    ],
)
async def test_authoring_follows_the_employment_end_date(
    db_async, days_from_today, may_author
):
    """#1056: a passed end date ends authoring at once, without the nightly job."""
    await seed_permissions_and_roles_async(db_async)
    await run_in_threadpool(seed, True)
    staff = (
        (
            await db_async.execute(
                select(User).where(
                    User.username != "admin", User.is_superuser.is_(False)
                )
            )
        )
        .scalars()
        .first()
    )
    staff.is_active = True
    employment = await staff_service.employment_for(db_async, staff.id)
    employment.grade_id = "GMS_MANAGER"
    employment.status = EmploymentStatus.ACTIVE
    employment.end_date = (
        None
        if days_from_today is None
        else timezones.local_today() + timedelta(days=days_from_today)
    )
    db_async.add(employment)
    await db_async.flush()

    kinds = await product_access.allowed_kinds(db_async, staff)
    assert bool(kinds) == may_author
    assert ("morning" in kinds) == may_author
    assert await product_access.users_who_may_author(
        db_async, "morning", [staff.id]
    ) == ({staff.id} if may_author else set())
