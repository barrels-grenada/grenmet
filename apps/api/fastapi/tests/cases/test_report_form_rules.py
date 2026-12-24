"""The public report form after review: limits counted after the bot check, one answer
for a repeated form, the months a contact is kept, a busy-place bell, removal by staff,
one case per report (#1878)."""

import io
import time
import uuid
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from botocore.exceptions import EndpointConnectionError
from PIL import Image
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.audit.models import AuditEntry
from src.cases import report_alerts, report_public, report_public_router
from src.cases.hazard_models import PublicReport
from src.notifications.models import Notification
from src.outbox import Outbox
from src.storage import service as storage
from tests.cases.hazard_support import Crew, make_crew
from tests.cases.test_cases_safety import API
from tests.cases.test_public_reports import (
    PLACES,
    SETTINGS,
    Shelf,
    good,
    jpeg_with_camera_data,
    open_place,
    route,
    send,
    stored,
)
from tests.cases.test_report_retention import fresh, report_sorted
from tests.cases.test_report_sorting import member

pytestmark = pytest.mark.asyncio

REPORTS = f"{API}/reports"


@pytest.fixture(autouse=True)
def shelf(monkeypatch: pytest.MonkeyPatch) -> Shelf:
    shelf = Shelf()
    monkeypatch.setattr(storage.storage_service, "put_object", shelf.put_object)
    monkeypatch.setattr(storage.storage_service, "delete_object", shelf.delete_object)
    return shelf


# --- limits -----------------------------------------------------------------------


async def test_the_hour_counts_only_what_passed_the_bot_check(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.turnstile import VerificationFailedError

    counted: list[tuple[str, str]] = []

    async def count(limit: str, scope: str, _key: str) -> bool:
        counted.append((limit, scope))
        return True

    monkeypatch.setattr(report_public_router, "hit_within", count)
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    good_check = report_public_router.require_turnstile

    async def refuse(*_a: Any, **_k: Any) -> None:
        raise VerificationFailedError

    monkeypatch.setattr(report_public_router, "require_turnstile", refuse)
    assert (await send(async_client, code, good())).status_code == 400
    assert counted == []  # a rejected token does not count
    monkeypatch.setattr(report_public_router, "require_turnstile", good_check)
    assert (await send(async_client, code, good())).status_code == 202
    assert counted == [("60/hour", "cases-public-report-hour")]


async def test_over_the_hour_gives_429_and_stores_nothing_and_the_photo_goes(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    shelf: Shelf,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def over(*_a: Any, **_k: Any) -> bool:
        return False

    monkeypatch.setattr(report_public_router, "hit_within", over)
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    sent = await send(async_client, code, good(), photo=jpeg_with_camera_data())
    assert sent.status_code == 429
    assert await stored(db_async) == []
    assert shelf.objects == {}


# --- a form sent twice ------------------------------------------------------------


def picture(colour: str | None) -> bytes | None:
    if colour is None:
        return None
    out = io.BytesIO()
    Image.new("RGB", (32, 24), colour).save(out, format="JPEG")
    return out.getvalue()


@pytest.fixture(autouse=True)
def no_turnstile(monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake(*_a: Any, **_k: Any) -> None:
        return None

    monkeypatch.setattr(report_public_router, "require_turnstile", fake)


async def test_the_same_submission_is_answered_alike_and_saved_once(
    async_client: httpx.AsyncClient, db_async: AsyncSession, shelf: Shelf
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    one = str(uuid.uuid4())
    photo = jpeg_with_camera_data()
    first = await send(async_client, code, good(submission_id=one), photo=photo)
    second = await send(async_client, code, good(submission_id=one), photo=photo)
    assert (first.status_code, first.json()) == (202, {"received": True})
    assert (second.status_code, second.json()) == (202, {"received": True})
    assert len(await stored(db_async)) == 1
    assert len(shelf.objects) == 1  # the photo is kept once
    # Another form is another report.
    other = await send(async_client, code, good(submission_id=str(uuid.uuid4())))
    assert other.status_code == 202
    assert len(await stored(db_async)) == 2


@pytest.mark.parametrize(
    ("before", "after"), [(None, "teal"), ("teal", "navy"), ("teal", None)]
)
async def test_the_same_id_with_another_photo_is_refused_and_not_dropped_in_silence(
    before: str | None,
    after: str | None,
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    shelf: Shelf,
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    one = str(uuid.uuid4())
    first = await send(
        async_client, code, good(submission_id=one), photo=picture(before)
    )
    assert first.status_code == 202, first.text
    kept = dict(shelf.objects)
    second = await send(
        async_client, code, good(submission_id=one), photo=picture(after)
    )
    assert second.status_code == 409, second.text
    assert len(await stored(db_async)) == 1
    assert shelf.objects == kept


async def test_the_same_id_at_another_place_is_a_new_report(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    made = await async_client.post(
        PLACES, headers=crew.h(crew.owner), json={"name": "Gate 2"}
    )
    other = made.json()["code"]
    one = str(uuid.uuid4())
    assert (await send(async_client, code, good(submission_id=one))).status_code == 202
    assert (await send(async_client, other, good(submission_id=one))).status_code == 202
    assert len(await stored(db_async)) == 2


@pytest.mark.parametrize(("second_photo", "answer"), [("teal", 202), ("navy", 409)])
async def test_two_at_the_same_moment_meet_at_the_unique_rule_and_one_is_kept(
    second_photo: str,
    answer: int,
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    shelf: Shelf,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    one = str(uuid.uuid4())
    first = await send(
        async_client, code, good(submission_id=one), photo=picture("teal")
    )
    assert first.status_code == 202
    kept = dict(shelf.objects)
    real = report_public.find_submission
    calls = {"n": 0}

    async def late(*args: Any, **kwargs: Any) -> Any:
        # The two checks before the write see nothing; the write then collides.
        calls["n"] += 1
        return None if calls["n"] <= 2 else await real(*args, **kwargs)

    monkeypatch.setattr(report_public, "find_submission", late)
    second = await send(
        async_client, code, good(submission_id=one), photo=picture(second_photo)
    )
    assert second.status_code == answer, second.text
    assert len(await stored(db_async)) == 1
    assert shelf.objects == kept


# --- the months a contact is kept -------------------------------------------------


async def test_the_form_page_names_the_months_and_the_report_keeps_the_promise(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    assert (await async_client.get(route(code))).json()["contact_kept_months"] == 12
    owner = crew.h(crew.owner)
    put = await async_client.put(
        SETTINGS,
        headers=owner,
        json={"allow_public": True, "allow_anonymous": False, "contact_kept_months": 3},
    )
    assert put.status_code == 200
    assert (await async_client.get(route(code))).json()["contact_kept_months"] == 3
    promised = await report_sorted(async_client, db_async, crew, code, months_ago=4)
    assert (await fresh(db_async, promised)).contact_kept_months == 3
    # A longer period set later does not lengthen what was promised.
    await async_client.put(
        SETTINGS,
        headers=owner,
        json={
            "allow_public": True,
            "allow_anonymous": False,
            "contact_kept_months": 24,
        },
    )
    from src.cases import report_retention

    result = await report_retention.remove_expired_contacts(db_async)
    assert result.removed == 1
    assert (await fresh(db_async, promised)).reporter_name is None


async def test_a_shorter_period_set_later_applies_at_once(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    from src.cases import report_retention

    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    report = await report_sorted(async_client, db_async, crew, code, months_ago=4)
    assert (await fresh(db_async, report)).contact_kept_months == 12
    await async_client.put(
        SETTINGS,
        headers=crew.h(crew.owner),
        json={"allow_public": True, "allow_anonymous": False, "contact_kept_months": 3},
    )
    assert (await report_retention.remove_expired_contacts(db_async)).removed == 1


# --- one bell when a place is busy --------------------------------------------------


async def test_the_sixty_first_report_in_an_hour_rings_once_for_the_place_and_refuses_nobody(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(report_public, "PLACE_BUSY_AFTER", 2)
    crew = await make_crew(db_async)
    owner_id = crew.owner.id
    code = await open_place(async_client, crew)
    for _ in range(5):
        sent = await send(async_client, code, good(words="Zebrafish by the fuel truck"))
        assert sent.status_code == 202, sent.text
    assert len(await stored(db_async)) == 5
    busy = (
        await db_async.scalars(
            select(Outbox).where(
                Outbox.organisation_id == crew.org_id,
                Outbox.topic == report_alerts.BUSY_TOPIC,
            )
        )
    ).all()
    assert len(busy) == 1  # one message for the place and the hour
    message = outbox.OutboxMessage(
        id=uuid.uuid4(),
        organisation_id=crew.org_id,
        topic=report_alerts.BUSY_TOPIC,
        payload=busy[0].payload,
        dedupe_key=busy[0].dedupe_key,
        attempts=0,
    )
    for _ in range(2):  # a repeated delivery rings once
        await report_alerts.place_busy(db_async, message)
        await db_async.commit()
    bells = (
        await db_async.scalars(
            select(Notification)
            .where(
                Notification.organisation_id == crew.org_id,
                Notification.event_key == "cases.place_busy",
                Notification.recipient_user_id == owner_id,
            )
            .execution_options(populate_existing=True)
        )
    ).all()
    assert len(bells) == 1
    shown = f"{bells[0].title} {bells[0].body}"
    assert "Gate 1" in shown
    assert "Zebrafish" not in shown


# --- removal by staff -------------------------------------------------------------


async def test_a_member_without_the_delete_key_cannot_remove_content(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    report = await report_sorted(async_client, db_async, crew, code, months_ago=None)
    sorter = await member(db_async, crew, "safety-report-sorter")
    refused = await async_client.post(
        f"{REPORTS}/{report}/erase",
        headers=crew.h(sorter),
        json={"reason": "asked by the person"},
    )
    assert refused.status_code == 403
    assert (await fresh(db_async, report)).words is not None


async def test_removal_clears_everything_closes_a_waiting_report_and_keeps_no_text_in_the_trail(
    async_client: httpx.AsyncClient, db_async: AsyncSession, shelf: Shelf
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    report = await report_sorted(
        async_client, db_async, crew, code, months_ago=None, where="Behind the tug"
    )
    assert len(shelf.objects) == 1
    done = await async_client.post(
        f"{REPORTS}/{report}/erase",
        headers=crew.h(crew.owner),
        json={"reason": "The person asked us to"},
    )
    assert done.status_code == 200, done.text
    body = done.json()
    assert body["words_removed_at"] is not None
    assert body["status"] == "closed"
    assert body["case_id"] is None
    assert body["case_text_removed"] is None
    row = await fresh(db_async, report)
    assert (
        row.words,
        row.where_detail,
        row.reporter_name,
        row.reporter_contact,
        row.photo_file_id,
    ) == (None, None, None, None, None)
    assert row.erased_by == crew.owner.id
    assert shelf.objects == {}
    trail = str(
        [
            entry.changes
            for entry in (
                await db_async.scalars(
                    select(AuditEntry).where(AuditEntry.record_type == "public_report")
                )
            ).all()
        ]
    )
    for word in (
        "Strange noise",
        "Test Person",
        "person@example.com",
        "Behind the tug",
    ):
        assert word not in trail
    assert "The person asked us to" in trail
    # A second removal, and sorting what is gone, are conflicts.
    again = await async_client.post(
        f"{REPORTS}/{report}/erase",
        headers=crew.h(crew.owner),
        json={"reason": "again"},
    )
    assert again.status_code == 409
    sorted_after = await async_client.post(
        f"{REPORTS}/{report}/sort",
        headers=crew.h(crew.owner),
        json={"outcome": "close", "reason": "x"},
    )
    assert sorted_after.status_code == 409


async def test_a_storage_failure_changes_nothing_and_gives_503(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    report = await report_sorted(async_client, db_async, crew, code, months_ago=None)

    def down(*_a: Any, **_k: Any) -> None:
        raise EndpointConnectionError(endpoint_url="http://storage.example.com")

    monkeypatch.setattr(storage.storage_service, "delete_object", down)
    failed = await async_client.post(
        f"{REPORTS}/{report}/erase",
        headers=crew.h(crew.owner),
        json={"reason": "asked"},
    )
    assert failed.status_code == 503
    row = await fresh(db_async, report)
    assert row.words is not None
    assert row.reporter_name == "Test Person"
    assert row.status == "to_sort"


async def sorted_into_case(
    client: httpx.AsyncClient,
    db: AsyncSession,
    *,
    where: str | None = "Behind the tug",
) -> tuple[Crew, str, dict[str, Any]]:
    crew = await make_crew(db)
    code = await open_place(client, crew)
    report = await report_sorted(client, db, crew, code, months_ago=None, where=where)
    made = await client.post(
        f"{REPORTS}/{report}/sort",
        headers=crew.h(crew.owner),
        json={"outcome": "case", "title": "Tug noise"},
    )
    assert made.status_code == 200, made.text
    return crew, report, made.json()


async def case_text(
    client: httpx.AsyncClient, crew: Crew, case_id: str
) -> tuple[str | None, str | None]:
    case = (
        await client.get(f"{API}/cases/{case_id}", headers=crew.h(crew.owner))
    ).json()
    return case["description"], case["location"]


async def test_removal_clears_the_copy_in_the_case_when_it_is_still_what_sorting_wrote(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew, report, made = await sorted_into_case(async_client, db_async)
    assert await case_text(async_client, crew, made["case_id"]) == (
        "Strange noise from the tug",
        "Gate 1, Behind the tug",
    )
    done = await async_client.post(
        f"{REPORTS}/{report}/erase",
        headers=crew.h(crew.owner),
        json={"reason": "asked"},
    )
    assert done.status_code == 200, done.text
    assert done.json()["case_id"] == made["case_id"]
    assert done.json()["case_reference"] == made["case_reference"]
    assert done.json()["status"] == "made_case"
    assert done.json()["case_text_removed"] is True
    assert await case_text(async_client, crew, made["case_id"]) == (
        "The content of the report was removed.",
        "Gate 1",
    )


async def test_a_page_read_before_the_removal_cannot_write_the_text_back(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew, report, made = await sorted_into_case(async_client, db_async)
    owner = crew.h(crew.owner)
    route = f"{API}/cases/{made['case_id']}"
    seen = (await async_client.get(route, headers=owner)).json()
    done = await async_client.post(
        f"{REPORTS}/{report}/erase", headers=owner, json={"reason": "asked"}
    )
    assert done.json()["case_text_removed"] is True
    stale = {
        "description": seen["description"],
        "location": seen["location"],
        "expected_updated_at": seen["updated_at"],
    }
    refused = await async_client.patch(route, headers=owner, json=stale)
    assert refused.status_code == 409, refused.text
    assert refused.json()["updated_at"] > seen["updated_at"]
    assert await case_text(async_client, crew, made["case_id"]) == (
        "The content of the report was removed.",
        "Gate 1",
    )


async def test_removal_keeps_text_staff_changed_and_says_so(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew, report, made = await sorted_into_case(async_client, db_async)
    await db_async.execute(
        text(
            "UPDATE cases.case SET description = 'Staff found a worn tyre' "
            "WHERE id = :c"
        ),
        {"c": made["case_id"]},
    )
    await db_async.commit()
    done = await async_client.post(
        f"{REPORTS}/{report}/erase",
        headers=crew.h(crew.owner),
        json={"reason": "asked"},
    )
    assert done.status_code == 200, done.text
    assert done.json()["case_text_removed"] is False
    # Their text stays; the place copy was still the report's and goes.
    assert await case_text(async_client, crew, made["case_id"]) == (
        "Staff found a worn tyre",
        "Gate 1",
    )


async def test_a_location_staff_changed_is_not_the_reports_when_it_named_none(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew, report, made = await sorted_into_case(async_client, db_async, where=None)
    await db_async.execute(
        text("UPDATE cases.case SET location = 'Hangar 2' WHERE id = :c"),
        {"c": made["case_id"]},
    )
    await db_async.commit()
    done = await async_client.post(
        f"{REPORTS}/{report}/erase",
        headers=crew.h(crew.owner),
        json={"reason": "asked"},
    )
    assert done.status_code == 200, done.text
    # The words are gone and the report said nothing about the place: nothing is left.
    assert done.json()["case_text_removed"] is True
    assert await case_text(async_client, crew, made["case_id"]) == (
        "The content of the report was removed.",
        "Hangar 2",
    )


async def test_removal_answers_with_nothing_of_the_report(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew, report, _made = await sorted_into_case(async_client, db_async)
    done = await async_client.post(
        f"{REPORTS}/{report}/erase",
        headers=crew.h(crew.owner),
        json={"reason": "asked"},
    )
    assert set(done.json()) == {
        "id",
        "words_removed_at",
        "status",
        "case_id",
        "case_reference",
        "case_text_removed",
    }


# --- small rules ------------------------------------------------------------------


async def test_a_date_that_cannot_be_stored_gives_422_not_500(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    for when in ("0001-01-01T00:00:00+14:00", "9999-12-31T23:59:59-14:00"):
        sent = await send(async_client, code, good(when=when))
        assert sent.status_code == 422, (when, sent.text)
    assert await stored(db_async) == []


@pytest.mark.parametrize("pattern", ["<", "< ", "</", "<!", "<a"])
async def test_the_html_check_is_linear_on_hostile_input(pattern: str) -> None:
    started = time.perf_counter()
    report_public.looks_like_html(pattern * (100000 // len(pattern)))
    assert time.perf_counter() - started < 1.0


async def test_one_report_becomes_one_case_in_the_database_and_through_the_api(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    report = await report_sorted(async_client, db_async, crew, code, months_ago=None)
    owner = crew.h(crew.owner)
    made = await async_client.post(
        f"{REPORTS}/{report}/sort",
        headers=owner,
        json={"outcome": "case", "title": "Tug noise"},
    )
    assert made.status_code == 200, made.text
    # Naming the report as the source of a new case is not available.
    named = await async_client.post(
        f"{API}/cases",
        headers=owner,
        json={
            "title": "A second one",
            "source": {"kind": "cases.public_report", "id": report},
        },
    )
    assert named.status_code == 422, named.text
    assert "by sorting it" in named.json()["detail"]
    # And the database allows one case per report whatever the code does.
    second = await async_client.post(
        f"{API}/cases", headers=owner, json={"title": "Another case"}
    )
    with pytest.raises(IntegrityError):
        await db_async.execute(
            text(
                "UPDATE cases.case SET source_kind = 'cases.public_report', "
                "source_id = :r WHERE id = :c"
            ),
            {"r": report, "c": second.json()["id"]},
        )
    await db_async.rollback()


async def test_the_case_trail_holds_no_words_of_a_stranger(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    owner = crew.h(crew.owner)
    code = await open_place(async_client, crew)
    sent = await send(
        async_client, code, good(words="Zebrafish by the fuel truck", where="Apron B")
    )
    assert sent.status_code == 202
    report = (await stored(db_async))[0].id
    made = await async_client.post(
        f"{REPORTS}/{report}/sort",
        headers=owner,
        json={"outcome": "case", "title": "Fuel truck"},
    )
    assert made.status_code == 200, made.text
    rows = (
        await db_async.scalars(
            select(AuditEntry).where(AuditEntry.record_type == "case")
        )
    ).all()
    assert rows
    trail = str([row.changes for row in rows])
    assert "Zebrafish" not in trail
    assert "Apron B" not in trail
    assert "Fuel truck" in trail  # the title is staff text and stays


async def test_a_clock_hour_is_the_unit_of_the_busy_rule() -> None:
    moment = datetime(2026, 12, 20, 9, 59, tzinfo=UTC)
    assert report_alerts._hour_start(moment) == report_alerts._hour_start(
        moment.replace(minute=0)
    )
    assert PublicReport.__tablename__ == "public_report"
