"""Advice on the number of an alert at preview time."""

import asyncio
from datetime import UTC, datetime, timedelta
from unittest.mock import Mock
from uuid import UUID, uuid4

import pytest
from sqlalchemy.exc import OperationalError

from src.main import app
from src.wxproducts import bulletin_numbers, service, validation
from src.wxproducts.dependencies import ProductAuthor, get_author, get_session
from src.wxproducts.models import AuthoredProduct, ProductRevision
from tests.wxproducts.test_authoring import actor as actor
from tests.wxproducts.test_authoring import weather_sessions as weather_sessions
from tests.wxproducts.test_validation import complete

PRODUCTS = "/api/v1/wxproducts/products"
PREVIEW = f"{PRODUCTS}/preview"
START = datetime(2026, 11, 9, 14, tzinfo=UTC)


def advice(number="4", title="Flood Bulletin"):
    return [f"The last {title} was number {number}. Check the number of this one."]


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
def archive(_desk, weather_sessions):
    """Store a published alert; each call is a minute later than the one before."""
    minutes = iter(range(60))

    async def publish(values, *, kind="flood", again=False, withdrawn=False) -> UUID:
        at = START + timedelta(minutes=next(minutes))
        content = {"kind": kind, "values": values}
        product = AuthoredProduct(
            id=uuid4(),
            kind=kind,
            draft=content,
            revision=2 if again else 1,
            published=None if withdrawn else content,
            updated_at=at,
        )
        revisions = [(1, at), (2, START + timedelta(hours=2))]
        async with weather_sessions() as session:
            session.add(product)
            await session.flush()
            session.add_all(
                ProductRevision(
                    product_id=product.id,
                    revision=revision,
                    action="publish",
                    content=content,
                    actor_id="x",
                    change_summary="",
                    created_at=created,
                )
                for revision, created in revisions[: product.revision]
            )
            await session.commit()
        return product.id

    return publish


def alert(number="4", time="11:00", kind="flood", **changes):
    return complete(kind) | {
        "issuedAt": f"2026-11-09T{time}",
        "validFrom": f"2026-11-09T{time}",
        "validTo": "2026-11-09T15:00",
        "bulletinNumber": number,
        "notice": "Advisory",
        **changes,
    }


def storm(number, name, time="11:00"):
    return alert(number, time, "cyclone", systemName=name)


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
    [("4", advice()), ("6", advice()), ("", advice()), ("1e20", advice()), ("5", [])],
)
async def test_any_number_but_the_next_one_gets_advice(
    async_client, archive, number, expected
):
    await archive(alert())
    assert await warnings(async_client, draft(number)) == expected


async def test_the_first_alert_gets_no_advice(async_client, archive):
    await archive(alert(), kind="wind")
    assert await warnings(async_client, draft("8")) == []


@pytest.mark.parametrize(
    "changes",
    [
        {"notice": "All clear"},
        {"validTo": "2026-11-09T11:29"},
        {"validTo": "2026-11-31T15:00"},
        {"issuedAt": "2026-11-09T11:31"},
        {"bulletinNumber": "3A"},
        {"bulletinNumber": ""},
        {"bulletinNumber": "0"},
        {"bulletinNumber": "1000"},
        {"bulletinNumber": "1e20"},
        {"bulletinNumber": "12345678901234567"},
    ],
)
async def test_no_advice_when_the_last_alert_cannot_be_counted_on(
    async_client, archive, changes
):
    await archive(alert("3", "10:00"))
    await archive(alert(**changes))
    assert await warnings(async_client, draft("8")) == []


async def test_the_same_number_at_the_same_time_whichever_was_issued_first(
    async_client, archive
):
    """A colleague publishes number 5 with a later issue time than mine."""
    await archive(alert("5", "11:45"))
    assert await warnings(async_client, draft("5")) == advice("5")
    # Any other number: the last alert has not begun at my issue time.
    assert await warnings(async_client, draft("8")) == []
    # One that begins when mine ends is not at the same time.
    after = {"validFrom": "2026-11-09T15:00", "validTo": "2026-11-09T18:00"}
    await archive(alert("5", "11:50", **after))
    assert await warnings(async_client, draft("5")) == []


@pytest.mark.parametrize("begins", ["2026-11-09T14:00", "", "soon"])
async def test_no_advice_before_the_last_alert_has_begun(async_client, archive, begins):
    await archive(alert("4", "10:00", validFrom=begins))
    mine = alert("8", "11:00")
    assert await warnings(async_client, draft(values=mine)) == []


async def test_a_new_event_after_an_all_clear_counts_by_itself(async_client, archive):
    await archive(alert("6", "10:00"))
    await archive(alert("7", "10:30", notice="All clear"))
    assert await warnings(async_client, draft("1")) == []
    await archive(alert("1"))
    assert await warnings(async_client, draft("2")) == []
    assert await warnings(async_client, draft("8")) == advice("1")


async def test_two_systems_at_once_are_counted_apart(async_client, archive):
    await archive(storm("7", "Storm A"), kind="cyclone")
    await archive(storm("2", "Storm B"), kind="cyclone")

    async def ask(number, name):
        values = storm(number, name, "11:30")
        return await warnings(async_client, draft(kind="cyclone", values=values))

    cyclone = "Tropical Cyclone Bulletin for Storm "
    assert await ask("8", " storm a ") == []
    assert await ask("3", "Storm A") == advice("7", cyclone + "A")
    assert await ask("3", "Storm B") == []
    assert await ask("8", "Storm B") == advice("2", cyclone + "B")
    assert await ask("9", "Storm C") == []


async def test_no_advice_for_a_tropical_system_without_a_name(
    archive, weather_sessions
):
    await archive(storm("7", ""), kind="cyclone")
    async with weather_sessions() as session:
        found = await bulletin_numbers.preview_warnings(
            session, "cyclone", storm("3", " ", "11:30"), None
        )
    assert found == []


async def test_a_correction_of_an_older_alert_does_not_make_it_the_last(
    async_client, archive
):
    await archive(alert("4", "11:00"), again=True)
    await archive(alert("5", "10:30"))
    assert await warnings(async_client, draft("6")) == []
    assert await warnings(async_client, draft("5")) == advice("5")


async def test_a_withdrawn_alert_does_not_count(async_client, archive):
    await archive(alert())
    await archive(alert("5", "11:10"), withdrawn=True)
    assert await warnings(async_client, draft("5")) == []


@pytest.mark.parametrize("withdrawn", [False, True])
async def test_no_advice_while_an_alert_published_before_is_edited(
    async_client, archive, withdrawn
):
    own = await archive(alert("3", "10:00"), withdrawn=withdrawn)
    await archive(alert())
    assert await warnings(async_client, draft("3")) == advice()
    assert await warnings(async_client, draft("3", id=str(own))) == []


async def test_the_id_of_another_kind_changes_nothing(async_client, archive):
    other = await archive(alert(), kind="wind")
    await archive(alert())
    assert await warnings(async_client, draft("8", id=str(other))) == advice()
    assert await warnings(async_client, draft("8", id=str(uuid4()))) == advice()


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


@pytest.mark.usefixtures("archive")
@pytest.mark.parametrize("failure", ["error", "bug", "slow"])
async def test_a_failed_check_never_stops_the_preview(
    async_client, monkeypatch, failure
):
    async def broken(*_args):
        if failure == "slow":
            await asyncio.Event().wait()
        raise OperationalError("x", {}, Exception()) if failure == "error" else KeyError

    monkeypatch.setattr(bulletin_numbers, "_last_published", broken)
    monkeypatch.setattr(bulletin_numbers, "CHECK_SECONDS", 0.01)
    # Without the limit of the check this fails instead of waiting for ever.
    async with asyncio.timeout(30):
        assert await warnings(async_client, draft()) == [bulletin_numbers.NOT_CHECKED]


@pytest.mark.usefixtures("_desk", "weather_sessions")
async def test_a_saved_draft_of_a_published_alert_and_publishing_with_advice(
    async_client,
):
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
    # The published number counts, not the one of the draft.
    second = draft("10", id=str(uuid4()))
    assert await warnings(async_client, second) == advice()
    response = await async_client.post(PRODUCTS, json=second | publish)
    assert response.status_code == 200, response.text
    assert response.json()["publishedRevision"] == 1
    # The draft of the first alert is an edit: no advice, whatever its number.
    correction = first | {
        "expectedRevision": 2,
        "changeSummary": "Corrected",
        "values": alert("9"),
    }
    assert await warnings(async_client, correction) == []
