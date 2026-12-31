"""Inspections through the routes: templates, plans, offline answers, findings (#1881)."""

import asyncio
import json
import uuid
from datetime import datetime, time, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events, outbox
from src.audit.models import AuditEntry
from src.auth import service as auth_service
from src.auth.models import User
from src.database import async_session_factory
from src.domain_manifest import Domain, EventConsumer, EventDef
from src.idempotency import hash_request
from src.inspections import execution, findings, handlers, service
from src.inspections.models import Answer, Finding, FindingStatus, Inspection
from src.inspections.schemas import AnswerSend
from src.organisations import grants, product_hooks
from src.organisations.models import Membership, MembershipRole, OrganisationApp
from src.storage import uploads
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA, local_to_utc, utc_to_local
from src.workorders import outbox_handlers  # noqa: F401  (registers the topic)
from src.workorders import service as work_orders
from src.workorders.models import WorkOrder, WorkOrderStatus
from tests.factories import make_user
from tests.inspections.support import OrderChanged, grant, upload
from tests.organisations.support import headers_for, make_org
from tests.utils.lock_waits import wait_until_blocked

API = "/api/v1/inspections/org"

pytestmark = pytest.mark.asyncio

CRITERIA = [
    {
        "key": "surface",
        "label": "Surface",
        "kind": "pass_fail",
        "require_photo": "on_fail",
        "allow_not_applicable": True,
        "severity": "medium",
        "fault_label": "Surface damaged",
    },
    {
        "key": "depth",
        "label": "Water depth",
        "kind": "number",
        "min_value": 0,
        "max_value": 3,
        "allow_not_applicable": True,
        "severity": "medium",
        "fault_label": "Water too deep",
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
        # A row, not set_app_enabled: the product is declared by its own module.
        self.db.add(OrganisationApp(organisation_id=org.id, app_key="workorders"))
        await self.db.commit()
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
        await self.publish(made["id"])
        return str(made["id"])

    async def publish(self, template_id: str, *, status: int | None = None) -> Any:
        draft = (await self.call("GET", f"/templates/{template_id}"))["draft"]
        return await self.call(
            "POST",
            f"/templates/{template_id}/publish",
            {"version": draft["version"], "revision": draft["revision"]},
            status=status,
        )

    async def start(
        self, template_id: str, *, status: int | None = None, **extra: Any
    ) -> Any:
        body = {
            "client_key": uuid.uuid4().hex,
            "template_id": template_id,
            "template_version": 1,
            **extra,
        }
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

    async def seen(self, inspection_id: str) -> list[str]:
        detail = await self.call("GET", f"/inspections/{inspection_id}")
        return [a["client_key"] for a in detail["answers"]]

    async def finish(
        self,
        inspection_id: str,
        status: int | None = None,
        *,
        seen: list[str] | None = None,
    ) -> Any:
        return await self.call(
            "POST",
            f"/inspections/{inspection_id}/finish",
            {
                "signature_name": "A. Inspector",
                "answer_keys": await self.seen(inspection_id) if seen is None else seen,
            },
            by=self.inspector,
            status=status,
        )

    async def photo(self) -> str:
        return str(await upload(self.db, self.id, self.inspector))

    async def failed_finding(self, **where: Any) -> str:
        inspection = await self.start(await self.template())
        photos = [await self.photo()]
        await self.answer(
            inspection, "surface", result="fail", photo_ids=photos, **where
        )
        await self.answer(inspection, "depth", number=1)
        done = await self.finish(inspection)
        return str(done["findings"][0]["id"])


@pytest.fixture
async def org(async_client: httpx.AsyncClient, db_async: AsyncSession) -> Org:
    return await Org(async_client, db_async).make()


@pytest.fixture
def reported_work_is_current(monkeypatch: pytest.MonkeyPatch) -> None:
    """These tests deliver synthetic Work orders news without creating the order."""

    async def settled(*_: object, **__: object) -> bool:
        return True

    monkeypatch.setattr(product_hooks, "order_is_settled", settled)


async def test_roles(org: Org) -> None:
    template = await org.template()
    body = {"name": "Mine", **DRAFT}
    await org.call("POST", "/templates", body, by=org.inspector, status=403)
    await org.call(
        "PUT", f"/templates/{template}/draft", DRAFT, by=org.inspector, status=403
    )
    await org.call(
        "POST",
        f"/templates/{template}/publish",
        {"version": 1, "revision": 1},
        by=org.inspector,
        status=403,
    )
    await org.call("GET", "/templates", by=org.viewer)
    await org.call("GET", "/today", by=org.viewer)
    await org.call(
        "POST",
        "/inspections",
        {"client_key": "viewer", "template_id": template, "template_version": 1},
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
    earlier = now - timedelta(minutes=5)
    await org.answer(inspection, "depth", key="k-old", at=earlier, number=9)
    detail = await org.call("GET", f"/inspections/{inspection}")
    assert [a["number"] for a in detail["answers"]] == [2]
    await org.answer(inspection, "surface", result="pass")
    # The late fault is kept, and somebody has to say that the other answer is right.
    await org.finish(inspection, status=409)
    await org.answer(inspection, "depth", seen_faults=["k-old"], number=2)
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
    await org.answer(inspection, "surface", key="bare", result="fail")
    refused = await org.finish(inspection, status=409)
    assert "surface (photo)" in refused["detail"]
    assert "depth (answer)" in refused["detail"]
    foreign = [str(uuid.uuid4())]
    await org.answer(
        inspection, "surface", result="fail", photo_ids=foreign, status=422
    )
    photos = [await org.photo()]
    await org.answer(
        inspection, "surface", result="fail", photo_ids=photos, seen_key="bare"
    )
    await org.answer(inspection, "depth", number=1)
    done = await org.finish(inspection)
    assert done["result"] == "fail"
    (finding,) = done["findings"]
    assert finding["criterion_key"] == "surface"
    assert len(finding["photo_ids"]) == 1
    assert (await org.finish(inspection))["findings"][0]["id"] == finding["id"]
    body = {
        "client_key": "correction",
        "criterion_key": "surface",
        "text": "It was the other end",
    }
    path = f"/inspections/{inspection}/corrections"
    await org.call("POST", path, body, by=org.inspector, status=403)
    await org.call("POST", path, body)
    detail = await org.call("GET", f"/inspections/{inspection}")
    assert detail["corrections"][0]["text"] == body["text"]


async def test_new_version_during_a_running_inspection(org: Org) -> None:
    template = await org.template()
    running = await org.start(template)
    extra = {
        "key": "fence",
        "label": "Fence",
        "kind": "pass_fail",
        "severity": "high",
        "fault_label": "Gap in the fence",
    }
    sections = [{"key": "s", "title": "S", "criteria": [extra]}]
    await org.call("PUT", f"/templates/{template}/draft", {"sections": sections})
    await org.publish(template)
    await org.answer(running, "surface", result="pass")
    await org.answer(running, "depth", number=1)
    assert (await org.finish(running))["version"] == 1
    fresh = await org.call(
        "GET", f"/inspections/{await org.start(template, template_version=2)}"
    )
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
    body = {
        "client_key": "one",
        "template_id": template,
        "template_version": 1,
        **at,
    }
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


@pytest.mark.usefixtures("reported_work_is_current")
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
        await handlers.work_order_changed(org.db, changed(other.id, "done"))
    assert (await org.call("GET", path))["work_order_number"] is None
    await handlers.work_order_changed(org.db, changed(org.id, "done"))
    await org.db.commit()
    told = await org.call("GET", path)
    assert told["work_order_number"] == "WO-1"
    assert told["awaiting_check"] is True
    assert told["status"] == "work_ordered"
    note = {"note": "Checked"}
    await org.call("POST", f"{path}/solve", note, by=org.inspector, status=403)
    assert (await org.call("POST", f"{path}/solve", note))["status"] == "solved"
    await org.call("POST", f"{path}/accept", {"reason": "No"}, status=409)


EVENT = "workorders.order_changed"


def _work_order_message(
    organisation_id: str,
    finding: str,
    status: str,
    *,
    request_id: str,
    version: int | None,
    reason: str | None = None,
    repaired_by: uuid.UUID | None = None,
    order: str = "1",
) -> integration_events.IntegrationEvent:
    refused = status == "refused"
    return integration_events.IntegrationEvent(
        id=uuid.uuid4(),
        name=EVENT,
        version=1,
        publisher="workorders",
        organisation_id=organisation_id,
        occurred_at=utc_now(),
        data=OrderChanged(
            organisation_id=organisation_id,
            source_kind="inspections.finding",
            source_id=finding,
            request_id=request_id,
            repaired_by=repaired_by,
            order_id=None if refused else f"wo_{order}",
            order_number=None if refused else f"WO-{order}",
            status=status,
            version=version,
            reason=reason,
        ),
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
    await handlers.work_order_changed(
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
    assert told["work_order_id"] is None
    assert told["work_order_number"] is None
    # An older message of the same request does not bring the order back.
    await _hear(org, finding, "open", 1)
    assert (await org.call("GET", path))["work_order_number"] is None
    again = await org.call("POST", f"{path}/work-order")
    assert again["status"] == "work_ordered"
    assert again["work_order_number"] is None
    await _hear(org, finding, "open", 1)
    assert (await org.call("GET", path))["work_order_number"] == "WO-1"


@pytest.mark.usefixtures("reported_work_is_current")
async def test_the_person_who_repaired_it_cannot_solve_it(org: Org) -> None:
    finding, path = await _asked(org)
    await _hear(org, finding, "done", 1, repaired_by=org.owner.id)
    note = {"note": "Checked"}
    await org.call("POST", f"{path}/solve", note, status=403)
    await _hear(org, finding, "done", 2, repaired_by=uuid.uuid4())
    assert (await org.call("POST", f"{path}/solve", note))["status"] == "solved"


async def test_solve_before(org: Org) -> None:
    body = {"client_key": "light", "title": "Light out", "severity": "medium"}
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
                "template_version": 1,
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
        {"client_key": "sign", "title": "Loose sign", "severity": "low"},
        by=org.inspector,
    )
    high = await org.call(
        "POST",
        "/findings",
        {"client_key": "hole", "title": "Hole", "severity": "critical"},
        by=org.inspector,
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
        await org.answer(inspection, "depth", result="not_applicable", note="Dry")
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


@pytest.mark.parametrize(
    "role", ["inspections-inspector", "inspections-supervisor", "inspections-viewer"]
)
async def test_an_owner_gives_a_role_through_the_team_route(
    org: Org, role: str
) -> None:
    await org.call("GET", "/templates", by=org.plain, status=403)
    membership = await org.db.scalar(
        select(Membership.id).where(
            Membership.organisation_id == org.id, Membership.user_id == org.plain.id
        )
    )
    response = await org.client.post(
        f"/api/v1/organisations/org/members/{membership}/grants",
        headers=headers_for(org.owner, org.id),
        json={"role_key": role},
    )
    assert response.is_success, response.text
    await org.call("GET", "/templates", by=org.plain)
    body = {"name": f"By {role}", **DRAFT}
    wanted = 201 if role == "inspections-supervisor" else 403
    await org.call("POST", "/templates", body, by=org.plain, status=wanted)
    wanted = 403 if role == "inspections-viewer" else 404
    await org.call(
        "POST",
        "/inspections",
        {
            "client_key": role,
            "template_id": "itp_0000000000000000",
            "template_version": 1,
        },
        by=org.plain,
        status=wanted,
    )


async def test_a_start_names_the_version_the_phone_showed(org: Org) -> None:
    template = await org.template()
    await org.call("PUT", f"/templates/{template}/draft", DRAFT)
    await org.start(template, template_version=2, status=409)
    on_the_phone = utc_now()
    await org.publish(template)
    at = on_the_phone.isoformat() + "Z"
    old = await org.start(template, template_version=1, client_started_at=at)
    assert (await org.call("GET", f"/inspections/{old}"))["version"] == 1
    # Version 1 was no longer published then.
    later = (on_the_phone + timedelta(hours=1)).isoformat() + "Z"
    await org.start(template, template_version=1, client_started_at=later, status=409)
    await org.start(template, template_version=1, status=409)
    await org.start(template, template_version=9, status=409)


async def test_publish_names_the_draft_that_was_reviewed(org: Org) -> None:
    template = await org.template()
    path = f"/templates/{template}"
    reviewed = (await org.call("PUT", f"{path}/draft", DRAFT))["draft"]
    await org.call("PUT", f"{path}/draft", DRAFT)
    named = {"version": reviewed["version"], "revision": reviewed["revision"]}
    await org.call("POST", f"{path}/publish", named, status=409)


async def test_not_applicable_needs_a_reason_and_is_counted(org: Org) -> None:
    inspection = await org.start(await org.template())
    await org.answer(inspection, "surface", result="not_applicable", status=422)
    await org.answer(
        inspection, "remarks", result="not_applicable", note="No", status=422
    )
    for key in ("surface", "depth"):
        await org.answer(inspection, key, result="not_applicable", note="Closed")
    done = await org.finish(inspection)
    assert done["result"] is None
    assert (done["not_answered"], done["not_applicable"], done["not_checked"]) == (
        1,
        2,
        0,
    )


async def test_a_replaced_answer_and_what_the_signer_saw(org: Org) -> None:
    inspection = await org.start(await org.template())
    now = utc_now()
    await org.answer(inspection, "depth", key="new", at=now, number=2)
    await org.answer(inspection, "surface", key="ok", result="pass")
    seen = await org.seen(inspection)
    earlier = now - timedelta(minutes=5)
    lost = await org.answer(inspection, "depth", key="old", at=earlier, number=9)
    assert lost["replaced"] is True
    won = await org.answer(inspection, "depth", key="newest", number=1)
    assert won["replaced"] is False
    await org.finish(inspection, status=409, seen=seen)
    detail = await org.call("GET", f"/inspections/{inspection}")
    assert sorted(a["client_key"] for a in detail["replaced_answers"]) == [
        "new",
        "old",
    ]
    # The older one was a fault that nobody answered.
    await org.answer(
        inspection, "depth", seen_key="newest", seen_faults=["old"], number=1
    )
    assert (await org.finish(inspection))["status"] == "finished"


async def test_an_old_page_does_not_answer_over_what_it_never_showed(org: Org) -> None:
    inspection = await org.start(await org.template())
    await org.answer(inspection, "depth", key="ann", seen_key="", number=3)
    await org.answer(
        inspection,
        "depth",
        key="ben",
        seen_key="ann",
        result="not_checked",
        note="Flooded",
    )
    # Ann's page still shows her own answer; only her note is new.
    stale = {"number": 3, "note": "By the gate"}
    for seen in ("ann", ""):
        refused = await org.answer(
            inspection, "depth", seen_key=seen, status=409, **stale
        )
        assert refused["code"] == "newer_answer"
    detail = await org.call("GET", f"/inspections/{inspection}")
    assert [a["client_key"] for a in detail["answers"]] == ["ben"]
    assert [a["client_key"] for a in detail["replaced_answers"]] == ["ann"]
    # She sees Ben's answer now, and still wants hers.
    again = {"key": "again", "at": utc_now(), "seen_key": "ben", **stale}
    await org.answer(inspection, "depth", **again)
    # The same answer again, with the same time, after its reply was lost.
    await org.answer(inspection, "depth", **again)
    # One that waited offline names nothing, and the newest time wins.
    await org.answer(inspection, "depth", key="queued", number=4)
    detail = await org.call("GET", f"/inspections/{inspection}")
    assert [a["client_key"] for a in detail["answers"]] == ["queued"]


@pytest.mark.parametrize("ahead", [4, 180])
@pytest.mark.parametrize("own", [-60, 1])
async def test_an_answer_over_one_that_was_seen_counts_at_once(
    org: Org, ahead: int, own: int
) -> None:
    inspection = await org.start(await org.template())
    now = utc_now()
    # An answer that lost before must not come back when the one it lost to does.
    await org.answer(inspection, "depth", key="lost", at=now, number=5)
    fast = now + timedelta(minutes=ahead)
    await org.answer(inspection, "depth", key="fast", at=fast, number=9)
    at = now + timedelta(minutes=own)
    mine = {"key": "mine", "at": at, "seen_key": "fast", "number": 3}
    first = await org.answer(inspection, "depth", **mine)
    assert first["replaced"] is False
    # Sent again after its reply was lost.
    assert (await org.answer(inspection, "depth", **mine))["id"] == first["id"]
    detail = await org.call("GET", f"/inspections/{inspection}")
    assert [a["client_key"] for a in detail["answers"]] == ["mine"]
    # Every phone's own time stays as it was sent.
    times = {
        a["client_key"]: a["client_time"]
        for a in (*detail["answers"], *detail["replaced_answers"])
    }
    for key, sent in (("lost", now), ("fast", fast), ("mine", at)):
        assert times[key].startswith(sent.isoformat(timespec="seconds"))


async def test_a_later_offline_fault_counts_over_a_seen_answer(org: Org) -> None:
    template = await org.template()
    inspection = await org.start(template)
    now = utc_now()

    def at(minute: int) -> datetime:
        return now + timedelta(minutes=minute)

    # The first phone is four minutes fast; the second person saw its answer.
    await org.answer(inspection, "depth", key="a", at=at(4), number=3)
    await org.answer(inspection, "depth", key="b", at=at(1), seen_key="a", number=2)
    seen = await org.seen(inspection)
    # Noted offline after b and before the time that a claims.
    c = await org.answer(inspection, "depth", key="c", at=at(2), number=9)
    assert c["replaced"] is False
    await org.answer(inspection, "surface", result="pass")
    await org.finish(inspection, status=409, seen=seen)
    done = await org.finish(inspection)
    assert done["failed_count"] == 1
    assert len(done["findings"]) == 1
    # One noted offline before b stays behind it.
    second = await org.start(template)
    await org.answer(second, "depth", key="a2", at=at(4), number=3)
    await org.answer(second, "depth", key="b2", at=at(1), seen_key="a2", number=2)
    late = await org.answer(second, "depth", key="c2", at=at(0), number=9)
    assert late["replaced"] is True
    # One that arrived between the two, which b's page did not show, counts too.
    third = await org.start(template)
    await org.answer(third, "depth", key="a3", at=at(4), number=3)
    await org.answer(third, "depth", key="c3", at=at(2), number=9)
    mine = await org.answer(third, "depth", key="b3", at=at(1), seen_key="a3", number=2)
    assert mine["replaced"] is True
    assert await org.seen(third) == ["c3"]


#: Three phones at one point: "ann" is four minutes fast, "ben" saw her answer, and
#: "cy" was offline. Each is the key, the minute its phone says, and what it sends;
#: then the answer that counts, and the fault behind it.
HIDDEN = {
    "an unseen answer beats the fault of a slow phone": (
        [
            ("ann", 4, {"number": 1}),
            ("ben", -2, {"number": 9, "seen_key": "ann"}),
            ("cy", 1, {"number": 1}),
        ],
        "cy",
        "ben",
    ),
    "a fault that the last one never saw": (
        [
            ("cy", 1, {"number": 9}),
            ("ann", 4, {"number": 1}),
            ("ben", 2, {"number": 1, "seen_key": "ann"}),
        ],
        "ben",
        "cy",
    ),
    "a fast phone beats a fault that comes later": (
        [("ann", 4, {"number": 1}), ("cy", 1, {"number": 9})],
        "ann",
        "cy",
    ),
    "another fault counts": (
        [("ann", 4, {"number": 8}), ("cy", 1, {"number": 9})],
        "ann",
        "cy",
    ),
}


@pytest.mark.parametrize("case", HIDDEN)
@pytest.mark.parametrize("says", [1, 9])
async def test_nobody_signs_over_a_fault_that_nobody_answered(
    org: Org, case: str, says: int
) -> None:
    sent, counts, fault = HIDDEN[case]
    inspection = await org.start(await org.template())
    now = utc_now()
    await org.answer(inspection, "surface", result="pass")
    for key, minute, body in sent:
        at = now + timedelta(minutes=minute)
        last = await org.answer(inspection, "depth", key=key, at=at, **body)
    assert last["needs_decision"] is (last["client_key"] == fault)
    detail = await org.call("GET", f"/inspections/{inspection}")
    depth = [a for a in detail["answers"] if a["criterion_key"] == "depth"]
    assert [a["client_key"] for a in depth] == [counts]
    assert depth[0]["needs_decision"] is False
    behind = {a["client_key"]: a for a in detail["replaced_answers"]}
    assert [k for k, a in behind.items() if a["needs_decision"]] == [fault]
    refused = await org.finish(inspection, status=409)
    assert refused["code"] == "still_needed"
    assert refused["needed"] == [{"criterion_key": "depth", "needs": "decision"}]
    # An answer that does not say it saw the fault leaves it open.
    at = now + timedelta(minutes=3)
    await org.answer(inspection, "depth", key="blind", at=at, seen_key=counts, number=1)
    await org.finish(inspection, status=409)
    # Whoever saw both decides, also with a phone that runs behind.
    decided = await org.answer(
        inspection,
        "depth",
        key="decided",
        at=now - timedelta(minutes=30),
        seen_key="blind",
        seen_faults=[fault],
        number=says,
    )
    assert (decided["replaced"], decided["seen_faults"]) == (False, [fault])
    assert decided["seen_key"] == "blind"
    # Another fault that counted was seen by "blind".
    done = await org.finish(inspection)
    assert done["failed_count"] == (1 if says == 9 else 0)


@pytest.mark.parametrize("behind", [True, False])
async def test_only_who_may_read_a_fault_of_a_persons_work_decides_about_it(
    org: Org, behind: bool
) -> None:
    subject = {"kind": "person_work", "reference": "S-104", "name": "J. Example"}
    template = await org.template()
    await grant(org.db, org.id, org.plain, "inspections-inspector")
    now = utc_now()

    async def say(by: User, key: str, status: int = 200, **body: Any) -> Any:
        return await org.call(
            "POST",
            f"/inspections/{inspection}/answers",
            {
                "client_key": f"{inspection}-{key}",
                "criterion_key": "depth",
                "client_time": now.isoformat() + "Z",
                **body,
            },
            by=by,
            status=status,
        )

    for decider in (org.inspector, org.owner):
        inspection = await org.start(template, subject=subject)
        await say(org.inspector, "fault", number=9)
        fault, last = f"{inspection}-fault", f"{inspection}-fault"
        if behind:
            await say(org.inspector, "right", number=1)
            last = f"{inspection}-right"
        faults = [fault] if behind else []
        names = {"seen_key": last, "seen_faults": faults, "number": 1}
        refused = await say(org.plain, "other", 409, **names)
        assert refused["code"] == "fault_withheld"
        if behind:
            # An answer that does not decide is taken, and the fault stays open.
            await say(org.plain, "other", seen_key=last, number=2)
            names["seen_key"] = f"{inspection}-other"
        await say(decider, "decided", **names)
        detail = await org.call("GET", f"/inspections/{inspection}")
        assert not any(a["needs_decision"] for a in detail["replaced_answers"])
    # What a helper reported is known to the helper.
    inspection = await org.start(template, subject=subject)
    await say(org.plain, "mine", number=9)
    await say(org.plain, "again", seen_key=f"{inspection}-mine", number=1)


async def test_a_helper_reads_their_own_answers_and_not_whose_the_others_are(
    org: Org,
) -> None:
    subject = {"kind": "person_work", "reference": "S-104", "name": "J. Example"}
    inspection = await org.start(await org.template(), subject=subject)
    await grant(org.db, org.id, org.plain, "inspections-inspector")
    path = f"/inspections/{inspection}"
    photos = {
        user.id: [str(await upload(org.db, org.id, user))]
        for user in (org.plain, org.inspector)
    }

    async def say(by: User, key: str, **body: Any) -> None:
        fault = {
            "client_key": key,
            "criterion_key": "surface",
            "client_time": utc_now().isoformat() + "Z",
            "result": "fail",
            "note": f"Said by {key}",
            "location": f"Room of {key}",
            "photo_ids": photos[by.id],
            "severity": "high",
        }
        await org.call("POST", f"{path}/answers", {**fault, **body}, by=by)

    async def read(by: User) -> dict[str, Any]:
        found = await org.call("GET", path, by=by)
        rows = (*found["answers"], *found["replaced_answers"])
        return {a["client_key"]: a for a in rows}

    def words(answer: dict[str, Any]) -> tuple[Any, ...]:
        names = "note", "location", "photo_ids", "severity"
        return tuple(answer[name] for name in names)

    await say(org.plain, "helper")
    own = (await read(org.plain))["helper"]
    said = ("Said by helper", "Room of helper", photos[org.plain.id], "high")
    assert words(own) == said
    assert own["answered_by"] == str(org.plain.id)
    # It stays theirs to read once another answer counts.
    await say(org.inspector, "starter", seen_key="helper")
    answers = await read(org.plain)
    assert answers["helper"]["replaced"] is True
    assert words(answers["helper"]) == said
    theirs = answers["starter"]
    assert words(theirs) == (None, None, [], None)
    assert (theirs["answered_by"], theirs["answered_by_name"]) == (None, None)
    for reader in (org.inspector, org.owner):
        for key, answer in (await read(reader)).items():
            assert (answer["note"], answer["severity"]) == (f"Said by {key}", "high")
            assert answer["answered_by"] is not None
    # Somebody who answered nothing reads only which points failed.
    for answer in (await read(org.viewer)).values():
        assert (answer["result"], *words(answer)) == ("fail", None, None, [], None)
        assert answer["answered_by"] is None


async def test_a_fault_is_answered_only_at_its_own_point(org: Org) -> None:
    inspection = await org.start(await org.template())
    await org.answer(inspection, "depth", key="fault", number=9)
    await org.answer(
        inspection, "surface", result="pass", seen_faults=["fault"], status=422
    )


async def test_a_server_clock_that_is_set_back_leaves_no_point_empty(
    org: Org, monkeypatch: pytest.MonkeyPatch
) -> None:
    inspection = await org.start(await org.template())
    now = utc_now()
    seen = ""
    for key, minutes in (("a", 0), ("b", 0), ("c", -60), ("d", -120)):
        clock = now + timedelta(minutes=minutes)
        monkeypatch.setattr(execution, "utc_now", lambda clock=clock: clock)
        sent = await org.answer(
            inspection, "depth", key=key, at=now, seen_key=seen, number=1
        )
        assert sent["replaced"] is False
        assert await org.seen(inspection) == [key]
        seen = key


@pytest.mark.parametrize("null", [True, False])
async def test_an_answer_stored_before_the_update_can_be_sent_again(
    org: Org, null: bool
) -> None:
    """The hash was made without ``seen_key`` first, then with a null."""
    inspection = await org.start(await org.template())
    waited = {"key": "waited", "at": utc_now(), "number": 2}
    first = await org.answer(inspection, "depth", **waited)
    body = AnswerSend(
        client_key="waited",
        criterion_key="depth",
        client_time=first["client_time"],
        number=2,
    )
    said = {"inspection_id": inspection, **body.model_dump(mode="json")}
    del said["seen_faults"]
    if not null:
        del said["seen_key"]
    await org.db.execute(
        update(Answer)
        .where(Answer.id == first["id"])
        .values(request_hash=hash_request(said))
    )
    await org.db.commit()
    again = await org.answer(inspection, "depth", **waited)
    assert again["id"] == first["id"]
    await org.answer(inspection, "depth", **{**waited, "number": 1}, status=409)


async def test_missed_and_unfinished_stay_marked(
    org: Org, monkeypatch: pytest.MonkeyPatch
) -> None:
    due = _local(1, time(8))
    clock = [due - timedelta(hours=1)]
    for module in (service, execution):
        monkeypatch.setattr(module, "utc_now", lambda: clock[0])
    template = await org.template()
    plan = await org.call(
        "POST",
        "/plans",
        {
            "template_id": template,
            "name": "Morning",
            "location": "Apron",
            "frequency": "daily",
            "times": ["08:00"],
        },
    )
    second = due + timedelta(days=1)
    day = utc_to_local(due, GRENADA).date()

    async def rows(query: str) -> list[dict[str, Any]]:
        listed = await org.call(
            "GET",
            f"/occurrences?date_from={day}&date_to={day + timedelta(days=2)}&{query}",
        )
        return list(listed["occurrences"])

    # The first is started after it closed, the second in time and left open.
    clock[0] = due + timedelta(hours=5)
    at = {"plan_id": plan["id"], "due_at": due.isoformat() + "Z"}
    late = await org.start(template, location="Elsewhere", **at)
    assert (await org.call("GET", f"/inspections/{late}"))["location"] == "Apron"
    await org.answer(late, "surface", result="pass")
    await org.answer(late, "depth", number=1)
    await org.finish(late)
    clock[0] = second
    at = {"plan_id": plan["id"], "due_at": second.isoformat() + "Z"}
    left = await org.start(template, **at)
    assert await rows("unfinished=true") == []
    # Started on the phone in time, sent ten hours later.
    third = second + timedelta(days=1)
    clock[0] = third + timedelta(hours=10)
    synced = await org.start(
        template,
        plan_id=plan["id"],
        due_at=third.isoformat() + "Z",
        client_started_at=third.isoformat() + "Z",
    )
    await org.answer(synced, "surface", result="pass")
    await org.answer(synced, "depth", number=1)
    await org.finish(synced)
    clock[0] = second + timedelta(days=30)
    done_later = [r for r in await rows("state=missed") if r["inspection_id"]]
    assert [(r["inspection_id"], r["state"], r["missed"]) for r in done_later] == [
        (late, "done", True)
    ]
    assert [r["inspection_id"] for r in await rows("unfinished=true")] == [left]
    today = (await org.call("GET", "/today"))["occurrences"]
    assert [r["unfinished"] for r in today if r["inspection_id"] == left] == [True]


async def test_two_starts_with_one_key_give_one_inspection(
    org: Org, monkeypatch: pytest.MonkeyPatch
) -> None:
    template = await org.template()
    first = await org.start(template, client_key="same")
    real = execution.started_with
    calls: list[str] = []

    async def not_yet(*args: Any) -> Any:
        calls.append("look")
        return None if len(calls) == 1 else await real(*args)

    monkeypatch.setattr(execution, "started_with", not_yet)
    assert await org.start(template, client_key="same") == first


async def test_a_finding_by_hand_is_raised_once(org: Org) -> None:
    body = {"client_key": "f-1", "title": "Bird nest", "severity": "low"}
    first = await org.call("POST", "/findings", body, by=org.inspector)
    again = await org.call("POST", "/findings", body, by=org.inspector)
    assert again["id"] == first["id"]
    other = {**body, "title": "Other"}
    await org.call("POST", "/findings", other, by=org.inspector, status=409)
    assert (await org.call("GET", "/findings"))["count"] == 1


async def test_accepting_and_lowering_a_finding(org: Org) -> None:
    body = {"client_key": "f-2", "title": "Crack", "severity": "high"}
    finding = await org.call("POST", "/findings", body)
    path = f"/findings/{finding['id']}"
    await org.call("POST", f"{path}/accept", {"reason": "Fine"}, status=403)
    await org.call("PATCH", path, {"severity": "low"}, status=422)
    lowered = await org.call(
        "PATCH", path, {"severity": "low", "severity_reason": "Surface only"}
    )
    assert lowered["severity_lowered_from"] == "high"
    assert lowered["severity_lowered_by"] == str(org.owner.id)
    assert lowered["severity_lower_reason"] == "Surface only"
    # Whoever raised it may still solve it.
    solved = await org.call("POST", f"{path}/solve", {"note": "Sealed"})
    assert solved["closed_by"] == str(org.owner.id)


async def test_work_orders_off_leaves_the_finding_open(org: Org) -> None:
    finding = await org.failed_finding()
    await org.db.execute(
        update(OrganisationApp)
        .where(
            OrganisationApp.organisation_id == org.id,
            OrganisationApp.app_key == "workorders",
        )
        .values(enabled=False)
    )
    await org.db.commit()
    told = await org.call("POST", f"/findings/{finding}/work-order")
    assert told["status"] == "open"
    assert told["work_order_status"] == "refused"
    assert told["work_order_reason"]
    sent = await org.db.scalars(
        select(outbox.Outbox.id).where(
            outbox.Outbox.topic == "workorders.open",
            outbox.Outbox.organisation_id == org.id,
        )
    )
    assert sent.all() == []


@pytest.mark.parametrize(
    "path",
    [
        "/occurrences?date_from=9999-12-31&date_to=9999-12-31",
        "/results/by-criterion?template_id=itp_0000000000000000"
        "&date_from=9999-12-31&date_to=9999-12-31",
    ],
)
async def test_the_last_calendar_date_is_refused(org: Org, path: str) -> None:
    await org.call("GET", path, status=422)


async def test_small_refusals(org: Org) -> None:
    template = await org.template()
    at = {"plan_id": "ipl_0000000000000000", "due_at": "9999-12-31T23:00:00-04:00"}
    await org.start(template, status=422, **at)
    plan = {"template_id": template, "name": "Twice", "frequency": "daily"}
    await org.call("POST", "/plans", {**plan, "times": ["08:00", "08:00"]}, status=422)
    made = await org.call("POST", "/templates", {"name": "New", **DRAFT})
    await org.call(
        "POST",
        "/plans",
        {**plan, "template_id": made["id"], "times": ["08:00"]},
        status=409,
    )


async def test_a_plan_paused_after_an_early_start_loses_nothing(
    org: Org, monkeypatch: pytest.MonkeyPatch
) -> None:
    due = _local(1, time(0))
    clock = [due - timedelta(hours=2)]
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
    # A hair early: the plan's own due time is kept.
    sent = (due - timedelta(microseconds=500_000)).isoformat() + "Z"
    started = await org.start(template, plan_id=plan["id"], due_at=sent)
    told = await org.call("GET", f"/inspections/{started}")
    assert datetime.fromisoformat(told["due_at"]).replace(tzinfo=None) == due
    await org.call("PATCH", f"/plans/{plan['id']}", {"active": False})
    today = (await org.call("GET", "/today"))["occurrences"]
    assert [r["inspection_id"] for r in today] == [started]
    day = utc_to_local(due, GRENADA).date()
    listed = await org.call("GET", f"/occurrences?date_from={day}&date_to={day}")
    assert [r["inspection_id"] for r in listed["occurrences"]] == [started]


async def test_a_phone_that_runs_ahead_keeps_its_own_order(org: Org) -> None:
    inspection = await org.start(await org.template())
    ahead = utc_now() + timedelta(minutes=4)
    await org.answer(inspection, "depth", key="second", at=ahead, number=2)
    earlier = ahead - timedelta(minutes=1)
    await org.answer(inspection, "depth", key="first", at=earlier, number=9)
    detail = await org.call("GET", f"/inspections/{inspection}")
    assert [a["client_key"] for a in detail["answers"]] == ["second"]


async def test_photos_are_checked_together(
    org: Org, monkeypatch: pytest.MonkeyPatch
) -> None:
    inspection = await org.start(await org.template())
    photos = [await org.photo(), await org.photo()]

    async def one_at_a_time(*_: Any, **__: Any) -> bool:
        raise AssertionError("one query for all photos")

    monkeypatch.setattr(uploads, "file_is_usable", one_at_a_time)
    await org.answer(inspection, "surface", result="fail", photo_ids=photos)
    foreign = [*photos, str(uuid.uuid4())]
    await org.answer(
        inspection, "surface", result="fail", photo_ids=foreign, status=422
    )


async def test_a_late_refusal_and_a_foreign_order_change_nothing(org: Org) -> None:
    finding, path = await _asked(org)
    await _hear(org, finding, "open", 1)
    before = await org.call("GET", path)
    await _hear(org, finding, "refused", None, "Too late")
    assert await org.call("GET", path) == before
    foreign = _work_order_message(
        org.id,
        finding,
        "done",
        request_id=await _request_id(org, finding),
        version=7,
        order="9",
    )
    await handlers.work_order_changed(org.db, foreign)
    await org.db.commit()
    assert await org.call("GET", path) == before


async def test_the_news_arrives_through_the_event(org: Org) -> None:
    """Work orders declare the event; here a test manifest stands in for them."""
    events = integration_events.EventCatalogue.from_domains(
        (
            Domain(
                name="workorders",
                events=(EventDef(EVENT, "tests.inspections.support:OrderChanged"),),
            ),
            Domain(
                name="inspections",
                consumes=(
                    EventConsumer(EVENT, "src.inspections.handlers:work_order_changed"),
                ),
            ),
        )
    )
    integration_events.install(events)
    finding, path = await _asked(org)
    news = _work_order_message(
        org.id, finding, "open", request_id=await _request_id(org, finding), version=1
    )
    await integration_events.publish(
        org.db,
        publisher="workorders",
        event=EVENT,
        data=news.data,
        key=f"wo_1:{finding}",
        organisation_id=org.id,
        events=events,
    )
    await org.db.commit()
    await outbox.drain(org.db, only_topics={f"event:inspections:{EVENT}"})
    assert (await org.call("GET", path))["work_order_number"] == "WO-1"


async def test_an_urgent_fault_is_a_finding_at_once(org: Org) -> None:
    inspection = await org.start(await org.template())
    photos = [await org.photo()]
    await org.answer(
        inspection,
        "surface",
        result="fail",
        severity="critical",
        immediate_action="Runway closed",
        location="Threshold",
        photo_ids=photos,
    )
    (finding,) = (await org.call("GET", "/findings"))["data"]
    assert finding["severity"] == "critical"
    assert finding["location"] == "Threshold"
    assert finding["immediate_action"] == "Runway closed"
    assert finding["title"] == "Surface damaged"
    await org.answer(inspection, "depth", number=9, raise_now=True)
    assert (await org.call("GET", "/findings"))["count"] == 2
    done = await org.finish(inspection)
    assert len(done["findings"]) == 2
    await org.answer(
        await org.start(done["template_id"]),
        "surface",
        result="pass",
        raise_now=True,
        status=422,
    )


async def test_a_level_below_the_point_needs_a_reason(org: Org) -> None:
    inspection = await org.start(await org.template())
    photos = [await org.photo()]
    value = {"result": "fail", "severity": "low", "photo_ids": photos}
    refused = await org.answer(inspection, "surface", status=422, **value)
    assert "severity_reason" in refused["detail"]
    await org.answer(inspection, "surface", severity_reason="Hairline", **value)
    await org.answer(inspection, "depth", number=1)
    (finding,) = (await org.finish(inspection))["findings"]
    assert finding["severity_lowered_from"] == "medium"
    assert finding["severity_lower_reason"] == "Hairline"


async def test_a_known_fault_makes_no_second_finding(org: Org) -> None:
    known = await org.failed_finding()
    template = (await org.call("GET", "/templates"))["data"][0]["id"]
    inspection = await org.start(template)
    detail = await org.call("GET", f"/inspections/{inspection}")
    assert [f["finding_id"] for f in detail["open_findings"]] == [known]
    photos = [await org.photo()]
    await org.answer(
        inspection,
        "surface",
        result="fail",
        known_finding_id=known,
        photo_ids=photos,
    )
    await org.answer(inspection, "depth", number=1)
    done = await org.finish(inspection)
    assert done["findings"] == []
    assert done["result"] == "fail"
    assert done["failed_count"] == 1


async def test_a_correction_sent_twice_is_one(org: Org) -> None:
    inspection = await org.start(await org.template())
    await org.answer(inspection, "surface", result="pass")
    await org.answer(inspection, "depth", number=1)
    await org.finish(inspection)
    path = f"/inspections/{inspection}/corrections"
    body = {"client_key": "c-1", "text": "Wrong stand"}
    first = await org.call("POST", path, body)
    assert (await org.call("POST", path, body))["id"] == first["id"]
    await org.call("POST", path, {**body, "text": "Other"}, status=409)


async def test_a_repair_that_did_not_solve_it(org: Org) -> None:
    finding, path = await _asked(org)
    await _hear(org, finding, "done", 2)
    old = await _request_id(org, finding)
    note = {"note": "Still broken"}
    await org.call("POST", f"{path}/not-solved", note, by=org.inspector, status=403)
    told = await org.call("POST", f"{path}/not-solved", note)
    assert (told["status"], told["work_order_status"]) == ("open", "not_solved")
    await _hear(org, finding, "closed", 3, request_id=old)
    assert (await org.call("GET", path))["status"] == "open"
    again = await org.call("POST", f"{path}/work-order")
    assert again["status"] == "work_ordered"


@pytest.mark.parametrize(
    ("first", "second"), [("not-solved", "solve"), ("solve", "not-solved")]
)
@pytest.mark.usefixtures("reported_work_is_current")
async def test_a_check_from_an_old_page_is_refused(
    org: Org, first: str, second: str
) -> None:
    """Two people look at the same repaired fault, and the second did not read again."""
    finding, path = await _asked(org)
    await _hear(org, finding, "done", 2)
    (seen,) = (await org.call("GET", "/findings"))["data"]
    key = seen["state_key"]
    assert (await org.call("GET", path))["state_key"] == key
    told = await org.call("POST", f"{path}/{first}", {"note": "A", "state_key": key})
    assert told["state_key"] != key
    late = await org.call(
        "POST", f"{path}/{second}", {"note": "B", "state_key": key}, status=409
    )
    assert late["code"] == "finding_changed"
    now = await org.call("GET", path)
    assert (now["status"], now["closing_note"], now["work_order_reason"]) == (
        ("open", None, "A") if first == "not-solved" else ("solved", "A", None)
    )


@pytest.mark.usefixtures("reported_work_is_current")
async def test_a_check_after_reading_again_is_taken(org: Org) -> None:
    finding, path = await _asked(org)
    await _hear(org, finding, "done", 2)
    await org.call("POST", f"{path}/not-solved", {"note": "Still broken"})
    key = (await org.call("GET", path))["state_key"]
    solved = await org.call("POST", f"{path}/solve", {"note": "Ok", "state_key": key})
    assert solved["status"] == "solved"


async def test_a_check_is_refused_after_the_order_was_sent_back_and_done_again(
    org: Org,
) -> None:
    finding, path = await _asked(org)
    await _hear(org, finding, "done", 2)
    key = (await org.call("GET", path))["state_key"]
    await _hear(org, finding, "in_progress", 3)
    await _hear(org, finding, "done", 4)
    note = {"note": "Looked at the first repair", "state_key": key}
    await org.call("POST", f"{path}/solve", note, status=409)


@pytest.mark.parametrize("with_key", [True, False])
@pytest.mark.parametrize("step", ["solve", "not-solved"])
@pytest.mark.usefixtures("reported_work_is_current")
async def test_two_checks_at_the_same_moment_keep_the_first(
    org: Org, step: str, *, with_key: bool
) -> None:
    """The second waits for the row, and must then see what the first one saved."""
    finding, path = await _asked(org)
    await _hear(org, finding, "done", 2)
    key = (await org.call("GET", path))["state_key"]
    body = {"note": "Second", **({"state_key": key} if with_key else {})}
    async with async_session_factory() as other:
        if step == "solve" and with_key:
            await findings.not_solved(other, org.id, finding, "First", key)
        else:
            await findings.close(
                other, org.id, finding, org.owner.id, FindingStatus.SOLVED, "First", key
            )
        second = asyncio.create_task(
            org.call("POST", f"{path}/{step}", body, status=409)
        )
        await wait_until_blocked()
        await other.commit()
    late = await asyncio.wait_for(second, 20)
    assert late.get("code") == ("finding_changed" if with_key else None)
    now = await org.call("GET", path)
    assert "First" in (now["closing_note"], now["work_order_reason"])
    assert "Second" not in (now["closing_note"], now["work_order_reason"])


async def test_each_refusal_says_which(org: Org) -> None:
    template = await org.template()
    inspection = await org.start(template)
    short = await org.finish(inspection, status=409)
    assert short["code"] == "still_needed"
    assert {"criterion_key": "depth", "needs": "answer"} in short["needed"]
    stale = await org.finish(inspection, status=409, seen=["nothing"])
    assert stale["code"] == "answers_changed"
    await org.answer(inspection, "surface", result="pass")
    await org.answer(inspection, "depth", number=1)
    await org.finish(inspection)
    done = await org.answer(inspection, "depth", number=2, status=409)
    assert done["code"] == "finished"
    extra = {
        "key": "fence",
        "label": "Fence",
        "kind": "pass_fail",
        "severity": "high",
        "fault_label": "Gap",
    }
    sections = [{"key": "s", "title": "S", "criteria": [extra]}]
    await org.call("PUT", f"/templates/{template}/draft", {"sections": sections})
    await org.publish(template)
    old = await org.start(template, status=409)
    assert old["code"] == "version_changed"
    assert (old["version"], old["points_added"], old["points_removed"]) == (2, 1, 3)


async def test_a_round_done_in_time_and_sent_weeks_later(
    org: Org, monkeypatch: pytest.MonkeyPatch
) -> None:
    due = _local(1, time(8))
    clock = [due - timedelta(hours=1)]
    for module in (service, execution):
        monkeypatch.setattr(module, "utc_now", lambda: clock[0])
    template = await org.template()
    plan = await org.call(
        "POST",
        "/plans",
        {
            "template_id": template,
            "name": "Morning",
            "frequency": "daily",
            "times": ["08:00"],
        },
    )
    clock[0] = due + timedelta(days=60)
    began = (due + timedelta(minutes=5)).isoformat() + "Z"
    inspection = await org.start(
        template,
        plan_id=plan["id"],
        due_at=due.isoformat() + "Z",
        client_started_at=began,
    )
    await org.answer(inspection, "surface", result="pass")
    await org.answer(inspection, "depth", number=1)
    done = await org.call(
        "POST",
        f"/inspections/{inspection}/finish",
        {
            "signature_name": "A. Inspector",
            "answer_keys": await org.seen(inspection),
            "client_finished_at": (due + timedelta(minutes=30)).isoformat() + "Z",
        },
    )
    assert done["received_late"] is True
    day = utc_to_local(due, GRENADA).date()
    (row,) = (await org.call("GET", f"/occurrences?date_from={day}&date_to={day}"))[
        "occurrences"
    ]
    assert (row["missed"], row["overdue"], row["received_late"]) == (
        False,
        False,
        True,
    )
    listed = await org.call(
        "GET",
        f"/inspections?date_from={day}&date_to={day}&started_by={org.inspector.id}",
    )
    assert listed["count"] == 1


async def test_publishing_needs_a_level_and_a_fault_name(org: Org) -> None:
    bare = {"key": "a", "label": "Fence whole", "kind": "pass_fail"}
    sections = [{"key": "s", "title": "S", "criteria": [bare]}]
    made = await org.call("POST", "/templates", {"name": "Bare", "sections": sections})
    refused = await org.publish(made["id"], status=422)
    assert "a" in refused["detail"]


async def test_the_starter_levels(org: Org) -> None:
    made = await org.call("POST", "/templates/starters/daily-airfield")
    points = {c["key"]: c for s in made["draft"]["sections"] for c in s["criteria"]}
    assert points["rwy_fod"]["severity"] == "critical"
    assert points["rwy_surface"]["severity"] == "critical"
    assert points["lights"]["severity"] == "high"
    await org.publish(made["id"])


async def test_a_photo_that_comes_late(org: Org) -> None:
    finding = await org.failed_finding()
    photo = str(await upload(org.db, org.id, org.owner))
    told = await org.call("PATCH", f"/findings/{finding}", {"photo_ids": [photo]})
    assert photo in told["photo_ids"]
    assert len(told["photo_ids"]) == 2


@pytest.mark.usefixtures("reported_work_is_current")
async def test_solving_publishes_and_the_order_carries_the_photos(
    org: Org, monkeypatch: pytest.MonkeyPatch
) -> None:
    published: list[dict[str, Any]] = []

    async def publish(*_: Any, **kwargs: Any) -> uuid.UUID:
        published.append(kwargs)
        return uuid.uuid4()

    monkeypatch.setattr(integration_events, "publish", publish)
    where = {"location": "Gate 4", "latitude": 12.0, "longitude": -61.7}
    finding = await org.failed_finding(**where)
    path = f"/findings/{finding}"
    await org.call("POST", f"{path}/work-order")
    sent = await org.db.scalar(
        select(outbox.Outbox.payload).where(
            outbox.Outbox.topic == "workorders.open",
            outbox.Outbox.organisation_id == org.id,
        )
    )
    assert sent is not None
    assert len(sent["photo_ids"]) == 1
    assert (sent["place"], sent["latitude"], sent["longitude"]) == (
        "Gate 4",
        12.0,
        -61.7,
    )
    await _hear(org, finding, "done", 1)
    await org.call("POST", f"{path}/solve", {"note": "Checked"})
    (event,) = published
    assert event["event"] == "inspections.finding_solved"
    assert event["data"].finding_id == finding
    assert event["data"].order_id == "wo_1"
    assert event["data"].order_version == 1
    assert event["data"].solved_by == org.owner.id


async def test_open_faults_of_a_persons_work_need_the_persons_key(org: Org) -> None:
    subject = {"kind": "person_work", "reference": "S-104", "name": "J. Example"}
    template = await org.template()
    first = await org.start(template, subject=subject)
    await org.answer(
        first, "surface", result="fail", photo_ids=[await org.photo()], note="Skipped"
    )
    await org.answer(first, "depth", number=1)
    known = (await org.finish(first))["findings"][0]["id"]
    path = f"/inspections/{await org.start(template, subject=subject)}"
    assert (await org.call("GET", path, by=org.viewer))["open_findings"] == []
    for reader in (org.inspector, org.owner):
        shown = (await org.call("GET", path, by=reader))["open_findings"]
        assert [f["finding_id"] for f in shown] == [known]


async def test_solving_waits_until_the_work_is_reported_done(org: Org) -> None:
    finding, path = await _asked(org)
    note = {"note": "Looks fine"}
    await org.call("POST", f"{path}/solve", note, status=409)
    await _hear(org, finding, "in_progress", 3)
    for step in ("solve", "not-solved"):
        refused = await org.call("POST", f"{path}/{step}", note, status=409)
        assert "not reported done" in refused["detail"]
    await _hear(org, finding, "done", 4, repaired_by=org.owner.id)
    await org.call("POST", f"{path}/solve", note, status=403)


async def test_late_news_still_says_who_repaired_it(org: Org) -> None:
    """The way out while no order was heard of must not hide the repairer."""
    finding, path = await _asked(org)
    old = await _request_id(org, finding)
    note = {"note": "No answer"}
    assert (await org.call("POST", f"{path}/not-solved", note))["status"] == "open"
    await _hear(org, finding, "done", 4, request_id=old, repaired_by=org.owner.id)
    told = await org.call("GET", path)
    assert (told["status"], told["work_order_id"]) == ("open", None)
    await org.call("POST", f"{path}/solve", note, status=403)


async def test_an_unanswered_request_does_not_hide_who_repaired_last(org: Org) -> None:
    finding, path = await _asked(org)
    first = await _request_id(org, finding)
    await _hear(org, finding, "done", 4, repaired_by=org.owner.id)
    note = {"note": "The fault is still there"}
    await org.call("POST", f"{path}/not-solved", note)
    # Asked again, and opened again before the second request had an answer.
    await org.call("POST", f"{path}/work-order")
    second = await _request_id(org, finding)
    assert second != first
    await org.call("POST", f"{path}/not-solved", note)
    # The first order had gone back to work: its last repairer is the one who counts.
    await _hear(org, finding, "done", 6, request_id=first, repaired_by=org.inspector.id)
    await _hear(org, finding, "cancelled", 1, request_id=second)
    assert (await org.call("GET", path))["work_order_repaired_by"] == str(
        org.inspector.id
    )


async def test_an_older_completion_cannot_replace_the_repairer_after_not_solved(
    org: Org,
) -> None:
    finding, path = await _asked(org)
    request = await _request_id(org, finding)
    await _hear(org, finding, "done", 4, repaired_by=org.owner.id)
    note = {"note": "The fault is still there"}
    await org.call("POST", f"{path}/not-solved", note)
    await _hear(
        org, finding, "done", 2, request_id=request, repaired_by=org.inspector.id
    )
    await org.call("POST", f"{path}/solve", note, status=403)
    await _hear(
        org, finding, "done", 6, request_id=request, repaired_by=org.inspector.id
    )
    assert (await org.call("GET", path))["work_order_repaired_by"] == str(
        org.inspector.id
    )


async def test_a_finding_stays_inside_what_work_orders_take(org: Org) -> None:
    finding = await org.failed_finding()
    path = f"/findings/{finding}"
    full = [str(uuid.uuid4()) for _ in range(50)]
    await org.db.execute(
        update(Finding).where(Finding.id == finding).values(photo_ids=full)
    )
    await org.db.commit()
    photo = str(await upload(org.db, org.id, org.owner))
    refused = await org.call("PATCH", path, {"photo_ids": [photo]}, status=422)
    assert "at most 50" in refused["detail"]
    await org.call("PATCH", path, {"solve_before": "2200-01-01"}, status=422)
    await org.call("PATCH", path, {"solve_before": "2199-12-31"})
    # An answer is never refused for it: the photo stays on the answer.
    row = Finding(photo_ids=full)
    execution._add_photos(row, [photo])
    assert row.photo_ids == full


async def test_text_the_database_cannot_keep_is_refused(org: Org) -> None:
    body = {"client_key": "nul", "title": "Bad\x00text", "severity": "low"}
    await org.call("POST", "/findings", body, status=422)


@pytest.mark.parametrize("note", ["Still broken", "x" * 2000])
async def test_a_repair_that_did_not_help_goes_back_to_work(
    org: Org, note: str
) -> None:
    """Through both modules: the same order, and the finding waits for new work."""
    # The worker does this at its start; the topics are not there without it.
    integration_events.install()

    async def deliver() -> None:
        await outbox.drain(
            org.db,
            only_topics={"workorders.open", f"event:inspections:{EVENT}"},
        )

    async def order() -> WorkOrder:
        [row] = await org.db.scalars(
            select(WorkOrder)
            .where(WorkOrder.source_id == finding)
            .execution_options(populate_existing=True)
        )
        return row

    async def finish() -> None:
        row = await order()
        for target in (WorkOrderStatus.IN_PROGRESS, WorkOrderStatus.DONE):
            if row.status != target.value:
                await work_orders.change_status(
                    org.db, org.id, row.id, row.version, target, actor_id=org.plain.id
                )
        await org.db.commit()
        await deliver()

    finding, path = await _asked(org)
    await deliver()
    await deliver()
    await org.db.execute(
        update(WorkOrder)
        .where(WorkOrder.source_id == finding)
        .values(status="assigned", team="Electrical")
    )
    await org.db.commit()
    await finish()
    assert (await org.call("GET", path))["awaiting_check"] is True

    await org.call("POST", f"{path}/not-solved", {"note": note})
    await org.call("POST", f"{path}/work-order")
    await deliver()
    await deliver()
    row = await order()
    assert (row.status, row.completed_by) == ("in_progress", None)
    _, lines, steps = await work_orders.details(org.db, row)
    line = next(line for line in lines if line.id == steps[-1].line_id)
    assert (steps[-1].what, steps[-1].reason) == ("sent_back", None)
    assert (line.text, line.returned, line.author_id) == (note, True, None)
    told = await org.call("GET", path)
    assert (told["status"], told["work_order_status"]) == (
        "work_ordered",
        "in_progress",
    )
    assert told["awaiting_check"] is False
    await org.call("POST", f"{path}/solve", {"note": "Checked"}, status=409)
    await finish()
    done = await org.call("POST", f"{path}/solve", {"note": "Checked"})
    assert done["status"] == "solved"


@pytest.mark.parametrize("closed", ["solve", "accept"])
async def test_a_solved_finding_does_not_hide_a_new_fault(
    org: Org, closed: str
) -> None:
    """The phone had no signal and still names the fault that was closed meanwhile."""
    known = await org.failed_finding()
    template = (await org.call("GET", "/templates"))["data"][0]["id"]
    inspection = await org.start(template)
    if closed == "solve":
        await org.call("POST", f"/findings/{known}/solve", {"note": "Filled"})
    else:
        await org.call("POST", f"/findings/{known}/accept", {"reason": "Hairline"})
    fault = {
        "result": "fail",
        "known_finding_id": known,
        "severity": "critical",
        "immediate_action": "Runway closed",
        "photo_ids": [await org.photo()],
    }
    await org.answer(inspection, "surface", **fault)
    # An urgent fault is there at once, not when the round is finished.
    [new] = (await org.call("GET", "/findings?open_only=true"))["data"]
    assert new["id"] != known
    assert (new["severity"], new["status"]) == ("critical", "open")
    await org.answer(inspection, "depth", number=1)
    done = await org.finish(inspection)
    assert [f["id"] for f in done["findings"]] == [new["id"]]


async def test_an_accepted_fault_at_the_same_level_stays_accepted(org: Org) -> None:
    known = await org.failed_finding()
    template = (await org.call("GET", "/templates"))["data"][0]["id"]
    inspection = await org.start(template)
    await org.call("POST", f"/findings/{known}/accept", {"reason": "Hairline"})
    photos = [await org.photo()]
    await org.answer(
        inspection, "surface", result="fail", known_finding_id=known, photo_ids=photos
    )
    await org.answer(inspection, "depth", number=1)
    assert (await org.finish(inspection))["findings"] == []


async def test_a_finding_solved_before_the_finish_is_raised_at_the_finish(
    org: Org,
) -> None:
    known = await org.failed_finding()
    template = (await org.call("GET", "/templates"))["data"][0]["id"]
    inspection = await org.start(template)
    photos = [await org.photo()]
    await org.answer(
        inspection, "surface", result="fail", known_finding_id=known, photo_ids=photos
    )
    await org.answer(inspection, "depth", number=1)
    await org.call("POST", f"/findings/{known}/solve", {"note": "Filled"})
    [new] = (await org.finish(inspection))["findings"]
    assert new["id"] != known


async def test_each_request_for_a_finding_has_a_higher_number(org: Org) -> None:
    finding, path = await _asked(org)
    for _ in range(2):
        await _hear(org, finding, "refused", None)
        await org.call("POST", f"{path}/work-order")
    queued = await org.db.scalars(
        select(outbox.Outbox.payload).where(outbox.Outbox.topic == "workorders.open")
    )
    numbers = [m["request_number"] for m in queued if m["source_id"] == finding]
    assert sorted(numbers) == [1, 2, 3]


async def _open_of(org: Org) -> list[str]:
    listed = await org.call("GET", "/findings?open_only=true")
    return [f["id"] for f in listed["data"]]


@pytest.mark.parametrize("other", ["by_hand", "other_point", "other_place"])
async def test_a_known_fault_is_one_of_the_same_point(org: Org, other: str) -> None:
    template = await org.template()
    photos = [await org.photo()]
    if other == "by_hand":
        body = {"client_key": "lamp", "title": "Lamp broken", "severity": "low"}
        named = (await org.call("POST", "/findings", body))["id"]
    else:
        place: dict[str, Any] = (
            {"location": "Hangar 9"} if other == "other_place" else {}
        )
        first = await org.start(template, **place)
        depth = 9 if other == "other_point" else 1
        surface = "pass" if other == "other_point" else "fail"
        await org.answer(
            first, "surface", result=surface, photo_ids=photos if depth == 1 else []
        )
        await org.answer(first, "depth", number=depth)
        named = (await org.finish(first))["findings"][0]["id"]
    inspection = await org.start(template)
    # Critical: it does not wait for the signature.
    await org.answer(
        inspection,
        "surface",
        result="fail",
        severity="critical",
        known_finding_id=named,
        photo_ids=photos,
    )
    found = await _open_of(org)
    assert len(found) == 2
    assert named in found
    await org.answer(inspection, "depth", number=1)
    (new,) = (await org.finish(inspection))["findings"]
    assert new["severity"] == "critical"
    assert sorted(await _open_of(org)) == sorted([named, new["id"]])


async def test_a_point_that_fails_again_after_its_finding_was_solved(org: Org) -> None:
    inspection = await org.start(await org.template())
    photos = [await org.photo()]
    fail: dict[str, Any] = {"result": "fail", "photo_ids": photos}
    await org.answer(inspection, "surface", key="one", raise_now=True, **fail)
    (first,) = await _open_of(org)
    await org.call("POST", f"/findings/{first}/solve", {"note": "Swept"})
    await org.answer(inspection, "surface", seen_key="one", severity="critical", **fail)
    (second,) = await _open_of(org)
    await org.answer(inspection, "depth", number=1)
    shown = (await org.finish(inspection))["findings"]
    assert {f["id"]: (f["status"], f["severity"]) for f in shown} == {
        first: ("solved", "medium"),
        second: ("open", "critical"),
    }


async def test_a_finding_solved_before_the_signature_is_not_raised_again(
    org: Org,
) -> None:
    inspection = await org.start(await org.template())
    photos = [await org.photo()]
    await org.answer(
        inspection, "surface", result="fail", raise_now=True, photo_ids=photos
    )
    (first,) = await _open_of(org)
    await org.call("POST", f"/findings/{first}/solve", {"note": "Swept"})
    await org.answer(inspection, "depth", number=1)
    assert [f["id"] for f in (await org.finish(inspection))["findings"]] == [first]


@pytest.mark.parametrize("change", [{"times": ["08:30"]}, {"active": False}])
async def test_a_round_begun_before_the_plan_changed_is_taken(
    org: Org, monkeypatch: pytest.MonkeyPatch, change: dict[str, Any]
) -> None:
    due = _local(1, time(8))
    clock = [due - timedelta(hours=1)]
    for module in (service, execution):
        monkeypatch.setattr(module, "utc_now", lambda: clock[0])
    template = await org.template()
    body = {"template_id": template, "name": "Morning", "frequency": "daily"}
    plan = await org.call("POST", "/plans", {**body, "times": ["08:00"]})
    clock[0] = due - timedelta(minutes=5)
    await org.call("PATCH", f"/plans/{plan['id']}", change)
    clock[0] = due + timedelta(hours=1)

    def sent(began: datetime | None) -> dict[str, Any]:
        said = {} if began is None else {"client_started_at": began.isoformat() + "Z"}
        return {"plan_id": plan["id"], "due_at": due.isoformat() + "Z", **said}

    # Begun after the change, or without saying when: the plan had no such round.
    await org.start(template, status=422, **sent(due + timedelta(minutes=10)))
    await org.start(template, status=422, **sent(None))
    started = await org.start(template, **sent(due - timedelta(minutes=10)))
    told = await org.call("GET", f"/inspections/{started}")
    assert datetime.fromisoformat(told["due_at"]).replace(tzinfo=None) == due
    assert told["plan_id"] == plan["id"]


@pytest.mark.parametrize(
    ("before", "now", "found"),
    [
        ({"kind": "asset", "reference": "S-104"}, {"reference": "S-104"}, 1),
        ({"kind": "asset", "reference": "S-104"}, {"reference": "S-105"}, 0),
        ({"kind": "asset", "reference": "S-104"}, {"kind": "person_work"}, 0),
        ({"kind": "vehicle"}, {}, 0),
        ({"kind": "vehicle", "name": "Mower"}, {}, 0),
        ({"kind": "place"}, {}, 1),
        ({"kind": "place"}, None, 0),
        (None, None, 1),
    ],
)
async def test_an_earlier_fault_is_of_the_same_subject(
    org: Org, before: dict[str, str] | None, now: dict[str, str] | None, found: int
) -> None:
    """``now`` changes ``before``. The same words for another kind of thing, or no
    reference at all, are about something else."""
    template = await org.template()
    first = await org.start(template, subject=before)
    await org.answer(first, "surface", result="fail", photo_ids=[await org.photo()])
    await org.answer(first, "depth", number=1)
    known = (await org.finish(first))["findings"][0]["id"]
    subject = None if now is None else {**(before or {}), **now}
    second = await org.start(template, subject=subject)
    shown = (await org.call("GET", f"/inspections/{second}"))["open_findings"]
    assert [f["finding_id"] for f in shown] == [known][:found]


async def test_findings_follow_the_rule_of_the_subject(org: Org) -> None:
    subject = {"kind": "person_work", "reference": "S-104", "name": "J. Example"}
    inspection = await org.start(
        await org.template(), subject=subject, location="Desk 4", latitude=12.5
    )
    said = "J. Example skipped it"
    where: dict[str, Any] = {"location": "Room 4", "latitude": 12.0, "longitude": -61.7}
    photos = [await org.photo()]
    for key, seen in (("one", ""), ("two", "one")):  # the first one is replaced
        await org.answer(
            inspection,
            "surface",
            key=key,
            seen_key=seen,
            result="fail",
            note=said,
            photo_ids=photos,
            immediate_action=said,
            **where,
        )
    await org.answer(inspection, "remarks", text=said)
    await org.answer(inspection, "depth", number=1)
    (finding,) = (await org.finish(inspection))["findings"]
    await org.call(
        "POST",
        f"/inspections/{inspection}/corrections",
        {"client_key": "c1", "text": said},
    )
    ordinary = await org.call(
        "POST", "/findings", {"client_key": "f", "title": "Lamp", "severity": "low"}
    )
    path, detail = f"/findings/{finding['id']}", f"/inspections/{inspection}"

    other = await make_user(org.db)
    org.db.add(
        Membership(
            id=f"mem_{uuid.uuid4().hex[:16]}",
            organisation_id=org.id,
            user_id=other.id,
            role=MembershipRole.MEMBER.value,
        )
    )
    await org.db.commit()
    await grant(org.db, org.id, other, "inspections-inspector")
    for reader in (org.viewer, other):
        shown = await org.call("GET", detail, by=reader)
        text = json.dumps({k: v for k, v in shown.items() if k != "sections"})
        assert said not in text
        assert "Room 4" not in text
        assert (shown["location"], shown["latitude"]) == (None, None)
        lists = "/today", "/inspections", "/inspections?location=desk+4"
        for path_of in lists:
            assert "Desk 4" not in json.dumps(await org.call("GET", path_of, by=reader))
        assert (await org.call("GET", lists[2], by=reader))["count"] == 0
        assert photos[0] not in text
        # What the checklist asks stays: which points failed.
        results = {a["criterion_key"]: a["result"] for a in shown["answers"]}
        assert (results["surface"], shown["result"]) == ("fail", "fail")
        assert shown["findings"] == []
        listed = await org.call("GET", "/findings", by=reader)
        assert [f["id"] for f in listed["data"]] == [ordinary["id"]]
        assert (listed["count"], listed["by_severity"]["medium"]) == (1, 0)
        await org.call("GET", path, by=reader, status=404)
    await org.call("PATCH", path, {"location": "Room 5"}, by=other, status=404)
    for reader in (org.inspector, org.owner):
        shown = await org.call("GET", detail, by=reader)
        assert shown["findings"][0]["description"] == said
        assert shown["location"] == "Desk 4"
        (row,) = (await org.call("GET", "/today", by=reader))["ad_hoc"]
        assert row["location"] == "Desk 4"
        assert shown["corrections"][0]["text"] == said
        assert (await org.call("GET", path, by=reader))["description"] == said


async def test_a_work_order_for_a_persons_work_says_what_the_checklist_says(
    org: Org,
) -> None:
    subject = {"kind": "person_work", "reference": "S-104", "name": "J. Example"}
    inspection = await org.start(await org.template(), subject=subject)
    photos = [await org.photo()]
    where: dict[str, Any] = {"location": "Room 4", "latitude": 12.0, "longitude": -61.7}
    await org.answer(
        inspection,
        "surface",
        result="fail",
        note="J. Example",
        photo_ids=photos,
        **where,
    )
    await org.answer(inspection, "depth", number=1)
    (finding,) = (await org.finish(inspection))["findings"]
    path = f"/findings/{finding['id']}"
    await org.call("PATCH", path, {"title": "J. Example again"})
    await org.call("POST", f"{path}/work-order")
    sent = await org.db.scalar(
        select(outbox.Outbox.payload).where(
            outbox.Outbox.topic == "workorders.open",
            outbox.Outbox.organisation_id == org.id,
        )
    )
    assert sent is not None
    assert sent["title"] == "Surface damaged"
    assert sent["photo_ids"] == []
    assert [sent[name] for name in ("place", "latitude", "longitude")] == [None] * 3
    assert "J. Example" not in json.dumps(sent)


@pytest.mark.parametrize("news", ["done", "refused", "cancelled"])
@pytest.mark.usefixtures("reported_work_is_current")
async def test_solving_waits_for_the_end_of_a_request_nobody_answered(
    org: Org, news: str
) -> None:
    finding, path = await _asked(org)
    old = await _request_id(org, finding)
    note = {"note": "No answer"}
    await org.call("POST", f"{path}/not-solved", note)
    await org.call("POST", f"{path}/solve", note, status=409)
    await _hear(org, finding, "in_progress", 3, request_id=old)
    await org.call("POST", f"{path}/solve", note, status=409)
    done = news == "done"
    who: dict[str, Any] = {"repaired_by": org.owner.id} if done else {}
    version = None if news == "refused" else 4
    await _hear(org, finding, news, version, request_id=old, **who)
    await org.call("POST", f"{path}/solve", note, status=403 if done else 200)


@pytest.mark.usefixtures("reported_work_is_current")
async def test_a_new_request_takes_the_place_of_one_nobody_answered(org: Org) -> None:
    finding, path = await _asked(org)
    note = {"note": "No answer"}
    await org.call("POST", f"{path}/not-solved", note)
    await org.call("POST", f"{path}/work-order")
    await _hear(org, finding, "done", 2)
    assert (await org.call("POST", f"{path}/solve", note))["status"] == "solved"


async def test_the_change_history_names_the_account_that_signed(org: Org) -> None:
    inspection = await org.start(await org.template())
    await org.answer(inspection, "surface", result="pass")
    await org.answer(inspection, "depth", number=1)
    assert (await org.finish(inspection))["signature_name"] == "A. Inspector"
    kept = await org.db.scalars(
        select(AuditEntry.changes).where(
            AuditEntry.organisation_id == org.id,
            AuditEntry.record_type == "inspection",
            AuditEntry.record_id == inspection,
        )
    )
    text = json.dumps(list(kept))
    assert str(org.inspector.id) in text
    assert "finished_by" in text
    assert "signature_name" not in text
    assert "A. Inspector" not in text


async def test_a_finish_that_waited_for_the_deletion_signs_nothing(
    org: Org, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The inspector was let in, and the account is deleted before the signature is saved."""
    inspection = await org.start(await org.template())
    await org.answer(inspection, "surface", result="pass")
    await org.answer(inspection, "depth", number=1)
    seen = await org.seen(inspection)
    inspector_id = org.inspector.id
    hold = grants.hold_accounts

    async def deleted_meanwhile(session: AsyncSession, *user_ids: uuid.UUID) -> None:
        monkeypatch.setattr(grants, "hold_accounts", hold)
        async with async_session_factory() as other:
            gone = await other.get_one(User, inspector_id)
            await auth_service.delete_user(session=other, user=gone)
        await hold(session, *user_ids)

    monkeypatch.setattr(grants, "hold_accounts", deleted_meanwhile)
    late = await org.finish(inspection, 409, seen=seen)
    assert late["detail"] == "This account has been deleted"
    row = await org.db.get_one(Inspection, inspection, populate_existing=True)
    assert (row.status, row.finished_by, row.signature_name) == (
        "in_progress",
        None,
        None,
    )


async def test_a_finish_and_the_deletion_of_the_inspector_take_turns(
    org: Org, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The deletion starts while the finish is being saved: it waits, and then takes the
    typed name away."""
    inspection = await org.start(await org.template())
    await org.answer(inspection, "surface", result="pass")
    await org.answer(inspection, "depth", number=1)
    seen = await org.seen(inspection)
    inspector_id = org.inspector.id
    deletions: list[asyncio.Task[None]] = []
    load = execution.get_inspection

    async def delete() -> None:
        async with async_session_factory() as other:
            gone = await other.get_one(User, inspector_id)
            await auth_service.delete_user(session=other, user=gone)

    async def the_deletion_starts(*args: Any, **options: Any) -> Inspection:
        if options.get("lock"):
            deletions.append(asyncio.create_task(delete()))
            await wait_until_blocked()
        return await load(*args, **options)

    monkeypatch.setattr(execution, "get_inspection", the_deletion_starts)
    await org.finish(inspection, seen=seen)
    await asyncio.wait_for(deletions[0], 20)
    row = await org.db.get_one(Inspection, inspection, populate_existing=True)
    assert (row.status, row.signature_name) == ("finished", None)
    assert row.finished_by == inspector_id


async def test_photos_of_two_people_at_one_time_both_stay(org: Org) -> None:
    inspection = await org.start(await org.template())
    fail = {"result": "fail", "raise_now": True}
    await org.answer(inspection, "surface", **fail)
    (finding,) = (await org.call("GET", "/findings"))["data"]
    theirs, ours = str(uuid.uuid4()), await org.photo()
    async with async_session_factory() as other:
        held = await other.get_one(Finding, finding["id"], with_for_update=True)
        held.photo_ids = [theirs]
        await other.flush()
        answer = asyncio.create_task(
            org.answer(inspection, "surface", **fail, photo_ids=[ours])
        )
        await wait_until_blocked()
        await other.commit()
    await asyncio.wait_for(answer, 20)
    found = await org.call("GET", f"/findings/{finding['id']}")
    assert found["photo_ids"] == [theirs, ours]
