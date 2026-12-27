from unittest.mock import patch

import pytest
from fastapi import Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from src import turnstile
from src.operations.router import health_check, ready


@pytest.mark.asyncio
async def test_migrated_database_is_ready(db_async: AsyncSession) -> None:
    response = Response()
    assert await ready(db_async, response) == {"status": "ready"}
    assert response.status_code == 200


@pytest.mark.asyncio
async def test_wrong_revision_is_unavailable(db_async: AsyncSession) -> None:
    try:
        await db_async.execute(
            text("UPDATE alembic_version SET version_num = 'wrong-revision'")
        )
        response = Response()
        body = await ready(db_async, response)
        assert response.status_code == 503
        assert body == {"detail": "Database schema is behind this release"}
    finally:
        await db_async.rollback()


async def _stamp(
    db: AsyncSession, current: list[str], heads: list[str], known: list[str]
) -> None:
    """Pretend a release with ``heads`` and ``known`` revisions migrated to ``current``."""
    await db.execute(text("DELETE FROM alembic_version"))
    for revision in current:
        await db.execute(
            text("INSERT INTO alembic_version (version_num) VALUES (:r)"),
            {"r": revision},
        )
    await db.execute(text("DELETE FROM public.schema_release_head"))
    for revision in heads:
        await db.execute(
            text("INSERT INTO public.schema_release_head (revision) VALUES (:r)"),
            {"r": revision},
        )
    for revision in known:
        await db.execute(
            text(
                "INSERT INTO public.schema_known_revision (revision) VALUES (:r) "
                "ON CONFLICT DO NOTHING"
            ),
            {"r": revision},
        )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("current", "recorded_heads", "extra_known", "ready_expected"),
    [
        # A newer release descending from this one finished migrating.
        (["future2099"], ["future2099"], ["future2099"], True),
        # Same, but the newer release did not know this image's heads.
        (["future2099"], ["future2099"], [], False),
        # A stamp no release recorded (wrong or foreign).
        (["alien2099"], ["future2099"], ["future2099"], False),
        # The recorded head is not a known revision: that record did not finish.
        (["future2099"], ["future2099"], ["other2099"], False),
        # Half-applied: the release has two heads, only one is in the database.
        (
            ["future2099"],
            ["future2099", "other2099"],
            ["future2099", "other2099"],
            False,
        ),
    ],
    ids=[
        "newer-release",
        "not-descended",
        "foreign-stamp",
        "incomplete-record",
        "half-applied",
    ],
)
async def test_schema_ahead_needs_a_recorded_newer_release(
    db_async: AsyncSession,
    current: list[str],
    recorded_heads: list[str],
    extra_known: list[str],
    ready_expected: bool,
) -> None:
    from src.operations.schema_release import _migration_heads

    ours = sorted(_migration_heads()) if extra_known else []
    try:
        await _stamp(db_async, current, recorded_heads, [*ours, *extra_known])
        response = Response()
        body = await ready(db_async, response)
        if ready_expected:
            assert response.status_code == 200, body
            assert body == {"status": "ready"}
        else:
            assert response.status_code == 503, body
            assert body == {"detail": "Database schema is behind this release"}
    finally:
        await db_async.rollback()


@pytest.mark.asyncio
async def test_prestart_records_this_release(db_async: AsyncSession) -> None:
    """record() writes this release's heads, every revision it ships and the
    expand revision of every contract migration it ships."""
    from src.operations import schema_release
    from src.operations.schema_release import _known_revisions, _migration_heads, record

    try:
        with patch.object(
            schema_release, "contract_floor", return_value=frozenset({"expandtest1"})
        ):
            await db_async.run_sync(lambda sync: record(sync.connection()))
        floors = frozenset(
            (
                await db_async.execute(
                    text("SELECT revision FROM public.schema_contract_floor")
                )
            ).scalars()
        )
        assert "expandtest1" in floors
        heads = frozenset(
            (
                await db_async.execute(
                    text("SELECT revision FROM public.schema_release_head")
                )
            ).scalars()
        )
        known = frozenset(
            (
                await db_async.execute(
                    text("SELECT revision FROM public.schema_known_revision")
                )
            ).scalars()
        )
        assert heads == _migration_heads()
        assert _known_revisions() <= known
    finally:
        await db_async.rollback()


@pytest.mark.asyncio
async def test_missing_required_table_is_unavailable(db_async: AsyncSession) -> None:
    try:
        await db_async.execute(
            text("SET LOCAL search_path TO missing_readiness_schema")
        )
        response = Response()
        body = await ready(db_async, response)
        assert response.status_code == 503
        assert body == {"detail": "Database unreachable"}
    finally:
        await db_async.rollback()


@pytest.mark.asyncio
async def test_unreachable_database_is_unavailable() -> None:
    engine = create_async_engine(
        "postgresql+asyncpg://unused:unused@127.0.0.1:1/unused",
        connect_args={"timeout": 1},
    )
    try:
        async with AsyncSession(engine) as session:
            response = Response()
            body = await ready(session, response)
            assert response.status_code == 503
            assert body == {"detail": "Database unreachable"}
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("extra_known", "expected"),
    [(["future2099"], True), ([], False)],
    ids=["newer-release", "not-descended"],
)
async def test_the_prestart_check_reads_the_same_tables(
    db_async: AsyncSession, extra_known: list[str], expected: bool
) -> None:
    """``schema_release.ahead`` (the SQL prestart runs) agrees with readiness."""
    from src.operations import schema_release

    ours = sorted(schema_release._migration_heads()) if extra_known else []
    try:
        await _stamp(db_async, ["future2099"], ["future2099"], [*ours, *extra_known])
        result = await db_async.run_sync(
            lambda sync: schema_release.ahead(sync.connection())
        )
        assert result is expected
    finally:
        await db_async.rollback()


@pytest.mark.asyncio
async def test_a_schema_restored_to_an_older_revision_is_behind(
    db_async: AsyncSession,
) -> None:
    """An older release recorded the older revision; this one's stay known."""
    from src.operations import schema_release

    known = schema_release._known_revisions()
    older = sorted(known - schema_release._migration_heads())[:1]
    try:
        await _stamp(db_async, older, older, sorted(known))
        assert not await db_async.run_sync(
            lambda sync: schema_release.ahead(sync.connection())
        )
        response = Response()
        body = await ready(db_async, response)
        assert response.status_code == 503
        assert body == {"detail": "Database schema is behind this release"}
    finally:
        await db_async.rollback()


@pytest.fixture
def turnstile_switches(monkeypatch: pytest.MonkeyPatch) -> None:
    """Start every Turnstile switch and secret from a known state (all off, no secret)."""
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_ENABLED", False)
    monkeypatch.setattr(turnstile.turnstile_settings, "EVENTS_TURNSTILE_ENABLED", False)
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_SECRET_KEY", None)
    monkeypatch.setattr(turnstile.turnstile_settings, "AUTH_TURNSTILE_SECRET_KEY", None)


@pytest.mark.asyncio
@pytest.mark.usefixtures("turnstile_switches")
@pytest.mark.parametrize(
    ("switches", "secrets", "expected_status", "expected_reasons"),
    [
        # Global public forms: on needs the platform secret.
        ({"TURNSTILE_ENABLED": True}, {}, 503, ["TURNSTILE_ENABLED"]),
        ({"TURNSTILE_ENABLED": True}, {"TURNSTILE_SECRET_KEY": "x"}, 200, []),
        ({"TURNSTILE_ENABLED": False}, {}, 200, []),
        # Events ticket claim: on needs the platform secret it verifies with.
        ({"EVENTS_TURNSTILE_ENABLED": True}, {}, 503, ["EVENTS_TURNSTILE_ENABLED"]),
        (
            {"EVENTS_TURNSTILE_ENABLED": True},
            {"TURNSTILE_SECRET_KEY": "x"},
            200,
            [],
        ),
        ({"EVENTS_TURNSTILE_ENABLED": False}, {}, 200, []),
        # Both on, no secret: both switches are named.
        (
            {"TURNSTILE_ENABLED": True, "EVENTS_TURNSTILE_ENABLED": True},
            {},
            503,
            ["TURNSTILE_ENABLED", "EVENTS_TURNSTILE_ENABLED"],
        ),
        # Sign-in code: on exactly when its secret is set, so it never fails here.
        ({}, {}, 200, []),
        ({}, {"AUTH_TURNSTILE_SECRET_KEY": "auth-value-not-to-leak"}, 200, []),
    ],
    ids=[
        "global-on-no-secret",
        "global-on-secret",
        "global-off-no-secret",
        "events-on-no-secret",
        "events-on-secret",
        "events-off-no-secret",
        "global-and-events-on-no-secret",
        "auth-off",
        "auth-on-with-its-secret",
    ],
)
async def test_turnstile_secret_is_required_when_its_switch_is_on(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    switches: dict[str, bool],
    secrets: dict[str, str],
    expected_status: int,
    expected_reasons: list[str],
) -> None:
    for name, value in switches.items():
        monkeypatch.setattr(turnstile.turnstile_settings, name, value)
    for name, value in secrets.items():
        monkeypatch.setattr(turnstile.turnstile_settings, name, value)
    response = Response()
    body = await ready(db_async, response)
    assert response.status_code == expected_status, body
    if not expected_reasons:
        assert body == {"status": "ready"}
        return
    # The probe is anonymous: the answer names no setting (#2665 review).
    assert body == {"detail": "Not ready"}
    # The reasons stay available to the code: names only, never a secret value,
    # and no other switch than the ones that are on.
    reasons = "; ".join(turnstile.missing_secret_settings())
    for reason in expected_reasons:
        assert reason in reasons
    assert "auth-value-not-to-leak" not in reasons
    assert "TURNSTILE_SECRET_KEY" in reasons


@pytest.mark.asyncio
@pytest.mark.usefixtures("turnstile_switches")
@pytest.mark.parametrize("blank", ["", "   ", "\t\n"], ids=["empty", "spaces", "tabs"])
async def test_a_blank_turnstile_secret_counts_as_missing(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, blank: str
) -> None:
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_ENABLED", True)
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_SECRET_KEY", blank)
    response = Response()
    body = await ready(db_async, response)
    assert response.status_code == 503, body
    assert body == {"detail": "Not ready"}
    assert turnstile.missing_secret_settings() == [
        "TURNSTILE_ENABLED needs TURNSTILE_SECRET_KEY"
    ]


@pytest.mark.asyncio
@pytest.mark.usefixtures("turnstile_switches")
async def test_missing_turnstile_secret_keeps_liveness_true(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_ENABLED", True)
    assert await health_check() is True
