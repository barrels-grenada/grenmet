import asyncio
from collections.abc import AsyncGenerator
from datetime import datetime, timedelta
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from src import advisory_snapshot, alert_sources
from src.auth.browser import get_browser_or_token_user
from src.auth.models import User
from src.baseline import product_access
from src.main import app
from src.wxproducts import observation_service, service, validation
from src.wxproducts.dependencies import get_session
from src.wxproducts.exceptions import RevisionConflict
from src.wxproducts.schemas import ProductWrite
from tests.wxproducts.test_migrations import migrate
from tests.wxproducts.test_validation import body, complete


@pytest.fixture
async def weather_sessions(
    weather_engine: Engine,
) -> AsyncGenerator[async_sessionmaker[AsyncSession]]:
    migrate(weather_engine)
    engine = create_async_engine(
        weather_engine.url.set(drivername="postgresql+asyncpg"), poolclass=NullPool
    )
    sessions = async_sessionmaker(engine, expire_on_commit=False)

    async def override():
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_session] = override
    # CAP escalation reaches the same weather session through its neutral hook.
    app.dependency_overrides[alert_sources.weather_session] = override
    try:
        yield sessions
    finally:
        app.dependency_overrides.pop(get_session, None)
        app.dependency_overrides.pop(alert_sources.weather_session, None)
        await engine.dispose()


@pytest.fixture
def actor() -> User:
    return User(
        id=uuid4(),
        email="forecaster@example.test",
        first_name="Duty",
        last_name="Forecaster",
        is_active=True,
        registration_pending=False,
        is_superuser=True,
    )


@pytest.mark.asyncio
async def test_synop_observations_use_adopted_schema(weather_sessions):
    async with weather_sessions() as session:
        await session.execute(
            text("""
            INSERT INTO synop_observations (station_id, obs_datetime_utc, body)
            VALUES ('78954', '2026-10-06T12:00:00Z', '{"temperature": 28}')
        """)
        )
        rows = await observation_service.list_observations(
            session, kind="SYNOP", station="78954", start=None, end=None, limit=10
        )
        assert len(rows) == 1
        assert rows[0].station == "78954"
        assert rows[0].payload == {"temperature": 28}
        assert rows[0].provenance.raw_tac is None

        for kind in ("METAR", "SPECI"):
            assert (
                await observation_service.list_observations(
                    session, kind=kind, station=None, start=None, end=None, limit=10
                )
                == []
            )


@pytest.mark.parametrize("bound", ["start", "end"])
@pytest.mark.parametrize(
    "value", ["0001-01-01T00:00:00+00:01", "9999-12-31T23:59:59-00:01"]
)
async def test_observations_reject_times_outside_the_utc_range(
    async_client: httpx.AsyncClient, weather_sessions, actor, bound, value
):
    """A bound that cannot be expressed in UTC is a 422, never a server error."""
    assert weather_sessions is not None
    app.dependency_overrides[get_browser_or_token_user] = lambda: actor
    try:
        response = await async_client.get(
            "/api/v1/wxproducts/observations", params={"kind": "METAR", bound: value}
        )
    finally:
        app.dependency_overrides.pop(get_browser_or_token_user, None)
    assert response.status_code == 422


async def test_observations_reject_a_station_with_a_null_character(
    async_client: httpx.AsyncClient, weather_sessions, actor
):
    """PostgreSQL text cannot hold NUL; the route answers 422 instead of failing."""
    assert weather_sessions is not None
    app.dependency_overrides[get_browser_or_token_user] = lambda: actor
    try:
        response = await async_client.get(
            "/api/v1/wxproducts/observations",
            params={"kind": "METAR", "station": "MK\x00PG"},
        )
    finally:
        app.dependency_overrides.pop(get_browser_or_token_user, None)
    assert response.status_code == 422


def current_input(**changes) -> ProductWrite:
    values = complete("marine")
    now = datetime.now(validation.GRENADA)
    values.update(
        issuedAt=(now - timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M"),
        validFrom=(now - timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M"),
        validTo=(now + timedelta(days=1)).strftime("%Y-%m-%dT%H:%M"),
    )
    return body(values=values, **changes)


def stored_values(payload: ProductWrite, actor: User, number: int = 1) -> dict:
    """What a first-saved alert stores: its normalized values, the signed-in
    forecaster and the yearly archive reference (#1197)."""
    year = payload.values["issuedAt"][:4]
    normalized = validation.normalize(payload.kind, dict(payload.values))
    normalized.pop("forecaster", None)
    return normalized | {
        "forecasterId": str(actor.id),
        "reference": f"GMS-{payload.kind.upper()}-{year}-{number:03d}",
    }


@pytest.mark.parametrize("kind", sorted(validation.ISSUE_HOURS))
async def test_forecast_save_after_advisory_snapshot(weather_sessions, actor, kind):
    """The save route reads bulletins on the authoring session before writing."""
    async with weather_sessions() as session:
        snapshot = await advisory_snapshot.capture(None, session)
        product = await service.write_product(
            session,
            body(kind, action="draft"),
            actor,
            advisories=snapshot,
        )
        assert product.revision == 1


@pytest.mark.parametrize("action", ["preview", "preview/pdf", "save"])
async def test_forecast_routes_keep_authenticated_author_after_advisory_snapshot(
    async_client: httpx.AsyncClient,
    weather_sessions,
    superuser_token_headers_async: dict[str, str],
    action: str,
):
    """The CAP snapshot must not expire the authenticated user's ORM fields."""
    assert weather_sessions is not None
    if action == "save":
        path = "/api/v1/wxproducts/products"
        payload = body("morning", action="draft").model_dump(mode="json")
    else:
        path = f"/api/v1/wxproducts/products/{action}"
        payload = {
            "kind": "morning",
            "values": complete("morning"),
            "expectedRevision": 0,
            "changeSummary": "",
        }
    response = await async_client.post(
        path, headers=superuser_token_headers_async, json=payload
    )
    assert response.status_code == 200, response.text


@pytest.mark.parametrize("issue_age_days", [0, 1])
async def test_draft_publish_edit_withdraw_history(
    weather_sessions, actor, issue_age_days
):
    payload = current_input(action="draft")
    issued_at = datetime.fromisoformat(payload.values["issuedAt"]) - timedelta(
        days=issue_age_days
    )
    payload.values["issuedAt"] = issued_at.isoformat(timespec="minutes")
    async with weather_sessions() as session:
        first = await service.write_product(session, payload, actor)
        assert first.revision == 1
        assert first.published is None
    async with weather_sessions() as session:
        saved = await service.list_authored(session, "marine", issued_at.date())
        # The signed-in actor is recorded as the issuing forecaster.
        assert saved[0].draft["values"] == stored_values(payload, actor)
    async with weather_sessions() as session:
        published = await service.write_product(
            session,
            payload.model_copy(
                update={
                    "action": "publish",
                    "expectedRevision": 1,
                    "changeSummary": "Issued",
                }
            ),
            actor,
        )
        snapshot = published.published
    edited = payload.model_copy(
        update={
            "expectedRevision": 2,
            "values": {**payload.values, "synopsis": "Private edit"},
        }
    )
    async with weather_sessions() as session:
        draft = await service.write_product(session, edited, actor)
        assert draft.revision == 3
        assert draft.published == snapshot
        public = await service.list_published_products(session, None)
        assert public[0].values["synopsis"] != "Private edit"
    async with weather_sessions() as session:
        withdrawn = await service.write_product(
            session,
            payload.model_copy(
                update={
                    "action": "withdraw",
                    "expectedRevision": 3,
                    "changeSummary": "Correcting issue",
                }
            ),
            actor,
        )
        assert withdrawn.published is None
        assert withdrawn.draft["values"]["synopsis"] == "Private edit"
        assert await service.list_published_products(session, None) == []
        history = await service.history(session, payload.id, ["marine"])
        assert [row.action for row in history] == [
            "withdraw",
            "draft",
            "publish",
            "draft",
        ]
        assert all(row.actor_id == str(actor.id) for row in history)
        assert await service.history(session, payload.id, ["morning"]) == []


@pytest.mark.parametrize("existing", [False, True])
async def test_concurrent_saves_do_not_overwrite(weather_sessions, actor, existing):
    payload = current_input(action="draft")
    if existing:
        async with weather_sessions() as session:
            await service.write_product(session, payload, actor)
        payload = payload.model_copy(update={"expectedRevision": 1})

    async def save():
        async with weather_sessions() as session:
            try:
                await service.write_product(session, payload, actor)
                return "saved"
            except RevisionConflict:
                return "conflict"

    assert sorted(await asyncio.gather(save(), save())) == ["conflict", "saved"]
    async with weather_sessions() as session:
        assert len(await service.history(session, payload.id, ["marine"])) == (
            2 if existing else 1
        )


async def test_history_failure_rolls_back_product(
    weather_sessions, actor, weather_engine
):
    with weather_engine.begin() as connection:
        connection.exec_driver_sql(
            "ALTER TABLE authored_product_revisions ADD CONSTRAINT reject_history CHECK (revision < 0)"
        )
    async with weather_sessions() as session:
        with pytest.raises(IntegrityError):
            await service.write_product(session, current_input(action="draft"), actor)
    async with weather_sessions() as session:
        assert (
            await session.execute(text("SELECT count(*) FROM authored_products"))
        ).scalar_one() == 0


async def test_private_routes_check_access_validate_and_preserve_contract(
    async_client: httpx.AsyncClient, weather_sessions, actor, monkeypatch, db_async
):
    assert weather_sessions is not None
    # History rows store the user id; the name is looked up in the main database.
    actor.username = "duty-forecaster"
    actor.hashed_password = "not-a-real-hash"
    db_async.add(actor)
    await db_async.commit()
    response = await async_client.get(
        "/api/v1/wxproducts/products?kind=marine&issue_date=2026-09-08"
    )
    assert response.status_code == 401
    app.dependency_overrides[get_browser_or_token_user] = lambda: actor
    try:
        payload = current_input(action="draft")
        saved = await async_client.post(
            "/api/v1/wxproducts/products", json=payload.model_dump(mode="json")
        )
        assert saved.status_code == 200, saved.text
        assert saved.json()["revision"] == 1
        assert saved.headers["cache-control"] == "no-store"
        stale = await async_client.post(
            "/api/v1/wxproducts/products", json=payload.model_dump(mode="json")
        )
        assert stale.status_code == 409
        invalid = await async_client.post(
            "/api/v1/wxproducts/products",
            json={**payload.model_dump(mode="json"), "actorId": "forged"},
        )
        assert invalid.status_code == 422
        history = await async_client.get(
            f"/api/v1/wxproducts/products/{payload.id}/history"
        )
        assert history.status_code == 200
        assert history.json()["history"][0]["actorName"] == "Duty Forecaster"
        assert "actor_id" not in history.text
        assert "content" not in history.text

        async def allowed(*_args):
            return ["morning"]

        monkeypatch.setattr(product_access, "allowed_kinds", allowed)
        denied = await async_client.post(
            "/api/v1/wxproducts/products", json=payload.model_dump(mode="json")
        )
        assert denied.status_code == 403
        hidden = await async_client.get(
            f"/api/v1/wxproducts/products/{payload.id}/history"
        )
        assert hidden.json() == {"history": []}
        actor.is_active = False
        monkeypatch.undo()
        denied = await async_client.get(
            "/api/v1/wxproducts/products?kind=marine&issue_date=2026-09-08"
        )
        assert denied.status_code == 403
    finally:
        app.dependency_overrides.pop(get_browser_or_token_user, None)


async def test_archive_spans_dates_kinds_and_pages_without_widening_access(
    async_client: httpx.AsyncClient, weather_sessions, actor, monkeypatch
):
    ids = []
    for kind, day in [
        ("morning", "2026-01-01"),
        ("evening", "2026-02-01"),
        ("marine", "2026-03-01"),
    ]:
        payload = body(kind, action="draft", values={"issuedAt": f"{day}T07:00"})
        async with weather_sessions() as session:
            saved = await service.write_product(session, payload, actor)
            ids.append(str(saved.id))
    denied = await async_client.get("/api/v1/wxproducts/products")
    assert denied.status_code == 401
    app.dependency_overrides[get_browser_or_token_user] = lambda: actor
    try:
        response = await async_client.get("/api/v1/wxproducts/products")
        assert response.status_code == 200, response.text
        assert response.headers["cache-control"] == "no-store"
        assert [p["id"] for p in response.json()["products"]] == ids[::-1]
        page = await async_client.get("/api/v1/wxproducts/products?limit=1&offset=1")
        assert [p["id"] for p in page.json()["products"]] == [ids[1]]
        filtered = await async_client.get(
            "/api/v1/wxproducts/products?kind=morning&issue_date=2026-01-01"
        )
        assert [p["id"] for p in filtered.json()["products"]] == [ids[0]]
        for query in ["limit=101", "offset=-1"]:
            invalid = await async_client.get(f"/api/v1/wxproducts/products?{query}")
            assert invalid.status_code == 422

        async def allowed(*_args):
            return ["morning", "evening"]

        monkeypatch.setattr(product_access, "allowed_kinds", allowed)
        restricted = await async_client.get("/api/v1/wxproducts/products")
        assert [p["id"] for p in restricted.json()["products"]] == ids[1::-1]
        forbidden = await async_client.get("/api/v1/wxproducts/products?kind=marine")
        assert forbidden.status_code == 403
    finally:
        app.dependency_overrides.pop(get_browser_or_token_user, None)
