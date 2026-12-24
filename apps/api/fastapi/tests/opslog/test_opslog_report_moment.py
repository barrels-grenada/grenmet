"""The daily report shows a day as it stood at its end, and to each reader only what
they may read (#1873)."""

import re
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.auth.models import User
from src.aviationmet.models import AviationWarning
from src.incidents.models import Incident, IncidentTimelineEntry
from src.opslog import daily_report, daily_report_pdf, outbox_handlers, projects
from src.opslog.messages import ENTRY_POST_TOPIC
from src.opslog.models import (
    OpsLogDailyReportVersion,
    OpsLogEntry,
    OpsLogEntrySource,
    OpsLogFollowUpPeriod,
    OpsLogHandover,
    OpsLogProject,
    OpsLogProjectArchivedPeriod,
)
from src.opslog.report_schemas import OpsLogReportPublic
from src.organisations import day_sections
from src.utils.timezones import GRENADA, local_to_utc
from tests.opslog.test_opslog_actions import _action
from tests.opslog.test_opslog_daily_report import (
    INCIDENTS,
    NOON,
    REPORTS,
    _part,
    _send,
    _start,
)
from tests.opslog.test_opslog_handover import _follow_up
from tests.opslog.test_opslog_routes import API, World, _entry, _grant, _log, _world

pytestmark = pytest.mark.asyncio

assert outbox_handlers.entry_post is not None

#: Grenada midnight at the start of 24 November 2026 and at its end, in UTC.
START = local_to_utc(date(2026, 11, 24), time.min, GRENADA)
STOP = local_to_utc(date(2026, 11, 25), time.min, GRENADA)
HOUR = timedelta(hours=1)


def _texts(body: dict[str, Any], key: str) -> list[str]:
    return [line["text"] for line in _part(body, key)["lines"]]


def _details(body: dict[str, Any], key: str) -> dict[str, list[str]]:
    return {line["text"]: line["details"] for line in _part(body, key)["lines"]}


async def _set(db: AsyncSession, entry_id: object, **values: object) -> None:
    await db.execute(
        update(OpsLogEntry).where(OpsLogEntry.id == entry_id).values(**values)
    )
    await db.commit()


async def _draft(
    client: httpx.AsyncClient, world: World, report_id: str, user: User | None = None
) -> dict[str, Any]:
    response = await client.get(
        f"{REPORTS}/{report_id}/draft", headers=world.h(user or world.owner)
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def test_actions_stand_as_they_did_at_the_end_of_the_day(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    before = START - HOUR
    for text, values in {
        "Open all day": {"follow_up_at": before},
        "Started after it": {
            "follow_up_at": before,
            "follow_up_started_at": STOP + HOUR,
        },
        "Closed after midnight": {
            "follow_up_at": before,
            "follow_up_closed_at": STOP + HOUR,
            "follow_up_dropped_reason": "Later on",
        },
        "Closed on the day": {
            "follow_up_at": before,
            "follow_up_closed_at": STOP - HOUR,
        },
        "Closed the day before": {
            "follow_up_at": before - HOUR,
            "follow_up_closed_at": before,
        },
        "Opened after it": {"follow_up_at": STOP},
    }.items():
        made = await _action(async_client, world, log_id, text)
        await _set(db_async, made["id"], **values)
    # Late is judged on that day: one was due before it, two were not.
    for text, due in {
        "Due before": date(2026, 11, 23),
        "Due that day": date(2026, 11, 24),
        "Due since": date(2026, 11, 26),
    }.items():
        made = await _action(async_client, world, log_id, text)
        await _set(db_async, made["id"], follow_up_at=before, follow_up_due_on=due)

    draft = await _start(async_client, world)
    part = _part(draft, "actions")
    assert {line["text"]: line["late"] for line in part["lines"]} == {
        "Due before": True,
        "Due that day": False,
        "Due since": False,
        "Open all day": False,
        "Started after it": False,
        "Closed after midnight": False,
    }
    assert part["lines"][0]["text"] == "Due before"
    assert part["total"] == 6
    details = _details(draft, "actions")
    assert details["Started after it"] == ["Open"]
    # What happened next is not in the report of this day.
    assert details["Closed after midnight"] == ["Open"]
    assert _details(draft, "actions_closed") == {"Closed on the day": ["Done"]}


async def test_an_action_opened_again_keeps_its_earlier_end(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    action = await _action(async_client, world, log_id, "Repair the fence")
    entry_id = str(action["id"])
    dropped = await async_client.post(
        f"{API}/actions/{entry_id}/drop",
        headers=world.h(world.owner),
        json={"reason": "The fence is replaced"},
    )
    assert dropped.status_code == 200, dropped.text
    await _set(
        db_async,
        entry_id,
        follow_up_at=START - HOUR,
        follow_up_closed_at=STOP - HOUR,
    )
    report = await _start(async_client, world)
    assert _texts(report, "actions_closed") == ["Repair the fence"]
    first = await _send(async_client, world, report)
    assert first.status_code == 200, first.text

    # Opened again long after the day; the report of the day does not change.
    again = await _follow_up(async_client, world, entry_id, world.writer, True)
    assert again.status_code == 200, again.text
    draft = await _draft(async_client, world, report["id"])
    assert _texts(draft, "actions") == []
    assert _details(draft, "actions_closed") == {
        "Repair the fence": ["Dropped", "Reason: The fence is replaced"]
    }
    second = await _send(async_client, world, draft, reason="A week later")
    assert _part(second.json(), "actions_closed") == _part(
        first.json(), "actions_closed"
    )

    # Closed and opened again on one day: it is open at the end, and only there.
    await db_async.execute(
        update(OpsLogFollowUpPeriod)
        .where(OpsLogFollowUpPeriod.entry_id == entry_id)
        .values(closed_at=START + HOUR)
    )
    await _set(db_async, entry_id, follow_up_at=START + 2 * HOUR)
    draft = await _draft(async_client, world, report["id"])
    assert _texts(draft, "actions") == ["Repair the fence"]
    assert _texts(draft, "actions_closed") == []


async def _incident(
    client: httpx.AsyncClient,
    db: AsyncSession,
    world: World,
    title: str,
    *,
    occurred: datetime,
    steps: tuple[tuple[str, datetime], ...],
    airport: str | None = None,
) -> str:
    """An incident whose status changed at the given moments."""
    made = await client.post(
        INCIDENTS,
        headers=world.h(world.owner),
        json={
            "title": title,
            "airport": airport,
            "occurred_at": occurred.replace(tzinfo=UTC).isoformat(),
        },
    )
    assert made.status_code == 201, made.text
    incident_id = str(made.json()["id"])
    for kind, at in steps:
        db.add(
            IncidentTimelineEntry(
                incident_id=incident_id,
                organisation_id=world.org_id,
                kind=kind,
                occurred_at=at,
                author_id=world.owner.id,
                text=kind,
            )
        )
    last = steps[-1]
    closed = last[0] == "closed"
    await db.execute(
        update(Incident)
        .where(Incident.id == incident_id)
        .values(
            status="closed" if closed else "open",
            closed_at=last[1] if closed else None,
            opened_at=steps[0][1],
        )
    )
    await db.commit()
    return incident_id


async def test_incidents_stand_as_they_did_at_the_end_of_the_day(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async, apps=("opslog", "incidents"))
    await _log(async_client, world)
    earlier = START - timedelta(days=2)
    for title, occurred, steps in (
        ("Of the day, closed later", START + HOUR, (("closed", STOP + HOUR),)),
        ("Earlier, closed on the day", earlier, (("closed", START + HOUR),)),
        ("Earlier, closed later", earlier, (("closed", STOP + HOUR),)),
        ("Earlier, closed before", earlier, (("closed", START - HOUR),)),
        (
            "Earlier, opened again later",
            earlier,
            (("closed", START - HOUR), ("reopened", STOP + HOUR)),
        ),
    ):
        opened = (("opened", occurred + timedelta(minutes=5)),)
        await _incident(
            async_client,
            db_async,
            world,
            title,
            occurred=occurred,
            steps=(*opened, *steps),
        )
    draft = await _start(async_client, world)
    found = {
        line["text"].partition(" ")[2]: line["details"][0]
        for line in _part(draft, "incidents")["lines"]
    }
    assert found == {
        "Of the day, closed later": "Open",
        "Earlier, closed on the day": "Closed",
        "Earlier, closed later": "Open",
    }
    assert _part(draft, "incidents")["total"] == 3


async def _opened_through_the_log(
    client: httpx.AsyncClient,
    db: AsyncSession,
    world: World,
    title: str,
    airport: str | None,
) -> OpsLogEntry:
    """Open an incident and let the outbox write its automatic entry."""
    made = await client.post(
        INCIDENTS,
        headers=world.h(world.owner),
        json={"title": title, "airport": airport, "occurred_at": NOON},
    )
    assert made.status_code == 201, made.text
    opened = await client.post(
        f"{INCIDENTS}/{made.json()['id']}/open", headers=world.h(world.owner)
    )
    assert opened.status_code == 200, opened.text
    await outbox.drain(db, only_topics=[ENTRY_POST_TOPIC])
    entry = await db.scalar(
        select(OpsLogEntry).where(OpsLogEntry.source_id == made.json()["id"])
    )
    assert entry is not None
    await _set(db, entry.id, occurred_at=START + HOUR)
    return entry


async def test_an_automatic_entry_keeps_the_key_and_airport_of_its_record(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async, apps=("opslog", "incidents"))
    # The oldest log takes every automatic entry, whatever airport it is about.
    log_id = (await _log(async_client, world, airport="TGPY"))["id"]
    await _log(async_client, world, airport="TGPZ")
    await _entry(
        async_client, world, log_id, world.writer, text="By hand", occurred_at=NOON
    )
    here = await _opened_through_the_log(
        async_client, db_async, world, "Fuel spill", None
    )
    await _opened_through_the_log(async_client, db_async, world, "Broken fence", "TGPZ")
    # As an action its words would come in by another door.
    await _set(db_async, here.id, follow_up_at=START + HOUR)

    first = await _start(async_client, world, airport="TGPY")
    assert "Fuel spill" in str(_part(first, "log"))
    assert "Fuel spill" in str(_part(first, "actions"))
    assert "Broken fence" not in str(first)
    second = await _start(async_client, world, airport="TGPZ")
    assert "Broken fence" in str(_part(second, "log"))
    assert "Fuel spill" not in str(_part(second, "log"))
    sent = await _send(async_client, world, first)
    assert sent.status_code == 200, sent.text

    # Filtered again for the reader, on the page and in the PDF.
    await _grant(db_async, world.org_id, world.plain, "opslog-report-reader")
    url = f"{REPORTS}/{first['id']}"
    read = await async_client.get(url, headers=world.h(world.plain))
    assert "Fuel spill" not in read.text
    log = _part(read.json(), "log")
    assert [line["text"] for line in log["lines"]] == ["By hand"]
    assert (log["total"], len(log["gaps"])) == (1, 1)
    assert _part(read.json(), "actions")["state"] == "hidden"
    page = daily_report_pdf.render_report_html(
        OpsLogReportPublic.model_validate(read.json()), "Example Airport"
    )
    assert "Fuel spill" not in page
    assert "1 line is not shown" in page

    # Left out while gathering, and said, when the one who prepares may not read it.
    await _grant(db_async, world.org_id, world.writer, "opslog-report-writer")
    third = await _start(async_client, world, airport="TGPZ", user=world.writer)
    assert "Broken fence" not in str(third)
    assert "about incidents left out" in str(_part(third, "log")["gaps"])


async def test_an_automatic_entry_nobody_vouches_for_is_left_out(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    db_async.add(
        OpsLogEntry(
            log_id=log_id,
            organisation_id=world.org_id,
            occurred_at=START + HOUR,
            text="Words of an unknown module",
            source=OpsLogEntrySource.AUTOMATIC.value,
            source_kind="somewhere.record",
            source_id="x_1",
        )
    )
    await db_async.commit()
    draft = await _start(async_client, world)
    assert "Words of an unknown" not in str(draft)
    assert "1 automatic entry left out" in _part(draft, "log")["gaps"][0]


async def test_every_module_that_posts_to_the_log_says_who_may_read_it() -> None:
    src = Path(daily_report.__file__).parents[1]
    kinds: set[str] = set()
    for path in src.rglob("*.py"):
        if path == src / "opslog" / "messages.py":
            continue  # The message itself; its docstring shows a call as an example.
        text = path.read_text(encoding="utf-8")
        if "outbox.enqueue(" in text and (
            "ENTRY_POST_TOPIC" in text or '"opslog.entry_post"' in text
        ):
            named = re.findall(r'^\w*RECORD_KIND = "([a-z_.]+)"', text, re.M)
            assert named, f"{path.name} posts to the log without a record kind"
            kinds.update(named)
    assert {
        "incidents.incident",
        "aviationmet.warning",
        "cap.alert",
        "passes.access_pass",
    } <= kinds
    assert [k for k in sorted(kinds) if day_sections.entry_source(k) is None] == []


async def test_a_new_version_does_not_lose_a_part_unseen(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async, apps=("opslog", "incidents"))
    await _log(async_client, world)
    await _grant(db_async, world.org_id, world.plain, "opslog-report-writer")
    draft = await _start(async_client, world)
    assert draft["cannot_send"] is None
    assert (await _send(async_client, world, draft)).status_code == 200

    mine = await _draft(async_client, world, draft["id"], world.plain)
    assert "Incidents" in mine["cannot_send"]
    assert "Responder" in mine["cannot_send"]
    url = f"{REPORTS}/{draft['id']}/submit"
    body = {"revision": mine["revision"], "reason": "A correction"}
    refused = await async_client.post(url, headers=world.h(world.plain), json=body)
    assert refused.status_code == 403
    assert refused.json()["detail"] == mine["cannot_send"]
    assert (
        await db_async.scalar(
            select(func.count())
            .select_from(OpsLogDailyReportVersion)
            .where(OpsLogDailyReportVersion.report_id == draft["id"])
        )
        == 1
    )
    await _grant(db_async, world.org_id, world.plain, "incidents-responder")
    sent = await async_client.post(url, headers=world.h(world.plain), json=body)
    assert sent.status_code == 200, sent.text


async def test_a_replaced_warning_does_not_stand_on_the_next_day(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async, apps=("opslog", "aviationmet"))
    await _log(async_client, world, airport="TGPY")

    def warning(number: int, issued: datetime, **values: object) -> AviationWarning:
        return AviationWarning(
            organisation_id=world.org_id,
            kind="aerodrome",
            aerodrome="TGPY",
            sequence=number,
            phenomenon="thunderstorm",
            valid_from=START - 6 * HOUR,
            valid_to=STOP + 6 * HOUR,
            issued_at=issued,
            issue_day=issued.date(),
            issued_text=f"Warning {number}",
            drafted_by=world.owner.id,
            **values,
        )

    old = warning(1, START - 4 * HOUR, status="superseded")
    db_async.add(old)
    db_async.add(
        warning(2, START - 4 * HOUR, status="cancelled", cancelled_at=START - 2 * HOUR)
    )
    await db_async.flush()
    current = warning(3, START - HOUR, status="superseded", supersedes_id=old.id)
    db_async.add(current)
    await db_async.flush()
    # The next one came after the day: on the day the third still stood.
    db_async.add(warning(4, STOP + HOUR, status="issued", supersedes_id=current.id))
    await db_async.commit()

    draft = await _start(async_client, world, airport="TGPY")
    assert _details(draft, "aviationmet") == {"Warning 3": ["Issued"]}
    day_before = await _start(async_client, world, airport="TGPY", day="2026-11-23")
    assert _details(day_before, "aviationmet") == {
        "Warning 1": ["Replaced by a newer warning"],
        "Warning 2": ["Cancelled"],
        "Warning 3": ["Issued"],
    }


async def test_handovers_over_the_limit_are_counted(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(daily_report, "MAX_HANDOVERS", 2)
    world = await _world(db_async)
    log = await _log(async_client, world)
    names = (
        "open",
        "closed",
        "open_omitted",
        "closed_omitted",
        "private_open",
        "private_closed",
        "private_open_omitted",
        "private_closed_omitted",
    )
    for hour in range(3):
        db_async.add(
            OpsLogHandover(
                log_id=str(log["id"]),
                organisation_id=world.org_id,
                log_name="Operations",
                period_from=START + hour * HOUR,
                period_to=START + (hour + 1) * HOUR,
                items=[],
                counts=dict.fromkeys(names, 0),
                created_by=world.owner.id,
            )
        )
    await db_async.commit()
    draft = await _start(async_client, world)
    part = _part(draft, "handovers")
    assert (part["total"], len(part["lines"])) == (3, 2)
    sent = await _send(async_client, world, draft)
    page = daily_report_pdf.render_report_html(
        OpsLogReportPublic.model_validate(sent.json()), "Example Airport"
    )
    assert "1 more are not listed here" in page


async def test_a_log_without_an_airport_is_named_in_the_report(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _log(async_client, world, airport="TGPY")
    await _log(async_client, world, name="Night desk")
    draft = await _start(async_client, world, airport="TGPY")
    [gap] = _part(draft, "log")["gaps"]
    assert "Airport not stated on: Night desk." in gap
    assert _part(await _start(async_client, world), "log")["gaps"] == []


async def test_text_and_days_the_database_cannot_keep_are_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    owner = world.h(world.owner)
    old = await async_client.post(REPORTS, headers=owner, json={"day": "0001-01-01"})
    assert old.status_code == 422
    draft = await _start(async_client, world)
    for method, url, body in (
        (
            "PATCH",
            f"{REPORTS}/{draft['id']}",
            {"revision": draft["revision"], "remark": "a\x00b"},
        ),
        ("POST", f"{API}/logs/{log_id}/actions", {"text": "a\x00b"}),
        ("POST", f"{API}/projects", {"name": "a\x00b"}),
    ):
        refused = await async_client.request(method, url, headers=owner, json=body)
        assert refused.status_code == 422, url


async def test_the_sender_is_the_last_editor(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _log(async_client, world)
    await _grant(db_async, world.org_id, world.plain, "opslog-report-writer")
    # Made people share one name; this one must be told apart.
    world.plain.first_name = "Kim"
    await db_async.commit()
    draft = await _start(async_client, world)
    saved = await async_client.patch(
        f"{REPORTS}/{draft['id']}",
        headers=world.h(world.plain),
        json={"revision": draft["revision"], "remark": "All well"},
    )
    typed_by = saved.json()["updated_by_name"]
    assert (await _send(async_client, world, saved.json())).status_code == 200
    after = await _draft(async_client, world, draft["id"])
    assert after["updated_by_name"] == draft["updated_by_name"] != typed_by


async def test_a_restored_project_needs_a_free_place(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(projects, "MAX_PROJECTS", 1)
    world = await _world(db_async)
    owner = world.h(world.owner)
    first = await async_client.post(
        f"{API}/projects", headers=owner, json={"name": "New apron lights"}
    )
    url = f"{API}/projects/{first.json()['id']}"
    await async_client.patch(url, headers=owner, json={"archived": True})
    second = await async_client.post(
        f"{API}/projects", headers=owner, json={"name": "Roof repair"}
    )
    assert second.status_code == 201, second.text
    refused = await async_client.patch(url, headers=owner, json={"archived": False})
    assert refused.status_code == 409
    # Saying it again for one that is in the list takes no place.
    same = await async_client.patch(
        f"{API}/projects/{second.json()['id']}", headers=owner, json={"archived": False}
    )
    assert same.status_code == 200
    # Archived after the day: the report of that day keeps it.
    await db_async.execute(
        update(OpsLogProject)
        .where(OpsLogProject.id == first.json()["id"])
        .values(created_at=START - HOUR, archived_at=STOP + HOUR)
    )
    await db_async.commit()
    await _log(async_client, world)
    assert "New apron lights" in _texts(await _start(async_client, world), "projects")


async def test_a_new_version_does_not_lose_a_log_set_to_another_airport(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    owner = world.h(world.owner)
    log = await _log(async_client, world, name="Operations")
    await _entry(
        async_client, world, log["id"], world.writer, text="Closed", occurred_at=NOON
    )
    draft = await _start(async_client, world)
    assert (await _send(async_client, world, draft)).status_code == 200
    # Existing logs name no airport; somebody sets it after the report went out.
    log_url = f"{API}/logs/{log['id']}"
    moved = await async_client.patch(log_url, headers=owner, json={"airport": "TGPY"})
    assert moved.status_code == 200, moved.text

    fresh = await _draft(async_client, world, draft["id"])
    assert "Operations (now TGPY)" in fresh["cannot_send"]
    refused = await _send(async_client, world, fresh, reason="A typing error")
    assert refused.status_code == 409
    assert refused.json()["detail"] == fresh["cannot_send"]
    read = await async_client.get(f"{REPORTS}/{draft['id']}", headers=owner)
    assert [v["number"] for v in read.json()["versions"]] == [1]
    assert _texts(read.json(), "log") == ["Closed"]

    # The way out that the sentence names: the other report, or the log set back.
    assert _texts(await _start(async_client, world, airport="TGPY"), "log") == [
        "Closed"
    ]
    await async_client.patch(log_url, headers=owner, json={"airport": None})
    fresh = await _draft(async_client, world, draft["id"])
    assert fresh["cannot_send"] is None
    second = await _send(async_client, world, fresh, reason="A typing error")
    assert second.status_code == 200, second.text
    assert _texts(second.json(), "log") == ["Closed"]


@pytest.mark.parametrize("held", ["action", "handover"])
async def test_an_action_or_handover_also_holds_a_moved_log(
    async_client: httpx.AsyncClient, db_async: AsyncSession, held: str
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    if held == "action":
        made = await _action(async_client, world, log_id, "Repair the fence")
        await _set(
            db_async,
            made["id"],
            occurred_at=START - HOUR,
            follow_up_at=START - HOUR,
        )
    else:
        shift = await async_client.post(
            f"{API}/logs/{log_id}/handovers",
            headers=world.h(world.owner),
            json={
                "period_from": "2026-11-24T10:00:00Z",
                "period_to": "2026-11-24T18:00:00Z",
            },
        )
        assert shift.status_code == 201, shift.text
    draft = await _start(async_client, world)
    assert _texts(draft, "log") == []
    assert (await _send(async_client, world, draft)).status_code == 200
    await async_client.patch(
        f"{API}/logs/{log_id}",
        headers=world.h(world.owner),
        json={"airport": "TGPY"},
    )
    fresh = await _draft(async_client, world, draft["id"])
    assert "now TGPY" in fresh["cannot_send"]


async def test_an_incident_set_to_its_airport_later_leaves_the_report(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """A corrected record is a reason for a new version, not against one."""
    world = await _world(db_async, apps=("opslog", "incidents"))
    # The log takes every automatic entry, also of the other airport.
    await _log(async_client, world, airport="TGPY")
    entry = await _opened_through_the_log(
        async_client, db_async, world, "Fuel spill", "TGPZ"
    )
    draft = await _start(async_client, world, airport="TGPZ")
    assert (await _send(async_client, world, draft)).status_code == 200
    await db_async.execute(
        update(Incident).where(Incident.id == entry.source_id).values(airport="TGPY")
    )
    await db_async.commit()
    await _log(async_client, world, airport="TGPZ")
    fresh = await _draft(async_client, world, draft["id"])
    assert fresh["cannot_send"] is None
    sent = await _send(async_client, world, fresh, reason="It was at the other one")
    assert sent.status_code == 200, sent.text
    assert _texts(sent.json(), "log") == []


async def test_nothing_goes_out_that_the_sender_did_not_see(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    draft = await _start(async_client, world)
    # Typing in the four own fields does not change what was gathered.
    saved = await async_client.patch(
        f"{REPORTS}/{draft['id']}",
        headers=world.h(world.owner),
        json={"revision": draft["revision"], "remark": "All well"},
    )
    assert saved.json()["seen_key"] == draft["seen_key"]
    await _entry(
        async_client, world, log_id, world.writer, text="Meanwhile", occurred_at=NOON
    )
    refused = await _send(async_client, world, saved.json(), seen_key=draft["seen_key"])
    assert refused.status_code == 409
    assert "changed after you read it" in refused.json()["detail"]
    fresh = await _draft(async_client, world, draft["id"])
    assert _texts(fresh, "log") == ["Meanwhile"]
    sent = await _send(async_client, world, fresh, seen_key=fresh["seen_key"])
    assert sent.status_code == 200, sent.text


async def test_what_names_no_airport_is_said_instead_of_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    owner = world.h(world.owner)
    await _log(async_client, world, airport="TGPY")
    log_id = (await _log(async_client, world, name="Old log"))["id"]
    await _entry(
        async_client, world, log_id, world.writer, text="Inspected", occurred_at=NOON
    )
    await _entry(
        async_client,
        world,
        log_id,
        world.owner,
        text="Private matter",
        occurred_at=NOON,
        private=True,
    )
    for text, values in {
        "Still open": {},
        "Done that day": {"follow_up_closed_at": START + HOUR},
    }.items():
        made = await _action(async_client, world, log_id, text)
        await _set(
            db_async,
            made["id"],
            occurred_at=START - HOUR,
            follow_up_at=START - HOUR,
            **values,
        )
    shift = await async_client.post(
        f"{API}/logs/{log_id}/handovers",
        headers=owner,
        json={
            "period_from": "2026-11-24T10:00:00Z",
            "period_to": "2026-11-24T18:00:00Z",
        },
    )
    assert shift.status_code == 201, shift.text
    project = await async_client.post(
        f"{API}/projects", headers=owner, json={"name": "Roof repair"}
    )
    await db_async.execute(
        update(OpsLogProject)
        .where(OpsLogProject.id == project.json()["id"])
        .values(created_at=START - HOUR)
    )
    await db_async.commit()

    draft = await _start(async_client, world, airport="TGPY")
    for key, gap in {
        "log": "1 entry in Old log",
        "handovers": "1 handover in Old log",
        "actions": "1 action in Old log",
        "actions_closed": "1 action in Old log",
        "projects": "Roof repair",
    }.items():
        part = _part(draft, key)
        assert part["state"] == "not_reported"
        assert part["note"] == "Something is recorded, but not for which airport.", key
        assert gap in part["gaps"][0]
    sent = await _send(async_client, world, draft)
    page = daily_report_pdf.render_report_html(
        OpsLogReportPublic.model_validate(sent.json()), "Example Airport"
    )
    assert "1 handover in Old log" in page
    assert "No shift was handed over" not in page
    # In its own report everything has its place, and an empty day still reads so.
    own = await _start(async_client, world)
    assert _texts(own, "actions") == ["Still open"]
    assert all(not part["gaps"] for part in own["content"]["parts"])
    quiet = await _start(async_client, world, airport="TGPY", day="2026-11-20")
    assert _part(quiet, "handovers")["note"] == "No shift was handed over on this day."


async def test_an_early_report_leaves_out_what_is_dated_later(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    for text, at in (("Before", START + HOUR), ("This evening", STOP - HOUR)):
        await _entry(
            async_client,
            world,
            log_id,
            world.writer,
            text=text,
            occurred_at=at.replace(tzinfo=UTC).isoformat(),
        )
    monkeypatch.setattr(daily_report, "utc_now", lambda: START + 12 * HOUR)
    draft = await _start(async_client, world)
    assert _texts(draft, "log") == ["Before"]
    sent = await _send(async_client, world, draft)
    assert sent.json()["content"]["whole_day"] is False
    # Once its time has come, the page says that a new version takes it in.
    monkeypatch.setattr(daily_report, "utc_now", lambda: STOP + HOUR)
    read = await async_client.get(
        f"{REPORTS}/{draft['id']}", headers=world.h(world.owner)
    )
    assert read.json()["entries_since"] == 1


async def test_an_early_report_leaves_out_an_incident_dated_later_but_no_warning(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = await _world(db_async, apps=("opslog", "incidents", "aviationmet"))
    await _log(async_client, world, airport="TGPY")
    for title, at in (("Before", START + HOUR), ("This evening", STOP - HOUR)):
        made = await async_client.post(
            INCIDENTS,
            headers=world.h(world.owner),
            json={
                "title": title,
                "airport": "TGPY",
                "occurred_at": at.replace(tzinfo=UTC).isoformat(),
            },
        )
        assert made.status_code == 201, made.text
    # Issued in the morning for the evening.
    db_async.add(
        AviationWarning(
            organisation_id=world.org_id,
            kind="aerodrome",
            aerodrome="TGPY",
            sequence=1,
            phenomenon="thunderstorm",
            valid_from=STOP - 4 * HOUR,
            valid_to=STOP - HOUR,
            issued_at=START + 2 * HOUR,
            issue_day=date(2026, 11, 24),
            issued_text="Evening warning",
            drafted_by=world.owner.id,
            status="issued",
        )
    )
    await db_async.commit()

    monkeypatch.setattr(daily_report, "utc_now", lambda: START + 12 * HOUR)
    early = await _start(async_client, world, airport="TGPY")
    assert [text.split(" ", 1)[1] for text in _texts(early, "incidents")] == ["Before"]
    assert _part(early, "incidents")["total"] == 1
    assert _texts(early, "aviationmet") == ["Evening warning"]

    monkeypatch.setattr(daily_report, "utc_now", lambda: STOP + HOUR)
    whole = await _draft(async_client, world, early["id"])
    assert _part(whole, "incidents")["total"] == 2
    assert _texts(whole, "aviationmet") == ["Evening warning"]


async def test_an_entry_saved_while_the_report_is_sent_counts_as_later(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Written before the send and committed after it: its time says nothing."""
    monkeypatch.setattr(daily_report, "MAX_ENTRIES", 1)
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]
    for text in ("First", "Over the cap"):
        await _entry(
            async_client, world, log_id, world.writer, text=text, occurred_at=NOON
        )
    draft = await _start(async_client, world)
    sent = await _send(async_client, world, draft)
    assert _part(sent.json(), "log")["total"] == 2
    assert sent.json()["entries_since"] == 0
    made = await _entry(
        async_client, world, log_id, world.writer, text="Late", occurred_at=NOON
    )
    await _set(db_async, made.json()["id"], created_at=START + HOUR)
    read = await async_client.get(
        f"{REPORTS}/{draft['id']}", headers=world.h(world.owner)
    )
    assert read.json()["entries_since"] == 1

    # An edit the version holds is not later; one within the same second is.
    edited = STOP + HOUR + timedelta(microseconds=5)
    await _set(db_async, made.json()["id"], edited_at=edited)
    fresh = await _draft(async_client, world, draft["id"])
    again = await _send(async_client, world, fresh, reason="Late entry")
    assert again.json()["entries_since"] == 0
    await _set(
        db_async, made.json()["id"], edited_at=edited + timedelta(microseconds=1)
    )
    read = await async_client.get(
        f"{REPORTS}/{draft['id']}", headers=world.h(world.owner)
    )
    assert read.json()["entries_since"] == 1


async def test_a_log_keeps_the_airport_it_was_reported_for(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    owner = world.h(world.owner)
    log = await _log(async_client, world, airport="TGPY")
    await _entry(
        async_client, world, log["id"], world.writer, text="Closed", occurred_at=NOON
    )
    url = f"{API}/logs/{log['id']}"
    # A report of a day before the log began holds nothing of it.
    earlier = await _start(async_client, world, airport="TGPY", day="2026-11-23")
    assert (await _send(async_client, world, earlier)).status_code == 200
    for airport in ("TGPZ", "TGPY"):
        changed = await async_client.patch(
            url, headers=owner, json={"airport": airport}
        )
        assert changed.status_code == 200, changed.text
    draft = await _start(async_client, world, airport="TGPY")
    assert (await _send(async_client, world, draft)).status_code == 200
    for airport in ("TGPZ", None):
        refused = await async_client.patch(
            url, headers=owner, json={"airport": airport}
        )
        assert refused.status_code == 409
        assert "Archive it and start a new log" in refused.json()["detail"]
    # A form that sends the same airport with another change is not refused.
    renamed = await async_client.patch(
        url, headers=owner, json={"airport": "TGPY", "name": "Tower log"}
    )
    assert (renamed.status_code, renamed.json()["airport"]) == (200, "TGPY")


async def test_the_days_of_an_archived_log_can_still_be_reported(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    owner = world.h(world.owner)
    old = await _log(async_client, world, airport="TGPZ", name="Old log")
    await _entry(
        async_client, world, old["id"], world.writer, text="Closed", occurred_at=NOON
    )
    await _log(async_client, world, airport="TGPY")
    gone = await async_client.patch(
        f"{API}/logs/{old['id']}", headers=owner, json={"archived": True}
    )
    assert gone.status_code == 200, gone.text
    listed = (await async_client.get(REPORTS, headers=owner)).json()
    assert (listed["airports"], listed["past_airports"]) == (["TGPY"], ["TGPZ"])
    assert _texts(await _start(async_client, world, airport="TGPZ"), "log") == [
        "Closed"
    ]


async def test_a_day_lists_the_projects_of_its_own_time(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    owner = world.h(world.owner)
    await _log(async_client, world)
    ids = {}
    for name in ("Runway lights", "Began later"):
        made = await async_client.post(
            f"{API}/projects", headers=owner, json={"name": name}
        )
        ids[name] = made.json()["id"]
    url = f"{API}/projects/{ids['Runway lights']}"
    for archived in (True, False):
        changed = await async_client.patch(
            url, headers=owner, json={"archived": archived}
        )
        assert changed.status_code == 200, changed.text
    # In the list from the 20th, archived on the 23rd and back on the 25th.
    await db_async.execute(
        update(OpsLogProject)
        .where(OpsLogProject.id == ids["Runway lights"])
        .values(created_at=START - timedelta(days=4))
    )
    await db_async.execute(
        update(OpsLogProjectArchivedPeriod).values(
            archived_at=START - HOUR, restored_at=STOP + HOUR
        )
    )
    await db_async.commit()
    for day, names in {
        "2026-11-19": [],
        "2026-11-22": ["Runway lights"],
        "2026-11-24": [],
        "2026-11-25": ["Runway lights"],
    }.items():
        assert _texts(await _start(async_client, world, day=day), "projects") == names
    today = await async_client.get(REPORTS, headers=owner)
    live = await _start(async_client, world, day=today.json()["today"])
    assert _texts(live, "projects") == ["Began later", "Runway lights"]


async def test_an_entry_about_an_access_pass_needs_its_own_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """The key is grant-only: the owner of the organisation does not hold it."""
    world = await _world(db_async, apps=("opslog", "passes"))
    log_id = (await _log(async_client, world))["id"]
    db_async.add(
        OpsLogEntry(
            log_id=log_id,
            organisation_id=world.org_id,
            occurred_at=START + HOUR,
            text="Access pass P-0007 was reported lost",
            source=OpsLogEntrySource.AUTOMATIC.value,
            source_kind="passes.access_pass",
            source_id="pass_1",
        )
    )
    await db_async.commit()
    for role in ("opslog-report-writer", "passes-security-desk"):
        await _grant(db_async, world.org_id, world.writer, role)
    await _grant(db_async, world.org_id, world.plain, "opslog-report-reader")

    seen_by_owner = await _start(async_client, world)
    assert "P-0007" not in str(seen_by_owner)
    assert "about access passes left out" in str(_part(seen_by_owner, "log")["gaps"])

    draft = await _draft(async_client, world, seen_by_owner["id"], world.writer)
    assert _texts(draft, "log") == ["Access pass P-0007 was reported lost"]
    sent = await async_client.post(
        f"{REPORTS}/{draft['id']}/submit",
        headers=world.h(world.writer),
        json={"revision": draft["revision"], "seen_key": draft["seen_key"]},
    )
    assert sent.status_code == 200, sent.text
    assert "P-0007" in sent.text

    url = f"{REPORTS}/{draft['id']}"
    for user in (world.plain, world.owner):
        for path in (url, f"{url}?version=1"):
            read = await async_client.get(path, headers=world.h(user))
            assert read.status_code == 200, read.text
            assert "P-0007" not in read.text
            assert _part(read.json(), "log")["state"] == "hidden"
        page = daily_report_pdf.render_report_html(
            OpsLogReportPublic.model_validate(read.json()), "Example Airport"
        )
        assert "P-0007" not in page
        assert "Your role does not include this part." in page
    read = await async_client.get(url, headers=world.h(world.writer))
    assert "P-0007" in read.text

    # The way out names who can send it, and an owner cannot.
    fresh = await _draft(async_client, world, draft["id"])
    assert "Access passes" in fresh["cannot_send"]
    assert "Security desk" in fresh["cannot_send"]
    assert "owner or administrator" not in fresh["cannot_send"]


async def test_categories_of_one_name_stay_apart(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    log_id = (await _log(async_client, world))["id"]

    async def category(name: str, parent_id: str | None = None) -> str:
        made = await async_client.post(
            f"{API}/logs/{log_id}/categories",
            headers=world.h(world.owner),
            json={"name": name, "parent_id": parent_id},
        )
        assert made.status_code == 201, made.text
        return str(made.json()["id"])

    airside, landside = await category("Airside"), await category("Landside")
    lights = await category("Lights", airside)
    for text, category_id in {
        "Edge light out": await category("Edge", lights),
        "Lights checked": lights,
        "Car park dark": await category("Lights", landside),
        "Gate shut": landside,
        "No place": None,
    }.items():
        await _entry(
            async_client,
            world,
            log_id,
            world.writer,
            text=text,
            occurred_at=NOON,
            category_id=category_id,
        )
    draft = await _start(async_client, world)
    assert [(ln["group"], ln["text"]) for ln in _part(draft, "log")["lines"]] == [
        ("Airside / Lights", "Lights checked"),
        ("Airside / Lights / Edge", "Edge light out"),
        ("Landside", "Gate shut"),
        ("Landside / Lights", "Car park dark"),
        ("No category", "No place"),
    ]
