"""``GET /hr/me/work``: where the caller works, as names, for the account app."""

from datetime import timedelta

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.auth.utils import create_access_token
from src.hr.models import EmploymentStatus
from tests.factories import make_department, make_employee, make_user

URL = "/api/v1/hr/me/work"


async def _work(client: httpx.AsyncClient, user: User) -> list[dict[str, str | None]]:
    token = create_access_token(user.id, expires_delta=timedelta(minutes=5))
    response = await client.get(URL, headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 200, response.text
    return response.json()


async def test_names_the_job_and_the_active_supervisor_and_nothing_more(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    department = await make_department(db_async, "me-work-ops")
    user, supervisor = await make_user(db_async), await make_user(db_async)
    employment = await make_employee(
        db_async, user=user, department_id=department.id, position="Duty Officer"
    )
    employment.supervisor_id = supervisor.id
    await db_async.commit()

    [work] = await _work(async_client, user)
    organisation = work.pop("organisation_name")
    assert organisation
    assert work == {
        "organisation_id": "gaa",
        "department_name": department.name,
        "position": "Duty Officer",
        "grade_label": None,
        "supervisor_name": supervisor.full_name,
    }

    supervisor.is_active = False
    await db_async.commit()
    [work] = await _work(async_client, user)
    assert work["supervisor_name"] is None


async def test_shows_no_work_after_it_ended_and_never_a_colleagues(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    department = await make_department(db_async, "me-work-gone")
    left, colleague, outsider = [await make_user(db_async) for _ in range(3)]
    employment = await make_employee(db_async, user=left, department_id=department.id)
    await make_employee(db_async, user=colleague, department_id=department.id)
    employment.status = EmploymentStatus.TERMINATED
    await db_async.commit()

    assert await _work(async_client, left) == []
    assert await _work(async_client, outsider) == []


@pytest.mark.no_db_reset
async def test_needs_a_sign_in(async_client: httpx.AsyncClient) -> None:
    assert (await async_client.get(URL)).status_code == 401
