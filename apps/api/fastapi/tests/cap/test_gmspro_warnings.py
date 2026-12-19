"""GMS Pro reads the warnings in effect (#4449)."""

from datetime import UTC, datetime

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.baseline.models import ApprovalPolicy
from src.cap.gmspro_router import _row
from src.cap.schemas import CapAlertPublic
from src.organisations.models import MembershipRole
from tests.cap.test_cap_public_scope import _publish_alert
from tests.events.roles import user_with_role
from tests.models_guidance.test_access import app_headers
from tests.organisations.support import make_org

pytestmark = pytest.mark.asyncio

URL = "/api/v1/cap/gmspro/warnings"


async def _headers(db: AsyncSession, *, entitled: bool = True) -> dict[str, str]:
    user = await user_with_role(db, "gmsdash-member")
    org = await make_org(
        db,
        "Airline",
        members=((user, MembershipRole.ADMIN),),
        apps=("gmsdash",) if entitled else (),
    )
    return app_headers(user, org.id)


@pytest.mark.usefixtures("db_async")
async def test_signed_out_is_401(async_client: httpx.AsyncClient) -> None:
    assert (await async_client.get(URL)).status_code == 401


async def test_unentitled_organisation_is_403(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    response = await async_client.get(
        URL, headers=await _headers(db_async, entitled=False)
    )
    assert response.status_code == 403


async def test_nothing_in_effect_is_an_empty_list(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    response = await async_client.get(URL, headers=await _headers(db_async))
    assert response.status_code == 200
    assert response.json() == {"data": []}


async def test_lists_published_public_warnings_only_in_a_narrow_shape(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
    second_superuser_headers_async: dict[str, str],
) -> None:
    db_async.add(ApprovalPolicy(key="cap", allow_self_approval=True))
    await db_async.commit()
    public_id = await _publish_alert(
        async_client,
        superuser_token_headers_async,
        second_superuser_headers_async,
        scope="Public",
    )
    restricted_id = await _publish_alert(
        async_client,
        superuser_token_headers_async,
        second_superuser_headers_async,
        scope="Restricted",
        restriction="Responders only",
    )
    response = await async_client.get(URL, headers=await _headers(db_async))
    assert response.status_code == 200
    rows = response.json()["data"]
    assert [row["identifier"] for row in rows] == [public_id]
    assert restricted_id not in response.text
    row = rows[0]
    assert row["event"] == "Heavy Rainfall"
    assert row["severity"] == "Severe"
    assert row["aviation"] is False
    assert row["areas"] == ["Grenada"]
    assert row["expires"]
    assert not {"created_by_user_id", "note", "addresses", "allowed_actions"} & set(row)


def _alert(**info: object) -> CapAlertPublic:
    base = {
        "id": "00000000-0000-0000-0000-000000000001",
        "identifier": "gms-1",
        "sender": "cap@example.com",
        "sent": "2026-12-19T12:00:00Z",
        "status": "Actual",
        "msg_type": "Alert",
        "scope": "Public",
        "lifecycle_state": "PUBLISHED",
        "created_by_user_id": "00000000-0000-0000-0000-000000000002",
        "created_at": "2026-12-19T12:00:00Z",
        "updated_at": "2026-12-19T12:00:00Z",
        "info": [
            {
                "id": "00000000-0000-0000-0000-000000000003",
                "sequence": 0,
                "event": "Airport Emergency",
                "headline": "Airport emergency",
                "description": "Runway closed.",
                **info,
            }
        ],
    }
    return CapAlertPublic.model_validate(base)


def test_an_aviation_event_is_flagged() -> None:
    row = _row(_alert())
    assert row is not None
    assert row.aviation is True


def test_a_public_event_is_not_and_an_alert_without_info_has_no_row() -> None:
    row = _row(_alert(event="Heavy Rainfall"))
    assert row is not None
    assert row.aviation is False
    assert _row(_alert().model_copy(update={"info": []})) is None


def test_the_first_unexpired_block_is_shown_when_the_first_has_ended() -> None:
    alert = _alert(event="Heavy Rainfall", expires="2020-01-01T00:00:00Z")
    later = alert.info[0].model_copy(
        update={
            "event": "Airport Emergency",
            "headline": "Later",
            "expires": datetime(2999, 1, 1, tzinfo=UTC),
        }
    )
    ended = alert.info[0]
    row = _row(alert.model_copy(update={"info": [ended, later]}))
    assert row is not None
    assert row.headline == "Later"
    assert row.aviation is True
    # An ended block does not make the warning aviation.
    other = later.model_copy(update={"event": "Heavy Rainfall"})
    ended_aviation = ended.model_copy(update={"event": "Airport Emergency"})
    row = _row(alert.model_copy(update={"info": [ended_aviation, other]}))
    assert row is not None
    assert row.aviation is False
    assert _row(alert.model_copy(update={"info": [ended]})) is None
