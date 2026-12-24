"""The sample data set: where it may run, and that weather adds rows but sends nothing."""

import json
from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

import pytest
from alembic.config import Config
from sqlalchemy import func, select, text
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from alembic import command
from scripts import seed_sample
from scripts.sample_data import common, weather
from src import outbox
from src.auth.models import User
from src.cap.models import CapAlert, CapJobEvent, CapLifecycleState, CapStatus
from src.config import settings
from src.eregister import database as register_database
from src.eregister import public
from src.eregister.models import ERegisterSend
from src.forecasts.service import load_forecast
from src.notifications.models import Notification, OutboundEmail
from src.outbox import Outbox
from src.subscriptions.config import subscriptions_settings
from src.utils.timezones import GRENADA
from src.wxproducts import database as products_database
from src.wxproducts import service as products_service
from src.wxproducts.schemas import ProductWriteAdapter
from tests.events.support import ROOT
from tests.wxproducts.test_validation import complete

STAGING = [
    common.Database("main", "db", "app_staging"),
    common.Database("weather products", "db", "wxproducts_staging"),
]
LOCAL = [common.Database("main", "db", "app")]
ON = {common.ENABLE_VAR: "true"}


@pytest.mark.parametrize("environment", ["production", "", "Staging", "prod"])
def test_refuses_production_and_unknown_environments(environment: str) -> None:
    with pytest.raises(common.SampleSeedRefusedError, match="ENVIRONMENT"):
        common.check_allowed(environment, ON, STAGING)


@pytest.mark.parametrize("value", [None, "", "false", "1", "yes"])
def test_staging_needs_the_flag(value: str | None) -> None:
    environ = {} if value is None else {common.ENABLE_VAR: value}
    with pytest.raises(common.SampleSeedRefusedError, match=common.ENABLE_VAR):
        common.check_allowed("staging", environ, STAGING)


@pytest.mark.parametrize("name", ["wxproducts", "wxproducts_staging_old", ""])
def test_staging_checks_every_database(name: str) -> None:
    other = common.Database("weather products", "db", name)
    with pytest.raises(common.SampleSeedRefusedError, match="weather products"):
        common.check_allowed("staging", ON, [STAGING[0], other])


@pytest.mark.parametrize(
    ("server", "name"),
    [("db.barrels.gd", "app"), ("", "app"), ("db", "app_staging"), ("db", "app_prod")],
)
def test_local_refuses_another_machine_or_a_deployed_database(
    server: str, name: str
) -> None:
    with pytest.raises(common.SampleSeedRefusedError, match="main"):
        common.check_allowed("local", {}, [common.Database("main", server, name)])


def test_allows_local_and_opted_in_staging() -> None:
    common.check_allowed("local", {}, LOCAL)
    common.check_allowed("staging", ON, STAGING)


async def test_run_refuses_production_before_it_writes(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    with pytest.raises(common.SampleSeedRefusedError):
        await seed_sample.run(apply=True, only=[])
    assert not await sample_accounts(db_async)


async def test_preview_writes_nothing(
    db_async: AsyncSession, capsys: pytest.CaptureFixture[str]
) -> None:
    assert await seed_sample.run(apply=False, only=["weather"]) == 0
    assert json.loads(capsys.readouterr().out)["dry_run"] is True
    assert not await sample_accounts(db_async)


async def sample_accounts(db: AsyncSession) -> list[User]:
    found = await db.scalars(select(User).where(User.email.like("sample-%")))
    return list(found)


class Stores:
    """Fresh sessions on the two weather databases of one test."""

    def __init__(self, products: Engine, register: Engine) -> None:
        self.engines = [
            create_async_engine(
                engine.url.set(drivername="postgresql+asyncpg"), poolclass=NullPool
            )
            for engine in (products, register)
        ]
        self.products, self.register = (
            async_sessionmaker(engine, expire_on_commit=False)
            for engine in self.engines
        )

    async def readings(self) -> list[dict[str, object]]:
        async with self.register() as session:
            rows = await session.execute(
                text("SELECT * FROM register_observations ORDER BY observed_at")
            )
            return [dict(row) for row in rows.mappings()]

    async def product_rows(self) -> dict[str, dict[str, object]]:
        async with self.products() as session:
            rows = await session.execute(text("SELECT * FROM authored_products"))
            return {str(row["id"]): dict(row) for row in rows.mappings()}


@pytest.fixture
async def stores(
    weather_engine: Engine,
    fresh_weather_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncGenerator[Stores]:
    config = Config(str(ROOT / "src/eregister/alembic.ini"))
    config.attributes["expected_database"] = fresh_weather_engine.url.database
    with fresh_weather_engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
    found = Stores(weather_engine, fresh_weather_engine)
    monkeypatch.setattr(products_database, "create_session", found.products)
    monkeypatch.setattr(register_database, "create_session", found.register)
    try:
        yield found
    finally:
        for engine in found.engines:
            await engine.dispose()


async def load(db: AsyncSession) -> common.SeedResult:
    result = common.SeedResult()
    common.forbid_outgoing(db)
    await weather.seed(db, result)
    return result


async def test_adds_the_weather_once_and_queues_nothing(
    db_async: AsyncSession, stores: Stores
) -> None:
    first = await load(db_async)
    readings, products = await stores.readings(), await stores.product_rows()
    warnings = list(await db_async.scalars(select(CapAlert)))

    assert len(readings) == 24 * len(weather.READING_DAYS)
    assert {row["state"] for row in readings} == {"historical"}
    assert {row["body"]["notes"] for row in readings} == {weather.READING_NOTE}  # type: ignore[index]
    assert len(products) == 8
    assert {(w.status, w.lifecycle_state) for w in warnings} == {
        (CapStatus.EXERCISE, CapLifecycleState.DRAFT)
    }
    assert len(warnings) == len(weather.WARNINGS)

    second = await load(db_async)
    assert first.created
    assert second.created == []
    assert await stores.readings() == readings
    assert await stores.product_rows() == products
    assert await db_async.scalar(select(func.count()).select_from(CapAlert)) == len(
        warnings
    )
    for table in (Outbox, OutboundEmail, Notification, CapJobEvent, ERegisterSend):
        assert await db_async.scalar(select(func.count()).select_from(table)) == 0


async def test_the_account_is_invented_and_has_no_rights(
    db_async: AsyncSession, stores: Stores
) -> None:
    assert stores
    await load(db_async)
    (account,) = await sample_accounts(db_async)
    await db_async.refresh(account, ["roles"])
    assert account.email == "sample-forecast-desk@example.com"
    assert account.is_superuser is False
    assert account.roles == []


async def test_the_newest_two_days_stay_free_for_the_observers(
    db_async: AsyncSession, stores: Stores
) -> None:
    await load(db_async)
    today = datetime.now(UTC).date()
    days = {row["observed_at"].date() for row in await stores.readings()}  # type: ignore[attr-defined]
    assert max(days) == today - timedelta(days=3)
    assert min(days) == today - timedelta(days=9)


async def test_a_sample_reading_is_never_the_current_one(
    db_async: AsyncSession, stores: Stores, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Even when the newest sample is as fresh as a real reading would be."""
    monkeypatch.setattr(weather, "READING_DAYS", (1,))
    await load(db_async)
    newest = max(row["observed_at"] for row in await stores.readings())  # type: ignore[type-var]
    async with stores.register() as register:
        shown = await public.latest(register, now=newest + timedelta(minutes=5))  # type: ignore[operator]
    assert shown is None


async def test_a_day_with_any_other_reading_is_left_alone(
    db_async: AsyncSession, stores: Stores
) -> None:
    day = datetime.now(UTC).date() - timedelta(days=5)
    async with stores.register() as register:
        await register.execute(
            text(
                "INSERT INTO register_observations"
                " (id, station_id, kind, observed_at, body, state, actor_id)"
                " VALUES (:id, '78958', 'SYNOP', :at, '{}', 'rejected', 'observer')"
            ),
            {
                "id": uuid4(),
                "at": datetime(day.year, day.month, day.day, 9, tzinfo=UTC),
            },
        )
        await register.commit()
    result = await load(db_async)
    held = [r for r in await stores.readings() if r["observed_at"].date() == day]  # type: ignore[attr-defined]
    assert [row["actor_id"] for row in held] == ["observer"]
    assert any(str(day) in line for line in result.skipped)


async def test_a_run_that_stopped_half_way_is_completed(
    db_async: AsyncSession, stores: Stores
) -> None:
    await load(db_async)
    async with stores.register() as register:
        await register.execute(
            text(
                "DELETE FROM register_observations"
                " WHERE extract(hour FROM observed_at AT TIME ZONE 'UTC') > 20"
            )
        )
        await register.commit()
    await load(db_async)
    assert len(await stores.readings()) == 24 * len(weather.READING_DAYS)


async def test_the_public_forecast_is_full_and_says_sample(
    db_async: AsyncSession, stores: Stores
) -> None:
    await load(db_async)
    async with stores.products() as products:
        forecast = await load_forecast(products, datetime.now(GRENADA))
    assert [p.high is not None for p in forecast.periods[1:4]] == [True] * 3
    for row in (await stores.product_rows()).values():
        assert "SAMPLE DATA" in json.dumps(row["draft"])


async def test_a_real_forecast_of_the_day_stands_alone(
    db_async: AsyncSession, stores: Stores, superuser_like: User
) -> None:
    today = datetime.now(GRENADA).date()
    async with stores.products() as products:
        await products_service.write_product(
            products, published("morning", today), superuser_like
        )
    result = await load(db_async)
    mornings = [
        row
        for row in (await stores.product_rows()).values()
        if row["kind"] == "morning"
    ]
    assert len(mornings) == 1
    assert any("forecast:morning" in line for line in result.skipped)


async def test_an_evening_file_leads_and_is_marked(
    db_async: AsyncSession, stores: Stores
) -> None:
    today = datetime.now(GRENADA).date()
    given = {**complete("evening"), "issuedAt": f"{today - timedelta(days=2)}T18:00"}
    given = {key: text for key, text in given.items() if not key.endswith("Date")}
    values = weather.read_evening(json.dumps(given))
    result = common.SeedResult()
    common.forbid_outgoing(db_async)
    await weather.seed_evening(db_async, result, values)
    await weather.seed_evening(db_async, result, values)
    await load(db_async)
    (evening,) = [
        row
        for row in (await stores.product_rows()).values()
        if row["kind"] == "evening"
    ]
    saved = evening["published"]["values"]  # type: ignore[index]
    assert all(saved[f"day{n}Weather"].startswith(weather.MARK) for n in range(1, 5))
    assert saved["summary"].startswith(weather.MARK)
    assert result.created.count(f"evening-file:{today - timedelta(days=2)}") == 1


@pytest.mark.parametrize("raw", ["", "[]", '{"summary": 3}'])
def test_a_bad_evening_file_is_refused(raw: str) -> None:
    with pytest.raises(common.SampleSeedRefusedError, match="evening file"):
        weather.read_evening(raw)


async def test_an_evening_file_that_fails_the_checks_is_refused(
    db_async: AsyncSession, stores: Stores
) -> None:
    values = weather.read_evening(json.dumps({"issuedAt": "2020-01-01T18:00"}))
    with pytest.raises(
        common.SampleSeedRefusedError, match="not a forecast that can be saved"
    ):
        await weather.seed_evening(db_async, common.SeedResult(), values)
    assert await stores.product_rows() == {}


async def test_forecasts_stay_drafts_while_the_newsletter_is_on(
    db_async: AsyncSession, stores: Stores, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(subscriptions_settings, "NEWSLETTER_DIGEST_ENABLED", True)
    result = await load(db_async)
    rows = (await stores.product_rows()).values()
    assert rows
    assert all(row["published"] is None for row in rows)
    assert any("newsletter" in line for line in result.skipped)


async def test_the_run_stops_when_something_would_be_queued(
    db_async: AsyncSession,
) -> None:
    common.forbid_outgoing(db_async)
    with pytest.raises(common.OutgoingRefusedError):
        await outbox.enqueue(db_async, topic="sample", payload={}, dedupe_key="sample")
    db_async.add(CapJobEvent(kind="email"))
    with pytest.raises(common.OutgoingRefusedError):
        await db_async.flush()
    await db_async.rollback()


@pytest.fixture
def superuser_like() -> User:
    return User(
        id=uuid4(),
        email="forecaster@example.test",
        first_name="Duty",
        last_name="Forecaster",
        is_active=True,
        registration_pending=False,
        is_superuser=True,
    )


def published(kind: str, day: date) -> object:
    values = {**complete(kind), "issuedAt": f"{day}T07:00"}  # type: ignore[arg-type]
    return ProductWriteAdapter.validate_python(
        {
            "id": str(uuid4()),
            "expectedRevision": 0,
            "kind": kind,
            "values": values,
            "action": "publish",
            "changeSummary": "",
            "reviewed": True,
        }
    )
