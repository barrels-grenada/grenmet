"""Download your data: the follows of one person, and nothing of another's."""

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import personal_export
from src.opslog.models import (
    OpsLog,
    OpsLogCategory,
    OpsLogCategoryFollower,
    OpsLogSummarySubscriber,
)
from src.organisations.models import MembershipRole
from tests.factories import make_user
from tests.organisations.support import make_org

pytestmark = pytest.mark.asyncio


async def test_the_file_holds_my_follows_and_no_value_of_another_person(
    db_async: AsyncSession,
) -> None:
    mine, other = await make_user(db_async), await make_user(db_async)
    org = await make_org(
        db_async,
        "Airport follows",
        members=((mine, MembershipRole.MEMBER), (other, MembershipRole.MEMBER)),
    )
    log = OpsLog(organisation_id=org.id, name="Tower log")
    db_async.add(log)
    await db_async.flush()
    category = OpsLogCategory(
        organisation_id=org.id, log_id=log.id, name="Airside works", depth=1
    )
    db_async.add(category)
    await db_async.flush()
    for who in (mine.id, other.id):
        db_async.add(
            OpsLogCategoryFollower(
                category_id=category.id, user_id=who, organisation_id=org.id
            )
        )
        db_async.add(
            OpsLogSummarySubscriber(log_id=log.id, user_id=who, organisation_id=org.id)
        )
    await db_async.commit()

    made = await personal_export.build_export(db_async, user_id=mine.id)
    sections = {s["key"]: s["rows"] for s in made["sections"]}
    [follow] = sections["operations_log_category_follows"]
    assert (follow["organisation"], follow["log"], follow["category"]) == (
        "Airport follows",
        "Tower log",
        "Airside works",
    )
    assert follow["since"]
    [summary] = sections["operations_log_daily_summaries"]
    assert summary["log"] == "Tower log"
    assert str(other.id) not in str(made)
