"""GMS Pro reads the latest accepted METAR at TGPY (#4449)."""

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.eregister.dependencies import get_session
from src.main import app
from src.organisations.models import MembershipRole
from tests.events.roles import user_with_role
from tests.models_guidance.test_access import app_headers
from tests.organisations.support import make_org
from tests.test_eregister_public import register_db  # noqa: F401

pytestmark = pytest.mark.asyncio

URL = "/api/v1/eregister/gmspro/metar/latest"
METAR = "METAR TGPY 191200Z 07012G22KT 9999 FEW020 BKN025 31/24 Q1014="


@pytest.fixture
async def register(register_db: AsyncSession) -> AsyncGenerator[AsyncSession]:  # noqa: F811
    async def override():
        yield register_db

    app.dependency_overrides[get_session] = override
    yield register_db
    app.dependency_overrides.pop(get_session, None)


async def _put(
    session: AsyncSession,
    *,
    minutes_ago: int,
    kind: str = "METAR",
    state: str = "accepted",
    metar: str | None = METAR,
    station: str = "78958",
    supersedes: UUID | None = None,
) -> UUID:
    identifier = uuid4()
    synop = kind == "SYNOP"
    typed = f'"{metar}"' if synop and metar is not None else "null"
    await session.execute(
        text(
            """
            INSERT INTO register_observations
              (id, station_id, kind, observed_at, body, raw_tac, state, actor_id,
               supersedes_id)
            VALUES (:id, :station, CAST(:kind AS observation_kind), :at,
                    CAST(:body AS jsonb), :tac, CAST(:state AS register_state),
                    'PRIVATE-OBSERVER', :supersedes)
            """
        ),
        {
            "id": identifier,
            "station": station,
            "kind": kind,
            "at": datetime.now(UTC) - timedelta(minutes=minutes_ago),
            "body": f'{{"metar_text": {typed}, "notes": "PRIVATE NOTE"}}',
            "tac": None if synop else metar,
            "state": state,
            "supersedes": supersedes,
        },
    )
    await session.commit()
    return identifier


async def _headers(db: AsyncSession, *, entitled: bool = True) -> dict[str, str]:
    user = await user_with_role(db, "gmsdash-member")
    org = await make_org(
        db,
        "Airline",
        members=((user, MembershipRole.ADMIN),),
        apps=("gmsdash",) if entitled else (),
    )
    return app_headers(user, org.id)


@pytest.mark.usefixtures("db_async", "register")
async def test_signed_out_is_401(async_client: httpx.AsyncClient) -> None:
    assert (await async_client.get(URL)).status_code == 401


async def test_unentitled_organisation_is_403(
    async_client: httpx.AsyncClient, db_async: AsyncSession, register: AsyncSession
) -> None:
    await _put(register, minutes_ago=10)
    response = await async_client.get(
        URL, headers=await _headers(db_async, entitled=False)
    )
    assert response.status_code == 403
    assert "METAR" not in response.text


async def test_no_accepted_metar_is_null(
    async_client: httpx.AsyncClient, db_async: AsyncSession, register: AsyncSession
) -> None:
    await _put(register, minutes_ago=30, state="draft")
    await _put(register, minutes_ago=40, state="rejected")
    await _put(register, minutes_ago=50, station="78999")
    await _put(register, minutes_ago=60, kind="SYNOP", metar="  ")
    response = await async_client.get(URL, headers=await _headers(db_async))
    assert response.status_code == 200
    assert response.json() == {"metar": None}


async def test_returns_the_latest_accepted_metar_decoded(
    async_client: httpx.AsyncClient, db_async: AsyncSession, register: AsyncSession
) -> None:
    await _put(
        register, minutes_ago=120, metar="METAR TGPY 181100Z 00000KT 0400 FG VV001="
    )
    await _put(register, minutes_ago=-120)  # a future time is a typo
    await _put(register, minutes_ago=5, state="draft")  # not accepted
    await _put(register, minutes_ago=60)
    response = await async_client.get(URL, headers=await _headers(db_async))
    assert response.status_code == 200
    assert response.headers["cache-control"] == "private, no-store"
    metar = response.json()["metar"]
    assert metar["icao"] == "TGPY"
    assert metar["raw_text"] == METAR.rstrip("=")
    assert metar["raw_text"].startswith("METAR TGPY 191200Z")
    assert metar["wind"] == {
        "direction_deg": 70,
        "variable": False,
        "speed_kt": 12,
        "gust_kt": 22,
    }
    assert metar["visibility_m"] == 9999
    assert metar["ceiling_ft"] == 2500
    assert metar["flight_category"] == "MVFR"
    assert "PRIVATE" not in response.text


async def test_a_stored_metar_that_is_not_text_is_skipped(
    async_client: httpx.AsyncClient, db_async: AsyncSession, register: AsyncSession
) -> None:
    await _put(register, minutes_ago=60)
    odd = await _put(register, minutes_ago=5, kind="SYNOP")
    await register.execute(
        text(
            "UPDATE register_observations"
            " SET body = jsonb_set(body, '{metar_text}', '5') WHERE id = :id"
        ),
        {"id": odd},
    )
    await register.commit()
    response = await async_client.get(URL, headers=await _headers(db_async))
    assert response.json()["metar"]["raw_text"] == METAR.rstrip("=")


async def test_reads_the_metar_of_the_workbook_that_was_checked(
    async_client: httpx.AsyncClient, db_async: AsyncSession, register: AsyncSession
) -> None:
    """An entry with its groups under ``workbook``: a METAR beside them was not checked."""
    await _put(register, minutes_ago=60)
    entry = await _put(register, minutes_ago=5, kind="SYNOP", metar="07099KT 9999=")
    nest = text(
        "UPDATE register_observations SET body = body || CAST(:nested AS jsonb)"
        " WHERE id = :id"
    )

    async def shown(nested: str) -> str:
        await register.execute(nest, {"id": entry, "nested": nested})
        await register.commit()
        response = await async_client.get(URL, headers=headers)
        return response.json()["metar"]["raw_text"]

    headers = await _headers(db_async)
    assert await shown('{"workbook": {}}') == METAR.rstrip("=")
    checked = "METAR TGPY 191200Z 09008KT 3000 BR OVC004 25/24 Q1011"
    nested = f'{{"workbook": {{"metar_text": "{checked}"}}}}'
    assert await shown(nested) == checked


async def test_reads_a_synop_entrys_typed_metar_and_skips_a_corrected_original(
    async_client: httpx.AsyncClient, db_async: AsyncSession, register: AsyncSession
) -> None:
    original = await _put(register, minutes_ago=30, kind="SYNOP")
    await _put(
        register,
        minutes_ago=30,
        kind="SYNOP",
        metar="METAR TGPY 191200Z 09008KT 3000 BR OVC004 25/24 Q1011=",
        supersedes=original,
    )
    response = await async_client.get(URL, headers=await _headers(db_async))
    metar = response.json()["metar"]
    assert metar["visibility_m"] == 3000
    assert metar["ceiling_ft"] == 400
    assert metar["flight_category"] == "LIFR"


async def test_an_unobserved_ceiling_is_not_sent_as_no_ceiling(
    async_client: httpx.AsyncClient, db_async: AsyncSession, register: AsyncSession
) -> None:
    headers = await _headers(db_async)
    seen = []
    for minutes_ago, cloud in ((30, "BKN///"), (20, "NSC"), (10, "BKN025")):
        await _put(
            register,
            minutes_ago=minutes_ago,
            metar=f"METAR TGPY 191200Z 09008KT 9999 {cloud} 28/24 Q1011=",
        )
        metar = (await async_client.get(URL, headers=headers)).json()["metar"]
        seen.append(
            (metar["ceiling_ft"], metar["ceiling_unknown"], metar["flight_category"])
        )
    assert seen == [(None, True, None), (None, False, "VFR"), (2500, False, "MVFR")]
