"""Advisory checks on the published numbers at preview time."""

import asyncio
import json
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import Mock
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text, update
from sqlalchemy.exc import OperationalError

from src.main import app
from src.wxproducts import bulletin_numbers, service, validation
from src.wxproducts.dependencies import ProductAuthor, get_author, get_session
from src.wxproducts.models import AuthoredProduct
from tests.dependency_policy import missing_dependency
from tests.wxproducts.test_authoring import actor as actor
from tests.wxproducts.test_authoring import weather_sessions as weather_sessions
from tests.wxproducts.test_public_products import insert_product, snapshot
from tests.wxproducts.test_public_products import weather_db as weather_db
from tests.wxproducts.test_validation import complete

PRODUCTS = "/api/v1/wxproducts/products"
PREVIEW = f"{PRODUCTS}/preview"
COUNT = (
    "The last one, Flood bulletin 4, was issued 9 Nov 2026 11:00. "
    "This one should be number 5."
)


def used(number="4", at="9 Nov 2026 11:00", free=5):
    return (
        f"Number {number} is already used: Flood bulletin {number} was issued {at}. "
        f"This one should be number {free}."
    )


REPEATED = used()


def test_shared_bulletin_numbers():
    root = Path(__file__).resolve().parents[5]
    cases = root / "packages/gms/src/bulletin-number-cases.json"
    if not cases.exists():
        missing_dependency("monorepo packages not mounted (API-only container, #4341)")
    for case in json.loads(cases.read_text()):
        values = {
            "issuedAt": case["issuedAt"],
            "validFrom": case["issuedAt"],
            "validTo": case.get("validTo", "2026-11-10T15:00"),
        }
        result = bulletin_numbers.check_numbers(case["kind"], values, case["published"])
        assert result.expected == case["expected"], case["name"]
        assert bool(result.warnings) == (case["expected"] > 1), case["name"]


@pytest.fixture
def _desk(monkeypatch, actor):
    clock = Mock(wraps=datetime)
    clock.now.return_value = datetime(2026, 11, 9, 17, tzinfo=UTC)
    monkeypatch.setattr(validation, "datetime", clock)
    monkeypatch.setattr(service, "datetime", clock)
    monkeypatch.setitem(
        app.dependency_overrides,
        get_author,
        lambda: ProductAuthor(actor, ["cyclone", "flood", "outlook"]),
    )


@pytest.fixture
async def archive(_desk, weather_db, monkeypatch):
    await weather_db.execute(
        text(
            "ALTER TABLE authored_products"
            " ADD updated_at timestamptz NOT NULL DEFAULT now()"
        )
    )
    monkeypatch.setitem(app.dependency_overrides, get_session, lambda: weather_db)
    return weather_db


def alert(number="4", time="11:00", **changes):
    return complete("flood") | {
        "issuedAt": f"2026-11-09T{time}",
        "validFrom": f"2026-11-09T{time}",
        "validTo": "2026-11-09T15:00",
        "bulletinNumber": number,
        "notice": "Advisory",
        **changes,
    }


def draft(number="5", **changes):
    return {
        "kind": "flood",
        "values": alert(number, "11:30"),
        "expectedRevision": 0,
        "changeSummary": "",
        **changes,
    }


async def warnings(client, payload):
    response = await client.post(PREVIEW, json=payload)
    assert response.status_code == 200, response.text
    assert response.json()["errors"] == []
    return response.json()["warnings"]


@pytest.mark.parametrize(
    ("number", "expected"),
    [("4", [REPEATED]), ("6", [COUNT]), ("", [COUNT]), ("5", [])],
)
async def test_previous_number_used_skipped_empty_or_next(
    async_client, archive, number, expected
):
    await insert_product(archive, snapshot("flood", **alert()))
    assert await warnings(async_client, draft(number)) == expected


@pytest.mark.parametrize(
    "changes", [{"notice": "All clear"}, {"validTo": "2026-11-09T11:29"}]
)
async def test_count_ends(async_client, archive, changes):
    await insert_product(archive, snapshot("flood", **alert(**changes)))
    assert await warnings(async_client, draft("8")) == []


async def test_a_number_a_later_alert_uses_is_never_advised(async_client, archive):
    await insert_product(archive, snapshot("flood", **alert()))
    await insert_product(archive, snapshot("flood", **alert("5", "12:00")))
    assert await warnings(async_client, draft()) == [
        used("5", "9 Nov 2026 12:00", free=6)
    ]
    assert await warnings(async_client, draft("6")) == []
    await insert_product(archive, snapshot("flood", **alert("7", "12:15")))
    assert await warnings(async_client, draft("7")) == [
        used("7", "9 Nov 2026 12:15", free=6)
    ]
    await insert_product(archive, snapshot("flood", **alert("6", "12:30")))
    assert await warnings(async_client, draft("8")) == []


async def test_alerts_before_an_all_clear_do_not_count(async_client, archive):
    await insert_product(archive, snapshot("flood", **alert("3", "10:00")))
    await insert_product(archive, snapshot("flood", **alert(notice="All clear")))
    for number in ("1", "3", "4"):
        assert await warnings(async_client, draft(number)) == []


@pytest.mark.parametrize(
    ("clear_saved_last", "expected"), [(True, []), (False, [COUNT])]
)
async def test_same_minute_the_alert_saved_last_is_the_later_one(
    async_client, archive, clear_saved_last, expected
):
    """The order the desk uses too, whatever the ids say."""
    ids = [UUID(int=1), UUID(int=2)]
    for notice, saved_last in (
        ("Advisory", not clear_saved_last),
        ("All clear", clear_saved_last),
    ):
        product = snapshot("flood", **alert(notice=notice))
        product.id = ids[0] if saved_last else ids[1]
        await insert_product(archive, product)
        await archive.execute(
            update(AuthoredProduct)
            .where(AuthoredProduct.id == product.id)
            .values(updated_at=datetime(2026, 11, 9, 15, int(saved_last), tzinfo=UTC))
        )
    assert await warnings(async_client, draft("1")) == expected


async def test_the_warning_names_the_system_of_the_last_alert(async_client, archive):
    storm = (
        alert()
        | complete("cyclone")
        | {
            "issuedAt": "2026-11-09T11:00",
            "validFrom": "2026-11-09T11:00",
            "validTo": "2026-11-09T15:00",
            "bulletinNumber": "4",
            "notice": "Advisory",
            "systemName": "Storm A",
        }
    )
    await insert_product(archive, snapshot("cyclone", **storm))
    values = storm | {"issuedAt": "2026-11-09T11:30", "bulletinNumber": "1"}
    assert await warnings(async_client, draft(kind="cyclone", values=values)) == [
        "The last one, Tropical Cyclone bulletin 4 (Storm A), was issued "
        "9 Nov 2026 11:00. This one should be number 5."
    ]


async def test_only_other_published_alerts_count(async_client, archive):
    own = snapshot("flood", **alert())
    await insert_product(archive, own)
    await insert_product(archive, snapshot("wind", **alert()))
    await insert_product(archive, snapshot("flood", **alert()), published=False)
    await insert_product(
        archive, snapshot("flood", **alert(validTo="2026-11-31T15:00"))
    )
    assert await warnings(async_client, draft("4", id=str(own.id))) == []


async def test_a_long_running_alert_counts_whenever_it_was_issued(
    async_client, archive
):
    old = alert(issuedAt="2026-09-20T08:00", validFrom="2026-09-20T08:00")
    await insert_product(archive, snapshot("flood", **old))
    assert await warnings(async_client, draft("4")) == [used(at="20 Sep 2026 08:00")]
    # More newer alerts than the count reads do not hide it.
    for minute in range(bulletin_numbers.LAST_ALERTS + 1):
        at = f"2026-11-08T10:{minute:02}"
        ended = alert("9", issuedAt=at, validFrom=at, validTo="2026-11-08T12:00")
        await insert_product(archive, snapshot("flood", **ended))
    assert await warnings(async_client, draft("4")) == [
        used(at="20 Sep 2026 08:00", free=1)
    ]


async def test_an_alert_issued_much_later_counts_while_both_are_in_force(
    async_client, archive
):
    at = "2026-11-20T12:00"
    later = alert("5", issuedAt=at, validFrom=at, validTo="2026-11-21T12:00")
    await insert_product(archive, snapshot("flood", **later))
    values = alert("5", "11:30", validTo="2026-11-25T12:00")
    assert await warnings(async_client, draft(values=values)) == [
        used("5", "20 Nov 2026 12:00", free=1)
    ]


async def test_an_old_all_clear_still_ends_the_event(async_client, archive):
    first = alert(issuedAt="2026-09-01T08:00", validFrom="2026-09-01T08:00")
    clear = alert(
        "5",
        issuedAt="2026-09-20T08:00",
        validFrom="2026-09-20T08:00",
        validTo="2026-09-21T08:00",
        notice="All clear",
    )
    for values in (first, clear):
        await insert_product(archive, snapshot("flood", **values))
    assert await warnings(async_client, draft("4")) == []
    # Also when more alerts than the count reads came after it.
    for minute in range(bulletin_numbers.LAST_ALERTS + 1):
        at = f"2026-11-08T10:{minute:02}"
        ended = alert("9", issuedAt=at, validFrom=at, validTo="2026-11-08T12:00")
        await insert_product(archive, snapshot("flood", **ended))
    assert await warnings(async_client, draft("4")) == []


@pytest.mark.usefixtures("_desk", "db_async")
async def test_comparison_only_for_valid_alerts(async_client, monkeypatch):
    monkeypatch.setitem(app.dependency_overrides, get_session, lambda: None)
    outlook = complete("outlook") | {
        "issuedAt": "2026-11-09T11:00",
        "validFrom": "2026-11-09T11:00",
        "validTo": "2026-11-10T11:00",
        "nextUpdate": "2026-11-09T18:00",
    }
    assert await warnings(async_client, draft(kind="outlook", values=outlook)) == []
    response = await async_client.post(
        PREVIEW, json=draft(values=alert(issuedAt="bad"))
    )
    assert response.status_code == 200
    assert response.json()["errors"]
    assert response.json()["warnings"] == []
    # The check is advice: without the weather database the alert can still go out.
    assert await warnings(async_client, draft()) == [bulletin_numbers.NOT_CHECKED]


@pytest.mark.parametrize("failure", ["error", "bug", "slow"])
async def test_a_failed_check_never_stops_the_preview(
    async_client, archive, monkeypatch, failure
):
    assert archive is not None

    async def broken(*_args):
        if failure == "slow":
            await asyncio.Event().wait()
        raise OperationalError("x", {}, Exception()) if failure == "error" else KeyError

    monkeypatch.setattr(bulletin_numbers, "_published", broken)
    monkeypatch.setattr(bulletin_numbers, "CHECK_SECONDS", 0.01)
    assert await warnings(async_client, draft()) == [bulletin_numbers.NOT_CHECKED]


@pytest.mark.usefixtures("_desk", "weather_sessions")
async def test_publishing_with_a_warning_still_works(async_client):
    first = draft(id=str(uuid4()), values=alert())
    publish = {"action": "publish", "reviewed": True}
    response = await async_client.post(PRODUCTS, json=first | publish)
    assert response.status_code == 200, response.text
    edit = first | {
        "action": "draft",
        "reviewed": False,
        "expectedRevision": 1,
        "values": alert("9"),
    }
    response = await async_client.post(PRODUCTS, json=edit)
    assert response.status_code == 200, response.text
    second = draft("4", id=str(uuid4()))
    assert await warnings(async_client, second) == [REPEATED]
    response = await async_client.post(PRODUCTS, json=second | publish)
    assert response.status_code == 200, response.text
    assert response.json()["publishedRevision"] == 1
    withdraw = edit | {
        "action": "withdraw",
        "expectedRevision": 2,
        "changeSummary": "Replaced",
    }
    response = await async_client.post(PRODUCTS, json=withdraw)
    assert response.status_code == 200, response.text
    assert await warnings(async_client, second) == []
