"""Inspections through the routes: templates, plans, offline answers, findings (#1881)."""

import uuid
from datetime import datetime, time, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.auth.models import User
from src.inspections import execution, outbox_handlers, service
from src.inspections.models import Finding
from src.organisations.models import MembershipRole
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA, local_to_utc, utc_to_local
from tests.factories import make_user
from tests.inspections.support import grant, upload
from tests.organisations.support import headers_for, make_org

API = "/api/v1/inspections/org"

pytestmark = pytest.mark.asyncio

CRITERIA = [
    {
        "key": "surface",
        "label": "Surface",
        "kind": "pass_fail",
        "require_photo": "on_fail",
    },
    {
        "key": "depth",
        "label": "Water depth",
        "kind": "number",
        "min_value": 0,
        "max_value": 3,
    },
    {"key": "remarks", "label": "Remarks", "kind": "text", "required": False},
]
DRAFT = {"sections": [{"key": "runway", "title": "Runway", "criteria": CRITERIA}]}


class Org:
    def __init__(self, client: httpx.AsyncClient, db: AsyncSession) -> None:
        self.client, self.db = client, db

    async def make(self) -> Org:
        users = [await make_user(self.db) for _ in range(4)]
        self.owner, self.inspector, self.viewer, self.plain = users
        org = await make_org(
            self.db,
            f"Airport {uuid.uuid4().hex[:6]}",
            members=(
                (self.owner, MembershipRole.OWNER),
                *((u, MembershipRole.MEMBER) for u in users[1:]),
            ),
            apps=("inspections",),
        )
        self.id = org.id
        await grant(self.db, org.id, self.inspector, "inspections-inspector")
        await grant(self.db, org.id, self.viewer, "inspections-viewer")
        return self

    async def call(
        self,
        method: str,
        path: str,
        body: Any = None,
        *,
        by: User | None = None,
        status: int | None = None,
    ) -> Any:
        response = await self.client.request(
            method,
            f"{API}{path}",
            headers=headers_for(by or self.owner, self.id),
            json=body,
        )
        if status is None:
            assert response.is_success, (path, response.status_code, response.text)
        else:
            assert response.status_code == status, (path, response.text)
        return response.json()

    async def template(self) -> str:
        made = await self.call("POST", "/templates", {"name": "Airfield", **DRAFT})
        await self.call("POST", f"/templates/{made['id']}/publish")
        return str(made["id"])

    async def start(
        self, template_id: str, *, status: int | None = None, **extra: Any
    ) -> Any:
        body = {"client_key": uuid.uuid4().hex, "template_id": template_id, **extra}
        made = await self.call(
            "POST", "/inspections", body, by=self.inspector, status=status
        )
        return made["id"] if status is None else made

    async def answer(
        self,
        inspection_id: str,
        criterion: str,
        *,
        key: str | None = None,
        at: datetime | None = None,
        status: int | None = None,
        **value: Any,
    ) -> Any:
        return await self.call(
            "POST",
            f"/inspections/{inspection_id}/answers",
            {
                "client_key": key or uuid.uuid4().hex,
                "criterion_key": criterion,
                "client_time": (at or utc_now()).isoformat() + "Z",
                **value,
            },
            by=self.inspector,
            status=status,
        )

    async def finish(self, inspection_id: str, status: int | None = None) -> Any:
        return await self.call(
            "POST",
            f"/inspections/{inspection_id}/finish",
            {"signature_name": "A. Inspector"},
            by=self.inspector,
            status=status,
        )

    async def photo(self) -> str:
        return str(await upload(self.db, self.id, self.inspector))

    async def failed_finding(self) -> str:
        inspection = await self.start(await self.template())
        photos = [await self.photo()]
        await self.answer(inspection, "surface", result="fail", photo_ids=photos)
        await self.answer(inspection, "depth", number=1)
        done = await self.finish(inspection)
        return str(done["findings"][0]["id"])


@pytest.fixture
async def org(async_client: httpx.AsyncClient, db_async: AsyncSession) -> Org:
    return await Org(async_client, db_async).make()


async def test_roles(org: Org) -> None:
    template = await org.template()
    body = {"name": "Mine", **DRAFT}
    await org.call("POST", "/templates", body, by=org.inspector, status=403)
    await org.call(
        "PUT", f"/templates/{template}/draft", DRAFT, by=org.inspector, status=403
    )
    await org.call(
        "POST", f"/templates/{template}/publish", by=org.inspector, status=403
    )
    await org.call("GET", "/templates", by=org.viewer)
    await org.call("GET", "/today", by=org.viewer)
    await org.call(
        "POST",
        "/inspections",
        {"client_key": "viewer", "template_id": template},
        by=org.viewer,
        status=403,
    )
    for path in ("/templates", "/plans", "/inspections", "/today", "/findings"):
        await org.call("GET", path, by=org.plain, status=403)


@pytest.mark.parametrize(
    "criterion",
    [
        {"key": "a", "label": "A", "kind": "choice"},
        {"key": "a", "label": "A", "kind": "number", "min_value": 2, "max_value": 1},
        {"key": "surface", "label": "Twice", "kind": "text"},
    ],
)
async def test_invalid_templates(org: Org, criterion: dict[str, Any]) -> None:
    section = {"key": "s", "title": "S", "criteria": [CRITERIA[0], criterion]}
    await org.call(
        "POST", "/templates", {"name": "Bad", "sections": [section]}, status=422
    )


async def test_offline_answers_twice_late_and_out_of_order(org: Org) -> None:
    inspection = await org.start(await org.template())
    now = utc_now()
    first = await org.answer(inspection, "depth", key="k-new", at=now, number=2)
    again = await org.answer(inspection, "depth", key="k-new", at=now, number=2)
    assert again["id"] == first["id"]
    await org.answer(inspection, "depth", key="k-new", at=now, number=1, status=409)
    await org.answer(inspection, "depth", at=now - timedelta(minutes=5), number=9)
    detail = await org.call("GET", f"/inspections/{inspection}")
    assert [a["number"] for a in detail["answers"]] == [2]
    await org.answer(inspection, "surface", result="pass")
    await org.finish(inspection)
    # A replay of what was recorded is answered; anything new is refused.
    await org.answer(inspection, "depth", key="k-new", at=now, number=2)
    await org.answer(inspection, "depth", number=9, status=409)
    detail = await org.call("GET", f"/inspections/{inspection}")
    assert {a["criterion_key"]: a["result"] for a in detail["answers"]} == {
        "depth": "pass",
        "surface": "pass",
    }
    assert detail["findings"] == []
    assert detail["result"] == "pass"


async def test_answer_kinds_and_pause(org: Org) -> None:
    inspection = await org.start(await org.template())
    await org.answer(inspection, "nothing", result="pass", status=422)
    await org.answer(inspection, "surface", number=1, status=422)
    await org.answer(inspection, "depth", status=422)
    path = f"/inspections/{inspection}/paused"
    paused = await org.call("PUT", path, {"paused": True}, by=org.inspector)
    assert paused["status"] == "paused"
    assert (await org.answer(inspection, "depth", number=4))["result"] == "fail"
    resumed = await org.call("PUT", path, {"paused": False}, by=org.inspector)
    assert resumed["status"] == "in_progress"


async def test_required_photo_missing_then_finding_and_correction(org: Org) -> None:
    inspection = await org.start(await org.template())
    await org.answer(inspection, "surface", result="fail")
    refused = await org.finish(inspection, status=409)
    assert "surface (photo)" in refused["detail"]
    assert "depth (answer)" in refused["detail"]
    foreign = [str(uuid.uuid4())]
    await org.answer(
        inspection, "surface", result="fail", photo_ids=foreign, status=422
    )
    await org.answer(
        inspection, "surface", result="fail", photo_ids=[await org.photo()]
    )
    await org.answer(inspection, "depth", number=1)
    done = await org.finish(inspection)
    assert done["result"] == "fail"
    (finding,) = done["findings"]
    assert finding["criterion_key"] == "surface"
    assert len(finding["photo_ids"]) == 1
    assert (await org.finish(inspection))["findings"][0]["id"] == finding["id"]
    body = {"criterion_key": "surface", "text": "It was the other end"}
    path = f"/inspections/{inspection}/corrections"
    await org.call("POST", path, body, by=org.inspector, status=403)
    await org.call("POST", path, body)
    detail = await org.call("GET", f"/inspections/{inspection}")
    assert detail["corrections"][0]["text"] == body["text"]


async def test_new_version_during_a_running_inspection(org: Org) -> None:
    template = await org.template()
    running = await org.start(template)
    extra = {"key": "fence", "label": "Fence", "kind": "pass_fail"}
    sections = [{"key": "s", "title": "S", "criteria": [extra]}]
    await org.call("PUT", f"/templates/{template}/draft", {"sections": sections})
    await org.call("POST", f"/templates/{template}/publish")
    await org.answer(running, "surface", result="pass")
    await org.answer(running, "depth", number=1)
    assert (await org.finish(running))["version"] == 1
    fresh = await org.call("GET", f"/inspections/{await org.start(template)}")
    assert fresh["version"] == 2
    assert fresh["sections"][0]["criteria"][0]["key"] == "fence"


async def test_the_starter_is_a_draft_nobody_can_start(org: Org) -> None:
    made = await org.call("POST", "/templates/starters/daily-airfield")
    assert made["published_version"] is None
    assert made["draft"]["sections"]
    assert made["description"].startswith("DRAFT")
    await org.start(made["id"], status=409)


def _local(days: int, at: time) -> datetime:
    day = utc_to_local(utc_now(), GRENADA).date() + timedelta(days=days)
    return local_to_utc(day, at, GRENADA)


async def test_due_late_missed_across_midnight_and_pause(
    org: Org, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = [_local(0, time(12))]
    monkeypatch.setattr(service, "utc_now", lambda: clock[0])
    plan = await org.call(
        "POST",
        "/plans",
        {
            "template_id": await org.template(),
            "name": "Night round",
            "frequency": "daily",
            "times": ["22:00"],
            "grace_minutes": 60,
            "close_minutes": 240,
        },
    )
    days = [_local(n, time(22)) for n in range(4)]

    async def state(number: int) -> str | None:
        for row in (await org.call("GET", "/today"))["occurrences"]:
            if (
                datetime.fromisoformat(row["due_at"]).replace(tzinfo=None)
                == days[number]
            ):
                return str(row["state"])
        return None

    async def missed(first: int, last: int) -> int:
        dates = [utc_to_local(days[n], GRENADA).date() for n in (first, last)]
        listed = await org.call(
            "GET",
            f"/occurrences?date_from={dates[0]}&date_to={dates[1]}&state=missed",
        )
        return len(listed["occurrences"])

    first_day = utc_to_local(days[0], GRENADA).date()
    assert await state(0) == "upcoming"
    clock[0] = days[0] + timedelta(minutes=30)
    assert await state(0) == "due"
    clock[0] = days[0] + timedelta(minutes=90)
    assert await state(0) == "late"
    clock[0] = days[0] + timedelta(hours=5)
    assert utc_to_local(clock[0], GRENADA).date() > first_day
    assert await state(0) == "missed"
    assert await missed(0, 0) == 1
    await org.call("PATCH", f"/plans/{plan['id']}", {"active": False})
    clock[0] = days[3] - timedelta(hours=10)
    assert await state(1) is None
    assert await state(3) is None
    # What was missed before the pause stays missed; the pause adds nothing.
    assert await missed(0, 3) == 1
    await org.call("PATCH", f"/plans/{plan['id']}", {"active": True})
    assert await state(3) == "upcoming"


async def test_planned_inspection_starts_once_then_is_done(
    org: Org, monkeypatch: pytest.MonkeyPatch
) -> None:
    due = _local(1, time(0))
    clock = [due - timedelta(hours=14)]
    for module in (service, execution):
        monkeypatch.setattr(module, "utc_now", lambda: clock[0])
    template = await org.template()
    plan = await org.call(
        "POST",
        "/plans",
        {
            "template_id": template,
            "name": "Midnight",
            "frequency": "daily",
            "times": ["00:00"],
        },
    )
    at = {"plan_id": plan["id"], "due_at": due.isoformat() + "Z"}
    # Too early, then a time the plan does not have.
    await org.start(template, status=422, **at)
    clock[0] = due
    wrong = (due + timedelta(minutes=1)).isoformat() + "Z"
    await org.start(template, status=422, plan_id=plan["id"], due_at=wrong)
    body = {"client_key": "one", "template_id": template, **at}
    first = await org.call("POST", "/inspections", body)
    assert (await org.call("POST", "/inspections", body))["id"] == first["id"]
    await org.call("POST", "/inspections", {**body, "client_key": "two"}, status=409)

    async def occurrence() -> dict[str, Any]:
        rows = (await org.call("GET", "/today"))["occurrences"]
        (row,) = [r for r in rows if r["inspection_id"] == first["id"]]
        return dict(row)

    assert (await occurrence())["state"] == "under_way"
    await org.answer(first["id"], "surface", result="pass")
    await org.answer(first["id"], "depth", number=1)
    await org.finish(first["id"])
    assert (await occurrence())["state"] == "done"


async def test_work_order_message_once_and_answers(org: Org) -> None:
    finding = await org.failed_finding()
    path = f"/findings/{finding}"
    await org.call("POST", f"{path}/work-order", by=org.inspector, status=403)
    for _ in range(2):
        ordered = await org.call("POST", f"{path}/work-order")
        assert ordered["status"] == "work_ordered"
    rows = (
        await org.db.scalars(
            select(outbox.Outbox).where(
                outbox.Outbox.topic == "workorders.open",
                outbox.Outbox.organisation_id == org.id,
            )
        )
    ).all()
    assert len(rows) == 1
    assert rows[0].payload["source_kind"] == "inspections.finding"
    assert rows[0].payload["source_id"] == finding
    assert rows[0].payload["priority"] == "normal"

    def changed(organisation_id: str, status: str) -> outbox.OutboxMessage:
        return _work_order_message(
            organisation_id, finding, status, request_id=request_id, version=2
        )

    request_id = rows[0].payload["request_id"]

    other = await Org(org.client, org.db).make()
    with pytest.raises(outbox.TerminalFailure):
        await outbox_handlers.work_order_changed(org.db, changed(other.id, "done"))
    assert (await org.call("GET", path))["work_order_number"] is None
    await outbox_handlers.work_order_changed(org.db, changed(org.id, "done"))
    await org.db.commit()
    told = await org.call("GET", path)
    assert told["work_order_number"] == "WO-1"
    assert told["awaiting_check"] is True
    assert told["status"] == "work_ordered"
    note = {"note": "Checked"}
    await org.call("POST", f"{path}/solve", note, by=org.inspector, status=403)
    assert (await org.call("POST", f"{path}/solve", note))["status"] == "solved"
    await org.call("POST", f"{path}/accept", {"reason": "No"}, status=409)


def _work_order_message(
    organisation_id: str,
    finding: str,
    status: str,
    *,
    request_id: str,
    version: int | None,
    reason: str | None = None,
    repaired_by: uuid.UUID | None = None,
) -> outbox.OutboxMessage:
    refused = status == "refused"
    return outbox.OutboxMessage(
        id=uuid.uuid4(),
        organisation_id=organisation_id,
        topic="workorders.changed",
        payload={
            "organisation_id": organisation_id,
            "source_kind": "inspections.finding",
            "source_id": finding,
            "request_id": request_id,
            "repaired_by": None if repaired_by is None else str(repaired_by),
            "order_id": None if refused else "wo_1",
            "order_number": None if refused else "WO-1",
            "status": status,
            "version": version,
            "reason": reason,
        },
        dedupe_key=uuid.uuid4().hex,
        attempts=0,
    )


async def _asked(org: Org) -> tuple[str, str]:
    finding = await org.failed_finding()
    path = f"/findings/{finding}"
    await org.call("POST", f"{path}/work-order")
    return finding, path


async def _request_id(org: Org, finding: str) -> str:
    found = await org.db.scalar(
        select(Finding.work_order_request_id).where(Finding.id == finding)
    )
    assert found
    return found


async def _hear(
    org: Org,
    finding: str,
    status: str,
    version: int | None,
    reason: str | None = None,
    *,
    request_id: str | None = None,
    repaired_by: uuid.UUID | None = None,
) -> None:
    await outbox_handlers.work_order_changed(
        org.db,
        _work_order_message(
            org.id,
            finding,
            status,
            request_id=request_id or await _request_id(org, finding),
            version=version,
            reason=reason,
            repaired_by=repaired_by,
        ),
    )
    await org.db.commit()


async def test_a_late_older_work_order_message_changes_nothing(org: Org) -> None:
    finding, path = await _asked(org)
    await _hear(org, finding, "done", 3)
    await _hear(org, finding, "open", 1)
    told = await org.call("GET", path)
    assert told["work_order_status"] == "done"
    assert told["awaiting_check"] is True
    assert told["status"] == "work_ordered"


async def test_the_same_work_order_message_twice(org: Org) -> None:
    finding, path = await _asked(org)
    await _hear(org, finding, "open", 1)
    first = await org.call("GET", path)
    assert first["work_order_number"] == "WO-1"
    await _hear(org, finding, "open", 1)
    assert await org.call("GET", path) == first


async def test_a_refused_work_order_can_be_asked_for_again(org: Org) -> None:
    finding, path = await _asked(org)
    for _ in range(2):
        await _hear(org, finding, "refused", None, "Work orders are off")
    told = await org.call("GET", path)
    assert told["status"] == "open"
    assert told["work_order_status"] == "refused"
    assert told["work_order_reason"] == "Work orders are off"
    assert told["work_order_number"] is None
    again = await org.call("POST", f"{path}/work-order")
    assert again["status"] == "work_ordered"
    assert again["work_order_status"] is None
    sent = await org.db.scalars(
        select(outbox.Outbox.id).where(
            outbox.Outbox.topic == "workorders.open",
            outbox.Outbox.organisation_id == org.id,
        )
    )
    assert len(sent.all()) == 2


async def test_an_answer_to_an_earlier_request_is_ignored(org: Org) -> None:
    finding, path = await _asked(org)
    first = await _request_id(org, finding)
    await _hear(org, finding, "refused", None, "Work orders are off")
    await org.call("POST", f"{path}/work-order")
    assert await _request_id(org, finding) != first
    await _hear(org, finding, "refused", None, "Old", request_id=first)
    await _hear(org, finding, "done", 9, request_id=first)
    told = await org.call("GET", path)
    assert told["status"] == "work_ordered"
    assert told["work_order_status"] is None


async def test_a_cancelled_order_opens_the_finding_again(org: Org) -> None:
    finding, path = await _asked(org)
    await _hear(org, finding, "open", 1)
    await _hear(org, finding, "cancelled", 2, "Raised twice")
    told = await org.call("GET", path)
    assert told["status"] == "open"
    assert told["work_order_reason"] == "Raised twice"
    again = await org.call("POST", f"{path}/work-order")
    assert again["status"] == "work_ordered"
    assert again["work_order_number"] is None
    await _hear(org, finding, "open", 1)
    assert (await org.call("GET", path))["work_order_number"] == "WO-1"


async def test_the_person_who_repaired_it_cannot_solve_it(org: Org) -> None:
    finding, path = await _asked(org)
    await _hear(org, finding, "done", 1, repaired_by=org.owner.id)
    note = {"note": "Checked"}
    await org.call("POST", f"{path}/solve", note, status=403)
    await _hear(org, finding, "done", 2, repaired_by=uuid.uuid4())
    assert (await org.call("POST", f"{path}/solve", note))["status"] == "solved"


async def test_solve_before(org: Org) -> None:
    body = {"title": "Light out", "severity": "medium"}
    raised = await org.call("POST", "/findings", body, by=org.inspector, status=201)
    today = utc_to_local(utc_now(), GRENADA).date()
    assert raised["solve_before"] == (today + timedelta(days=7)).isoformat()
    path = f"/findings/{raised['id']}"
    changed = await org.call("PATCH", path, {"solve_within_days": 30})
    assert changed["solve_before"] == (today + timedelta(days=30)).isoformat()
    for wrong in (
        {"solve_within_days": 2},
        {"solve_before": (today - timedelta(days=1)).isoformat()},
        {"solve_before": today.isoformat(), "solve_within_days": 1},
    ):
        await org.call("PATCH", path, wrong, status=422)
    await org.call("POST", f"{path}/work-order")
    sent = await org.db.scalar(
        select(outbox.Outbox.payload).where(
            outbox.Outbox.topic == "workorders.open",
            outbox.Outbox.organisation_id == org.id,
        )
    )
    assert sent is not None
    assert sent["solve_before"] == changed["solve_before"]


async def test_a_point_not_checked_needs_a_reason_and_is_no_pass(org: Org) -> None:
    template = await org.template()
    inspection = await org.start(template)
    await org.answer(inspection, "surface", result="not_checked", status=422)
    await org.answer(
        inspection, "surface", result="not_checked", note="Aircraft on stand"
    )
    await org.answer(inspection, "depth", number=1)
    done = await org.finish(inspection)
    assert done["result"] is None
    assert done["findings"] == []
    today = utc_to_local(utc_now(), GRENADA).date()
    results = await org.call(
        "GET",
        f"/results/by-criterion?template_id={template}"
        f"&date_from={today - timedelta(days=1)}&date_to={today + timedelta(days=1)}",
    )
    assert [row["criterion_key"] for row in results["data"]] == ["depth"]


async def test_history_by_what_was_inspected(org: Org) -> None:
    template = await org.template()
    van = {"kind": "vehicle", "reference": "V-1"}
    person = {"kind": "person_work", "reference": "S-9", "name": "A. Cleaner"}
    for subject in (van, person):
        await org.call(
            "POST",
            "/inspections",
            {
                "client_key": uuid.uuid4().hex,
                "template_id": template,
                "subject": subject,
            },
            by=org.inspector,
            status=201,
        )
    mine = await org.call("GET", "/inspections?subject_reference=V-1")
    assert mine["count"] == 1
    theirs = "/inspections?subject_reference=S-9"
    assert (await org.call("GET", theirs, by=org.viewer))["count"] == 0
    assert (await org.call("GET", theirs))["count"] == 1


async def test_who_may_accept_and_open_list_by_severity(org: Org) -> None:
    low = await org.call(
        "POST",
        "/findings",
        {"title": "Loose sign", "severity": "low"},
        by=org.inspector,
    )
    high = await org.call(
        "POST", "/findings", {"title": "Hole", "severity": "critical"}, by=org.inspector
    )
    listed = await org.call("GET", "/findings?open_only=true")
    assert [f["id"] for f in listed["data"]] == [high["id"], low["id"]]
    assert listed["by_severity"]["critical"] == 1
    path = f"/findings/{low['id']}/accept"
    await org.call("POST", path, {"reason": "Fine"}, by=org.inspector, status=403)
    await org.call("POST", path, {"reason": ""}, status=422)
    assert (await org.call("POST", path, {"reason": "Fine"}))["status"] == "accepted"
    await org.call("PATCH", f"/findings/{low['id']}", {"severity": "high"}, status=409)


async def test_whose_work_is_read_only_with_the_persons_key(org: Org) -> None:
    subject = {"kind": "person_work", "reference": "S-104", "name": "J. Example"}
    inspection = await org.start(await org.template(), subject=subject)
    path = f"/inspections/{inspection}"
    hidden = {"kind": "person_work", "reference": None, "name": None}
    assert (await org.call("GET", path, by=org.viewer))["subject"] == hidden
    listed = await org.call("GET", "/inspections", by=org.viewer)
    assert listed["data"][0]["subject"] == hidden
    for reader in (org.inspector, org.owner):
        assert (await org.call("GET", path, by=reader))["subject"] == subject


async def test_failed_of_answered_by_criterion(org: Org) -> None:
    template = await org.template()
    for result in ("fail", "pass"):
        inspection = await org.start(template)
        photos = [await org.photo()]
        await org.answer(inspection, "surface", result=result, photo_ids=photos)
        await org.answer(inspection, "depth", result="not_applicable")
        await org.finish(inspection)
    await org.start(template)
    day = utc_to_local(utc_now(), GRENADA).date()
    path = f"/results/by-criterion?template_id={template}&date_from={day}&date_to={day}"
    assert (await org.call("GET", path))["data"] == [
        {
            "month": day.replace(day=1).isoformat(),
            "criterion_key": "surface",
            "answered": 2,
            "failed": 1,
        }
    ]
    await org.call("GET", path, by=org.inspector, status=403)


async def test_another_organisation_sees_nothing(org: Org) -> None:
    finding = await org.failed_finding()
    other = await Org(org.client, org.db).make()
    detail = await org.call("GET", f"/findings/{finding}")
    template = (await org.call("GET", "/templates"))["data"][0]["id"]
    day = utc_to_local(utc_now(), GRENADA).date()
    for path in (
        f"/findings/{finding}",
        f"/inspections/{detail['inspection_id']}",
        f"/templates/{template}",
        f"/results/by-criterion?template_id={template}&date_from={day}&date_to={day}",
    ):
        await other.call("GET", path, status=404)
    for path in ("/templates", "/plans", "/inspections", "/findings"):
        listed = await other.call("GET", path)
        assert listed["data"] == []
        assert listed["count"] == 0
    assert (await other.call("GET", "/findings"))["by_severity"] == dict.fromkeys(
        ("critical", "high", "medium", "low"), 0
    )
    await other.start(template, status=404)
    history = await org.call("GET", f"/inspections?template_id={template}")
    assert history["count"] == 1
