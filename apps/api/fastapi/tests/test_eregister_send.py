"""eRegister send actions: TAC and CSV encoders, email and WIS2 queueing, job."""

import asyncio
import csv
import io
import itertools
import json
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from alembic.config import Config
from sqlalchemy import func, select, text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from alembic import command
from src.audit.models import AuditEntry
from src.auth.browser import get_browser_or_token_user
from src.auth.models import User
from src.eregister import (
    database as register_database,
)
from src.eregister import (
    derive,
    entries,
    gate,
    ingest,
    missing_hours,
    publisher,
    qc,
    rules,
    sends,
    store,
)
from src.eregister.config import Wis2boxConfig
from src.eregister.dependencies import get_session
from src.eregister.encoders import bufr, encode
from src.eregister.models import ERegisterSend
from src.eregister.schemas import EregisterValidationError, SynopWorkbook
from src.main import app
from src.notifications.models import OutboundEmail
from src.storage import wis2box_incoming
from tests.eregister_split_keys import keys_after_split
from tests.factories import (
    assign_role,
    drop_name,
    make_role_with_permission,
    make_user,
)
from tests.iwxxm_support import require_schemas
from tests.utils.lock_waits import wait_until_blocked

ROOT = Path(__file__).resolve().parents[1]
OBSERVED = datetime(2026, 3, 30, 12, 0, tzinfo=UTC)

FULL_ROW = {
    "report_type": "AAXX",
    "day": "30",
    "time_utc": "12",
    "wind_indicator": "4",
    "station_id": "78958",
    "precip_indicator": "1",
    "station_wx_indicator": "1",
    "cloud_base": "4",
    "visibility": "68",
    "total_cloud": "1",
    "wind_dir": "07",
    "wind_speed": "15",
    "wind_gust": "25",
    "air_temp": "280",
    "dew_point": "213",
    "station_pressure": "0153",
    "msl_pressure": "0163",
    "pressure_tendency": "2",
    "pressure_change": "012",
    "precip_amount": "004",
    "precip_period": "1",
    "present_wx": "06",
    "past_wx_1": "0",
    "past_wx_2": "0",
    "low_cloud_amount": "1",
    "low_cloud_type": "1",
    "mid_cloud_type": "0",
    "high_cloud_type": "0",
    "s3_max_temp": "0310",
    "s3_min_temp": "0240",
    "s3_baro_change_24h": "9015",
    "s3_rainfall_24h": "0123",
    "s3_layer1_amount": "1",
    "s3_layer1_form": "8",
    "s3_layer1_height": "10",
}
NIL_ROW = {
    key: FULL_ROW[key]
    for key in ("report_type", "day", "time_utc", "station_id", "wind_indicator")
}


def workbook(**changes: str) -> SynopWorkbook:
    return SynopWorkbook.model_validate({**FULL_ROW, **changes})


# --- encoders -----------------------------------------------------------------


def test_tac_assembles_the_keyed_groups_in_section_order() -> None:
    assert encode.synop_tac(workbook()) == (
        "AAXX 30124 78958 11468 10715 10280 20213 30153 40163 52012 60041 70600 "
        "81100 333 10310 20240 59015 70123 81810 91025="
    )


def test_tac_places_regional_rain_in_section_three() -> None:
    book = workbook(time_utc="09", precip_indicator="2", precip_period="7")

    assert encode.synop_tac(book) == (
        "AAXX 30094 78958 21468 10715 10280 20213 30153 40163 52012 70600 "
        "81100 333 10310 20240 59015 60047 70123 81810 91025="
    )


def test_tac_nil_report_is_identification_only() -> None:
    assert encode.synop_tac(SynopWorkbook.model_validate(NIL_ROW)) == (
        "AAXX 30124 78958 NIL="
    )


def test_tac_a_typed_metar_alone_does_not_make_a_data_report() -> None:
    # metar_text is not SYNOP data: validation calls this NIL, so the TAC must too.
    row = {**NIL_ROW, "metar_text": "METAR TGPY 301200Z 07015KT 9999 NSC 28/21 Q1013="}
    assert encode.synop_tac(SynopWorkbook.model_validate(row)) == (
        "AAXX 30124 78958 NIL="
    )


def test_tac_time_marks_do_not_make_a_data_report() -> None:
    row = {**NIL_ROW, "time_mark_barograph": "1200", "time_mark_anemograph": "1200"}
    assert encode.synop_tac(SynopWorkbook.model_validate(row)) == (
        "AAXX 30124 78958 NIL="
    )


@pytest.mark.parametrize("speed", ["", "/", "//", "///"])
def test_tac_a_wind_speed_not_observed_is_two_slashes(speed: str) -> None:
    groups = encode.synop_tac(workbook(wind_speed=speed)).split()
    assert groups[4:6] == ["107//", "10280"]


def test_tac_sign_digit_and_three_digit_wind() -> None:
    tac = encode.synop_tac(workbook(air_temp="1034", wind_speed="105", wind_gust="110"))
    assert " 11034 " in tac
    # ff=99 in Nddff, then 00fff; gust uses the same rule.
    assert " 10799 00105 " in tac
    assert " 91099 00110" in tac


def test_tac_uses_relative_humidity_when_dew_point_is_missing() -> None:
    tac = encode.synop_tac(workbook(dew_point="", relative_humidity="76"))
    assert " 29076 " in tac
    assert " 2021" not in tac


def test_every_encoded_workbook_passes_the_rules() -> None:
    issues, _ = rules.validate_synop(workbook())
    assert [i for i in issues if i.severity == "error"] == []


def _csv_row(**changes: str) -> dict[str, str]:
    book = workbook(**changes)
    _, decoded = rules.validate_synop(book)
    return encode.wis2_row(book, decoded, OBSERVED, Wis2boxConfig())


def test_wis2_row_maps_si_values_to_the_template_columns() -> None:
    row = _csv_row()
    assert (row["wsi_series"], row["wsi_issuer"], row["wsi_local"]) == (
        "0",
        "20000",
        "78958",
    )
    assert (row["wmo_block_number"], row["wmo_station_number"]) == ("78", "958")
    assert (row["year"], row["month"], row["day"], row["hour"], row["minute"]) == (
        "2026",
        "3",
        "30",
        "12",
        "0",
    )
    assert row["station_type"] == "1"
    assert row["air_temperature"] == "301.15"
    assert row["dewpoint_temperature"] == "294.45"
    assert row["maximum_air_temperature"] == "304.15"
    assert row["minimum_air_temperature"] == "297.15"
    assert row["station_pressure"] == "101530"
    assert row["msl_pressure"] == "101630"
    assert row["24_hour_barometric_change"] == "-150"
    assert row["wind_direction"] == "70"
    assert row["wind_speed"] == "7.7"  # 15 kt
    assert row["maximum_wind_gust_speed_10_minutes"] == "12.9"  # 25 kt
    assert row["time_period_of_wind"] == "-10"
    # The template multiplies visibility by 1000, so the CSV carries km.
    assert row["visibility"] == "18"
    assert row["cloud_cover_tot"] == "1"
    assert row["lowest_cloud_height"] == "300"
    assert row["present_weather"] == "6"
    assert row["precipitation"] == "4"
    assert row["precipitation_period_duration"] == "-6"
    assert row["total_precipitation_24_hours"] == "12.3"
    assert row["cloud_coverage_l1"] == "1"
    assert row["genus_of_cloud_l1"] == "8"
    assert row["height_of_cloud_base_l1"] == "300"
    assert row["low_cloud_type"] == "1"


def test_wis2_row_carries_the_state_of_the_ground() -> None:
    assert _csv_row(s3_ground_state="2")["ground_state"] == "2"
    assert _csv_row()["ground_state"] == ""


def test_wis2_row_leaves_unreported_values_empty() -> None:
    row = _csv_row(wind_dir="", wind_speed="", wind_gust="", precip_amount="")
    assert row["wind_speed"] == ""
    assert row["time_period_of_wind"] == ""
    assert row["anemometer_height"] == ""
    assert row["precipitation"] == ""
    assert row["precipitation_period_duration"] == ""


def test_wis2_csv_has_the_template_header_and_one_row() -> None:
    text_csv = encode.wis2_csv(_csv_row())
    rows = list(csv.reader(io.StringIO(text_csv)))
    assert len(rows) == 2
    assert rows[0] == encode.WIS2_COLUMNS
    assert len(rows[1]) == len(encode.WIS2_COLUMNS)
    assert encode.wis2_filename(Wis2boxConfig(), OBSERVED) == (
        "wmo_data_0-20000-0-78958_20260330T1200.csv"
    )


def test_wis2_columns_match_the_vendored_template() -> None:
    template = Path(ROOT.parents[2] / "scripts/wis2-setup/test-data").glob("*.csv")
    header = next(iter(template)).read_text().splitlines()[0].split(",")
    assert header == encode.WIS2_COLUMNS


def test_workbook_from_body_accepts_flat_and_nested_bodies() -> None:
    flat = encode.workbook_from_body({**FULL_ROW, "source": "x", "validation": "y"})
    nested = encode.workbook_from_body({"workbook": FULL_ROW})
    assert flat == nested == workbook()


# --- endpoints ----------------------------------------------------------------


@pytest.fixture
async def send_client(
    fresh_weather_engine: Engine,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncGenerator[tuple[httpx.AsyncClient, User]]:
    config = Config(str(ROOT / "src/eregister/alembic.ini"))
    config.attributes["expected_database"] = fresh_weather_engine.url.database
    with fresh_weather_engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
        # 78958 is seeded `automatic` (SURFACE publishes it); these tests act
        # as if the owner has given eRegister the hours.
        connection.execute(text("UPDATE observations.stations SET schedule = 'manual'"))
    engine = create_async_engine(
        fresh_weather_engine.url.set(drivername="postgresql+asyncpg"),
        poolclass=NullPool,
    )

    async def register_session() -> AsyncGenerator[AsyncSession]:
        async with AsyncSession(engine, expire_on_commit=False) as value:
            yield value

    # The publisher opens its own register session; it fails closed without one.
    monkeypatch.setattr(
        register_database,
        "create_session",
        lambda: AsyncSession(engine, expire_on_commit=False),
    )
    user = await make_user(db_async, superuser=True)
    app.dependency_overrides[get_session] = register_session
    app.dependency_overrides[get_browser_or_token_user] = lambda: user
    # The fixtures observe on a fixed 2026 date; keep it inside the 31-day window.
    monkeypatch.setattr(missing_hours, "_now", lambda: OBSERVED + timedelta(days=1))
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            yield client, user
    finally:
        app.dependency_overrides.pop(get_session, None)
        app.dependency_overrides.pop(get_browser_or_token_user, None)
        await engine.dispose()


async def save(
    client: httpx.AsyncClient,
    row: dict[str, str] | None = None,
    *,
    accepted: bool = False,
    **extra: Any,
) -> str:
    response = await client.post(
        "/api/v1/eregister/observations",
        json={
            "station_id": "78958",
            "kind": "SYNOP",
            "observed_at": OBSERVED.isoformat(),
            "body": {**(row or FULL_ROW), "source": "eregister-workbook"},
            **extra,
        },
    )
    assert response.status_code == 201, response.text
    if accepted:
        await set_state(response.json()["id"], "accepted")
    return response.json()["id"]


@pytest.fixture
def recipients(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        sends.eregister_settings, "OBS_RECIPIENTS", "A@gms.test, b@gms.test;a@gms.test"
    )


@pytest.fixture
def incoming(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    monkeypatch.setattr(sends.wis2box_settings, "WIS2BOX_INCOMING_DIR", str(tmp_path))
    return tmp_path


@pytest.mark.usefixtures("recipients")
async def test_email_queues_one_outbox_row_per_distinct_recipient(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
) -> None:
    client, user = send_client
    observation = await save(client, accepted=True)
    response = await client.post(f"/api/v1/eregister/observations/{observation}/email")
    assert response.status_code == 202, response.text
    sent = response.json()
    assert (sent["target"], sent["status"], sent["recipients"]) == (
        "email",
        "queued",
        2,
    )
    mails = (await db_async.scalars(select(OutboundEmail))).all()
    assert sorted(mail.to_email for mail in mails) == ["a@gms.test", "b@gms.test"]
    assert all(mail.transactional for mail in mails)
    assert mails[0].subject == "SYNOP 78958 30 Mar 2026 1200Z"
    assert "AAXX 30124 78958" in (mails[0].html or "")
    log = (await db_async.scalars(select(ERegisterSend))).one()
    assert log.created_by == user.id
    assert str(log.observation_id) == observation


async def test_email_without_recipients_is_409(
    send_client: tuple[httpx.AsyncClient, User], monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = send_client
    monkeypatch.setattr(sends.eregister_settings, "OBS_RECIPIENTS", "")
    observation = await save(client, accepted=True)
    response = await client.post(f"/api/v1/eregister/observations/{observation}/email")
    assert response.status_code == 409
    assert response.json()["detail"] == "No recipients configured"


@pytest.mark.usefixtures("recipients")
async def test_repeat_email_needs_resend(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
) -> None:
    client, _ = send_client
    observation = await save(client, accepted=True)
    url = f"/api/v1/eregister/observations/{observation}/email"
    assert (await client.post(url)).status_code == 202
    again = await client.post(url)
    assert again.status_code == 409
    assert "resend=true" in again.json()["detail"]
    assert (await client.post(url, json={"resend": True})).status_code == 202
    assert len((await db_async.scalars(select(ERegisterSend))).all()) == 2


@pytest.mark.usefixtures("recipients")
async def test_send_requires_the_email_permission(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
) -> None:
    client, _ = send_client
    observation = await save(client, accepted=True)
    plain = await make_user(db_async)
    app.dependency_overrides[get_browser_or_token_user] = lambda: plain
    url = f"/api/v1/eregister/observations/{observation}/email"
    assert (await client.post(url)).status_code == 403
    assert (
        await client.post(f"/api/v1/eregister/observations/{observation}/publish")
    ).status_code == 403
    role, _perms = await make_role_with_permission(
        db_async, "eregister.observations.email"
    )
    allowed = await assign_role(db_async, user=plain, role=role) and plain
    app.dependency_overrides[get_browser_or_token_user] = lambda: allowed
    assert (await client.post(url)).status_code == 202


async def test_register_needs_a_register_permission(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
) -> None:
    # Saved readings show on the public site, so a signed-in account alone
    # (a self-registered Join, say) may not record or read the register.
    client, _ = send_client
    observation = await save(client)
    plain = await make_user(db_async)
    app.dependency_overrides[get_browser_or_token_user] = lambda: plain
    record = {
        "station_id": "78958",
        "kind": "SYNOP",
        "observed_at": OBSERVED.isoformat(),
        "body": {**FULL_ROW, "source": "eregister-workbook"},
    }
    list_url = "/api/v1/eregister/observations"
    sends_url = f"/api/v1/eregister/observations/{observation}/sends"
    assert (await client.post(list_url, json=record)).status_code == 403
    assert (await client.get(list_url)).status_code == 403
    assert (await client.get(sends_url)).status_code == 403
    for minute, key in enumerate(
        ("eregister.observe", "eregister.qc", "eregister.send"), start=1
    ):
        record["observed_at"] = (OBSERVED + timedelta(minutes=minute)).isoformat()
        holder = await make_user(db_async)
        role, _perms = await make_role_with_permission(db_async, key)
        await assign_role(db_async, user=holder, role=role)
        app.dependency_overrides[get_browser_or_token_user] = lambda u=holder: u
        assert (await client.post(list_url, json=record)).status_code == 201, key
        assert (await client.get(list_url)).status_code == 200, key
        assert (await client.get(sends_url)).status_code == 200, key


async def test_the_advice_follows_the_station_the_hour_is_saved_for(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    code = "missing_pressure_change_24h"
    for minute, (station, asked) in enumerate((("78958", True), ("78959", False))):
        body = {**FULL_ROW, "station_id": station, "s3_baro_change_24h": ""}
        entry = {
            "station_id": station,
            "kind": "SYNOP",
            "observed_at": (OBSERVED + timedelta(minutes=minute)).isoformat(),
            "body": body,
        }
        saved = await client.post(OBS_URL, json=entry)
        assert saved.status_code == 201, saved.text
        listed = await client.get(OBS_URL, params={"station_id": station})
        [shown] = listed.json()["observations"]
        assert (code in {i["code"] for i in shown["issues"]}) is asked
        # An older record can name another station; the one it is kept for decides.
        register = await anext(app.dependency_overrides[get_session]())
        await register.execute(
            text(
                "UPDATE register_observations SET body ="
                " jsonb_set(body, '{station_id}', to_jsonb(CAST(:s AS text)))"
                " WHERE id = :i"
            ),
            {"i": saved.json()["id"], "s": "78959" if asked else "78958"},
        )
        await register.commit()
        listed = await client.get(OBS_URL, params={"station_id": station})
        [older] = listed.json()["observations"]
        assert (code in {i["code"] for i in older["issues"]}) is asked
        # A correction that is refused shows its notes too.
        refused = await client.post(
            qc_url(saved.json()["id"], "correct"),
            json={"body": {**body, "wind_dir": "99x"}, "reason": "typo"},
        )
        assert refused.status_code == 422, refused.text
        codes = {i["code"] for i in refused.json()["detail"]["issues"]}
        assert (code in codes) is asked


@pytest.mark.parametrize("nested", [False, True])
async def test_a_station_number_of_another_station_is_refused(
    send_client: tuple[httpx.AsyncClient, User], nested: bool
) -> None:
    """Column 4 names the station in the report, so it must be the record's own."""
    client, _ = send_client
    wrong: dict[str, Any] = {**FULL_ROW, "station_id": "78959"}
    if nested:
        wrong = {"workbook": wrong}
    entry = {
        "station_id": "78958",
        "kind": "SYNOP",
        "observed_at": OBSERVED.isoformat(),
        "body": wrong,
    }
    refused = await client.post(OBS_URL, json=entry)
    assert refused.status_code == 422, refused.text
    [issue] = refused.json()["detail"]["issues"]
    assert (issue["field"], issue["code"]) == ("station_id", "other_station")
    assert "78959" in issue["message"]
    assert "78958" in issue["message"]
    assert (await client.get(OBS_URL)).json()["observations"] == []
    kept = await client.post(OBS_URL, json={**entry, "body": FULL_ROW})
    assert kept.status_code == 201, kept.text
    corrected = await client.post(
        qc_url(kept.json()["id"], "correct"), json={"body": wrong, "reason": "typo"}
    )
    assert corrected.status_code == 422, corrected.text
    [again] = corrected.json()["detail"]["issues"]
    assert again["code"] == "other_station"


def test_observer_role_carries_the_observe_permission() -> None:
    from src.auth.permissions import DEFAULT_ROLES

    keys = DEFAULT_ROLES["eregister-observer"][1]
    assert keys[0] == "eregister.observe"
    assert set(keys) == set(keys_after_split("eregister.observe"))


async def set_state(observation: str, state: str) -> None:
    """Put an observation in a QC state directly (the QC endpoints have their own tests)."""
    register = await anext(app.dependency_overrides[get_session]())
    await register.execute(
        text(
            "UPDATE register_observations SET state = CAST(:s AS register_state) "
            "WHERE id = :i"
        ),
        {"s": state, "i": observation},
    )
    await register.commit()


@pytest.mark.parametrize("state", ["rejected", "superseded"])
@pytest.mark.usefixtures("recipients")
async def test_rejected_and_superseded_observations_are_refused(
    send_client: tuple[httpx.AsyncClient, User], state: str
) -> None:
    client, _ = send_client
    observation = await save(client)
    await set_state(observation, state)
    response = await client.post(f"/api/v1/eregister/observations/{observation}/email")
    assert response.status_code == 409
    assert state in response.json()["detail"]


@pytest.mark.usefixtures("recipients")
async def test_only_synop_can_be_sent(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    observation = await save(client, kind="METAR")
    response = await client.post(f"/api/v1/eregister/observations/{observation}/email")
    assert response.status_code == 409


@pytest.mark.usefixtures("recipients")
async def test_email_needs_acceptance_by_default(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    assert sends.eregister_settings.SEND_REQUIRE_ACCEPTED is True
    observation = await save(client)
    url = f"/api/v1/eregister/observations/{observation}/email"
    assert (await client.post(url)).status_code == 409
    await set_state(observation, "accepted")
    assert (await client.post(url)).status_code == 202


@pytest.mark.usefixtures("recipients")
async def test_invalid_workbook_is_422(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    observation = await save(client, accepted=True)
    await set_body(observation, {**FULL_ROW, "dew_point": "290"})
    response = await client.post(f"/api/v1/eregister/observations/{observation}/email")
    assert response.status_code == 422
    assert "dew_point" in response.json()["detail"]


@pytest.mark.usefixtures("recipients")
async def test_unknown_observation_is_404(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    response = await client.post(f"/api/v1/eregister/observations/{uuid4()}/email")
    assert response.status_code == 404


async def test_publish_is_409_until_configured(
    send_client: tuple[httpx.AsyncClient, User], monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = send_client
    monkeypatch.setattr(sends.wis2box_settings, "WIS2BOX_INCOMING_DIR", None)
    monkeypatch.setattr(sends.wis2box_settings, "WIS2BOX_S3_ENDPOINT_URL", None)
    observation = await save(client, accepted=True)
    response = await client.post(
        f"/api/v1/eregister/observations/{observation}/publish"
    )
    assert response.status_code == 409
    assert response.json()["detail"] == "WIS2 publication is not configured"


@pytest.mark.usefixtures("incoming")
async def test_publish_other_station_is_409(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    observation = await save(client, accepted=True)
    # An entry from before the check of the station number at saving.
    register = await anext(app.dependency_overrides[get_session]())
    await register.execute(
        text(
            "UPDATE register_observations"
            " SET body = jsonb_set(body, '{station_id}', '\"78959\"') WHERE id = :i"
        ),
        {"i": observation},
    )
    await register.commit()
    response = await client.post(
        f"/api/v1/eregister/observations/{observation}/publish"
    )
    assert response.status_code == 409
    assert "78959" in response.json()["detail"]


async def test_publish_queues_then_the_job_writes_the_csv(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    incoming: Path,
) -> None:
    client, _ = send_client
    observation = await save(client, accepted=True)
    url = f"/api/v1/eregister/observations/{observation}/publish"
    response = await client.post(url)
    assert response.status_code == 202, response.text
    assert response.json()["status"] == "queued"
    again = await client.post(url)
    assert again.status_code == 409
    assert not found(incoming, "*.csv")

    handled = await publisher.process_due_publications(
        session=db_async, config=sends.wis2box_settings
    )
    assert handled == 1
    files = found(incoming, "wmo_data_*.csv")
    assert [f.name for f in files] == ["wmo_data_0-20000-0-78958_20260330T1200.csv"]
    assert files[0].parent.relative_to(incoming).as_posix() == (
        "origin/a/wis2/gd-metservice/data/core/weather/surface-based-observations/synop"
    )
    assert first_line(files[0]) == ",".join(encode.WIS2_COLUMNS)
    assert not found(incoming, "*.part")

    listed = (
        await client.get(f"/api/v1/eregister/observations/{observation}/sends")
    ).json()
    assert [(s["target"], s["status"], s["attempts"]) for s in listed["sends"]] == [
        ("wis2", "sent", 1)
    ]
    log = (await db_async.scalars(select(ERegisterSend))).one()
    await db_async.refresh(log)
    assert "content" not in log.detail
    # Nothing left to do on the next tick.
    assert (
        await publisher.process_due_publications(
            session=db_async, config=sends.wis2box_settings
        )
        == 0
    )


def found(root: Path, pattern: str) -> list[Path]:
    return list(root.rglob(pattern))


def first_line(path: Path) -> str:
    return path.read_text().splitlines()[0]


async def _queued_wis2(
    client: httpx.AsyncClient, db_async: AsyncSession
) -> ERegisterSend:
    observation = await save(client, accepted=True)
    response = await client.post(
        f"/api/v1/eregister/observations/{observation}/publish"
    )
    assert response.status_code == 202, response.text
    log = await db_async.get(ERegisterSend, UUID(response.json()["id"]))
    assert log is not None
    return log


async def test_job_failure_retries_with_backoff_then_fails(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    incoming: Path,
) -> None:
    client, _ = send_client
    log = await _queued_wis2(client, db_async)
    calls: list[str] = []

    def failing(key: str, _content: str) -> None:
        calls.append(key)
        raise OSError("wis2box unreachable")

    config = Wis2boxConfig(WIS2BOX_INCOMING_DIR=str(incoming), WIS2BOX_MAX_ATTEMPTS=3)
    assert (
        await publisher.process_due_publications(
            session=db_async, sink=failing, config=config
        )
        == 1
    )
    await db_async.refresh(log)
    assert (log.status, log.attempts) == ("queued", 1)
    assert log.last_error == "wis2box unreachable"
    assert log.next_retry_at is not None
    # Not due yet: the job leaves it alone.
    assert (
        await publisher.process_due_publications(
            session=db_async, sink=failing, config=config
        )
        == 0
    )
    for attempt in (2, 3):
        log.next_retry_at = log.next_retry_at - timedelta(days=1)
        await db_async.commit()
        await publisher.process_due_publications(
            session=db_async, sink=failing, config=config
        )
        await db_async.refresh(log)
        assert log.attempts == attempt
    assert log.status == "failed"
    assert len(calls) == 3
    assert publisher.retry_delay_seconds(1) == 60
    assert publisher.retry_delay_seconds(3) == 240
    assert publisher.retry_delay_seconds(30) == 3600
    # A failed publish may be queued again without an explicit resend.
    again = await client.post(
        f"/api/v1/eregister/observations/{log.observation_id}/publish"
    )
    assert again.status_code == 202


async def test_a_run_reports_the_transfers_that_did_not_land(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    incoming: Path,
) -> None:
    """The wis2box freshness timestamp only moves when every transfer in the run landed."""
    client, _ = send_client
    log = await _queued_wis2(client, db_async)
    config = Wis2boxConfig(WIS2BOX_INCOMING_DIR=str(incoming), WIS2BOX_MAX_ATTEMPTS=3)

    def failing(_key: str, _content: str) -> None:
        raise OSError("wis2box unreachable")

    failed_run = await publisher.run_due_publications(
        session=db_async, sink=failing, config=config
    )
    assert (failed_run.handled, failed_run.failed) == (1, 1)

    # Retry is due: the same row now lands, and the run is clean.
    log.next_retry_at = log.next_retry_at - timedelta(days=1)
    await db_async.commit()
    healthy = await publisher.run_due_publications(
        session=db_async, sink=lambda _k, _c: None, config=config
    )
    assert (healthy.handled, healthy.failed) == (1, 0)


async def test_job_recovers_after_a_failure(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    incoming: Path,
) -> None:
    client, _ = send_client
    log = await _queued_wis2(client, db_async)
    stored: list[str] = []
    state = {"fail": True}

    def flaky(key: str, _content: str) -> None:
        if state["fail"]:
            raise OSError("down")
        stored.append(key)

    config = Wis2boxConfig(WIS2BOX_INCOMING_DIR=str(incoming))
    await publisher.process_due_publications(
        session=db_async, sink=flaky, config=config
    )
    state["fail"] = False
    await db_async.refresh(log)
    log.next_retry_at = log.next_retry_at - timedelta(days=1)
    await db_async.commit()
    await publisher.process_due_publications(
        session=db_async, sink=flaky, config=config
    )
    await db_async.refresh(log)
    assert (log.status, log.attempts, log.last_error) == ("sent", 2, None)
    assert len(stored) == 1


def test_the_csv_text_reaches_the_shared_storage_as_utf_8(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    text_kept = "a,b\r\n°C,1\n"
    sink = publisher.default_sink(Wis2boxConfig(WIS2BOX_INCOMING_DIR=str(tmp_path)))
    assert sink is not None
    sink("t/x.csv", text_kept)
    assert (tmp_path / "t/x.csv").read_bytes() == text_kept.encode()
    with pytest.raises(ValueError, match="escapes"):
        sink("../outside.csv", "x")

    stored: list[tuple[str, bytes, str]] = []
    monkeypatch.setattr(
        wis2box_incoming, "default_sink", lambda _: lambda *a: stored.append(a)
    )
    bucket = publisher.default_sink(Wis2boxConfig())
    assert bucket is not None
    bucket("t/x.csv", text_kept)
    assert stored == [("t/x.csv", text_kept.encode(), "text/csv")]


@pytest.mark.usefixtures("recipients")
async def test_email_history_follows_the_outbox(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
) -> None:
    client, _ = send_client
    observation = await save(client, accepted=True)
    await client.post(f"/api/v1/eregister/observations/{observation}/email")
    history = f"/api/v1/eregister/observations/{observation}/sends"
    assert (await client.get(history)).json()["sends"][0]["status"] == "queued"
    for mail in (await db_async.scalars(select(OutboundEmail))).all():
        mail.status = "sent"
        mail.sent_at = datetime.now(UTC).replace(tzinfo=None)
    await db_async.commit()
    assert (await client.get(history)).json()["sends"][0]["status"] == "sent"


@pytest.mark.usefixtures("recipients")
async def test_email_history_reports_a_delivery_that_gave_up(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
) -> None:
    client, _ = send_client
    observation = await save(client, accepted=True)
    await client.post(f"/api/v1/eregister/observations/{observation}/email")
    for mail in (await db_async.scalars(select(OutboundEmail))).all():
        mail.status = "failed"
        mail.attempts = 99
        mail.last_error = "mailbox full"
    await db_async.commit()
    sent = (
        await client.get(f"/api/v1/eregister/observations/{observation}/sends")
    ).json()
    assert sent["sends"][0]["status"] == "failed"
    assert sent["sends"][0]["last_error"] == "mailbox full"


@pytest.mark.usefixtures("recipients")
async def test_email_history_reports_a_refused_address_at_once(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
) -> None:
    """#2727: a refused mail is failed on its first attempt with no retry time. It is
    final, so the send must not stay queued until attempts reach the limit."""
    client, _ = send_client
    observation = await save(client, accepted=True)
    await client.post(f"/api/v1/eregister/observations/{observation}/email")
    history = f"/api/v1/eregister/observations/{observation}/sends"
    mails = (await db_async.scalars(select(OutboundEmail))).all()
    # A failed mail the legacy drain will retry is still on its way.
    for mail in mails:
        mail.status = "failed"
        mail.attempts = 1
        mail.last_error = "Delivery failed: RuntimeError"
        mail.next_retry_at = datetime.now(UTC).replace(tzinfo=None)
    await db_async.commit()
    assert (await client.get(history)).json()["sends"][0]["status"] == "queued"
    for mail in mails:
        mail.last_error = "Delivery failed: ValidationError"
        mail.next_retry_at = None
    await db_async.commit()
    sent = (await client.get(history)).json()["sends"][0]
    assert (sent["status"], sent["last_error"]) == (
        "failed",
        "Delivery failed: ValidationError",
    )


# --- Accept, optional review, reject, reopen ------------------------------------


async def as_staff(db_async: AsyncSession, key: str = "eregister.qc") -> User:
    """Switch the request user to someone holding one register permission.

    The role also holds the action keys split from it (#3424), as every role
    holding it does once migration ``eregistersplits20261212`` ran.
    """
    person = await make_user(db_async)
    role, _perms = await make_role_with_permission(db_async, *keys_after_split(key))
    await assign_role(db_async, user=person, role=role)
    app.dependency_overrides[get_browser_or_token_user] = lambda: person
    return person


def qc_url(observation: str, action: str) -> str:
    return f"/api/v1/eregister/observations/{observation}/{action}"


async def set_body(observation: str, body: dict[str, Any]) -> None:
    """Store a body directly (saving a workbook with errors is refused)."""
    await register_exec(
        "UPDATE register_observations SET body = CAST(:b AS jsonb) WHERE id = :i",
        b=json.dumps(body),
        i=observation,
    )


@pytest.mark.usefixtures("incoming", "recipients")
async def test_observer_accepts_alone_and_it_goes_out_at_once(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, observer = send_client
    observation = await save(client)
    accepted = await client.post(
        qc_url(observation, "accept"), json={"reason": "checked against the log"}
    )
    assert accepted.status_code == 200, accepted.text
    body = accepted.json()
    assert body["state"] == "accepted"
    assert body["qc_by"] == str(observer.id)
    assert body["reviewed_at"] is None
    listed = (await client.get(qc_url(observation, "sends"))).json()["sends"]
    assert {(s["target"], s["status"]) for s in listed} == {
        ("wis2", "queued"),
        ("email", "queued"),
    }
    entries = (
        await db_async.scalars(
            select(AuditEntry).where(AuditEntry.entity_id == observation)
        )
    ).all()
    assert [(e.action, e.actor_user_id) for e in entries] == [("accept", observer.id)]
    assert (await client.post(qc_url(observation, "accept"))).status_code == 409


@pytest.mark.usefixtures("incoming", "recipients")
async def test_accept_stores_the_iwxxm_metar_on_the_row(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    observation = await save(client, {**FULL_ROW, "present_wx": "51"})
    accepted = await client.post(qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    require_schemas()
    stored = accepted.json()["iwxxm"]
    assert stored["version"] == "2025-2"
    assert stored["schematron"] == "passed"
    assert "<iwxxm:METAR" in stored["xml"]
    assert stored["valid"] is True, stored["errors"]


@pytest.mark.usefixtures("incoming", "recipients")
async def test_accept_keeps_an_iwxxm_gap_as_an_error_and_still_accepts(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    # FULL_ROW reports ww 06 (dust), which the METAR encoder does not map yet.
    observation = await save(client)
    accepted = await client.post(qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["state"] == "accepted"
    stored = accepted.json()["iwxxm"]
    assert stored["valid"] is False
    assert any("ww 06" in error for error in stored["errors"]), stored["errors"]


@pytest.mark.usefixtures("incoming", "recipients")
async def test_accept_stores_the_bufr_record_with_its_checks(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    observation = await save(client, {**FULL_ROW, "present_wx": "51"})
    accepted = await client.post(qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    stored = accepted.json()["bufr"]
    assert stored["template"] == "Surface-RA-IV-100"
    assert stored["base64"] is not None
    assert stored["checks"], stored


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_broken_bufr_blocks_email_and_wis2(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    observation = await save(client, {**FULL_ROW, "present_wx": "51"})
    accepted = await client.post(qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    # A real message whose values differ from the observation (a decoded mismatch, not
    # an encoding failure): it stays blocked until the observation is corrected.
    broken = {
        **accepted.json()["bufr"],
        "valid": False,
        "errors": ["air_temperature_k: observation 298.55, BUFR 303.55"],
    }
    assert broken["base64"] is not None
    await register_exec(
        "UPDATE register_observations SET bufr = CAST(:b AS jsonb) WHERE id = :i",
        b=json.dumps(broken),
        i=observation,
    )
    email = await client.post(f"/api/v1/eregister/observations/{observation}/email")
    assert email.status_code == 409, email.text
    assert "BUFR check failed" in email.text
    publish = await client.post(f"/api/v1/eregister/observations/{observation}/publish")
    assert publish.status_code == 409, publish.text
    assert "BUFR check failed" in publish.text


@pytest.mark.usefixtures("incoming", "recipients")
async def test_an_iwxxm_encoder_crash_still_accepts_and_is_recorded(
    send_client: tuple[httpx.AsyncClient, User],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client

    def crash(**_kwargs: object) -> dict[str, object]:
        raise KeyError("forced IWXXM crash")

    monkeypatch.setattr("src.eregister.encoders.iwxxm.record_for_row", crash)
    observation = await save(client, {**FULL_ROW, "present_wx": "51"})
    accepted = await client.post(qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["state"] == "accepted"
    assert accepted.json()["iwxxm"]["valid"] is False
    assert accepted.json()["iwxxm"]["errors"] == [
        "encoder failed unexpectedly; see the server log"
    ]


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_bufr_encoder_crash_still_accepts_and_blocks_only_sends(
    send_client: tuple[httpx.AsyncClient, User],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client

    def crash(**_kwargs: object) -> dict[str, object]:
        raise RuntimeError("forced BUFR crash")

    monkeypatch.setattr("src.eregister.encoders.bufr.record_for_row", crash)
    observation = await save(client, {**FULL_ROW, "present_wx": "51"})
    accepted = await client.post(qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["state"] == "accepted"
    assert accepted.json()["bufr"]["valid"] is False
    assert accepted.json()["bufr"]["base64"] is None


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_station_lookup_crash_still_accepts_and_stores_both_as_errors(
    send_client: tuple[httpx.AsyncClient, User],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client

    async def crash(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("forced settings lookup crash")

    # Saving also reads the settings; the crash is set only for the acceptance.
    observation = await save(client, {**FULL_ROW, "present_wx": "51"})
    monkeypatch.setattr("src.eregister.stations.pressure_for", crash)
    accepted = await client.post(qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["iwxxm"]["valid"] is False
    assert accepted.json()["bufr"]["valid"] is False


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_failed_encoding_is_encoded_again_at_send(
    send_client: tuple[httpx.AsyncClient, User],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client

    original = bufr.record_for_row

    def crash(**_kwargs: object) -> dict[str, object]:
        raise RuntimeError("forced BUFR crash")

    monkeypatch.setattr("src.eregister.encoders.bufr.record_for_row", crash)
    observation = await save(client, {**FULL_ROW, "present_wx": "51"})
    accepted = await client.post(qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    # Restore only the encoder: the recipients fixture's patch must stay in place.
    monkeypatch.setattr("src.eregister.encoders.bufr.record_for_row", original)
    # The stored record has no message: the send encodes it again (a transient failure
    # does not block) and stores the new record.
    email = await client.post(f"/api/v1/eregister/observations/{observation}/email")
    assert email.status_code == 202, email.text
    register = await anext(app.dependency_overrides[get_session]())
    stored = await register.scalar(
        text("SELECT bufr FROM register_observations WHERE id = :i"),
        {"i": observation},
    )
    assert stored["valid"] is True
    assert stored["base64"] is not None


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_valid_bufr_allows_email_when_no_record_was_stored(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    observation = await save(client, {**FULL_ROW, "present_wx": "51"}, accepted=True)
    response = await client.post(f"/api/v1/eregister/observations/{observation}/email")
    assert response.status_code == 202, response.text


async def test_other_register_staff_may_accept_too(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    observation = await save(client)
    staff = await as_staff(db_async, "eregister.observe")
    accepted = await client.post(qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["qc_by"] == str(staff.id)


@pytest.mark.usefixtures("incoming", "recipients")
async def test_review_is_optional_recorded_and_never_blocks_sending(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, observer = send_client
    observation = await save(client)
    # The observer cannot review their own record.
    own = await client.post(qc_url(observation, "review"), json={"outcome": "reviewed"})
    assert own.status_code == 403
    assert (await client.post(qc_url(observation, "accept"))).status_code == 200
    queue = "/api/v1/eregister/observations?state=accepted&reviewed=false"
    assert [o["id"] for o in (await client.get(queue)).json()["observations"]] == [
        observation
    ]
    reviewer = await as_staff(db_async, "eregister.send")
    # A query needs a note; a plain review does not.
    bare = await client.post(qc_url(observation, "review"), json={"outcome": "query"})
    assert bare.status_code == 422
    queried = await client.post(
        qc_url(observation, "review"),
        json={"outcome": "query", "note": "Pressure looks high"},
    )
    assert queried.status_code == 200, queried.text
    body = queried.json()
    assert body["state"] == "accepted"
    assert (body["review_outcome"], body["review_note"]) == (
        "query",
        "Pressure looks high",
    )
    assert body["reviewed_by"] == str(reviewer.id)
    assert (await client.get(queue)).json()["observations"] == []
    done = "/api/v1/eregister/observations?reviewed=true"
    assert len((await client.get(done)).json()["observations"]) == 1
    final = await client.post(
        qc_url(observation, "review"), json={"outcome": "reviewed"}
    )
    assert final.json()["review_outcome"] == "reviewed"
    # Nothing was held back or added by the reviews.
    sent = (await client.get(qc_url(observation, "sends"))).json()["sends"]
    assert len(sent) == 2
    actions = (
        await db_async.scalars(
            select(AuditEntry.action)
            .where(AuditEntry.entity_id == observation)
            .order_by(AuditEntry.created_at)
        )
    ).all()
    assert list(actions) == ["accept", "review", "review"]
    del observer


async def updated_at_of(client: httpx.AsyncClient, observation: str) -> str:
    listed = (await client.get("/api/v1/eregister/observations")).json()
    return next(o for o in listed["observations"] if o["id"] == observation)[
        "updated_at"
    ]


async def _edit_after_opening(client: httpx.AsyncClient) -> tuple[str, str]:
    """Two saves within one second: whole seconds would not tell them apart."""
    observation = await save(client)
    opened = datetime.now(UTC).replace(microsecond=100_000) - timedelta(minutes=1)
    saved_at = "UPDATE register_observations SET updated_at = :at WHERE id = :i"
    await register_exec(saved_at, at=opened, i=observation)
    seen = await updated_at_of(client, observation)
    # The observer re-saves after the reviewer opened the record.
    edited = {**FULL_ROW, "air_temp": "0290", "source": "eregister-workbook"}
    again = await client.post(OBS_URL, json=record(body=edited))
    assert again.status_code == 200, again.text
    assert again.json()["id"] == observation
    assert again.json()["updated_at"] != seen
    await register_exec(saved_at, at=opened.replace(microsecond=900_000), i=observation)
    return observation, seen


@pytest.mark.parametrize(
    ("action", "before", "after"),
    [
        ("accept", "draft", "accepted"),
        ("reject", "draft", "rejected"),
        ("reopen", "accepted", "qc_pending"),
    ],
)
async def test_decision_checks_the_version_before_changing_the_observation(
    send_client: tuple[httpx.AsyncClient, User],
    action: str,
    before: str,
    after: str,
) -> None:
    client, _ = send_client
    observation, seen = await _edit_after_opening(client)
    if action == "reopen":
        await set_state(observation, "accepted")
    url = qc_url(observation, action)
    current = await updated_at_of(client, observation)
    assert current != seen
    reason = "Checked against the register"
    stale = await client.post(url, json={"reason": reason, "updated_at": seen})
    assert stale.status_code == 409, stale.text
    assert stale.json()["detail"] == (
        "The observation was saved or decided since you opened it; open it again"
    )
    [held] = (await client.get(OBS_URL)).json()["observations"]
    assert held["state"] == before
    assert held["body"]["air_temp"] == "0290"
    assert held["updated_at"] == current

    fresh = await client.post(url, json={"reason": reason, "updated_at": current})
    assert fresh.status_code == 200, fresh.text
    assert fresh.json()["state"] == after


async def test_correction_checks_the_version_before_it_replaces_the_entry(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    observation, seen = await _edit_after_opening(client)
    current = await updated_at_of(client, observation)
    url = qc_url(observation, "correct")
    body = {**FULL_ROW, "air_temp": "0291", "source": "eregister-workbook"}
    stale = await client.post(url, json={"body": body}, params={"updated_at": seen})
    assert stale.status_code == 409, stale.text
    assert "open it again" in stale.json()["detail"]
    [held] = (await client.get(OBS_URL)).json()["observations"]
    assert (held["id"], held["state"]) == (observation, "draft")
    assert held["body"]["air_temp"] == "0290"
    assert held["updated_at"] == current

    fresh = await client.post(url, json={"body": body}, params={"updated_at": current})
    assert fresh.status_code == 201, fresh.text
    assert fresh.json()["supersedes_id"] == observation


async def test_a_save_that_expects_an_empty_hour_never_replaces_an_entry(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    """Two tabs of one account: the second first save is refused, not taken in place."""
    client, _ = send_client
    empty = {"expect_empty": True}
    first = await client.post(OBS_URL, json=record(), params=empty)
    assert first.status_code == 201, first.text
    edited = {**FULL_ROW, "air_temp": "0290", "source": "eregister-workbook"}
    second = await client.post(OBS_URL, json=record(body=edited), params=empty)
    assert second.status_code == 409, second.text
    assert "already exists" in second.json()["detail"]
    [held] = (await client.get(OBS_URL)).json()["observations"]
    assert held["id"] == first.json()["id"]
    assert held["body"]["air_temp"] == FULL_ROW["air_temp"]


async def test_a_draft_is_saved_again_only_over_the_version_that_was_shown(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    observation, seen = await _edit_after_opening(client)
    current = await updated_at_of(client, observation)
    body = {**FULL_ROW, "air_temp": "0291", "source": "eregister-workbook"}
    stale = await client.post(
        OBS_URL, json=record(body=body), params={"updated_at": seen}
    )
    assert stale.status_code == 409, stale.text
    [held] = (await client.get(OBS_URL)).json()["observations"]
    assert held["body"]["air_temp"] == "0290"

    fresh = await client.post(
        OBS_URL, json=record(body=body), params={"updated_at": current}
    )
    assert fresh.status_code == 200, fresh.text
    assert fresh.json()["id"] == observation


async def test_a_save_never_brings_back_an_entry_that_was_rejected(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    observation = await save(client)
    seen = await updated_at_of(client, observation)
    rejected = await client.post(
        qc_url(observation, "reject"), json={"reason": "Readings of another hour"}
    )
    assert rejected.status_code == 200, rejected.text

    late = await client.post(OBS_URL, json=record(), params={"updated_at": seen})
    assert late.status_code == 409, late.text
    assert "was rejected or replaced since" in late.json()["detail"]
    held = (await client.get(OBS_URL)).json()["observations"]
    assert [(o["id"], o["state"]) for o in held] == [(observation, "rejected")]

    new = await client.post(OBS_URL, json=record(), params={"expect_empty": True})
    assert new.status_code == 201, new.text


async def test_two_saves_within_one_second_are_two_versions(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    observation = await save(client)

    async def saved_at(moment: str) -> str:
        await register_exec(
            "UPDATE register_observations SET updated_at = :at WHERE id = :i",
            at=datetime.fromisoformat(moment),
            i=observation,
        )
        return await updated_at_of(client, observation)

    seen = await saved_at("2026-10-19T12:01:05.100000+00:00")
    assert seen == "2026-10-19T12:01:05.100000Z"
    current = await saved_at("2026-10-19T12:01:05.900000+00:00")
    accept = qc_url(observation, "accept")
    stale = await client.post(accept, json={"updated_at": seen})
    assert stale.status_code == 409, stale.text
    fresh = await client.post(accept, json={"updated_at": current})
    assert fresh.status_code == 200, fresh.text


async def test_whole_seconds_are_an_older_pages_version_only_in_a_review(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    """Saves and decisions took no version before, so no older page can send one."""
    client, _ = send_client
    observation = await save(client)
    await register_exec(
        "UPDATE register_observations SET updated_at = '2026-10-19T12:01:05.9Z'"
    )
    seen = "2026-10-19T12:01:05.000000Z"
    body = {**FULL_ROW, "source": "eregister-workbook"}
    answers = [
        await client.post(OBS_URL, json=record(), params={"updated_at": seen}),
        await client.post(
            qc_url(observation, "correct"),
            json={"body": body},
            params={"updated_at": seen},
        ),
        await client.post(qc_url(observation, "accept"), json={"updated_at": seen}),
    ]
    assert [answer.status_code for answer in answers] == [409, 409, 409]
    await as_staff(db_async, "eregister.send")
    review = await client.post(
        qc_url(observation, "review"), json={"outcome": "reviewed", "updated_at": seen}
    )
    assert review.status_code == 200, review.text


@pytest.mark.parametrize("sent", ["2026-10-19T12:00:00", "soon"])
async def test_a_version_without_a_time_zone_is_refused(
    send_client: tuple[httpx.AsyncClient, User], sent: str
) -> None:
    client, _ = send_client
    observation = await save(client)
    body = {**FULL_ROW, "source": "eregister-workbook"}
    for url, sent_body in (
        (OBS_URL, record()),
        (qc_url(observation, "correct"), {"body": body}),
    ):
        refused = await client.post(url, json=sent_body, params={"updated_at": sent})
        assert refused.status_code == 422, refused.text


async def test_a_correction_keeps_the_station_values_that_it_does_not_send(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    named = {"station_name": "Made-up airfield", "aerodrome_icao": "TGPZ"}
    observation = await save(client, **named)
    body = {**FULL_ROW, "source": "eregister-workbook"}
    for sent, kept in (
        ({}, named),
        ({"station_name": "New name"}, {**named, "station_name": "New name"}),
        ({"station_name": None}, {**named, "station_name": None}),
        (named, named),
        ({"station_name": ""}, {**named, "station_name": None}),
        ({"aerodrome_icao": None}, dict.fromkeys(named)),
    ):
        corrected = await client.post(
            qc_url(observation, "correct"), json={"body": body, **sent}
        )
        assert corrected.status_code == 201, corrected.text
        assert {key: corrected.json()[key] for key in named} == kept
        observation = corrected.json()["id"]


async def test_correction_without_a_version_works_as_before(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    observation, _ = await _edit_after_opening(client)
    body = {**FULL_ROW, "air_temp": "0291", "source": "eregister-workbook"}
    saved = await client.post(qc_url(observation, "correct"), json={"body": body})
    assert saved.status_code == 201, saved.text


async def test_review_of_a_reading_changed_after_it_was_opened_is_a_conflict(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    observation, seen = await _edit_after_opening(client)
    await as_staff(db_async, "eregister.send")
    stale = await client.post(
        qc_url(observation, "review"),
        json={"outcome": "reviewed", "updated_at": seen},
    )
    assert stale.status_code == 409, stale.text
    current = await updated_at_of(client, observation)
    assert current != seen
    fresh = await client.post(
        qc_url(observation, "review"),
        json={"outcome": "reviewed", "updated_at": current},
    )
    assert fresh.status_code == 200, fresh.text


async def test_review_is_refused_for_rejected_observations(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    observation = await save(client)
    await set_state(observation, "rejected")
    await as_staff(db_async)
    response = await client.post(
        qc_url(observation, "review"), json={"outcome": "reviewed"}
    )
    assert response.status_code == 409


async def test_qc_needs_register_access(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    observation = await save(client)
    plain = await make_user(db_async)
    app.dependency_overrides[get_browser_or_token_user] = lambda: plain
    for action in ("accept", "reject", "reopen"):
        response = await client.post(
            qc_url(observation, action), json={"reason": "x y z"}
        )
        assert response.status_code == 403, action
    review = await client.post(
        qc_url(observation, "review"), json={"outcome": "reviewed"}
    )
    assert review.status_code == 403


async def test_accept_rejects_a_workbook_that_fails_validation(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    observation = await save(client)
    await set_body(observation, {**FULL_ROW, "dew_point": "290"})
    response = await client.post(qc_url(observation, "accept"))
    assert response.status_code == 422
    assert "dew_point" in response.json()["detail"]["message"]
    assert any(i["field"] == "dew_point" for i in response.json()["detail"]["issues"])
    EregisterValidationError.model_validate(response.json())


async def test_reject_and_reopen_need_a_reason(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    observation = await save(client)
    await as_staff(db_async)
    assert (await client.post(qc_url(observation, "reject"))).status_code == 422
    rejected = await client.post(
        qc_url(observation, "reject"), json={"reason": "Wrong station"}
    )
    assert rejected.status_code == 200
    assert rejected.json()["state"] == "rejected"
    assert (await client.post(qc_url(observation, "accept"))).status_code == 409
    assert (await client.post(qc_url(observation, "reopen"))).status_code == 422
    reopened = await client.post(
        qc_url(observation, "reopen"), json={"reason": "Observer corrected it"}
    )
    assert reopened.json()["state"] == "qc_pending"
    accepted = await client.post(qc_url(observation, "accept"))
    assert accepted.json()["state"] == "accepted"
    assert (await client.post(qc_url(observation, "accept"))).status_code == 409
    actions = (
        await db_async.scalars(
            select(AuditEntry.action)
            .where(AuditEntry.entity_id == observation)
            .order_by(AuditEntry.created_at)
        )
    ).all()
    assert list(actions) == ["reject", "reopen", "accept"]


async def test_qc_unknown_observation_is_404_and_metar_is_not_accepted(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    metar = await save(client, kind="METAR")
    assert (await client.post(qc_url(str(uuid4()), "accept"))).status_code == 404
    assert (await client.post(qc_url(metar, "accept"))).status_code == 409


async def test_queue_filters_by_state_and_pages(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    base = "/api/v1/eregister/observations"
    first = await save(client)
    await save(client, observed_at=(OBSERVED + timedelta(minutes=1)).isoformat())
    third = await save(
        client, accepted=True, observed_at=(OBSERVED + timedelta(minutes=2)).isoformat()
    )
    listed = (await client.get(f"{base}?state=draft")).json()
    assert listed["total"] == 2
    assert first in {o["id"] for o in listed["observations"]}
    listed = (await client.get(f"{base}?state=accepted")).json()
    assert [o["id"] for o in listed["observations"]] == [third]
    listed = (await client.get(f"{base}?state=draft,accepted")).json()
    assert listed["total"] == 3
    page = (await client.get(f"{base}?limit=2&offset=2")).json()
    assert page["total"] == 3
    assert [o["id"] for o in page["observations"]] == [first]
    assert (await client.get(f"{base}?state=bogus")).status_code == 422
    # Queue rows carry the coded row, findings and who recorded them.
    row = (await client.get(f"{base}?state=draft")).json()["observations"][0]
    assert row["coded"].startswith("AAXX 30124 78958")
    assert row["actor_name"]
    assert isinstance(row["issues"], list)


async def test_a_recorder_without_a_name_never_shows_an_email(
    db_async: AsyncSession,
) -> None:
    named, unnamed = await make_user(db_async), await make_user(db_async)
    await drop_name(db_async, unnamed)
    ids = {str(named.id), str(unnamed.id), "not-an-id"}
    assert await entries.actor_names(db_async, ids) == {
        str(named.id): "Test User",
        str(unnamed.id): None,
    }


@pytest.mark.usefixtures("incoming")
async def test_wis2_needs_acceptance_but_email_does_not(
    send_client: tuple[httpx.AsyncClient, User],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    monkeypatch.setattr(sends.eregister_settings, "SEND_REQUIRE_ACCEPTED", False)
    monkeypatch.setattr(sends.eregister_settings, "OBS_RECIPIENTS", "a@gms.test")
    observation = await save(client)
    base = f"/api/v1/eregister/observations/{observation}"
    refused = await client.post(f"{base}/publish")
    assert refused.status_code == 409
    assert refused.json()["detail"] == "Only QC-accepted observations can be sent"
    assert (await client.post(f"{base}/email")).status_code == 202


@pytest.mark.usefixtures("incoming")
async def test_reopen_is_refused_once_queued_for_wis2(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    observation = await save(client, accepted=True)
    queued = await client.post(f"/api/v1/eregister/observations/{observation}/publish")
    assert queued.status_code == 202, queued.text
    await as_staff(db_async)
    response = await client.post(
        qc_url(observation, "reopen"), json={"reason": "Found an error"}
    )
    assert response.status_code == 409
    assert "WIS2" in response.json()["detail"]


# --- Saving: validation, one live row per hour, corrections ---------------------

OBS_URL = "/api/v1/eregister/observations"


def record(**changes: Any) -> dict[str, Any]:
    return {
        "station_id": "78958",
        "kind": "SYNOP",
        "observed_at": OBSERVED.isoformat(),
        "body": {**FULL_ROW, "source": "eregister-workbook"},
        **changes,
    }


async def test_save_refuses_a_synop_with_errors_and_returns_the_issues(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    bad = record(body={**FULL_ROW, "dew_point": "290"})
    response = await client.post(OBS_URL, json=bad)
    assert response.status_code == 422
    detail = response.json()["detail"]
    assert "dew_point" in detail["message"]
    assert any(i["code"] == "dew_above_air" for i in detail["issues"])
    EregisterValidationError.model_validate(response.json())
    assert (await client.get(OBS_URL)).json()["observations"] == []


async def test_save_refuses_a_workbook_time_that_differs_from_observed_at(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    for changes in ({"time_utc": "09"}, {"day": "29"}):
        response = await client.post(OBS_URL, json=record(body={**FULL_ROW, **changes}))
        assert response.status_code == 422, changes
        codes = {i["code"] for i in response.json()["detail"]["issues"]}
        assert "time_mismatch" in codes


async def test_save_allows_warnings_and_does_not_validate_aviation_text(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    at = OBSERVED + timedelta(hours=1)  # 13 UTC is a non-synoptic hour: a warning
    ok = await client.post(
        OBS_URL,
        json=record(observed_at=at.isoformat(), body={**FULL_ROW, "time_utc": "13"}),
    )
    assert ok.status_code == 201, ok.text
    metar = await client.post(OBS_URL, json=record(kind="METAR", body={"x": "y"}))
    assert metar.status_code == 201


async def test_a_failing_history_query_does_not_break_saving_or_correcting(
    send_client: tuple[httpx.AsyncClient, User], monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = send_client
    real_text = entries.text

    def broken_history(sql: str) -> Any:
        # Only the hour-to-hour history query fails; the transaction goes on.
        if "ORDER BY created_at DESC LIMIT 1" in sql:
            return real_text("SELECT body FROM no_such_history_table")
        return real_text(sql)

    monkeypatch.setattr(entries, "text", broken_history)
    first = await client.post(OBS_URL, json=record())
    assert first.status_code == 201, first.text
    edited = {**FULL_ROW, "air_temp": "0291", "source": "eregister-workbook"}
    corrected = await client.post(
        f"{OBS_URL}/{first.json()['id']}/correct",
        json={"body": edited, "reason": "typo in the air temperature"},
    )
    assert corrected.status_code == 201, corrected.text


async def test_resaving_the_same_hour_updates_the_observers_own_draft(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    first = await client.post(OBS_URL, json=record())
    assert first.status_code == 201
    edited = {**FULL_ROW, "air_temp": "0290", "source": "eregister-workbook"}
    again = await client.post(OBS_URL, json=record(body=edited))
    assert again.status_code == 200, again.text
    assert again.json()["id"] == first.json()["id"]
    assert again.json()["body"]["air_temp"] == "0290"
    assert len((await client.get(OBS_URL)).json()["observations"]) == 1
    # Someone else cannot overwrite it.
    await as_staff(db_async, "eregister.observe")
    clash = await client.post(OBS_URL, json=record())
    assert clash.status_code == 409
    assert first.json()["id"] in clash.json()["detail"]


async def test_an_accepted_hour_cannot_be_resaved_only_corrected(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    await save(client, accepted=True)
    assert (await client.post(OBS_URL, json=record())).status_code == 409


async def test_the_database_allows_one_live_row_per_station_hour_and_kind(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    observation = await save(client)
    with pytest.raises(IntegrityError):
        await register_exec(
            "INSERT INTO register_observations (id, station_id, kind, observed_at,"
            " body, actor_id) VALUES (gen_random_uuid(), '78958', 'SYNOP',"
            " :at, '{}', 'x')",
            at=OBSERVED,
        )
    # A rejected row leaves the live set, so the hour can be keyed again.
    await set_state(observation, "rejected")
    assert (await client.post(OBS_URL, json=record())).status_code == 201


def update_sequence(content: str) -> str:
    """The correction count, which the queued CSV carries for BUFR Section 1."""
    head, values = list(csv.reader(io.StringIO(content)))
    return values[head.index("update_sequence_number")]


@pytest.mark.usefixtures("incoming", "recipients")
async def test_correction_after_wis2_is_sent_again_marked_as_a_correction(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    original = await save(client)
    assert (await client.post(qc_url(original, "accept"))).status_code == 200
    await publisher.process_due_publications(
        session=db_async, config=sends.wis2box_settings
    )
    fixed_body = {**FULL_ROW, "air_temp": "0290", "source": "eregister-workbook"}
    fixed = await client.post(
        qc_url(original, "correct"), json={"body": fixed_body, "reason": "typo"}
    )
    assert fixed.status_code == 201, fixed.text
    replacement = fixed.json()
    assert replacement["supersedes_id"] == original
    assert replacement["state"] == "draft"
    listed = {
        o["id"]: o["state"] for o in (await client.get(OBS_URL)).json()["observations"]
    }
    # The old reading stays listed (the UI shows it struck through).
    assert listed == {original: "superseded", replacement["id"]: "draft"}
    again = await client.post(qc_url(original, "correct"), json={"body": fixed_body})
    assert again.status_code == 409
    assert "superseded" in again.json()["detail"]
    # Accepting the replacement queues a correction for the sent hour.
    accepted = await client.post(qc_url(replacement["id"], "accept"))
    assert accepted.status_code == 200
    sent = (await client.get(qc_url(replacement["id"], "sends"))).json()["sends"]
    wis2 = [s for s in sent if s["target"] == "wis2"]
    assert [(s["status"], s["is_correction"]) for s in wis2] == [("queued", True)]
    email = [s for s in sent if s["target"] == "email"]
    assert [s["is_correction"] for s in email] == [True]
    holders = await register_rows(
        "SELECT observation_id FROM observations.publish_gate"
    )
    assert [str(r["observation_id"]) for r in holders] == [replacement["id"]]
    mails = (await db_async.scalars(select(OutboundEmail))).all()
    assert any(mail.subject.startswith("COR SYNOP") for mail in mails)
    assert any(m.html and "CCA" in m.html for m in mails)
    assert {s["correction_indicator"] for s in wis2 + email} == {"CCA"}
    stored = (
        await db_async.scalars(
            select(ERegisterSend).where(ERegisterSend.target == "wis2")
        )
    ).all()
    assert [
        r.detail["correction_indicator"] for r in stored if r.detail.get("correction")
    ] == ["CCA"]

    queued = [r for r in stored if r.detail.get("correction")]
    assert [update_sequence(r.detail["content"]) for r in queued] == ["1"]
    # The same hour cannot be sent a second time as a plain publish.
    assert (await client.post(publish_url(replacement["id"]))).status_code == 409
    # Its file failed for good and is sent again by hand: still the correction, so the
    # sequence number stays 1 and never falls back to that of the original.
    [failed] = queued
    failed.status = "failed"
    failed.next_retry_at = None
    await db_async.commit()
    resent = await client.post(publish_url(replacement["id"]))
    assert resent.status_code in (200, 201, 202), resent.text
    assert resent.json()["is_correction"] is True
    assert resent.json()["correction_indicator"] == "CCA"
    newest = (
        await db_async.scalars(
            select(ERegisterSend)
            .where(ERegisterSend.observation_id == UUID(replacement["id"]))
            .where(ERegisterSend.target == "wis2")
            .where(ERegisterSend.status == "queued")
        )
    ).one()
    assert update_sequence(newest.detail["content"]) == "1"


@pytest.mark.usefixtures("incoming", "recipients")
@pytest.mark.parametrize("own", ["failed", "failed with the other mark", "missing"])
@pytest.mark.parametrize(
    "original", ["file", "file, hour handed back", "refused", "only the hour"]
)
async def test_a_file_is_a_correction_when_the_original_had_one(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    original: str,
    own: str,
) -> None:
    """Neither the holder of the hour nor an earlier try decides it."""
    client, _ = send_client
    had_file = original.startswith("file")

    async def wis2_row(observation: str) -> ERegisterSend:
        return (
            await db_async.scalars(
                select(ERegisterSend)
                .where(ERegisterSend.observation_id == UUID(observation))
                .where(ERegisterSend.target == "wis2")
                .order_by(ERegisterSend.created_at.desc())
                .limit(1)
            )
        ).one()

    first = await save(client)
    assert (await client.post(qc_url(first, "accept"))).status_code == 200
    row = await wis2_row(first)
    if original == "refused":
        row.status = "failed"
        row.detail = {"refused": True, "policy": True}
    elif original == "only the hour":
        # The process stopped after the claim of the hour and before the row.
        await db_async.delete(row)
    await db_async.commit()
    if original in ("refused", "file, hour handed back"):
        register = await anext(app.dependency_overrides[get_session]())
        await register.execute(text("DELETE FROM observations.publish_gate"))
        await register.commit()
    fixed = await client.post(
        qc_url(first, "correct"),
        json={"body": {**FULL_ROW, "air_temp": "0290"}, "reason": "typo"},
    )
    assert fixed.status_code == 201, fixed.text
    replacement = fixed.json()["id"]
    assert (await client.post(qc_url(replacement, "accept"))).status_code == 200
    tried = await wis2_row(replacement)
    assert tried.detail["correction"] is had_file
    assert update_sequence(tried.detail["content"]) == str(int(had_file))
    if own == "missing":
        await db_async.delete(tried)
    else:
        tried.status = "failed"
        tried.next_retry_at = None
        if own != "failed":
            tried.detail = {**tried.detail, "correction": not had_file}
    await db_async.commit()

    resent = await client.post(publish_url(replacement))
    assert resent.status_code in (200, 201, 202), resent.text
    assert resent.json()["is_correction"] is had_file
    newest = await wis2_row(replacement)
    assert newest.status == "queued"
    assert update_sequence(newest.detail["content"]) == str(int(had_file))


async def test_a_bad_or_rejected_correction_is_refused(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    observation = await save(client)
    bad = await client.post(
        qc_url(observation, "correct"),
        json={"body": {**FULL_ROW, "dew_point": "290"}},
    )
    assert bad.status_code == 422
    assert (await client.get(OBS_URL)).json()["observations"][0]["state"] == "draft"
    missing = await client.post(
        qc_url(str(uuid4()), "correct"), json={"body": FULL_ROW}
    )
    assert missing.status_code == 404
    await set_state(observation, "rejected")
    refused = await client.post(qc_url(observation, "correct"), json={"body": FULL_ROW})
    assert refused.status_code == 409
    assert "rejected" in refused.json()["detail"]


# --- ADR-0032 observation store and publish gate -------------------------------


def test_official_source_follows_the_schedule_in_utc() -> None:
    noon = datetime(2026, 3, 30, 12, 30, tzinfo=UTC)
    night = datetime(2026, 3, 30, 2, 0, tzinfo=UTC)
    assert gate.official_source("automatic", [], noon) == "automatic"
    assert gate.official_source("manual", [], night) == "manual"
    hours = list(range(10, 22))
    assert gate.official_source("hybrid", hours, noon) == "manual"
    assert gate.official_source("hybrid", hours, night) == "automatic"
    assert gate.valid_hour(noon) == datetime(2026, 3, 30, 12, 0, tzinfo=UTC)


async def register_rows(sql: str, **params: Any) -> list[dict[str, Any]]:
    """Query the register DB through the test's session override."""
    async with asynccontextmanager(app.dependency_overrides[get_session])() as value:
        result = await value.execute(text(sql), params)
        return [dict(row) for row in result.mappings()]


async def register_exec(sql: str, **params: Any) -> None:
    async with asynccontextmanager(app.dependency_overrides[get_session])() as value:
        await value.execute(text(sql), params)
        await value.commit()


def publish_url(observation: str) -> str:
    return f"/api/v1/eregister/observations/{observation}/publish"


async def test_gate_refuses_an_hour_the_schedule_gives_to_automatic(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    incoming: Path,
) -> None:
    client, _ = send_client
    await register_exec(
        "UPDATE observations.stations SET schedule = 'automatic', source_kind = 'automatic'"
    )
    observation = await save(client, accepted=True)
    refused = await client.post(publish_url(observation))
    assert refused.status_code == 409
    assert "automatic source" in refused.json()["detail"]
    assert (
        await publisher.process_due_publications(
            session=db_async, config=sends.wis2box_settings
        )
        == 0
    )
    assert not found(incoming, "*.csv")
    decisions = await register_rows(
        "SELECT outcome, official_source FROM observations.publish_gate_decisions"
    )
    assert decisions == [{"outcome": "refused", "official_source": "automatic"}]
    assert await register_rows("SELECT * FROM observations.publish_gate") == []


@pytest.mark.usefixtures("incoming")
async def test_hybrid_station_publishes_only_its_manual_hours(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    # OBSERVED is 12 UTC: manual by day, automatic overnight.
    await register_exec(
        "UPDATE observations.stations SET schedule = 'hybrid',"
        " manual_hours_utc = ARRAY[12, 13]::smallint[]"
    )
    day = await save(client, accepted=True)
    assert (await client.post(publish_url(day))).status_code == 202
    await register_exec("UPDATE observations.stations SET manual_hours_utc = '{}'")
    night = await save(
        client,
        accepted=True,
        observed_at=(OBSERVED + timedelta(hours=1)).isoformat(),
        body={**FULL_ROW, "time_utc": "13"},
    )
    assert (await client.post(publish_url(night))).status_code == 409


@pytest.mark.usefixtures("incoming")
async def test_unregistered_station_is_refused(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    await register_exec("DELETE FROM observations.stations")
    observation = await save(client, accepted=True)
    refused = await client.post(publish_url(observation))
    assert refused.status_code == 409
    assert "registry" in refused.json()["detail"]


async def test_a_station_hour_publishes_once_even_for_a_second_observation(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    incoming: Path,
) -> None:
    client, _ = send_client
    first = await save(client, accepted=True)
    second = await save(
        client,
        accepted=True,
        observed_at=(OBSERVED + timedelta(minutes=20)).isoformat(),
    )
    assert (await client.post(publish_url(first))).status_code == 202
    other = await client.post(publish_url(second))
    assert other.status_code == 409
    assert "already claimed" in other.json()["detail"]
    # resend cannot bypass the gate or queue the same file twice
    assert (
        await client.post(publish_url(first), json={"resend": True})
    ).status_code == 409
    await publisher.process_due_publications(
        session=db_async, config=sends.wis2box_settings
    )
    assert len(found(incoming, "wmo_data_*.csv")) == 1
    outcomes = [
        row["outcome"]
        for row in await register_rows(
            "SELECT outcome FROM observations.publish_gate_decisions ORDER BY decided_at"
        )
    ]
    assert outcomes == ["claimed", "refused", "reused"]


async def test_concurrent_publishes_of_one_station_hour_queue_exactly_one(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    incoming: Path,
) -> None:
    client, _ = send_client
    observations = [
        await save(
            client,
            accepted=True,
            observed_at=(OBSERVED + timedelta(minutes=minute)).isoformat(),
        )
        for minute in range(4)
    ]
    results = await asyncio.gather(
        *(client.post(publish_url(obs)) for obs in observations)
    )
    assert sorted(r.status_code for r in results) == [202, 409, 409, 409]
    claims = await register_rows("SELECT observation_id FROM observations.publish_gate")
    assert len(claims) == 1
    queued = (
        await db_async.scalars(
            select(ERegisterSend).where(ERegisterSend.target == "wis2")
        )
    ).all()
    assert len(queued) == 1
    await publisher.process_due_publications(
        session=db_async, config=sends.wis2box_settings
    )
    assert len(found(incoming, "wmo_data_*.csv")) == 1


@pytest.mark.usefixtures("incoming")
async def test_concurrent_publishes_of_the_same_observation_queue_one(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
) -> None:
    client, _ = send_client
    observation = await save(client, accepted=True)
    results = await asyncio.gather(
        *(client.post(publish_url(observation)) for _ in range(3))
    )
    assert sorted(r.status_code for r in results) == [202, 409, 409]
    queued = (
        await db_async.scalars(
            select(ERegisterSend).where(ERegisterSend.target == "wis2")
        )
    ).all()
    assert len(queued) == 1


@pytest.mark.usefixtures("send_client")
async def test_upsert_is_idempotent_and_flags_non_hourly_rows() -> None:
    async with asynccontextmanager(app.dependency_overrides[get_session])() as value:
        for reading in (21.0, 22.5):
            await store.upsert_observation(
                value,
                station_id="78958",
                element="air_temperature",
                valid_time_utc=OBSERVED,
                source="sutron",
                value=reading,
                unit="degC",
            )
        await store.upsert_observation(
            value,
            station_id="78958",
            element="air_temperature",
            valid_time_utc=OBSERVED + timedelta(minutes=7),
            source="sutron",
            value=23.0,
        )
        await store.upsert_observation(
            value,
            station_id="78958",
            element="air_temperature",
            valid_time_utc=OBSERVED,
            source="eregister",
            value=22.0,
        )
        with pytest.raises(ValueError, match="timezone-aware"):
            await store.upsert_observation(
                value,
                station_id="78958",
                element="x",
                valid_time_utc=OBSERVED.replace(tzinfo=None),
                source="s",
                value=1,
            )
    rows = await register_rows(
        "SELECT source, value, is_hourly FROM observations.observations"
        " ORDER BY source, valid_time_utc"
    )
    assert rows == [
        {"source": "eregister", "value": 22.0, "is_hourly": True},
        {"source": "sutron", "value": 22.5, "is_hourly": True},
        {"source": "sutron", "value": 23.0, "is_hourly": False},
    ]


@pytest.mark.usefixtures("recipients")
async def test_a_failed_original_cannot_overwrite_its_correction_on_retry(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    incoming: Path,
) -> None:
    client, _ = send_client
    original = await save(client)
    assert (await client.post(qc_url(original, "accept"))).status_code == 200
    delivered: list[str] = []

    def unreachable(_key: str, _content: str) -> None:
        raise OSError("wis2box unreachable")

    config = Wis2boxConfig(WIS2BOX_INCOMING_DIR=str(incoming), WIS2BOX_MAX_ATTEMPTS=5)
    await publisher.process_due_publications(
        session=db_async, sink=unreachable, config=config
    )
    fixed_body = {**FULL_ROW, "air_temp": "0290", "source": "eregister-workbook"}
    fixed = await client.post(
        qc_url(original, "correct"), json={"body": fixed_body, "reason": "typo"}
    )
    replacement = fixed.json()["id"]
    assert (await client.post(qc_url(replacement, "accept"))).status_code == 200

    def recording(_key: str, content: str) -> None:
        delivered.append(content)

    # Both retries are now due; only the correction may still be delivered.
    for log in await db_async.scalars(select(ERegisterSend)):
        log.next_retry_at = None
    await db_async.commit()
    await publisher.process_due_publications(
        session=db_async, sink=recording, config=config
    )
    assert len(delivered) == 1
    assert "290" in delivered[0] or "302.15" in delivered[0]
    old = (await client.get(qc_url(original, "sends"))).json()["sends"]
    wis2 = [s for s in old if s["target"] == "wis2"]
    assert [s["status"] for s in wis2] == ["failed"]
    assert "correction" in (wis2[0]["last_error"] or "")


async def test_reopening_a_rejected_hour_that_was_keyed_again_is_a_conflict(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    first = await save(client)
    await as_staff(db_async)
    rejected = await client.post(
        qc_url(first, "reject"), json={"reason": "Wrong station"}
    )
    assert rejected.status_code == 200
    second = await client.post(OBS_URL, json=record())
    assert second.status_code == 201
    # The hour is occupied again: reopening the first would break the one-live-row rule.
    reopen = await client.post(
        qc_url(first, "reopen"), json={"reason": "Observer corrected it"}
    )
    assert reopen.status_code == 409, reopen.text
    assert "holds this hour" in reopen.json()["detail"]
    state = {
        o["id"]: o["state"] for o in (await client.get(OBS_URL)).json()["observations"]
    }
    assert state[first] == "rejected"


async def test_editing_a_reviewed_draft_clears_the_review(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, observer = send_client
    first = await client.post(OBS_URL, json=record())
    observation = first.json()["id"]
    await as_staff(db_async, "eregister.send")
    reviewed = await client.post(
        qc_url(observation, "review"), json={"outcome": "reviewed"}
    )
    assert reviewed.json()["review_outcome"] == "reviewed"
    # The observer changes the reading after the review.
    app.dependency_overrides[get_browser_or_token_user] = lambda: observer
    edited = {**FULL_ROW, "air_temp": "0290", "source": "eregister-workbook"}
    again = await client.post(OBS_URL, json=record(body=edited))
    assert again.status_code == 200, again.text
    body = again.json()
    assert body["review_outcome"] is None
    assert body["reviewed_by"] is None
    assert body["reviewed_at"] is None
    unreviewed = "/api/v1/eregister/observations?reviewed=false"
    assert [o["id"] for o in (await client.get(unreviewed)).json()["observations"]] == [
        observation
    ]


def test_migration_keeps_the_publish_gate_holder_when_resolving_duplicate_rows(
    fresh_weather_engine: Engine,
) -> None:
    config = Config(str(ROOT / "src/eregister/alembic.ini"))
    config.attributes["expected_database"] = fresh_weather_engine.url.database
    older, newer = uuid4(), uuid4()
    with fresh_weather_engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "eregister_0003")
        for row, created in ((older, "2026-03-30 12:05"), (newer, "2026-03-30 12:30")):
            connection.execute(
                text(
                    "INSERT INTO register_observations (id, station_id, kind,"
                    " observed_at, body, state, actor_id, created_at) VALUES (:i,"
                    " '78958', 'SYNOP', :at, '{}', 'accepted', 'x', :c)"
                ),
                {"i": row, "at": OBSERVED, "c": created + "+00"},
            )
        # The older row already published the hour.
        connection.execute(
            text(
                "INSERT INTO observations.publish_gate (station_id, valid_hour,"
                " source, observation_id) VALUES ('78958', :at, 'manual', :i)"
            ),
            {"at": OBSERVED, "i": older},
        )
        command.upgrade(config, "head")
        states = dict(
            connection.execute(
                text("SELECT id, state FROM register_observations")
            ).all()
        )
    assert states == {older: "accepted", newer: "superseded"}


async def test_a_refused_hand_off_after_acceptance_is_explained_in_the_history(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    # No WIS2 sink and no recipients are configured here.
    observation = await save(client)
    assert (await client.post(qc_url(observation, "accept"))).status_code == 200
    sends_ = (await client.get(qc_url(observation, "sends"))).json()["sends"]
    by_target = {s["target"]: s for s in sends_}
    assert {t: s["status"] for t, s in by_target.items()} == {
        "wis2": "failed",
        "email": "failed",
    }
    assert "not configured" in by_target["wis2"]["last_error"]
    assert by_target["email"]["last_error"]


@pytest.mark.usefixtures("recipients")
async def test_an_original_paused_after_claiming_the_hour_cannot_overtake_its_correction(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    incoming: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    original = await save(client)
    claimed, proceed = asyncio.Event(), asyncio.Event()
    real_claim = gate.claim_manual_hour
    calls = 0

    async def paused_claim(*args: Any, **kwargs: Any) -> Any:
        nonlocal calls
        calls += 1
        result = await real_claim(*args, **kwargs)
        if calls == 1:
            claimed.set()
            await proceed.wait()
        return result

    monkeypatch.setattr(gate, "claim_manual_hour", paused_claim)
    accepting = asyncio.create_task(client.post(qc_url(original, "accept")))
    await asyncio.wait_for(claimed.wait(), 10)
    fixed_body = {**FULL_ROW, "air_temp": "0290", "source": "eregister-workbook"}
    # The correction waits for the original's queueing (same station-hour lock).
    fixing = asyncio.create_task(
        client.post(
            qc_url(original, "correct"), json={"body": fixed_body, "reason": "typo"}
        )
    )
    await wait_until_blocked()
    assert not fixing.done()
    proceed.set()
    assert (await asyncio.wait_for(accepting, 20)).status_code == 200
    fixed = await asyncio.wait_for(fixing, 20)
    replacement = fixed.json()["id"]
    accepted = await client.post(qc_url(replacement, "accept"))
    assert accepted.status_code == 200

    config = Wis2boxConfig(WIS2BOX_INCOMING_DIR=str(incoming), WIS2BOX_MAX_ATTEMPTS=5)
    delivered: list[str] = []

    def recording(_key: str, content: str) -> None:
        delivered.append(content)

    await publisher.process_due_publications(
        session=db_async, sink=recording, config=config
    )
    # Only the correction goes out; the original never lands over it.
    assert len(delivered) == 1
    assert ",301.15," not in delivered[0]


async def test_list_can_find_the_record_for_one_hour_and_bounds_the_offset(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    observation = await save(client)
    exact = await client.get(OBS_URL, params={"observed_at": OBSERVED.isoformat()})
    assert [o["id"] for o in exact.json()["observations"]] == [observation]
    other = await client.get(
        OBS_URL, params={"observed_at": (OBSERVED + timedelta(hours=1)).isoformat()}
    )
    assert other.json()["observations"] == []
    too_far = await client.get(OBS_URL, params={"offset": 9223372036854775808})
    assert too_far.status_code == 422


async def test_an_overlong_workbook_value_is_a_422_with_the_field_named(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    response = await client.post(
        OBS_URL,
        json=record(body={**FULL_ROW, "day": "123", "source": "eregister-workbook"}),
    )
    assert response.status_code == 422, response.text
    issues = response.json()["detail"]["issues"]
    assert [(i["field"], i["code"]) for i in issues] == [("day", "invalid_value")]


async def test_a_refused_hand_off_survives_the_rollback_that_expires_the_user(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, user = send_client
    observation = await save(client)
    await set_state(observation, "accepted")
    # The user object belongs to the session that is rolled back after a refusal.
    db_async.add(user)
    async with asynccontextmanager(app.dependency_overrides[get_session])() as register:
        await sends.dispatch_after_acceptance(
            session=db_async,
            register=register,
            observation_id=UUID(observation),
            user=user,
        )
    logs = (await db_async.scalars(select(ERegisterSend))).all()
    assert {(log.target, log.status) for log in logs} == {
        ("wis2", "failed"),
        ("email", "failed"),
    }
    assert {log.created_by for log in logs} == {user.id}
    # Neither WIS2 nor recipients are configured here: a fault, not a refusal by
    # design, so the failed-send duty alert still counts both (#2789).
    assert [log.detail for log in logs] == [{"refused": True, "policy": False}] * 2
    assert [log.refused_by_policy for log in logs] == [False, False]


@pytest.mark.parametrize(
    ("environment", "by_policy"),
    [("staging", True), ("production", False), ("local", False)],
)
async def test_an_unconfigured_hand_off_is_policy_on_staging_only(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    environment: str,
    by_policy: bool,
) -> None:
    """Staging has no WIS2 sink or recipients by design (#2788, #2790); a missing
    configuration anywhere else stays a counted fault (#2789)."""
    monkeypatch.setattr(sends.settings, "ENVIRONMENT", environment)
    client, user = send_client
    observation = await save(client)
    await set_state(observation, "accepted")
    db_async.add(user)
    async with asynccontextmanager(app.dependency_overrides[get_session])() as register:
        await sends.dispatch_after_acceptance(
            session=db_async,
            register=register,
            observation_id=UUID(observation),
            user=user,
        )
    logs = (await db_async.scalars(select(ERegisterSend))).all()
    assert {(log.target, log.status) for log in logs} == {
        ("wis2", "failed"),
        ("email", "failed"),
    }
    assert [log.refused_by_policy for log in logs] == [by_policy, by_policy]


@pytest.mark.usefixtures("incoming")
async def test_a_hand_off_the_gate_refuses_is_marked_as_by_design(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    """WIS2 is configured but the hour belongs to the automatic source: a refusal
    by design, which the failed-send duty alert skips (#2789)."""
    client, user = send_client
    await register_exec(
        "UPDATE observations.stations SET schedule = 'automatic', source_kind = 'automatic'"
    )
    observation = await save(client, accepted=True)
    db_async.add(user)
    async with asynccontextmanager(app.dependency_overrides[get_session])() as register:
        await sends.dispatch_after_acceptance(
            session=db_async,
            register=register,
            observation_id=UUID(observation),
            user=user,
        )
    logs = (await db_async.scalars(select(ERegisterSend))).all()
    assert {log.target: log.detail.get("policy") for log in logs} == {
        "wis2": True,
        # No recipients here: still a fault duty hears about.
        "email": False,
    }
    # The column the monitoring role reads says the same (#3030).
    assert {log.target: log.refused_by_policy for log in logs} == {
        "wis2": True,
        "email": False,
    }


@pytest.mark.usefixtures("incoming")
async def test_acceptance_of_an_hour_past_the_window_skips_wis2_and_audits_it(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, user = send_client
    observation = await save(client, accepted=True)
    monkeypatch.setattr(missing_hours, "_now", lambda: OBSERVED + timedelta(days=32))
    db_async.add(user)
    async with asynccontextmanager(app.dependency_overrides[get_session])() as register:
        await sends.dispatch_after_acceptance(
            session=db_async,
            register=register,
            observation_id=UUID(observation),
            user=user,
        )
    logs = (await db_async.scalars(select(ERegisterSend))).all()
    wis2 = [log for log in logs if log.target == "wis2"]
    assert [(log.status, log.last_error) for log in wis2] == [
        ("failed", missing_hours.AGE_REFUSAL)
    ]
    assert wis2[0].refused_by_policy is True
    assert wis2[0].detail == {"refused": True, "policy": True}


@pytest.mark.usefixtures("incoming")
async def test_acceptance_inside_the_window_still_queues_wis2(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, user = send_client
    observation = await save(client, accepted=True)
    monkeypatch.setattr(
        missing_hours, "_now", lambda: OBSERVED + timedelta(days=30, hours=23)
    )
    db_async.add(user)
    async with asynccontextmanager(app.dependency_overrides[get_session])() as register:
        await sends.dispatch_after_acceptance(
            session=db_async,
            register=register,
            observation_id=UUID(observation),
            user=user,
        )
    logs = (await db_async.scalars(select(ERegisterSend))).all()
    assert [log.last_error for log in logs if log.target == "wis2"] != [
        missing_hours.AGE_REFUSAL
    ]


@pytest.mark.usefixtures("recipients")
async def test_a_pending_correction_holds_the_replaced_retry(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    incoming: Path,
) -> None:
    client, _ = send_client
    original = await save(client)
    assert (await client.post(qc_url(original, "accept"))).status_code == 200

    def unreachable(_key: str, _content: str) -> None:
        raise OSError("wis2box unreachable")

    config = Wis2boxConfig(WIS2BOX_INCOMING_DIR=str(incoming), WIS2BOX_MAX_ATTEMPTS=5)
    await publisher.process_due_publications(
        session=db_async, sink=unreachable, config=config
    )
    queued = (
        await db_async.scalars(
            select(ERegisterSend).where(ERegisterSend.target == "wis2")
        )
    ).one()
    assert (queued.status, queued.attempts) == ("queued", 1)
    # A correction is saved but its observer never accepts it.
    fixed_body = {**FULL_ROW, "air_temp": "0290", "source": "eregister-workbook"}
    fixed = await client.post(
        qc_url(original, "correct"), json={"body": fixed_body, "reason": "typo"}
    )
    assert fixed.status_code == 201, fixed.text
    delivered: list[str] = []

    def recording(_key: str, content: str) -> None:
        delivered.append(content)

    await publisher.process_due_publications(
        session=db_async, sink=recording, config=config
    )
    assert delivered == []
    await db_async.refresh(queued)
    # Held, not dropped: the correction may still be rejected.
    assert queued.status == "queued"
    assert "correction" in (queued.last_error or "")

    # Rejecting the correction releases the original, which goes out on the next run.
    await as_staff(db_async)
    rejected = await client.post(
        qc_url(fixed.json()["id"], "reject"), json={"reason": "Not needed"}
    )
    assert rejected.status_code == 200, rejected.text
    # The replaced reading is live again, so the hour stays correctable.
    states = {
        o["id"]: o["state"] for o in (await client.get(OBS_URL)).json()["observations"]
    }
    assert states[original] == "accepted"
    await db_async.refresh(queued)
    assert queued.next_retry_at is None
    await publisher.process_due_publications(
        session=db_async, sink=recording, config=config
    )
    assert len(delivered) == 1
    assert ",301.15," in delivered[0]
    await db_async.refresh(queued)
    assert queued.status == "sent"


@pytest.mark.usefixtures("incoming", "recipients")
async def test_rejecting_a_correction_restores_the_original_to_accepted(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    original = await save(client)
    assert (await client.post(qc_url(original, "accept"))).status_code == 200
    await publisher.process_due_publications(
        session=db_async, config=sends.wis2box_settings
    )
    fixed_body = {**FULL_ROW, "air_temp": "0290", "source": "eregister-workbook"}
    fixed = await client.post(
        qc_url(original, "correct"), json={"body": fixed_body, "reason": "typo"}
    )
    assert fixed.status_code == 201, fixed.text
    correction = fixed.json()["id"]

    await as_staff(db_async)
    rejected = await client.post(
        qc_url(correction, "reject"), json={"reason": "Not needed"}
    )
    assert rejected.status_code == 200, rejected.text
    listed = {
        o["id"]: o["state"] for o in (await client.get(OBS_URL)).json()["observations"]
    }
    # The rejected correction stays listed; the original is the live row again.
    assert listed == {original: "accepted", correction: "rejected"}
    # The correction reason ("typo") no longer shows on the restored original.
    notes = await register_rows(
        "SELECT qc_notes, superseded_from FROM register_observations WHERE id = :i",
        i=original,
    )
    assert notes == [{"qc_notes": None, "superseded_from": None}]
    holders = await register_rows(
        "SELECT observation_id FROM observations.publish_gate"
    )
    assert [str(r["observation_id"]) for r in holders] == [original]
    # The hour can be corrected again.
    again = await client.post(
        qc_url(original, "correct"), json={"body": fixed_body, "reason": "typo"}
    )
    assert again.status_code == 201, again.text
    # The audit trail records the restore on the original.
    restores = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.entity_id == original, AuditEntry.action == "restore"
            )
        )
    ).all()
    assert len(restores) == 1


async def test_rejecting_a_correction_of_a_draft_leaves_the_original_a_draft(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    original = await save(client)
    fixed_body = {**FULL_ROW, "air_temp": "0290", "source": "eregister-workbook"}
    first = await client.post(
        qc_url(original, "correct"), json={"body": fixed_body, "reason": "typo"}
    )
    assert first.status_code == 201, first.text
    # A correction of the correction: rejecting it brings the first one back as a
    # draft, not as accepted.
    second = await client.post(
        qc_url(first.json()["id"], "correct"), json={"body": fixed_body}
    )
    assert second.status_code == 201, second.text
    await as_staff(db_async)
    assert (
        await client.post(
            qc_url(second.json()["id"], "reject"), json={"reason": "Not needed"}
        )
    ).status_code == 200
    states = {
        o["id"]: o["state"] for o in (await client.get(OBS_URL)).json()["observations"]
    }
    assert states == {
        original: "superseded",
        first.json()["id"]: "draft",
        second.json()["id"]: "rejected",
    }
    # Rejecting the first correction in turn restores the original draft.
    assert (
        await client.post(
            qc_url(first.json()["id"], "reject"), json={"reason": "Not needed"}
        )
    ).status_code == 200
    states = {
        o["id"]: o["state"] for o in (await client.get(OBS_URL)).json()["observations"]
    }
    assert states[original] == "draft"


@pytest.mark.usefixtures("incoming", "recipients")
async def test_rejecting_a_correction_that_took_the_gate_gives_it_back(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    original = await save(client)
    assert (await client.post(qc_url(original, "accept"))).status_code == 200
    fixed_body = {**FULL_ROW, "air_temp": "0290", "source": "eregister-workbook"}
    fixed = await client.post(
        qc_url(original, "correct"), json={"body": fixed_body, "reason": "typo"}
    )
    correction = fixed.json()["id"]
    # Another staff member accepts it: the correction takes the gate.
    await as_staff(db_async)
    assert (await client.post(qc_url(correction, "accept"))).status_code == 200
    holders = await register_rows(
        "SELECT observation_id FROM observations.publish_gate"
    )
    assert [str(r["observation_id"]) for r in holders] == [correction]
    # Its WIS2 send fails for good, so it can be reopened and then rejected.
    for log in await db_async.scalars(
        select(ERegisterSend).where(
            ERegisterSend.observation_id == UUID(correction),
            ERegisterSend.target == "wis2",
        )
    ):
        log.status = "failed"
        log.next_retry_at = None
    await db_async.commit()
    assert (
        await client.post(qc_url(correction, "reopen"), json={"reason": "Check"})
    ).status_code == 200
    assert (
        await client.post(qc_url(correction, "reject"), json={"reason": "Not needed"})
    ).status_code == 200
    holders = await register_rows(
        "SELECT observation_id FROM observations.publish_gate"
    )
    assert [str(r["observation_id"]) for r in holders] == [original]
    decisions = await register_rows(
        "SELECT observation_id, reason FROM observations.publish_gate_decisions"
        " WHERE reason LIKE 'Hour returns%'"
    )
    assert [str(r["observation_id"]) for r in decisions] == [original]
    # The original can be published again.
    await as_staff(db_async, "eregister.send")
    published = await client.post(f"/api/v1/eregister/observations/{original}/publish")
    assert published.status_code == 202, published.text


# --- follow-ups: stored body is the record, group order, restore edge cases ---


def test_field_built_909_and_910_are_sent_once_as_before() -> None:
    tac = encode.synop_tac(
        workbook(wind_gust="25", s3_group_909="90912", s3_special_phenomena="90912")
    )
    assert tac.endswith(" 91025 90912=")
    assert tac.count("90912") == 1


def test_typed_special_groups_keep_the_order_keyed_with_their_time_groups() -> None:
    typed = "90403 93205 90710 91130"
    tac = encode.synop_tac(workbook(wind_gust="", s3_special_phenomena=typed))
    assert tac.endswith(f" {typed}=")


def test_typed_groups_follow_the_field_built_ones_in_the_old_order() -> None:
    tac = encode.synop_tac(
        workbook(
            wind_gust="25", s3_group_909="90912", s3_special_phenomena="90403 93205"
        )
    )
    assert tac.endswith(" 91025 90912 90403 93205=")


def test_a_typed_group_with_a_built_prefix_is_dropped_whatever_its_value() -> None:
    tac = encode.synop_tac(
        workbook(wind_gust="25", s3_special_phenomena="91030 90403 93205")
    )
    assert tac.endswith(" 91025 90403 93205=")
    assert "91030" not in tac


def test_a_typed_910_with_its_00fff_is_dropped_with_it() -> None:
    tac = encode.synop_tac(
        workbook(wind_gust="110", s3_special_phenomena="91099 00120 93205")
    )
    assert tac.endswith(" 91099 00110 93205=")
    assert "00120" not in tac


def test_a_duplicate_of_a_dedicated_field_warns() -> None:
    for changes, group in (
        ({"wind_gust": "25", "s3_special_phenomena": "91030"}, "91030"),
        ({"s3_group_909": "90912", "s3_special_phenomena": "90934"}, "90934"),
    ):
        issues, _ = rules.validate_synop(workbook(**changes))
        found = [i for i in issues if i.code == "duplicate_special_group"]
        assert [(i.field, i.severity) for i in found] == [
            ("s3_special_phenomena", "warning")
        ]
        assert group in found[0].message
        assert "dedicated field wins" in found[0].message


def test_a_three_digit_gust_keeps_its_00fff_group_and_is_not_repeated() -> None:
    tac = encode.synop_tac(
        workbook(
            wind_gust="110", s3_group_909="90912", s3_special_phenomena="91099 00110"
        )
    )
    assert tac.endswith(" 91099 00110 90912=")
    assert tac.count("91099") == 1
    assert tac.count("00110") == 1


@pytest.mark.usefixtures("incoming")
async def test_an_accepted_dew_point_is_sent_as_stored(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    incoming: Path,
) -> None:
    """Reading a stored body never recomputes it: what QC accepted is what is sent."""
    client, _ = send_client
    observation = await save(client, accepted=True)
    # The wet bulb would give another dew point than the keyed 21.3.
    keyed = {**FULL_ROW, "wet_bulb": "250", "source": "eregister-workbook"}
    assert derive.derived_fields(keyed)["dew_point"] != "213"
    await set_body(observation, keyed)
    assert " 20213 " in encode.synop_tac(encode.workbook_from_body(keyed))
    listed = (await client.get(OBS_URL)).json()["observations"]
    assert " 20213 " in listed[0]["coded"]
    assert (await client.post(publish_url(observation))).status_code == 202
    await publisher.process_due_publications(
        session=db_async, config=sends.wis2box_settings
    )
    [csv_file] = found(incoming, "wmo_data_*.csv")
    row = next(csv.DictReader(io.StringIO(csv_file.read_text())))
    assert row["dewpoint_temperature"] == "294.45"


async def _correction_of(
    client: httpx.AsyncClient, original: str, reason: str = "typo"
) -> str:
    fixed_body = {**FULL_ROW, "air_temp": "0290", "source": "eregister-workbook"}
    fixed = await client.post(
        qc_url(original, "correct"), json={"body": fixed_body, "reason": reason}
    )
    assert fixed.status_code == 201, fixed.text
    return str(fixed.json()["id"])


async def _state_and_notes(observation: str) -> dict[str, Any]:
    [row] = await register_rows(
        "SELECT state, qc_notes, superseded_from FROM register_observations"
        " WHERE id = :i",
        i=observation,
    )
    return row


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_restored_original_gets_its_exact_notes_back(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    original = await save(client)
    assert (
        await client.post(
            qc_url(original, "accept"), json={"reason": "Checked against the chart"}
        )
    ).status_code == 200
    correction = await _correction_of(client, original)
    await as_staff(db_async)
    rejected = await client.post(
        qc_url(correction, "reject"), json={"reason": "Not needed"}
    )
    assert rejected.status_code == 200, rejected.text
    assert await _state_and_notes(original) == {
        "state": "accepted",
        "qc_notes": "Checked against the chart",
        "superseded_from": None,
    }
    # The restore entry records the real change: the correction reason out, the
    # restored notes in.
    restore = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.entity_id == original, AuditEntry.action == "restore"
            )
        )
    ).one()
    changes = {c["field"]: (c["old"], c["new"]) for c in restore.changes}
    assert changes["qc_notes"] == ("typo", "Checked against the chart")
    assert changes["state"] == ("superseded", "accepted")
    # The original holds the hour again, so the rejected correction stays rejected.
    reopened = await client.post(
        qc_url(correction, "reopen"), json={"reason": "Second thoughts"}
    )
    assert reopened.status_code == 409, reopened.text
    assert (await _state_and_notes(correction))["state"] == "rejected"


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_save_that_wins_the_hour_during_a_reject_is_a_conflict(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    original = await save(client)
    correction = await _correction_of(client, original)
    await as_staff(db_async)

    async def lost_race(*_args: Any, **_kwargs: Any) -> None:
        # What the unique index raises when a save took the hour first.
        raise IntegrityError("INSERT", {}, Exception("one live row per hour"))

    monkeypatch.setattr(qc, "_restore_original", lost_race)
    refused = await client.post(
        qc_url(correction, "reject"), json={"reason": "Wrong again"}
    )
    assert refused.status_code == 409, refused.text
    assert "holds this hour" in refused.json()["detail"]
    # Nothing moved: the correction is still pending and the original superseded.
    assert (await _state_and_notes(correction))["state"] == "draft"
    assert (await _state_and_notes(original))["state"] == "superseded"


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_row_superseded_before_0005_with_a_held_file_is_restored(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    original = await save(client)
    assert (await client.post(qc_url(original, "accept"))).status_code == 200
    correction = await _correction_of(client, original)
    # What a row superseded before migration 0005 looks like: it remembers nothing.
    await register_exec(
        "UPDATE register_observations SET superseded_from = NULL,"
        " superseded_qc_notes = NULL WHERE id = :i",
        i=original,
    )
    held = (
        await db_async.scalars(
            select(ERegisterSend).where(ERegisterSend.target == "wis2")
        )
    ).one()
    await db_async.refresh(held)
    assert (held.detail or {}).get("held_for_correction")
    await as_staff(db_async)
    assert (
        await client.post(qc_url(correction, "reject"), json={"reason": "Not needed"})
    ).status_code == 200
    # It held a WIS2 file, so it was accepted; the file is released with the restore.
    assert (await _state_and_notes(original))["state"] == "accepted"
    await db_async.refresh(held)
    assert not (held.detail or {}).get("held_for_correction")
    holders = await register_rows(
        "SELECT observation_id FROM observations.publish_gate"
    )
    assert [str(r["observation_id"]) for r in holders] == [original]


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_row_superseded_before_0005_without_a_file_is_not_guessed(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    original = await save(client)
    correction = await _correction_of(client, original)
    await register_exec(
        "UPDATE register_observations SET superseded_from = NULL WHERE id = :i",
        i=original,
    )
    await as_staff(db_async)
    assert (
        await client.post(qc_url(correction, "reject"), json={"reason": "Not needed"})
    ).status_code == 200
    # No way to know its earlier state: it stays superseded, and no restore is audited.
    assert (await _state_and_notes(original))["state"] == "superseded"
    restores = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.entity_id == original, AuditEntry.action == "restore"
            )
        )
    ).all()
    assert restores == []


async def test_a_gate_held_by_a_correction_is_released_for_a_draft_original(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    original = await save(client)
    correction = await _correction_of(client, original)
    # The correction had the hour (it was accepted, then reopened).
    await register_exec(
        "INSERT INTO observations.publish_gate"
        " (station_id, valid_hour, source, observation_id)"
        " VALUES ('78958', :hour, 'manual', :obs)",
        hour=OBSERVED,
        obs=correction,
    )
    await as_staff(db_async)
    assert (
        await client.post(qc_url(correction, "reject"), json={"reason": "Not needed"})
    ).status_code == 200
    assert (await _state_and_notes(original))["state"] == "draft"
    # A draft was never published, so it must not hold the hour.
    assert (
        await register_rows("SELECT observation_id FROM observations.publish_gate")
        == []
    )


def test_the_0005_downgrade_drops_its_columns(fresh_weather_engine: Engine) -> None:
    config = Config(str(ROOT / "src/eregister/alembic.ini"))
    config.attributes["expected_database"] = fresh_weather_engine.url.database
    columns = text(
        "SELECT column_name FROM information_schema.columns"
        " WHERE table_name = 'register_observations'"
        " AND column_name IN ('superseded_from', 'superseded_qc_notes')"
    )
    with fresh_weather_engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
        assert len(connection.execute(columns).all()) == 2
        command.downgrade(config, "eregister_0004")
        assert connection.execute(columns).all() == []
        command.upgrade(config, "head")
        assert len(connection.execute(columns).all()) == 2


async def test_a_stored_row_is_not_judged_by_later_station_amounts(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    await save(client, {**FULL_ROW, "barometer_reading": "1015.3"})
    settings = "/api/v1/eregister/stations/78958/settings"
    amounts = (await client.get(settings)).json()
    changed = {
        key: amounts[key]
        for key in (
            "total_correction_hpa",
            "qfe_offset_hpa",
            "sea_level_offset_hpa",
            "qnh_offset_hpa",
        )
    }
    changed["sea_level_offset_hpa"] = 2.0
    assert (await client.put(settings, json=changed)).status_code == 200
    [row] = (await client.get(OBS_URL)).json()["observations"]
    assert not [i for i in row["issues"] if i["code"].endswith("_mismatch")]


def test_the_register_migrations_form_one_chain_with_a_single_head() -> None:
    from alembic.script import ScriptDirectory

    script = ScriptDirectory.from_config(
        Config(str(ROOT / "src/eregister/alembic.ini"))
    )
    heads = script.get_heads()
    assert len(heads) == 1, heads
    # One linear chain from the head down to the first revision, whatever the
    # head is called, so adding a migration never breaks this test.
    revisions = list(script.walk_revisions())
    for newer, older in itertools.pairwise(revisions):
        assert newer.down_revision == older.revision, newer.revision
    assert revisions[-1].down_revision is None
    assert {f"eregister_000{n}" for n in range(1, 9)} <= {r.revision for r in revisions}


# --- reviewer override of a failed BUFR check ---------------------------------

OVERRIDE_REASON = "Checked against the paper register"


def override_url(observation: str) -> str:
    return f"/api/v1/eregister/observations/{observation}/bufr-override"


def mismatched_record(**_kwargs: object) -> dict[str, object]:
    """A real-looking message whose value differs from the observation."""
    return {
        "template": "Surface-RA-IV-100",
        "base64": "QUJD",
        "checks": [],
        "valid": False,
        "errors": ["air_temperature_k: observation 298.55, BUFR 303.55"],
    }


async def as_reviewer(db_async: AsyncSession) -> User:
    """A register reviewer who may also send (the eregister-qc role)."""
    person = await make_user(db_async)
    for key in ("eregister.qc", "eregister.send"):
        role, _perms = await make_role_with_permission(db_async, *keys_after_split(key))
        await assign_role(db_async, user=person, role=role)
    app.dependency_overrides[get_browser_or_token_user] = lambda: person
    return person


async def accepted_with_failed_bufr(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> str:
    # The mismatch exists at acceptance, so nothing is queued before the override.
    monkeypatch.setattr("src.eregister.encoders.bufr.record_for_row", mismatched_record)
    observation = await save(client, {**FULL_ROW, "present_wx": "51"})
    accepted = await client.post(qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["bufr"]["valid"] is False
    return observation


async def stored_bufr(observation: str) -> dict[str, Any]:
    register = await anext(app.dependency_overrides[get_session]())
    stored = await register.scalar(
        text("SELECT bufr FROM register_observations WHERE id = :i"),
        {"i": observation},
    )
    assert isinstance(stored, dict)
    return stored


@pytest.mark.usefixtures("incoming", "recipients")
async def test_only_a_qc_reviewer_may_override_and_never_the_observer(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    observation = await accepted_with_failed_bufr(client, monkeypatch)
    # The observer is a superuser here: holding every permission is not enough.
    observer = await client.post(
        override_url(observation), json={"reason": OVERRIDE_REASON}
    )
    assert observer.status_code == 403, observer.text
    for key in ("eregister.send", "eregister.observe"):
        await as_staff(db_async, key)
        refused = await client.post(
            override_url(observation), json={"reason": OVERRIDE_REASON}
        )
        assert refused.status_code == 403, key
    await as_staff(db_async, "eregister.qc")
    allowed = await client.post(
        override_url(observation), json={"reason": OVERRIDE_REASON}
    )
    assert allowed.status_code == 200, allowed.text


@pytest.mark.usefixtures("incoming", "recipients")
@pytest.mark.parametrize(
    "reason",
    ["", "too short", "​123456789", "x" * 501, "ten chars\x00ok"],
)
async def test_override_reason_must_be_10_to_500_characters_after_cleaning(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    reason: str,
) -> None:
    client, _ = send_client
    observation = await accepted_with_failed_bufr(client, monkeypatch)
    await as_staff(db_async, "eregister.qc")
    response = await client.post(override_url(observation), json={"reason": reason})
    assert response.status_code == 422, response.text
    assert "override" not in await stored_bufr(observation)


@pytest.mark.usefixtures("incoming", "recipients")
async def test_an_override_never_shows_an_email_as_the_reviewers_name(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    observation = await accepted_with_failed_bufr(client, monkeypatch)
    reviewer = await as_staff(db_async, "eregister.qc")
    await drop_name(db_async, reviewer)
    body = {"reason": OVERRIDE_REASON}
    response = await client.post(override_url(observation), json=body)
    assert response.status_code == 200, response.text
    override = response.json()["bufr"]["override"]
    assert (override["by"], override["by_name"]) == (str(reviewer.id), None)
    assert (await stored_bufr(observation))["override"]["by_name"] is None

    # An older record saved the address itself: it stays stored and is not shown.
    monkeypatch.setattr(qc.shown_names, "name_of", lambda _user: "asha@example.test")
    response = await client.post(override_url(observation), json=body)
    assert response.status_code == 200, response.text
    assert response.json()["bufr"]["override"]["by_name"] is None
    stored = (await stored_bufr(observation))["override"]
    assert stored["by_name"] == "asha@example.test"


@pytest.mark.usefixtures("incoming", "recipients")
async def test_override_keeps_the_cleaned_reason_and_the_reviewer(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    observation = await accepted_with_failed_bufr(client, monkeypatch)
    reviewer = await as_staff(db_async, "eregister.qc")
    padded = f"  ​{OVERRIDE_REASON}  "
    response = await client.post(override_url(observation), json={"reason": padded})
    assert response.status_code == 200, response.text
    override = response.json()["bufr"]["override"]
    assert override["by"] == str(reviewer.id)
    assert override["by_name"] == "Test User"
    assert override["reason"] == OVERRIDE_REASON
    assert override["at"]
    stored = await stored_bufr(observation)
    # The record's bytes and validity are untouched; only the permission is added.
    assert stored["valid"] is False
    assert stored["base64"] == "QUJD"
    assert stored["override"]["record_sha256"]
    audit = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.entity_id == observation,
                AuditEntry.action == "bufr_override",
            )
        )
    ).all()
    assert [entry.actor_user_id for entry in audit] == [reviewer.id]
    recorded = {change["field"]: change["new"] for change in audit[0].changes}
    assert recorded["bufr_override"] == OVERRIDE_REASON
    assert recorded["record_sha256"] == stored["override"]["record_sha256"]


@pytest.mark.usefixtures("incoming", "recipients")
async def test_override_lets_email_and_wis2_go_on_the_same_record(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    observation = await accepted_with_failed_bufr(client, monkeypatch)
    email = await client.post(f"/api/v1/eregister/observations/{observation}/email")
    assert email.status_code == 409, email.text
    assert "BUFR check failed" in email.text
    await as_reviewer(db_async)
    assert (
        await client.post(override_url(observation), json={"reason": OVERRIDE_REASON})
    ).status_code == 200
    email = await client.post(f"/api/v1/eregister/observations/{observation}/email")
    assert email.status_code == 202, email.text
    publish = await client.post(f"/api/v1/eregister/observations/{observation}/publish")
    assert publish.status_code == 202, publish.text


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_failed_encoding_can_be_overridden_too(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client

    def crash(**_kwargs: object) -> dict[str, object]:
        raise RuntimeError("forced BUFR crash")

    monkeypatch.setattr("src.eregister.encoders.bufr.record_for_row", crash)
    observation = await save(client, {**FULL_ROW, "present_wx": "51"})
    accepted = await client.post(qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["bufr"]["base64"] is None
    await as_reviewer(db_async)
    overridden = await client.post(
        override_url(observation), json={"reason": OVERRIDE_REASON}
    )
    assert overridden.status_code == 200, overridden.text
    email = await client.post(f"/api/v1/eregister/observations/{observation}/email")
    assert email.status_code == 202, email.text


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_re_encoded_record_drops_the_override(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    observation = await accepted_with_failed_bufr(client, monkeypatch)
    await as_reviewer(db_async)
    assert (
        await client.post(override_url(observation), json={"reason": OVERRIDE_REASON})
    ).status_code == 200
    # The message changes under the override (a re-encoding): the override no longer applies.
    changed = {**await stored_bufr(observation), "base64": "QUJF"}
    await register_exec(
        "UPDATE register_observations SET bufr = CAST(:b AS jsonb) WHERE id = :i",
        b=json.dumps(changed),
        i=observation,
    )
    email = await client.post(f"/api/v1/eregister/observations/{observation}/email")
    assert email.status_code == 409, email.text
    assert "BUFR check failed" in email.text


@pytest.mark.usefixtures("incoming", "recipients")
async def test_an_override_on_the_original_does_not_reach_its_correction(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    original = await accepted_with_failed_bufr(client, monkeypatch)
    await as_reviewer(db_async)
    assert (
        await client.post(override_url(original), json={"reason": OVERRIDE_REASON})
    ).status_code == 200
    fixed = await client.post(
        qc_url(original, "correct"),
        json={"body": {**FULL_ROW, "air_temp": "0290"}, "reason": "typo"},
    )
    assert fixed.status_code == 201, fixed.text
    correction = fixed.json()["id"]
    assert (await client.post(qc_url(correction, "accept"))).status_code == 200
    email = await client.post(f"/api/v1/eregister/observations/{correction}/email")
    assert email.status_code == 409, email.text
    assert "BUFR check failed" in email.text
    # The replaced observation cannot be overridden or sent any more.
    superseded = await client.post(
        override_url(original), json={"reason": OVERRIDE_REASON}
    )
    assert superseded.status_code == 409, superseded.text


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_valid_bufr_has_nothing_to_override(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    observation = await save(client, {**FULL_ROW, "present_wx": "51"})
    assert (await client.post(qc_url(observation, "accept"))).status_code == 200
    await as_reviewer(db_async)
    response = await client.post(
        override_url(observation), json={"reason": OVERRIDE_REASON}
    )
    assert response.status_code == 409, response.text
    assert "override" not in await stored_bufr(observation)


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_rejected_observation_cannot_be_overridden(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    observation = await accepted_with_failed_bufr(client, monkeypatch)
    await set_state(observation, "rejected")
    await as_reviewer(db_async)
    response = await client.post(
        override_url(observation), json={"reason": OVERRIDE_REASON}
    )
    assert response.status_code == 409, response.text


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_client_cannot_store_a_bufr_or_iwxxm_record_of_its_own(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    forged = {
        "template": "Surface-RA-IV-100",
        "base64": "QUJD",
        "checks": [],
        "valid": True,
        "errors": [],
        "override": {"by": "someone", "reason": "forged", "record_sha256": "x"},
    }
    created = await client.post(
        "/api/v1/eregister/observations",
        json={
            "station_id": "78958",
            "kind": "SYNOP",
            "observed_at": OBSERVED.isoformat(),
            "body": {**FULL_ROW, "source": "eregister-workbook"},
            "bufr": forged,
            "iwxxm": {"valid": True, "xml": "<x/>", "errors": []},
        },
    )
    assert created.status_code == 201, created.text
    assert created.json()["bufr"] is None
    assert created.json()["iwxxm"] is None
    observation = created.json()["id"]
    corrected = await client.post(
        qc_url(observation, "correct"),
        json={"body": FULL_ROW, "bufr": forged, "iwxxm": {"valid": True}},
    )
    assert corrected.status_code == 201, corrected.text
    assert corrected.json()["bufr"] is None
    assert corrected.json()["iwxxm"] is None


async def test_a_station_settings_crash_does_not_fail_the_save(
    send_client: tuple[httpx.AsyncClient, User],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client

    async def crash(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("forced settings lookup crash")

    monkeypatch.setattr("src.eregister.stations.get", crash)
    created = await client.post(
        "/api/v1/eregister/observations",
        json={
            "station_id": "78958",
            "kind": "SYNOP",
            "observed_at": OBSERVED.isoformat(),
            "body": {**FULL_ROW, "source": "eregister-workbook"},
        },
    )
    assert created.status_code == 201, created.text
    saved = created.json()
    assert saved["state"] == "draft"
    assert saved["bufr"]["valid"] is False
    assert "pressure settings" in saved["bufr"]["errors"][0]
    assert saved["iwxxm"]["valid"] is False
    listed = (await client.get(OBS_URL)).json()["observations"]
    assert [row["id"] for row in listed] == [saved["id"]]


async def test_a_failed_station_lookup_in_a_correction_keeps_the_row_lock(
    send_client: tuple[httpx.AsyncClient, User],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    observation = await save(client)

    async def failing_get(register: AsyncSession, _station: str) -> None:
        # A real SQL failure: it aborts the statement inside the lookup.
        await register.execute(text("SELECT 1 / 0"))

    monkeypatch.setattr("src.eregister.stations.get", failing_get)
    original_history = entries.history_for
    checked: list[bool] = []

    async def history_while_locked(register: AsyncSession, *args: Any) -> Any:
        # After the failed lookup, another connection still cannot take the row:
        # correct() keeps its lock, so its state guard still holds.
        with pytest.raises(DBAPIError):
            await register_rows(
                "SELECT id FROM register_observations WHERE id = :i FOR UPDATE NOWAIT",
                i=observation,
            )
        checked.append(True)
        return await original_history(register, *args)

    monkeypatch.setattr("src.eregister.entries.history_for", history_while_locked)
    corrected = await client.post(
        qc_url(observation, "correct"), json={"body": FULL_ROW, "reason": "typo"}
    )
    assert corrected.status_code == 201, corrected.text
    assert checked == [True]
    saved = corrected.json()
    assert saved["bufr"]["valid"] is False
    assert "pressure settings" in saved["bufr"]["errors"][0]
    assert saved["iwxxm"]["valid"] is False
    states = await register_rows(
        "SELECT state FROM register_observations WHERE id = :i", i=observation
    )
    assert states == [{"state": "superseded"}]


@pytest.mark.usefixtures("incoming", "recipients")
async def test_the_original_observer_cannot_override_a_correction_by_someone_else(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, observer = send_client
    original = await accepted_with_failed_bufr(client, monkeypatch)
    await as_reviewer(db_async)
    fixed = await client.post(
        qc_url(original, "correct"),
        json={"body": {**FULL_ROW, "present_wx": "51"}, "reason": "typo"},
    )
    assert fixed.status_code == 201, fixed.text
    correction = fixed.json()["id"]
    assert (await client.post(qc_url(correction, "accept"))).status_code == 200
    # The original observer (a superuser, so holding eregister.qc) is still refused.
    app.dependency_overrides[get_browser_or_token_user] = lambda: observer
    refused = await client.post(
        override_url(correction), json={"reason": OVERRIDE_REASON}
    )
    assert refused.status_code == 403, refused.text
    assert "override" not in await stored_bufr(correction)
    await as_staff(db_async, "eregister.qc")
    allowed = await client.post(
        override_url(correction), json={"reason": OVERRIDE_REASON}
    )
    assert allowed.status_code == 200, allowed.text


@pytest.mark.usefixtures("incoming", "recipients")
async def test_rejecting_a_correction_restores_the_original_and_its_override(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    original = await accepted_with_failed_bufr(client, monkeypatch)
    await as_reviewer(db_async)
    assert (
        await client.post(override_url(original), json={"reason": OVERRIDE_REASON})
    ).status_code == 200
    fixed = await client.post(
        qc_url(original, "correct"),
        json={"body": {**FULL_ROW, "present_wx": "51"}, "reason": "typo"},
    )
    assert fixed.status_code == 201, fixed.text
    rejected = await client.post(
        qc_url(fixed.json()["id"], "reject"), json={"reason": "Not needed"}
    )
    assert rejected.status_code == 200, rejected.text
    assert "override" in await stored_bufr(original)
    email = await client.post(f"/api/v1/eregister/observations/{original}/email")
    assert email.status_code == 202, email.text


async def test_send_whose_mail_record_expired_settles_as_unknown(db_async) -> None:
    """#1629: the retention purge deletes final delivery-log rows after 90 days. A send
    checked after that must not stay queued forever, nor claim a result it cannot
    see."""
    import uuid as _uuid

    from src.eregister import sends as _sends
    from src.eregister.models import ERegisterSend
    from src.notifications.models import OutboundEmail, OutboundEmailStatus
    from src.utils.datetime import utc_now as _now

    sent = OutboundEmail(
        to_email=f"obs-{_uuid.uuid4().hex[:8]}@example.com",
        subject="Observation",
        status=OutboundEmailStatus.SENT.value,
        sent_at=_now(),
    )
    db_async.add(sent)
    await db_async.flush()

    def log(*ids: _uuid.UUID) -> ERegisterSend:
        return ERegisterSend(
            observation_id=_uuid.uuid4(),
            station_id="78958",
            observed_at=_now(),
            target=_sends.TARGET_EMAIL,
            status=_sends.STATUS_QUEUED,
            detail={"email_ids": [str(value) for value in ids]},
        )

    for row, reason in (
        (log(_uuid.uuid4()), _sends.EXPIRED_RECORD),
        (log(sent.id, _uuid.uuid4()), "Email reached 1 of 2 recipients (1 unknown)"),
    ):
        assert await _sends.settle_email(db_async, row) is True
        assert row.status == _sends.STATUS_FAILED
        assert row.last_error == reason

    whole = log(sent.id)
    assert await _sends.settle_email(db_async, whole) is True
    assert whole.status == _sends.STATUS_SENT
    await db_async.rollback()


async def test_every_correction_is_audited_and_the_original_is_kept(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, user = send_client
    original = await save(client)
    fixed_body = {**FULL_ROW, "air_temp": "0290", "source": "eregister-workbook"}
    fixed = await client.post(
        qc_url(original, "correct"),
        json={"body": fixed_body, "reason": "typo in air temp"},
    )
    assert fixed.status_code == 201, fixed.text
    replacement = fixed.json()["id"]
    # The original row is still there, unchanged apart from its state.
    rows = await register_rows(
        "SELECT id, state, body FROM register_observations WHERE id = :i", i=original
    )
    assert rows[0]["state"] == "superseded"
    assert rows[0]["body"]["air_temp"] == FULL_ROW["air_temp"]
    entries = (
        await db_async.scalars(select(AuditEntry).where(AuditEntry.action == "correct"))
    ).all()
    assert {e.entity_id for e in entries} == {original, replacement}
    assert {e.actor_user_id for e in entries} == {user.id}
    by_entity = {
        e.entity_id: {c["field"]: c["new"] for c in e.changes} for e in entries
    }
    assert by_entity[original]["state"] == "superseded"
    assert by_entity[original]["superseded_by"] == replacement
    assert by_entity[replacement]["supersedes_id"] == original
    assert by_entity[replacement]["reason"] == "typo in air temp"
    assert by_entity[replacement]["correction_indicator"] == "CCA"


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_second_correction_is_marked_ccb(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    original = await save(client)
    assert (await client.post(qc_url(original, "accept"))).status_code == 200
    await publisher.process_due_publications(
        session=db_async, config=sends.wis2box_settings
    )
    first = (
        await client.post(
            qc_url(original, "correct"),
            json={
                "body": {**FULL_ROW, "air_temp": "0290", "source": "eregister-workbook"}
            },
        )
    ).json()["id"]
    assert (await client.post(qc_url(first, "accept"))).status_code == 200
    second = (
        await client.post(
            qc_url(first, "correct"),
            json={
                "body": {**FULL_ROW, "air_temp": "0291", "source": "eregister-workbook"}
            },
        )
    ).json()["id"]
    assert (await client.post(qc_url(second, "accept"))).status_code == 200
    sent = (await client.get(qc_url(second, "sends"))).json()["sends"]
    assert {s["correction_indicator"] for s in sent} == {"CCB"}
    mails = (await db_async.scalars(select(OutboundEmail))).all()
    assert any(m.html and "CCB" in m.html for m in mails)


STORED = (
    "SELECT element, value, unit, source, qc_flags FROM observations.observations"
    " WHERE station_id = '78958' ORDER BY element"
)


@pytest.mark.usefixtures("incoming", "recipients")
async def test_acceptance_stores_the_values_with_their_flags(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    await register_exec(
        "INSERT INTO observations.qc_limits (station_id, element, range_min, range_max)"
        " VALUES (NULL, 'air_temperature', -5, 20)"
    )
    observation = await save(client)
    assert await register_rows(STORED) == []
    accepted = await client.post(qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    stored = {r["element"]: r for r in await register_rows(STORED)}
    temperature = stored["air_temperature"]
    assert temperature["value"] == pytest.approx(28.0)
    assert (temperature["unit"], temperature["source"]) == ("degC", "manual")
    assert temperature["qc_flags"] == ["out_of_range"]
    assert stored["mean_sea_level_pressure"]["unit"] == "hPa"
    assert stored["dew_point"]["qc_flags"] == []


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_store_failure_never_undoes_the_acceptance(
    send_client: tuple[httpx.AsyncClient, User], monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = send_client

    async def boom(*_args: Any, **_kwargs: Any) -> None:
        raise RuntimeError("store down")

    monkeypatch.setattr(ingest.store, "upsert_observation", boom)
    observation = await save(client)
    accepted = await client.post(qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["state"] == "accepted"
    assert await register_rows(STORED) == []


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_nil_report_stores_no_values(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    nil = {
        k: FULL_ROW[k]
        for k in ("report_type", "day", "time_utc", "wind_indicator", "station_id")
    }
    observation = await save(client, nil)
    accepted = await client.post(qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    assert await register_rows(STORED) == []


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_correction_that_drops_an_element_removes_its_stored_value(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    original = await save(client)
    assert (await client.post(qc_url(original, "accept"))).status_code == 200
    assert "wind_gust" in {r["element"] for r in await register_rows(STORED)}
    body = {k: v for k, v in FULL_ROW.items() if k != "wind_gust"}
    fixed = await client.post(
        qc_url(original, "correct"),
        json={"body": {**body, "source": "eregister-workbook"}, "reason": "no gust"},
    )
    assert fixed.status_code == 201, fixed.text
    accepted = await client.post(qc_url(fixed.json()["id"], "accept"))
    assert accepted.status_code == 200, accepted.text
    elements = {r["element"] for r in await register_rows(STORED)}
    assert "wind_gust" not in elements
    assert "air_temperature" in elements


async def _accepted_original_and_correction(client: httpx.AsyncClient) -> str:
    """An accepted SYNOP and its draft correction: warmer air, no wind gust."""
    original = await save(client)
    assert (await client.post(qc_url(original, "accept"))).status_code == 200
    body = {**FULL_ROW, "air_temp": "0290", "source": "eregister-workbook"}
    body.pop("wind_gust")
    fixed = await client.post(
        qc_url(original, "correct"), json={"body": body, "reason": "typo"}
    )
    assert fixed.status_code == 201, fixed.text
    return str(fixed.json()["id"])


def _fail_the_third_upsert(monkeypatch: pytest.MonkeyPatch) -> list[None]:
    real = ingest.store.upsert_observation
    calls: list[None] = []

    async def fail_on_third(*args: Any, **kwargs: Any) -> None:
        calls.append(None)
        if len(calls) == 3:
            raise RuntimeError("store down")
        await real(*args, **kwargs)

    monkeypatch.setattr(ingest.store, "upsert_observation", fail_on_third)
    return calls


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_correction_that_fails_part_way_keeps_all_the_old_values(
    send_client: tuple[httpx.AsyncClient, User], monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = send_client
    correction = await _accepted_original_and_correction(client)
    before = await register_rows(STORED)
    assert before
    calls = _fail_the_third_upsert(monkeypatch)
    accepted = await client.post(qc_url(correction, "accept"))
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["state"] == "accepted"
    assert len(calls) == 3
    assert await register_rows(STORED) == before


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_first_acceptance_that_fails_part_way_stores_nothing(
    send_client: tuple[httpx.AsyncClient, User], monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = send_client
    observation = await save(client)
    calls = _fail_the_third_upsert(monkeypatch)
    accepted = await client.post(qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["state"] == "accepted"
    assert len(calls) == 3
    assert await register_rows(STORED) == []


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_failed_removal_of_dropped_elements_keeps_all_the_old_values(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    correction = await _accepted_original_and_correction(client)
    before = await register_rows(STORED)
    assert "wind_gust" in {r["element"] for r in before}
    # The database itself refuses the removal, whatever code asks for it.
    await register_exec(
        "CREATE FUNCTION refuse_delete() RETURNS trigger LANGUAGE plpgsql AS"
        " $$ BEGIN RAISE EXCEPTION 'delete refused'; END $$"
    )
    await register_exec(
        "CREATE TRIGGER refuse_delete BEFORE DELETE ON observations.observations"
        " FOR EACH ROW EXECUTE FUNCTION refuse_delete()"
    )
    accepted = await client.post(qc_url(correction, "accept"))
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["state"] == "accepted"
    assert await register_rows(STORED) == before


@pytest.mark.usefixtures("incoming", "recipients")
async def test_an_accepted_correction_stores_all_its_values_and_no_old_ones(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    correction = await _accepted_original_and_correction(client)
    assert (await client.post(qc_url(correction, "accept"))).status_code == 200
    [row] = await register_rows(
        "SELECT body FROM register_observations WHERE id = :i", i=correction
    )
    book = encode.workbook_from_body(row["body"])
    _, decoded = rules.validate_synop(book, recompute=False)
    expected = {element: value for element, _, value in ingest.station_values(decoded)}
    stored = {r["element"]: r["value"] for r in await register_rows(STORED)}
    assert "wind_gust" not in stored
    assert stored["air_temperature"] == pytest.approx(29.0)
    assert stored == pytest.approx(expected)


async def test_rejecting_a_correction_stores_the_restored_originals_values(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    original = await save(client)
    assert (await client.post(qc_url(original, "accept"))).status_code == 200
    body = {**FULL_ROW, "air_temp": "0290", "source": "eregister-workbook"}
    body.pop("wind_gust")
    fixed = await client.post(
        qc_url(original, "correct"), json={"body": body, "reason": "typo"}
    )
    assert fixed.status_code == 201, fixed.text
    correction = fixed.json()["id"]
    assert (await client.post(qc_url(correction, "accept"))).status_code == 200
    stored = {r["element"]: r for r in await register_rows(STORED)}
    assert stored["air_temperature"]["value"] != pytest.approx(28.0)
    assert "wind_gust" not in stored
    reopened = await client.post(
        qc_url(correction, "reopen"), json={"reason": "recheck"}
    )
    assert reopened.status_code == 200, reopened.text
    rejected = await client.post(
        qc_url(correction, "reject"), json={"reason": "the first was right"}
    )
    assert rejected.status_code == 200, rejected.text
    stored = {r["element"]: r for r in await register_rows(STORED)}
    assert stored["air_temperature"]["value"] == pytest.approx(28.0)
    assert "wind_gust" in stored


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_failing_rollback_never_raises(
    send_client: tuple[httpx.AsyncClient, User], monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = send_client

    async def boom(*_a: Any, **_k: Any) -> None:
        raise RuntimeError("store down")

    async def bad_rollback(*_a: Any, **_k: Any) -> None:
        raise RuntimeError("rollback down")

    monkeypatch.setattr(ingest.store, "upsert_observation", boom)
    observation = await save(client)
    monkeypatch.setattr(AsyncSession, "rollback", bad_rollback)
    accepted = await client.post(qc_url(observation, "accept"))
    monkeypatch.undo()
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["state"] == "accepted"


async def test_a_failed_restore_keeps_the_values_in_the_store(
    send_client: tuple[httpx.AsyncClient, User], monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = send_client
    original = await save(client)
    assert (await client.post(qc_url(original, "accept"))).status_code == 200
    body = {**FULL_ROW, "air_temp": "0290", "source": "eregister-workbook"}
    fixed = await client.post(
        qc_url(original, "correct"), json={"body": body, "reason": "typo"}
    )
    correction = fixed.json()["id"]
    assert (await client.post(qc_url(correction, "accept"))).status_code == 200
    before = await register_rows(STORED)
    assert before
    reopened = await client.post(
        qc_url(correction, "reopen"), json={"reason": "recheck"}
    )
    assert reopened.status_code == 200, reopened.text

    async def boom(*_a: Any, **_k: Any) -> None:
        raise RuntimeError("store down")

    monkeypatch.setattr(ingest.store, "upsert_observation", boom)
    rejected = await client.post(
        qc_url(correction, "reject"), json={"reason": "the first was right"}
    )
    assert rejected.status_code == 200, rejected.text
    assert await register_rows(STORED) == before


async def _corrected_pair(client: httpx.AsyncClient) -> tuple[str, str]:
    """An accepted original and its accepted correction, then the correction reopened."""
    original = await save(client)
    assert (await client.post(qc_url(original, "accept"))).status_code == 200
    body = {**FULL_ROW, "air_temp": "0290", "source": "eregister-workbook"}
    fixed = await client.post(
        qc_url(original, "correct"), json={"body": body, "reason": "typo"}
    )
    correction = fixed.json()["id"]
    assert (await client.post(qc_url(correction, "accept"))).status_code == 200
    reopened = await client.post(
        qc_url(correction, "reopen"), json={"reason": "recheck"}
    )
    assert reopened.status_code == 200, reopened.text
    return original, correction


async def test_a_restore_that_fails_part_way_leaves_the_values_untouched(
    send_client: tuple[httpx.AsyncClient, User], monkeypatch: pytest.MonkeyPatch
) -> None:
    """#4282: the restore is one unit; half the original's values never land."""
    client, _ = send_client
    _, correction = await _corrected_pair(client)
    before = await register_rows(STORED)
    real = ingest.store.upsert_observation
    calls: list[bool] = []

    async def fail_on_third(*args: Any, **kwargs: Any) -> None:
        calls.append(bool(kwargs.get("commit", True)))
        if len(calls) == 3:
            raise RuntimeError("store down")
        await real(*args, **kwargs)

    monkeypatch.setattr(ingest.store, "upsert_observation", fail_on_third)
    rejected = await client.post(
        qc_url(correction, "reject"), json={"reason": "the first was right"}
    )
    assert rejected.status_code == 200, rejected.text
    assert rejected.json()["state"] == "rejected"
    assert len(calls) == 3
    assert calls == [False, False, False]  # never committed on its own
    assert await register_rows(STORED) == before


async def test_the_restore_runs_inside_the_reject_transaction(
    send_client: tuple[httpx.AsyncClient, User], monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = send_client
    original, correction = await _corrected_pair(client)
    seen: list[str] = []
    real = ingest.restore_after_reject

    async def spy(register: AsyncSession, rejected_id: Any) -> int:
        # The reject is written but not committed yet: another session cannot see it.
        seen.extend(
            row["state"]
            for row in await register_rows(
                "SELECT state::text AS state FROM register_observations WHERE id = :i",
                i=str(rejected_id),
            )
        )
        return await real(register, rejected_id)

    monkeypatch.setattr(ingest, "restore_after_reject", spy)
    rejected = await client.post(
        qc_url(correction, "reject"), json={"reason": "the first was right"}
    )
    assert rejected.status_code == 200, rejected.text
    assert seen == ["qc_pending"]  # uncommitted from outside: the old state
    stored = {r["element"]: r for r in await register_rows(STORED)}
    assert stored["air_temperature"]["value"] == pytest.approx(28.0)
    assert original


async def test_rejecting_a_non_synop_correction_never_touches_synop_values(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    """#4285: a METAR row never owns the stored SYNOP values."""
    client, _ = send_client
    original = await save(client)
    assert (await client.post(qc_url(original, "accept"))).status_code == 200
    before = await register_rows(STORED)
    assert before
    metar = await save(client, kind="METAR")
    await register_exec(
        "UPDATE register_observations SET supersedes_id = :o WHERE id = :m",
        o=original,
        m=metar,
    )
    async with asynccontextmanager(app.dependency_overrides[get_session])() as reg:
        assert await ingest.restore_after_reject(reg, UUID(metar)) == 0
    assert await register_rows(STORED) == before


@pytest.mark.usefixtures("incoming")
async def test_publish_refuses_an_observation_older_than_31_days(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """#4285: the hour is capped at the missing-hours window."""
    client, _ = send_client
    observation = await save(client, accepted=True)
    monkeypatch.setattr(
        missing_hours, "_now", lambda: OBSERVED + timedelta(days=31, minutes=1)
    )
    refused = await client.post(publish_url(observation))
    assert refused.status_code == 422, refused.text
    assert await db_async.scalar(select(func.count()).select_from(ERegisterSend)) == 0
    monkeypatch.setattr(missing_hours, "_now", lambda: OBSERVED + timedelta(days=31))
    assert (await client.post(publish_url(observation))).status_code == 202
