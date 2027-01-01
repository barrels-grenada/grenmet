"""The sample data set: where it may run, and that weather adds rows but sends nothing."""

import json
from collections.abc import AsyncGenerator, Iterable
from datetime import UTC, date, datetime, timedelta
from typing import Any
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
from src import outbox, published_products
from src.auth.models import Role, User
from src.cap.models import CapAlert, CapJobEvent, CapLifecycleState, CapStatus
from src.config import settings
from src.eregister import database as register_database
from src.eregister import public
from src.eregister.config import eregister_settings
from src.eregister.models import ERegisterSend
from src.forecasts.newsletter_source import load_forecast_lines
from src.forecasts.service import load_forecast
from src.notifications.models import Notification, OutboundEmail
from src.outbox import Outbox
from src.product_values import ProductKind
from src.utils.timezones import GRENADA
from src.wxproducts import database as products_database
from src.wxproducts import service as products_service
from src.wxproducts.config import wxproducts_settings
from src.wxproducts.schemas import ProductWrite, ProductWriteAdapter
from tests.events.support import ROOT
from tests.wxproducts.test_validation import complete

STAGING = [
    common.Database("main", "db", "app_staging"),
    common.Database("weather products", "db", "wxproducts_staging"),
]
LOCAL = [common.Database("main", "localhost", "app")]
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
    [
        ("db.barrels.gd", "app"),
        ("", "app"),
        ("db", "app"),
        ("localhost", "app_staging"),
        ("localhost", "app_prod"),
    ],
)
def test_local_refuses_another_machine_or_a_deployed_database(
    server: str, name: str
) -> None:
    with pytest.raises(common.SampleSeedRefusedError, match="main"):
        common.check_allowed("local", {}, [common.Database("main", server, name)])


@pytest.mark.parametrize(
    "other",
    [
        common.Database("weather products", "localhost", "wxproducts", 6543),
        common.Database("weather products", "host.docker.internal", "wxproducts"),
        common.Database("weather products", "127.0.0.1", "wxproducts"),
        common.Database("weather products", "::1", "wxproducts"),
    ],
)
def test_local_refuses_one_database_behind_a_tunnel(other: common.Database) -> None:
    with pytest.raises(common.SampleSeedRefusedError, match="same server and port"):
        common.check_allowed("local", {}, [*LOCAL, other])


@pytest.mark.parametrize("query", ["host=db.barrels.gd", "port=6543", "dbname=other"])
def test_an_address_that_names_its_server_twice_is_refused(query: str) -> None:
    with pytest.raises(common.SampleSeedRefusedError, match="second time"):
        common.database_of("weather products", f"postgresql://u:p@localhost/wx?{query}")


def test_allows_local_and_opted_in_staging() -> None:
    names = ("app", "wxproducts", "eregister")
    for server in ("grenmet-postgres", "localhost", "127.0.0.1"):
        common.check_allowed(
            "local", {}, [common.Database(name, server, name) for name in names]
        )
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

    async def readings(self) -> list[dict[str, Any]]:
        async with self.register() as session:
            rows = await session.execute(
                text("SELECT * FROM register_observations ORDER BY observed_at")
            )
            return [dict(row) for row in rows.mappings()]

    async def product_rows(self) -> dict[str, dict[str, Any]]:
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


def evening_file(days_ago: int) -> dict[str, str]:
    issued = datetime.now(GRENADA).date() - timedelta(days=days_ago)
    given = {**complete("evening"), "issuedAt": f"{issued}T18:00"}
    return {key: text for key, text in given.items() if not key.endswith("Date")}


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
    assert {row["body"]["notes"] for row in readings} == {weather.READING_NOTE}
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
    days = {row["observed_at"].date() for row in await stores.readings()}
    assert max(days) == today - timedelta(days=3)
    assert min(days) == today - timedelta(days=9)


async def test_a_sample_reading_is_never_the_current_one(
    db_async: AsyncSession, stores: Stores, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Even when the newest sample is as fresh as a real reading would be."""
    monkeypatch.setattr(weather, "READING_DAYS", (1,))
    await load(db_async)
    newest = max(row["observed_at"] for row in await stores.readings())
    async with stores.register() as register:
        shown = await public.latest(register, now=newest + timedelta(minutes=5))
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
    held = [r for r in await stores.readings() if r["observed_at"].date() == day]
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


async def shown_tonight(stores: Stores) -> set[Any]:
    """The products on the public page after today's last issue hour."""
    tonight = datetime.now(GRENADA).replace(hour=23, minute=59, second=59)
    async with stores.products() as products:
        forecast = await load_forecast(products, tonight)
    return {
        period.source.product_id for period in forecast.periods[:1] if period.source
    }


@pytest.mark.parametrize("kind", ["morning", "midday", "evening"])
async def test_a_real_forecast_of_the_day_stands_alone(
    db_async: AsyncSession, stores: Stores, superuser_like: User, kind: ProductKind
) -> None:
    today = datetime.now(GRENADA).date()
    async with stores.products() as products:
        real = await products_service.write_product(
            products, published(kind, today), superuser_like
        )
        real_id = real.id
    result = await load(db_async)
    assert await shown_tonight(stores) == {real_id}
    rows = await stores.product_rows()
    for sample in ("morning", "midday", "evening"):
        assert str(weather.sample_id(f"forecast:{sample}:{today}")) not in rows
        assert any(f"forecast:{sample}:{today}" in line for line in result.skipped)


async def test_a_sample_somebody_took_over_counts_as_real(
    db_async: AsyncSession, stores: Stores, superuser_like: User
) -> None:
    today = datetime.now(GRENADA).date()
    taken = published("morning", today)
    taken = taken.model_copy(
        update={"id": weather.sample_id(f"forecast:morning:{today}")}
    )
    async with stores.products() as products:
        await products_service.write_product(products, taken, superuser_like)
    await load(db_async)
    assert await shown_tonight(stores) == {taken.id}


async def test_an_evening_file_leads_and_is_marked(
    db_async: AsyncSession, stores: Stores
) -> None:
    issued = datetime.now(GRENADA).date() - timedelta(days=2)
    values = weather.read_evening(json.dumps(evening_file(2)))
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
    saved = evening["published"]["values"]
    assert all(saved[f"day{n}Weather"].startswith(weather.MARK) for n in range(1, 5))
    assert saved["summary"].startswith(weather.MARK)
    assert result.created.count(f"evening-file:{issued}") == 1


def test_a_damaged_evening_file_is_refused_without_quoting_it() -> None:
    with pytest.raises(common.SampleSeedRefusedError, match="not UTF-8") as refused:
        weather.decode_evening(b'{"summary": "private \xff words"}')
    assert "private" not in str(refused.value)


@pytest.mark.parametrize("raw", ["", "[]", '{"summary": 3}'])
def test_a_bad_evening_file_is_refused(raw: str) -> None:
    with pytest.raises(common.SampleSeedRefusedError, match="evening file"):
        weather.read_evening(raw)


@pytest.mark.parametrize(
    "extra",
    [
        {"issuedAt": "2020-01-01T18:00"},
        {"issuedAt": "private words"},
        {"nonsense": "private words"},
        {"day1Max": "private words"},
        {"forecaster": "private words" * 1000},
        {"summary": "  "},
        {"day3Weather": weather.MARK},
        # Two days ahead: this line is read before the run, which may pass midnight.
        {"issuedAt": f"{datetime.now(GRENADA).date() + timedelta(days=2)}T18:00"},
        {"summary": "private \0 words"},
        {"summary": "private \ud800 words"},
    ],
)
async def test_a_file_that_fails_the_checks_writes_nothing_and_is_not_quoted(
    db_async: AsyncSession, stores: Stores, extra: dict[str, str]
) -> None:
    raw = json.dumps(evening_file(0) | extra)
    for apply in (False, True):
        with pytest.raises(
            common.SampleSeedRefusedError, match="not a forecast that can be saved"
        ) as refused:
            await seed_sample.run(apply=apply, only=["weather"], evening=raw)
        assert "private" not in str(refused.value)
    assert await stores.product_rows() == {}
    assert not await sample_accounts(db_async)


async def test_an_evening_file_never_replaces_a_real_forecast(
    db_async: AsyncSession, stores: Stores, superuser_like: User
) -> None:
    today = datetime.now(GRENADA).date()
    async with stores.products() as products:
        await products_service.write_product(
            products, published("evening", today - timedelta(days=2)), superuser_like
        )
    result = common.SeedResult()
    values = weather.read_evening(json.dumps(evening_file(1)))
    await weather.seed_evening(db_async, result, values)
    assert result.created == []
    assert "already published" in result.skipped[0]
    assert len(await stores.product_rows()) == 1


async def test_a_real_evening_forecast_without_an_end_time_is_noticed(
    db_async: AsyncSession, stores: Stores, superuser_like: User
) -> None:
    """The public page works out when it ends, so the seed must as well."""
    today = datetime.now(GRENADA).date()
    async with stores.products() as products:
        real = await products_service.write_product(
            products, published("evening", today - timedelta(days=2)), superuser_like
        )
        real_id = real.id
        await products.execute(
            text(
                "UPDATE authored_products"
                " SET published = published #- '{values,validTo}'"
            )
        )
        await products.commit()
    result = common.SeedResult()
    values = weather.read_evening(json.dumps(evening_file(1)))
    await weather.seed_evening(db_async, result, values)
    assert result.created == []
    await load(db_async)
    assert await shown_tonight(stores) == {real_id}
    evenings = [
        row["id"]
        for row in (await stores.product_rows()).values()
        if row["kind"] == "evening"
    ]
    assert evenings == [real_id]


async def test_an_evening_file_a_newer_sample_would_hide_is_not_saved(
    db_async: AsyncSession, stores: Stores
) -> None:
    await load(db_async)
    before = await stores.product_rows()
    result = common.SeedResult()
    values = weather.read_evening(json.dumps(evening_file(2)))
    await weather.seed_evening(db_async, result, values)
    assert result.created == []
    today = datetime.now(GRENADA).date()
    assert f"of {today - timedelta(days=1)} and {today}." in result.skipped[0]
    assert await stores.product_rows() == before


async def test_the_preview_repeats_no_text_that_follows_the_issue_date(
    capsys: pytest.CaptureFixture[str],
) -> None:
    given = evening_file(0)
    raw = json.dumps(given | {"issuedAt": given["issuedAt"] + " private words"})
    assert await seed_sample.run(apply=False, only=["weather"], evening=raw) == 0
    shown = capsys.readouterr().out
    assert given["issuedAt"] in shown
    assert "private" not in shown


ACCOUNT = {
    "email": "sample-forecast-desk@example.com",
    "username": "sample_forecast_desk",
    "first_name": "Sample",
    "last_name": "Forecaster",
    "email_verified_at": datetime(2026, 12, 1, tzinfo=UTC).replace(tzinfo=None),
}


@pytest.mark.parametrize(
    "changed",
    [
        {"username": "somebody_else"},
        {"email": "somebody.else@example.com"},
        {"first_name": "Somebody"},
        {"is_superuser": True},
        {"is_active": False},
        {"cms_access": "writer"},
        {"cms_signal_access": "writer"},
        {"email_verified_at": None},
        {"last_login_at": datetime(2026, 12, 2, tzinfo=UTC).replace(tzinfo=None)},
    ],
)
async def test_an_account_the_seed_did_not_make_is_never_used(
    db_async: AsyncSession, stores: Stores, changed: dict[str, Any]
) -> None:
    account = User(**ACCOUNT, hashed_password="x")
    db_async.add(account)
    await db_async.commit()
    for field, value in changed.items():
        setattr(account, field, value)
    await db_async.commit()
    with pytest.raises(common.SampleSeedRefusedError, match="did not make"):
        await load(db_async)
    assert await stores.product_rows() == {}
    assert await stores.readings() == []


async def test_a_sample_account_that_was_given_a_role_is_never_used(
    db_async: AsyncSession, stores: Stores
) -> None:
    assert stores
    account = User(**ACCOUNT, hashed_password="x")
    account.roles.append(Role(name="sample-seed-test"))
    db_async.add(account)
    await db_async.commit()
    with pytest.raises(common.SampleSeedRefusedError, match="did not make"):
        await load(db_async)


async def test_no_sample_takes_today_from_a_real_evening_forecast(
    db_async: AsyncSession, stores: Stores, superuser_like: User
) -> None:
    today = datetime.now(GRENADA).date()
    async with stores.products() as products:
        real = await products_service.write_product(
            products,
            published("evening", today - timedelta(days=2)),
            superuser_like,
        )
        real_id = real.id
    await load(db_async)
    async with stores.products() as products:
        forecast = await load_forecast(products, datetime.now(GRENADA))
    shown = {p.source.product_id for p in forecast.periods if p.source}
    assert shown == {real_id}


async def test_the_newsletter_never_quotes_a_sample(
    db_async: AsyncSession, stores: Stores, monkeypatch: pytest.MonkeyPatch
) -> None:
    await load(db_async)
    monkeypatch.setattr(published_products, "open_session", stores.products)
    async with stores.products() as products:
        forecast = await load_forecast(products, datetime.now(GRENADA))
    assert forecast.periods[1].high is not None
    assert await load_forecast_lines(datetime.now(GRENADA)) == []


async def test_a_run_is_guarded_locked_and_checks_every_database(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``run`` itself: the tests above call the parts it is made of."""
    assert db_async
    checked: list[str] = []
    held: list[int] = []

    def check(
        _environment: str, _environ: object, databases: Iterable[common.Database]
    ) -> None:
        checked.extend(database.label for database in databases)

    async def seed(session: AsyncSession, _result: common.SeedResult) -> None:
        # Of this database and this lock only: other tests share the server.
        locks = (
            "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND granted"
            " AND database = (SELECT oid FROM pg_database"
            " WHERE datname = current_database())"
            " AND classid = 0 AND objid = :id AND objsubid = 1"
        )
        found = await session.scalar(text(locks), {"id": common._LOCK_ID})
        held.append(found or 0)
        await outbox.enqueue(session, topic="sample", payload={}, dedupe_key="sample")

    monkeypatch.setattr(seed_sample, "check_allowed", check)
    monkeypatch.setitem(
        seed_sample.AREAS,
        "weather",
        seed_sample.Area(weather.plan, seed, weather.databases),
    )
    monkeypatch.setattr(
        eregister_settings, "DATABASE_URL", "postgresql://u:p@localhost/reg"
    )
    monkeypatch.setattr(
        wxproducts_settings, "DATABASE_URL", "postgresql://u:p@localhost/wx"
    )
    with pytest.raises(common.OutgoingRefusedError):
        await seed_sample.run(apply=True, only=["weather"])
    assert checked == ["main", "weather products", "observation register"]
    assert held == [1]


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


def published(kind: ProductKind, day: date) -> ProductWrite:
    values = {**complete(kind), "issuedAt": f"{day}T07:00"}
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
