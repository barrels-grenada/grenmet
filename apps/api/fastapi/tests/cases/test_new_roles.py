"""The roles this branch adds hold exactly these keys, and a safety team manager hands out
only what they hold themselves (#1878)."""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import role_bundles
from tests.cases.hazard_support import make_crew
from tests.cases.test_cases_safety import _grant
from tests.cases.test_report_contact_grant import ORG, membership_id
from tests.cases.test_report_sorting import member

pytestmark = pytest.mark.asyncio

NEW_ROLES: dict[str, frozenset[str]] = {
    "incidents-department-commenter": frozenset(
        {"incidents.incidents.read", "incidents.department.comment"}
    ),
    "incidents-safety-office": frozenset(
        {"incidents.incidents.read", "incidents.safety.comment"}
    ),
    "safety-team": frozenset({"safety.team.manage"}),
    "safety-hazard-reader": frozenset({"safety.hazards.read"}),
    "safety-hazard-officer": frozenset({"safety.hazards.read", "safety.hazards.write"}),
    "safety-hazard-manager": frozenset(
        {"safety.hazards.read", "safety.hazards.write", "safety.hazards.retire"}
    ),
    "safety-report-places": frozenset({"safety.report_places.manage"}),
    "safety-report-sorter": frozenset({"safety.reports.read", "safety.reports.sort"}),
    "safety-report-remover": frozenset({"safety.reports.delete"}),
    "safety-report-contacts": frozenset({"safety.reports.contact"}),
}


def test_every_new_role_holds_exactly_its_keys() -> None:
    for role, keys in NEW_ROLES.items():
        assert role_bundles.bundle_keys(role) == keys, role


async def test_a_team_manager_gives_what_they_hold_and_nothing_more(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    lead = await member(db_async, crew)
    await _grant(db_async, crew.org_id, lead, "safety-team")
    await _grant(db_async, crew.org_id, lead, "safety-hazard-reader")
    await db_async.commit()
    colleague = await member(db_async, crew)
    target = await membership_id(db_async, crew, colleague)
    url = f"{ORG}/org/members/{target}/grants"
    allowed = await async_client.post(
        url, headers=crew.h(lead), json={"role_key": "safety-hazard-reader"}
    )
    assert allowed.status_code == 201, allowed.text
    for role in ("safety-hazard-officer", "safety-report-sorter"):
        refused = await async_client.post(
            url, headers=crew.h(lead), json={"role_key": role}
        )
        assert refused.status_code == 403, role
