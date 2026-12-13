"""The ``auth.profile_completed`` event (#3796): once, no values, never for a skip."""

from datetime import timedelta

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events
from src.auth import profile_completed
from src.auth.models import User
from src.auth.utils import create_access_token
from src.domain_manifest import Domain, EventConsumer
from src.domains import DOMAINS
from src.integration_events import EventCatalogue, IntegrationEvent
from src.outbox import Outbox
from tests.factories import make_user

URL = "/api/v1/auth/users/me/profile"
TOPIC = "event:profilesub:auth.profile_completed"
PHONE = "+14735550142"
ADDRESS = {
    "line_1": "12 Grand Anse Road",
    "town": "St. George's",
    "parish": "SAINT_GEORGE",
}
DOB = "1990-05-17"


async def note(session: AsyncSession, event: IntegrationEvent) -> None:
    del session, event


@pytest.fixture(autouse=True)
def consumer(monkeypatch: pytest.MonkeyPatch) -> None:
    """The live manifests plus one consumer, so a published event leaves a row."""
    catalogue = EventCatalogue.from_domains(
        (
            *DOMAINS,
            Domain(
                name="profilesub",
                consumes=(EventConsumer("auth.profile_completed", f"{__name__}:note"),),
            ),
        )
    )
    monkeypatch.setattr(integration_events, "catalogue", lambda: catalogue)


def _headers(user: User) -> dict[str, str]:
    token = create_access_token(user.id, timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


async def _patch(client: httpx.AsyncClient, user: User, body: dict[str, object]):
    sent = await client.patch(URL, headers=_headers(user), json=body)
    assert sent.status_code == 200, sent.text
    return sent


async def _rows(db: AsyncSession) -> list[Outbox]:
    return list((await db.scalars(select(Outbox).where(Outbox.topic == TOPIC))).all())


async def _own_rows(db: AsyncSession, user: User) -> list[Outbox]:
    mine = str(user.id)
    return [row for row in await _rows(db) if row.payload["data"]["user_id"] == mine]


async def test_filling_the_last_open_step_publishes_once_with_no_values(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    await _patch(async_client, user, {"phone": PHONE})
    await _patch(async_client, user, {"address": ADDRESS})
    assert await _own_rows(db_async, user) == []

    await _patch(async_client, user, {"date_of_birth": DOB})
    rows = await _own_rows(db_async, user)
    assert len(rows) == 1
    assert rows[0].payload["data"] == {"user_id": str(user.id)}
    text = str(rows[0].payload)
    for value in (PHONE, "Grand Anse", DOB, "Test", user.email):
        assert value not in text


async def test_editing_or_refilling_after_completion_publishes_nothing_more(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    await _patch(
        async_client,
        user,
        {"phone": PHONE, "address": ADDRESS, "date_of_birth": DOB},
    )
    assert len(await _own_rows(db_async, user)) == 1
    await _patch(async_client, user, {"phone": "+14735550143"})
    await _patch(async_client, user, {"phone": None})
    await _patch(async_client, user, {"phone": PHONE})
    assert len(await _own_rows(db_async, user)) == 1


async def test_a_removed_date_of_birth_still_counts_as_done(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    await _patch(async_client, user, {"date_of_birth": DOB})
    await _patch(async_client, user, {"date_of_birth": None})
    await _patch(async_client, user, {"phone": PHONE, "address": ADDRESS})
    assert len(await _own_rows(db_async, user)) == 1


async def test_a_skip_alone_never_publishes(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    await _patch(async_client, user, {"onboarding_skipped": True})
    await _patch(async_client, user, {"phone": PHONE})
    assert await _own_rows(db_async, user) == []


async def test_completing_in_a_request_that_also_skips_publishes(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    await _patch(async_client, user, {"phone": PHONE, "address": ADDRESS})
    await _patch(async_client, user, {"date_of_birth": DOB, "onboarding_skipped": True})
    assert len(await _own_rows(db_async, user)) == 1


async def test_completing_after_an_earlier_skip_publishes(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    await _patch(async_client, user, {"onboarding_skipped": True})
    await _patch(async_client, user, {"phone": PHONE, "address": ADDRESS})
    assert await _own_rows(db_async, user) == []
    await _patch(async_client, user, {"date_of_birth": DOB})
    assert len(await _own_rows(db_async, user)) == 1


async def test_a_placeholder_name_keeps_the_profile_open(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    user.first_name = user.email.split("@", 1)[0][:100]
    user.last_name = ""
    await db_async.commit()
    await _patch(
        async_client,
        user,
        {"phone": PHONE, "address": ADDRESS, "date_of_birth": DOB},
    )
    assert await _own_rows(db_async, user) == []
    await _patch(async_client, user, {"first_name": "Ada"})
    assert len(await _own_rows(db_async, user)) == 1


def test_the_event_is_declared_by_auth() -> None:
    declared = EventCatalogue.from_domains(DOMAINS).events["auth.profile_completed"]
    assert declared.publisher == "auth"
    assert declared.schema == "src.auth.profile_completed:ProfileCompleted"
    assert set(profile_completed.ProfileCompleted.model_fields) == {"user_id"}
