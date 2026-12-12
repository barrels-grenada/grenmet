"""Consumer of ``janitorial.problem_reported`` (#2892): tell the building's supervisors.

The payload names the users holding an active building grant for the report's
building. Only those who still hold ``janitorial.shifts.manage`` hear, so the
notice reaches exactly the people who may open the problem list (#3225). It
carries the area name and the category, never the description. One notice per
person and report (``dedupe_key``), so a repeated event tells nobody twice. A
person's own bell and email choices apply (``service.notify``).
"""

import logging
import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import policy
from src.auth.models import User
from src.integration_events import IntegrationEvent

from . import service

logger = logging.getLogger(__name__)

EVENT_KEY = "janitorial.problem_reported"
SUPERVISOR_KEY = "janitorial.shifts.manage"
_CATEGORY_WORDS = {
    "spill": "spill or mess",
    "broken_fixture": "something broken",
    "supplies_empty": "supplies empty",
    "odour": "bad smell",
    "pests": "pests",
    "safety_hazard": "safety hazard",
    "other": "something else",
}


async def on_problem_reported(session: AsyncSession, event: IntegrationEvent) -> None:
    data = event.data.model_dump()
    granted = {uuid.UUID(value) for value in data.get("supervisor_ids", [])}
    if not granted:
        return
    users = (
        await session.scalars(
            select(User).where(User.id.in_(granted), User.is_active.is_(True))
        )
    ).all()
    supervisors = [
        user.id
        for user in users
        if await policy.can(session, user, SUPERVISOR_KEY, role_source="effective")
    ]
    await service.notify(
        session,
        event_key=EVENT_KEY,
        organisation_id=event.organisation_id,
        recipients=supervisors,
        context={
            "area": data["area_name"],
            "category": _CATEGORY_WORDS.get(data["category"], data["category"]),
        },
        entity_type="janitorial_problem",
        entity_id=data["problem_id"],
        dedupe_key=f"janitorial.problem:{data['problem_id']}",
    )
