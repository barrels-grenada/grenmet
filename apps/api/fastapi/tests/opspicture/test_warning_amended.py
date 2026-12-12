"""Ops picture: ``aviationmet.*_warning_amended`` (#2887, follow-up to #3492).

The consumed shape is defined here, as the publisher will send it (``WarningEvent``
with ``supersedes_id``), so the test does not depend on #3492 being merged. The
manifest entry waits for the publisher to declare the event (the registry refuses
a consumer of an undeclared event).
"""

import uuid
from datetime import timedelta

import pytest
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.aviationmet.register import EVENT_NAMES, PUBLISHER
from src.integration_events import IntegrationEvent
from src.opspicture import handlers
from src.opspicture.models import PictureItem
from src.utils.datetime import utc_now
from tests.opspicture.test_picture import _event, _items, _org

pytestmark = pytest.mark.asyncio


class AmendedPayload(BaseModel):
    warning_id: str
    kind: str = "aerodrome"
    aerodrome: str = "TGPY"
    phenomenon: str = "heavy_rain"
    valid_from: object
    valid_to: object
    supersedes_id: str | None = None


def _amended(
    org: str | None, new: str, old: str | None, noun: str = "aerodrome_warning"
) -> IntegrationEvent:
    return IntegrationEvent(
        id=uuid.uuid4(),
        name=f"aviationmet.{noun}_amended",
        version=1,
        publisher=PUBLISHER,
        organisation_id=org,
        occurred_at=utc_now(),
        data=AmendedPayload(
            warning_id=new,
            supersedes_id=old,
            valid_from=utc_now(),
            valid_to=utc_now() + timedelta(hours=3),
        ),
    )


async def _state(db: AsyncSession, org: str) -> dict[str, bool]:
    return {r.source_id: r.active for r in await _items(db, org)}


async def test_an_amendment_ends_the_old_item_and_adds_the_new_one(
    db_async: AsyncSession,
) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    await handlers.on_aviationmet_warning(
        db_async, _event(EVENT_NAMES[("aerodrome", "issue")], org, "w1")
    )
    event = _amended(org, "w2", "w1")
    for _ in range(2):  # a replay changes nothing
        await handlers.on_aviationmet_warning(db_async, event)
        await db_async.commit()
    assert await _state(db_async, org) == {"w1": False, "w2": True}


async def test_an_amendment_before_the_old_issue_keeps_the_old_item_ended(
    db_async: AsyncSession,
) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    await handlers.on_aviationmet_warning(db_async, _amended(org, "w2", "w1"))
    await handlers.on_aviationmet_warning(
        db_async, _event(EVENT_NAMES[("aerodrome", "issue")], org, "w1")
    )
    await db_async.commit()
    assert await _state(db_async, org) == {"w1": False, "w2": True}


async def test_a_late_amendment_does_not_reopen_a_cancelled_new_item(
    db_async: AsyncSession,
) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    await handlers.on_aviationmet_warning(
        db_async, _event(EVENT_NAMES[("aerodrome", "cancel")], org, "w2")
    )
    await handlers.on_aviationmet_warning(db_async, _amended(org, "w2", "w1"))
    await db_async.commit()
    assert (await _state(db_async, org))["w2"] is False


async def test_an_amendment_without_supersedes_id_just_adds_the_item(
    db_async: AsyncSession,
) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    await handlers.on_aviationmet_warning(db_async, _amended(org, "w2", None))
    await db_async.commit()
    assert await _state(db_async, org) == {"w2": True}


async def test_an_amendment_never_ends_another_organisations_item(
    db_async: AsyncSession,
) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    other = (await _org(db_async, "opspicture", "aviationmet"))[0]
    await handlers.on_aviationmet_warning(
        db_async, _event(EVENT_NAMES[("aerodrome", "issue")], other, "w1")
    )
    await handlers.on_aviationmet_warning(db_async, _amended(org, "w2", "w1"))
    await db_async.commit()
    assert await _state(db_async, other) == {"w1": True}


async def test_a_wind_shear_amendment_and_a_missing_organisation(
    db_async: AsyncSession,
) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    await handlers.on_aviationmet_warning(
        db_async, _amended(org, "w4", "w3", "wind_shear_warning")
    )
    await handlers.on_aviationmet_warning(db_async, _amended(None, "w6", "w5"))
    await db_async.commit()
    assert await _state(db_async, org) == {"w3": False, "w4": True}
    count = await db_async.scalar(
        select(func.count())
        .select_from(PictureItem)
        .where(PictureItem.source_id.in_(["w5", "w6"]))
    )
    assert count == 0


async def test_the_late_issue_corrects_the_details_of_an_ended_stub(
    db_async: AsyncSession,
) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    await handlers.on_aviationmet_warning(db_async, _amended(org, "w2", "w1"))
    await db_async.commit()
    issue = IntegrationEvent(
        id=uuid.uuid4(),
        name=EVENT_NAMES[("aerodrome", "issue")],
        version=1,
        publisher=PUBLISHER,
        organisation_id=org,
        occurred_at=utc_now(),
        data=AmendedPayload(
            warning_id="w1",
            phenomenon="thunderstorm",
            valid_from=utc_now(),
            valid_to=utc_now() + timedelta(hours=9),
        ),
    )
    await handlers.on_aviationmet_warning(db_async, issue)
    await db_async.commit()
    old = next(r for r in await _items(db_async, org) if r.source_id == "w1")
    assert old.active is False
    assert old.title == "Aerodrome warning TGPY: thunderstorm"
    assert old.valid_until is not None
    assert old.valid_until > utc_now().replace(tzinfo=None) + timedelta(hours=8)
