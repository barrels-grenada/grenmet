"""Real JWTs and the main database."""

import asyncio
import logging
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, time, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.audit.models import AuditEntry
from src.auth import service as auth
from src.auth.models import User
from src.database import async_session_factory
from src.notifications.models import Notification
from src.organisations import grants, members
from src.organisations import service as org_service
from src.organisations.dependencies import OrgContext
from src.organisations.models import (
    Membership,
    MembershipGrant,
    MembershipRole,
    MembershipStatus,
    PlatformOrganisation,
    new_grant_id,
)
from src.passes import expiry, service
from src.passes.models import AccessPass, PassConditions, PassStatus, VisitorPass
from src.utils import timezones
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA, local_to_utc, local_today
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org
from tests.utils.lock_waits import wait_until_blocked

API = "/api/v1/passes/org"
FORM = {
    "applicant_name": "Private applicant",
    "company": "Private company",
    "phone": "5550001234",
    "action": "new",
    "level_code": "landside",
    "agreed": True,
    "conditions_version": "1",
}
VISIT = {
    "visitor": "Private visitor",
    "company": "Private company",
    "host": "Private host",
    "escort": "Private escort",
    "hours": 2,
}
REASON = {"reason": "Private reason"}
CONDITIONS = {"text": "Private conditions"}
pytestmark = pytest.mark.asyncio


async def _membership(db: AsyncSession, org: str, user: User) -> Membership:
    return (
        await db.scalars(
            select(Membership).where(
                Membership.organisation_id == org, Membership.user_id == user.id
            )
        )
    ).one()


async def _grant(db: AsyncSession, org: str, user: User, role: str) -> None:
    member = await _membership(db, org, user)
    db.add(
        MembershipGrant(
            id=new_grant_id(),
            membership_id=member.id,
            organisation_id=org,
            role_key=f"passes-{role}",
            granted_at=utc_now(),
        )
    )
    await db.commit()


def _day(offset: int) -> str:
    return (local_today() + timedelta(days=offset)).isoformat()


def _issue(number: str, first: int = 0) -> dict[str, str]:
    return {"number": number, "valid_from": _day(first)}


def _reject(version: int = 1) -> dict[str, Any]:
    return REASON | {"version": version}


@dataclass
class World:
    client: httpx.AsyncClient
    org: str
    applicant: User
    desk: User
    manager: User

    async def post(
        self,
        actor: User,
        path: str,
        body: dict[str, Any] | None = None,
        code: int = 200,
    ) -> dict[str, Any]:
        result = await self.client.post(
            API + path, headers=headers_for(actor, self.org), json=body
        )
        assert result.status_code == code, result.text
        data: dict[str, Any] = result.json()
        return data

    async def submit(self, **changes: object) -> str:
        row = await self.post(self.applicant, "/applications", FORM | changes, 201)
        assert row["agreed_at"]
        assert row["status"] == "submitted"
        return f"/applications/{row['id']}"

    async def approve(
        self, path: str, *, code: int = 200, last: int = 40, **changes: object
    ) -> dict[str, Any]:
        body = {"version": 1, "last_day": _day(last)} | changes
        return await self.post(self.manager, path + "/approve", body, code)

    async def issue(
        self, number: str, *, first: int = 0, last: int = 40, **changes: object
    ) -> str:
        path = await self.submit(**changes)
        await self.approve(path, last=last)
        row = await self.post(self.desk, path + "/issue", _issue(number, first))
        assert row["issued_by"] == str(self.desk.id)
        return path

    async def check(self, number: str) -> tuple[bool, str | None]:
        answer = await self.post(self.desk, "/check", {"number": number})
        assert set(answer) == {"valid", "reason", "level", "valid_from", "valid_to"}
        return answer["valid"], answer["reason"]


async def _world(
    client: httpx.AsyncClient, db: AsyncSession, *, published: bool = True
) -> World:
    users = [await make_user(db) for _ in range(3)]
    org = await make_org(
        db,
        f"Airport {uuid.uuid4().hex[:6]}",
        members=tuple((user, MembershipRole.MEMBER) for user in users),
        apps=("passes",),
    )
    for user, role in zip(
        users, ("applicant", "security-desk", "security-manager"), strict=True
    ):
        await _grant(db, org.id, user, role)
    world = World(client, org.id, *users)
    if published:
        await world.post(world.manager, "/conditions", CONDITIONS, 201)
    return world


async def test_only_explicit_roles(
    async_client: httpx.AsyncClient, db_async: AsyncSession, mfa_admin: Any
) -> None:
    owner, headers = await mfa_admin()
    other_owner = await make_user(db_async)
    admin = await make_user(db_async)
    member = await make_user(db_async)
    org = await make_org(
        db_async,
        "Airport",
        members=(
            (owner, MembershipRole.OWNER),
            (other_owner, MembershipRole.OWNER),
            (admin, MembershipRole.ADMIN),
            (member, MembershipRole.MEMBER),
        ),
        apps=("passes", "events"),
    )
    db_async.add(PassConditions(organisation_id=org.id, version=1, text="Conditions"))
    await db_async.commit()
    # Applying is not confidential: an owner or administrator can, a member needs the
    # role. The desk's and the manager's work is closed to all three.
    for user, code in ((owner, 201), (admin, 201), (member, 403)):
        applied = await async_client.post(
            API + "/applications", headers=headers_for(user, org.id), json=FORM
        )
        assert applied.status_code == code
        for path in ("/check", "/search", "/visitors"):
            closed = await async_client.post(
                API + path, headers=headers_for(user, org.id), json={"number": "P1"}
            )
            assert closed.status_code == 403
    target = await _membership(db_async, org.id, member)
    url = f"/api/v1/organisations/org/members/{target.id}/grants"
    body = {"role_key": "passes-security-desk"}
    for user in (owner, admin):
        assert (
            await async_client.post(url, headers=headers_for(user, org.id), json=body)
        ).status_code == 403
    headers["X-Barrels-Organisation"] = org.id
    granted = await async_client.post(url, headers=headers, json=body)
    assert granted.status_code == 201, granted.text
    assert (
        await async_client.get(API + "/visitors", headers=headers_for(member, org.id))
    ).status_code == 200
    revoke = f"/api/v1/organisations/org/grants/{granted.json()['id']}/revoke"
    assert (
        await async_client.post(revoke, headers=headers_for(owner, org.id))
    ).status_code == 403
    assert (await async_client.post(revoke, headers=headers)).status_code == 200
    assert (
        await async_client.get(API + "/visitors", headers=headers_for(member, org.id))
    ).status_code == 403
    assert (await async_client.post(url, headers=headers, json=body)).status_code == 201
    # The desk officer also manages an independent team. Losing the desk
    # cannot break a grant supported by that role.
    for recipient, grantor in ((member, other_owner), (admin, member)):
        unrelated = MembershipGrant(
            id=new_grant_id(),
            membership_id=(await _membership(db_async, org.id, recipient)).id,
            organisation_id=org.id,
            role_key="events-team",
            granted_by=grantor.id,
        )
        db_async.add(unrelated)
    await db_async.flush()
    await members.apply_role_change(
        db_async,
        org.id,
        (await _membership(db_async, org.id, owner)).id,
        MembershipRole.ADMIN,
        actor_id=other_owner.id,
        actor_membership_id=(await _membership(db_async, org.id, other_owner)).id,
    )
    await db_async.commit()
    await db_async.refresh(unrelated)
    assert unrelated.revoked_at is None
    assert (
        await async_client.get(API + "/visitors", headers=headers_for(member, org.id))
    ).status_code == 403


async def test_review_and_competing_decisions(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    for change in ({"action": "other"}, {"action": "renewal"}, {"agreed": False}):
        await w.post(w.applicant, "/applications", FORM | change, 422)
    path = await w.submit()
    approval = {"version": 1, "last_day": _day(40)}
    await w.post(w.desk, path + "/approve", approval, 403)
    # Nobody decides on or issues their own, whatever roles they hold.
    for role in ("security-manager", "security-desk"):
        await _grant(db_async, w.org, w.applicant, role)
    await w.post(w.applicant, path + "/approve", approval, 403)
    await w.post(w.applicant, path + "/return", _reject(), 403)
    await w.post(w.applicant, path + "/reject", _reject(), 403)
    assert (await w.post(w.applicant, "/search", {"waiting": True}))["count"] == 0
    await w.post(w.manager, path + "/return", {"reason": " ", "version": 1}, 422)
    await w.post(w.manager, path + "/return", _reject())
    corrected = await w.post(w.applicant, path + "/resubmit", FORM)
    assert corrected["version"] == 3
    # A decision on what was read before the correction counts for nothing.
    await w.approve(path, code=409)
    await w.post(w.manager, path + "/reject", _reject(1), 409)
    await _grant(db_async, w.org, w.desk, "security-manager")
    results = await asyncio.gather(
        async_client.post(
            API + path + "/approve",
            headers=headers_for(w.manager, w.org),
            json=approval | {"version": 3},
        ),
        async_client.post(
            API + path + "/reject",
            headers=headers_for(w.desk, w.org),
            json=_reject(3),
        ),
    )
    assert sorted(r.status_code for r in results) == [200, 409]
    await w.post(w.manager, path + "/issue", _issue("P1"), 403)
    own = await w.submit()
    await w.approve(own)
    await w.post(w.applicant, own + "/issue", _issue("P1"), 403)
    assert (await w.post(w.applicant, "/search", {"waiting": True}))["count"] == 0


async def test_a_correction_from_an_earlier_return_cannot_replace_a_later_one(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    path = await w.submit()
    returned = await w.post(w.manager, path + "/return", _reject())
    correction = FORM | {"version": returned["version"]}
    corrected = await w.post(w.applicant, path + "/resubmit", correction)
    later = await w.post(
        w.manager,
        path + "/return",
        {"version": corrected["version"], "reason": "Check the company name"},
    )
    await w.post(w.applicant, path + "/resubmit", correction, 409)
    current = await async_client.get(API + path, headers=headers_for(w.manager, w.org))
    assert current.json()["reason"] == "Check the company name"
    await w.post(w.applicant, path + "/resubmit", FORM | {"version": later["version"]})


async def test_two_applicants_can_only_use_their_own_pass_records(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    other = await make_user(db_async)
    await org_service.add_member(
        db_async, organisation_id=w.org, user_id=other.id, role=MembershipRole.MEMBER
    )
    await _grant(db_async, w.org, other, "applicant")
    old = (await w.issue("P1")).split("/")[-1]
    path = await w.submit()
    returned = await w.post(w.manager, path + "/return", _reject())
    await w.post(
        other,
        path + "/resubmit",
        FORM | {"version": returned["version"], "company": "Other company"},
        404,
    )
    await w.post(
        other,
        "/applications",
        FORM | {"action": "replacement", "previous_id": old},
        404,
    )
    rows = await db_async.scalars(
        select(AccessPass).where(AccessPass.organisation_id == w.org)
    )
    by_id = {str(row.id): row for row in rows}
    assert set(by_id) == {old, returned["id"]}
    assert by_id[old].status == "issued"
    correction = by_id[returned["id"]]
    assert correction.status == "changes_requested"
    assert correction.applicant_id == w.applicant.id
    assert correction.version == returned["version"]
    assert correction.company == FORM["company"]
    assert correction.reason == REASON["reason"]


async def test_isolation_search_replacement_and_number_uniqueness(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    a = await _world(async_client, db_async)
    b = await _world(async_client, db_async)
    old = await a.issue("P1")
    previous = {"action": "replacement", "previous_id": old.split("/")[-1]}
    await b.post(b.applicant, "/applications", FORM | previous, 404)
    headers = headers_for(b.manager, b.org)
    foreign = await async_client.get(API + old, headers=headers)
    missing = await async_client.get(
        API + f"/applications/{uuid.uuid4()}", headers=headers
    )
    assert foreign.status_code == missing.status_code == 404
    assert foreign.json() == missing.json()
    await b.post(b.manager, old + "/revoke", REASON, 404)
    assert (await b.post(b.manager, "/search", {}))["count"] == 0
    assert (await b.post(b.manager, "/search", {"q": "P1"}))["data"] == []
    check = await b.post(b.desk, "/check", {"number": "P1"})
    assert check == await b.post(b.desk, "/check", {"number": "UNKNOWN"})
    assert not check["valid"]
    await b.issue("P1")
    await a.post(a.applicant, "/check", {"number": "P1"}, 403)
    before = await a.post(a.desk, "/check", {"number": "P1"})
    assert before == {
        "valid": True,
        "reason": None,
        "level": "Landside",
        "valid_from": _day(0),
        "valid_to": _day(40),
    }
    new = await a.submit(**previous)
    await a.approve(new)
    await a.post(a.desk, new + "/issue", _issue("p1"), 409)
    assert (await a.post(a.desk, "/check", {"number": "P1"}))["valid"]
    await a.post(a.desk, new + "/issue", _issue("P2"))
    assert not (await a.post(a.desk, "/check", {"number": "P1"}))["valid"]
    assert (await b.post(b.desk, "/check", {"number": "P1"}))["valid"]
    await a.post(a.desk, old + "/issue", _issue("P3"), 409)
    page = await a.post(a.manager, "/search?size=1&page=2", {"q": "Private"})
    assert page["count"] == 2
    assert len(page["data"]) == 1
    due = await a.post(a.manager, "/search", {"status": "issued", "expiring_days": 40})
    assert [p["number"] for p in due["data"]] == ["P2"]


async def test_levels_are_local_and_renewal_keeps_the_previous_record(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    other = await _world(async_client, db_async)
    url = API + "/levels"
    reader = headers_for(w.applicant, w.org)
    editor = headers_for(w.manager, w.org)
    levels = (await async_client.get(url, headers=reader)).json()
    assert len(levels) == 5
    old = await w.issue("ORIGINAL")
    [shown] = [one for one in levels if one["code"] == "landside"]
    edit = {
        "code": "landside",
        "label": "Public concourse",
        "enabled": False,
        "replaces": shown,
    }
    assert (await async_client.put(url, headers=reader, json=edit)).status_code == 403
    assert (await async_client.put(url, headers=editor, json=edit)).status_code == 200
    await w.post(w.applicant, "/applications", FORM, 422)
    assert (
        await async_client.get(url, headers=headers_for(other.applicant, other.org))
    ).json() == levels
    # From a page opened before that change: it is refused, and says so.
    stale = await async_client.put(url, headers=editor, json=edit | {"label": "Mine"})
    assert stale.status_code == 409
    assert "Somebody else changed this level" in stale.json()["detail"]
    twice = await async_client.put(url, headers=editor, json=edit | {"replaces": None})
    assert twice.status_code == 409
    assert "already" in twice.json()["detail"]
    edit["enabled"] = True
    edit["replaces"] = shown | {"label": "Public concourse", "enabled": False}
    assert (await async_client.put(url, headers=editor, json=edit)).status_code == 200
    previous = old.split("/")[-1]
    renewed = await w.issue(
        "NEXT", first=41, last=400, action="renewal", previous_id=previous
    )
    details = (await async_client.get(API + renewed, headers=editor)).json()
    assert details["previous_id"] == previous
    assert details["level"] == "Public concourse"
    assert (await async_client.get(API + old, headers=editor)).json()[
        "level"
    ] == "Landside"


@pytest.mark.parametrize("action", ["lost", "revoke"])
async def test_immediate_invalidation_and_privacy(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    action: str,
    caplog: pytest.LogCaptureFixture,
) -> None:
    w = await _world(async_client, db_async)
    caplog.set_level(logging.INFO)
    path = await w.issue("HIDDEN", action="other", note="Private note")
    actor = w.manager if action == "revoke" else w.desk
    await w.post(actor, path + "/" + action, {"reason": ""}, 422)
    await w.post(actor, path + "/" + action, REASON)
    await w.post(actor, path + "/" + action, REASON, 409)
    assert not (await w.post(w.desk, "/check", {"number": "HIDDEN"}))["valid"]
    await w.post(w.desk, "/visitors", VISIT, 201)
    changes = (
        await db_async.scalars(
            select(AuditEntry.changes).where(AuditEntry.organisation_id == w.org)
        )
    ).all()
    messages = (
        await db_async.scalars(
            select(outbox.Outbox).where(outbox.Outbox.organisation_id == w.org)
        )
    ).all()
    posts = [m for m in messages if m.topic == "opslog.entry_post"]
    assert len(posts) == 1
    assert posts[0].payload["record"]["id"] == path.split("/")[-1]
    assert "status" in str(changes)
    evidence = (
        caplog.text + str(changes) + str([(m.payload, m.dedupe_key) for m in messages])
    )
    for secret in ("Private", "5550001234", "HIDDEN"):
        assert secret not in evidence


async def test_due_twice_after_downtime_and_midnight(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    path = await w.issue("P1")
    midnight = local_to_utc(local_today() + timedelta(days=41), time.min, GRENADA)
    for days, expected in ((32, 0), (30, 1), (6, 2), (6, 2), (1, 2)):
        await expiry.process(db_async, now=midnight - timedelta(days=days))
        await db_async.commit()
        notices = (
            await db_async.scalars(
                select(Notification).where(
                    Notification.recipient_user_id == w.applicant.id
                )
            )
        ).all()
        assert len(notices) == expected
        assert all("P1" not in n.body and "Private" not in n.body for n in notices)
    key = uuid.UUID(path.split("/")[-1])
    await expiry.process(db_async, now=midnight - timedelta(seconds=1))
    assert (await db_async.get_one(AccessPass, key)).status == "issued"
    await expiry.process(db_async, now=midnight)
    assert (await db_async.get_one(AccessPass, key)).status == "expired"


@pytest.mark.parametrize("path", ["/applications", "/visitors"])
async def test_concurrent_pass_creation_retries_return_one_record(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str
) -> None:
    w = await _world(async_client, db_async)
    application = path == "/applications"
    body = FORM if application else VISIT
    actor = w.applicant if application else w.desk
    headers = headers_for(actor, w.org) | {"Idempotency-Key": str(uuid.uuid4())}
    first, retry = await asyncio.gather(
        async_client.post(API + path, headers=headers, json=body),
        async_client.post(API + path, headers=headers, json=body),
    )
    assert first.status_code == retry.status_code == 201
    assert first.json()["id"] == retry.json()["id"]
    listing = "/personal-data" if application else path
    listed = await async_client.get(API + listing, headers=headers)
    assert listed.json()["count"] == 1
    changed = await async_client.post(
        API + path, headers=headers, json=body | {"company": "Another company"}
    )
    assert changed.status_code == 409


async def test_visitors_overdue_until_returned(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    other = await _world(async_client, db_async)
    visit = await w.post(w.desk, "/visitors", VISIT, 201)
    out = API + "/visitors"
    url = out + "?overdue=true"
    headers = headers_for(w.desk, w.org)
    listed = (await async_client.get(out, headers=headers)).json()
    assert [row["id"] for row in listed["data"]] == [visit["id"]]
    refused = await async_client.get(out, headers=headers_for(w.manager, w.org))
    assert refused.status_code == 403
    assert (await async_client.get(url, headers=headers)).json()["count"] == 0
    row = await db_async.get_one(VisitorPass, uuid.UUID(visit["id"]))
    assert row.valid_until - row.issued_at == timedelta(hours=2)
    row.issued_at -= timedelta(hours=3)
    row.valid_until -= timedelta(hours=3)
    await db_async.commit()
    assert (await async_client.get(url, headers=headers)).json()["count"] == 1
    foreign = await async_client.get(out, headers=headers_for(other.desk, other.org))
    assert foreign.json()["count"] == 0
    path = f"/visitors/{visit['id']}/return"
    await other.post(other.desk, path, code=404)
    assert (await w.post(w.desk, path))["returned_at"]
    assert (await async_client.get(out, headers=headers)).json()["count"] == 0


async def test_own_export_and_account_deletion(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    await w.issue("P1")
    await _grant(db_async, w.org, w.manager, "applicant")
    await w.post(w.manager, "/applications", FORM | {"phone": "5550009999"}, 201)
    export = await async_client.get(
        API + "/personal-data", headers=headers_for(w.applicant, w.org)
    )
    assert export.json()["count"] == 1
    assert "5550009999" not in export.text
    assert str(FORM["phone"]) in export.text
    await auth.delete_user(session=db_async, user=w.applicant)
    records = (
        await db_async.scalars(
            select(AccessPass).where(AccessPass.organisation_id == w.org)
        )
    ).all()
    erased = next(r for r in records if r.number == "P1")
    assert erased.status == "revoked"
    assert all(
        value is None
        for value in (
            erased.applicant_id,
            erased.phone,
            erased.applicant_name,
            erased.company,
            erased.conditions_version,
            erased.note,
            erased.reason,
        )
    )
    assert any(r.phone == "5550009999" for r in records)
    assert not (await w.post(w.desk, "/check", {"number": "P1"}))["valid"]

    filters = {"to_collect": True, "q": "P1"}
    [card] = (await w.post(w.desk, "/search", filters))["data"]
    assert card["id"] == str(erased.id)
    assert card["holder_deleted"]
    assert card["to_collect"]
    assert card["number"] == "P1"
    for field in (
        "applicant_name",
        "company",
        "phone",
        "conditions_version",
        "level",
        "level_code",
    ):
        assert card[field] == ""
    for field in ("account_name", "note", "reason", "previous_id"):
        assert card[field] is None
    assert (await w.post(w.desk, "/search", {"q": "P1"}))["count"] == 0
    assert (await w.post(w.manager, "/search", filters))["count"] == 0
    path = f"/applications/{erased.id}"
    read = await async_client.get(API + path, headers=headers_for(w.desk, w.org))
    assert read.status_code == 200
    assert read.json() == card
    read = await async_client.get(API + path, headers=headers_for(w.manager, w.org))
    assert read.status_code == 404
    back = f"/cards/{erased.id}/return"
    await w.post(w.manager, back, code=403)
    returned = await w.post(w.desk, back)
    assert returned["holder_deleted"]
    assert not returned["to_collect"]
    assert returned["status"] == "revoked"
    assert (await w.post(w.desk, "/search", filters))["count"] == 0
    await w.post(w.desk, back, code=409)


async def test_an_approval_can_be_withdrawn_and_never_revives_a_revoked_pass(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """An approval has a way out, and a revocation ends the approvals before it."""
    w = await _world(async_client, db_async)
    unwanted = await w.submit()
    await w.approve(unwanted)
    # Naming the approved version says the person has seen the approval.
    await w.post(w.manager, unwanted + "/reject", _reject(1), 409)
    refused = await w.post(w.manager, unwanted + "/reject", _reject(2))
    assert refused["status"] == "refused"
    old = await w.issue("P1")
    previous = old.split("/")[-1]
    new = await w.submit(action="renewal", previous_id=previous)
    await w.approve(new, last=50)
    assert (await w.post(w.desk, "/search", {"waiting": True}))["count"] == 1
    await w.post(w.manager, old + "/revoke", REASON)
    assert (await w.post(w.desk, "/search", {"waiting": True}))["count"] == 0
    await w.post(w.desk, new + "/issue", _issue("P2"), 409)
    for number in ("P1", "P2"):
        assert not (await w.post(w.desk, "/check", {"number": number}))["valid"]
    again = FORM | {"action": "replacement", "previous_id": previous}
    await w.post(w.applicant, "/applications", again, 409)


async def test_loss_and_replacement_at_once_leave_the_old_pass_invalid(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    old = await w.issue("P1")
    new = await w.submit(action="replacement", previous_id=old.split("/")[-1])
    await w.approve(new)
    headers = headers_for(w.desk, w.org)
    lost, issued = await asyncio.gather(
        async_client.post(API + old + "/lost", headers=headers, json=REASON),
        async_client.post(API + new + "/issue", headers=headers, json=_issue("P2")),
    )
    assert issued.status_code == 200, issued.text
    assert lost.status_code in (200, 409)
    assert not (await w.post(w.desk, "/check", {"number": "P1"}))["valid"]
    assert (await w.post(w.desk, "/check", {"number": "P2"}))["valid"]


@pytest.mark.parametrize("report_loss", [None, "before", "after"])
async def test_a_future_replacement_takes_over_at_midnight_in_grenada(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    report_loss: str | None,
) -> None:
    w = await _world(async_client, db_async)
    old = await w.issue("P1")
    new = await w.submit(action="replacement", previous_id=old.split("/")[-1])
    await w.approve(new)
    tomorrow = local_today() + timedelta(days=1)
    midnight = local_to_utc(tomorrow, time.min, GRENADA)
    if report_loss == "before":
        await w.post(w.desk, old + "/lost", REASON)
    await w.post(
        w.desk, new + "/issue", {"number": "P2", "valid_from": tomorrow.isoformat()}
    )
    if report_loss == "after":
        await w.post(w.desk, old + "/lost", REASON)

    monkeypatch.setattr(service, "utc_now", lambda: midnight - timedelta(seconds=1))
    assert await w.check("P1") == ((False, "lost") if report_loss else (True, None))
    assert await w.check("P2") == (False, None)
    monkeypatch.setattr(service, "utc_now", lambda: midnight)
    assert await w.check("P1") == (False, "lost" if report_loss else "ended")
    assert await w.check("P2") == (True, None)


@pytest.mark.parametrize("action", ["lost", "return", "revoke"])
async def test_ending_a_future_replacement_restores_the_previous_last_day(
    async_client: httpx.AsyncClient, db_async: AsyncSession, action: str
) -> None:
    w = await _world(async_client, db_async)
    old = await w.issue("P1", last=27)
    new = await w.issue(
        "P2", first=3, action="replacement", previous_id=old.split("/")[-1]
    )
    assert (await w.post(w.desk, "/check", {"number": "P1"}))["valid_to"] == _day(2)

    if action == "return":
        await w.post(w.desk, f"/cards/{new.split('/')[-1]}/return")
    else:
        actor = w.manager if action == "revoke" else w.desk
        await w.post(actor, f"{new}/{action}", REASON)

    assert (await w.post(w.desk, "/check", {"number": "P1"}))["valid_to"] == _day(27)


@pytest.mark.parametrize(
    ("action", "first", "last"), [("replacement", 3, 27), ("renewal", 28, 60)]
)
async def test_a_cancelled_replacement_leaves_room_for_another_card(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    action: str,
    first: int,
    last: int,
) -> None:
    w = await _world(async_client, db_async)
    old = (await w.issue("P1", last=27)).split("/")[-1]
    cancelled = await w.issue("P2", first=3, action="replacement", previous_id=old)
    ended = await w.post(w.desk, cancelled + "/lost", REASON)
    assert ended["cancelled_before_use_at"] is not None

    await w.issue("P3", first=first, last=last, action=action, previous_id=old)
    assert await w.check("P2") == (False, "lost")
    history = await async_client.get(
        API + cancelled, headers=headers_for(w.desk, w.org)
    )
    assert history.status_code == 200
    assert history.json()["previous_id"] == old
    assert history.json()["cancelled_before_use_at"] == ended["cancelled_before_use_at"]

    own = await async_client.get(
        API + "/personal-data", headers=headers_for(w.applicant, w.org)
    )
    assert own.status_code == 200
    cards = {row["id"]: row for row in own.json()["data"]}
    assert cards[old]["cancelled_before_use_at"] is None
    assert (
        cards[cancelled.split("/")[-1]]["cancelled_before_use_at"]
        == ended["cancelled_before_use_at"]
    )


@pytest.mark.parametrize("end_middle_first", [False, True])
async def test_future_replacements_can_be_ended_in_either_order(
    async_client: httpx.AsyncClient, db_async: AsyncSession, end_middle_first: bool
) -> None:
    w = await _world(async_client, db_async)
    old = await w.issue("P1", last=27)
    middle = await w.issue(
        "P2", first=3, last=31, action="replacement", previous_id=old.split("/")[-1]
    )
    new = await w.issue(
        "P3", first=6, action="replacement", previous_id=middle.split("/")[-1]
    )
    if end_middle_first:
        await w.post(w.desk, middle + "/lost", REASON)
        assert (await w.post(w.desk, "/check", {"number": "P1"}))["valid_to"] == _day(5)
    await w.post(w.desk, new + "/lost", REASON)
    if not end_middle_first:
        assert (await w.post(w.desk, "/check", {"number": "P2"}))["valid_to"] == _day(
            31
        )
        await w.post(w.desk, middle + "/lost", REASON)
    assert (await w.post(w.desk, "/check", {"number": "P1"}))["valid_to"] == _day(27)


async def test_cancelling_a_replacement_of_a_future_card_with_the_same_start(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    old = await w.issue("P1")
    middle = await w.issue(
        "P2", first=3, action="replacement", previous_id=old.split("/")[-1]
    )
    new = await w.issue(
        "P3", first=3, action="replacement", previous_id=middle.split("/")[-1]
    )
    await w.post(w.desk, new + "/lost", REASON)
    assert (await w.post(w.desk, "/check", {"number": "P1"}))["valid_to"] == _day(40)
    assert await w.check("P2") == (False, "replaced")


async def test_cancelling_a_same_day_replacement_frees_the_original_pass(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    old = (await w.issue("P1", last=27)).split("/")[-1]
    renewal = (
        await w.issue("P2", first=28, last=60, action="renewal", previous_id=old)
    ).split("/")[-1]
    replacement = await w.issue(
        "P3", first=28, last=60, action="replacement", previous_id=renewal
    )

    await w.post(w.desk, replacement + "/lost", REASON)
    assert (await w.post(w.desk, "/check", {"number": "P1"}))["valid_to"] == _day(27)
    assert await w.check("P2") == (False, "replaced")
    await w.issue("P4", first=28, last=60, action="renewal", previous_id=old)


@pytest.mark.parametrize(
    ("action", "third_start"),
    [("renewal", None), ("replacement", None), ("replacement", 3), ("replacement", 6)],
)
async def test_revocation_follows_this_pass_through_issued_and_replaced_cards(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    action: str,
    third_start: int | None,
) -> None:
    w = await _world(async_client, db_async)
    old = await w.issue("P1", last=2 if action == "renewal" else 27)
    middle = await w.issue("P2", first=3, action=action, previous_id=old.split("/")[-1])
    expected = {"P1": "revoked", "P2": "revoked"}
    if third_start is not None:
        await w.issue(
            "P3",
            first=third_start,
            action="replacement",
            previous_id=middle.split("/")[-1],
        )
        expected["P3"] = "revoked"
        if third_start == 3:
            expected["P2"] = "replaced"
    separate = await w.submit()
    await w.approve(separate, allow_second=True)
    await w.post(w.desk, separate + "/issue", _issue("P4"))
    await w.post(w.manager, old + "/revoke", REASON)

    listed = await w.post(w.manager, "/search", {"to_collect": True})
    assert {c["number"]: c["status"] for c in listed["data"]} == expected
    revoked = [c for c in listed["data"] if c["status"] == "revoked"]
    for card in revoked:
        assert card["reason"] == REASON["reason"]
        assert card["version"] == 4
        assert (card["cancelled_before_use_at"] is None) == (card["number"] == "P1")
    alerts = await db_async.scalars(
        select(outbox.Outbox).where(
            outbox.Outbox.organisation_id == w.org,
            outbox.Outbox.topic == "opslog.entry_post",
        )
    )
    assert sorted(a.payload["record"]["id"] for a in alerts) == sorted(
        c["id"] for c in revoked
    )
    for offset in (0, 3, 6):
        midnight = local_to_utc(
            local_today() + timedelta(days=offset), time.min, GRENADA
        )
        monkeypatch.setattr(service, "utc_now", lambda now=midnight: now)
        for number, reason in expected.items():
            assert await w.check(number) == (False, reason)
        assert await w.check("P4") == (True, None)


@pytest.mark.parametrize("state", ["expired", "replaced"])
async def test_manager_revokes_later_cards_and_keeps_the_predecessor_state(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    state: str,
) -> None:
    monkeypatch.setattr(
        timezones, "utc_now", lambda: datetime(2026, 12, 24, 12, tzinfo=UTC)
    )
    w = await _world(async_client, db_async)
    old = await w.issue("P1", last=2)
    action, first = ("renewal", 3) if state == "expired" else ("replacement", 0)
    later = await w.issue(
        "P2", first=first, action=action, previous_id=old.split("/")[-1]
    )
    if state == "expired":
        await expiry.process(db_async, now=datetime(2026, 12, 27, 4, tzinfo=UTC))
        await db_async.commit()

    headers = headers_for(w.manager, w.org)
    before = (await async_client.get(API + old, headers=headers)).json()
    assert before["status"] == state
    assert before["to_collect"]
    assert before["has_issued_successors"]
    await w.post(w.desk, old + "/revoke", REASON, 403)
    await w.post(w.manager, old + "/revoke", REASON)
    after = (await async_client.get(API + old, headers=headers)).json()
    assert after == before | {"has_issued_successors": False, "revoked_before": True}
    successor = (await async_client.get(API + later, headers=headers)).json()
    assert successor["status"] == "revoked"
    assert successor["reason"] == REASON["reason"]
    assert successor["to_collect"]
    await w.post(w.manager, old + "/revoke", REASON, 409)


@pytest.mark.parametrize("blocker", ["revoked", "expired", "started"])
async def test_ending_a_replacement_keeps_the_cut_after_expiry_revocation_or_start(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    blocker: str,
) -> None:
    w = await _world(async_client, db_async)
    old = await w.issue("P1")
    new = await w.issue(
        "P2", first=3, action="replacement", previous_id=old.split("/")[-1]
    )
    cut = _day(2)
    start = local_today() + timedelta(days=3)
    midnight = local_to_utc(start, time.min, GRENADA)
    if blocker == "revoked":
        await w.post(w.manager, old + "/revoke", REASON)
    elif blocker == "expired":
        # The worker has crossed the cutoff even if this request sees an earlier day.
        await expiry.process(db_async, now=midnight)
        await db_async.commit()
    else:
        monkeypatch.setattr(service, "local_today", lambda: start)
        monkeypatch.setattr(service, "utc_now", lambda: midnight)
    if blocker == "revoked":
        assert await w.check("P2") == (False, "revoked")
    else:
        await w.post(w.desk, new + "/lost", REASON)
    answer = await w.post(w.desk, "/check", {"number": "P1"})
    assert answer["valid_to"] == cut
    assert not answer["valid"]
    assert answer["reason"] == ("revoked" if blocker == "revoked" else "ended")


@pytest.mark.parametrize("action", ["replacement", "renewal"])
async def test_a_successor_cannot_leave_a_gap_after_a_valid_card(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    action: str,
) -> None:
    now = datetime(2026, 12, 24, 12, tzinfo=UTC)
    monkeypatch.setattr(timezones, "utc_now", lambda: now)
    monkeypatch.setattr(service, "utc_now", lambda: now.replace(tzinfo=None))
    w = await _world(async_client, db_async)
    old = await w.issue("P1", last=1)
    new = await w.submit(action=action, previous_id=old.split("/")[-1])
    await w.approve(new)
    refused = await w.post(w.desk, new + "/issue", _issue("P2", first=3), 422)
    assert "first day" in refused["detail"].lower()
    assert await w.check("P1") == (True, None)
    await w.post(w.desk, new + "/issue", _issue("P2", first=2))


async def test_issue_waits_for_an_account_deletion_in_progress(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """Both lock several passes of one person. Issue takes the account lock first, so
    it queues behind the deletion instead of deadlocking, and then issues nothing."""
    w = await _world(async_client, db_async)
    old = await w.issue("P1")
    new = await w.submit(action="replacement", previous_id=old.split("/")[-1])
    await w.approve(new)
    async with async_session_factory() as other:
        person = await grants.lock_user(other, w.applicant.id)
        issuing = asyncio.create_task(
            async_client.post(
                API + new + "/issue",
                headers=headers_for(w.desk, w.org),
                json=_issue("P2"),
            )
        )
        await wait_until_blocked()
        await auth.delete_user(session=other, user=person)
        await other.commit()
    assert (await issuing).status_code == 404
    for number in ("P1", "P2"):
        assert not (await w.post(w.desk, "/check", {"number": number}))["valid"]


async def test_approve_waits_for_what_locks_the_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """A revocation takes this lock too, so it finds the approval or comes first."""
    w = await _world(async_client, db_async)
    path = await w.submit()
    async with async_session_factory() as other:
        await grants.lock_user(other, w.applicant.id)
        approving = asyncio.create_task(w.approve(path))
        await wait_until_blocked()
        assert not approving.done()
        await other.rollback()
    await approving


async def test_revocation_invalidates_an_approval_waiting_on_the_account_lock(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    card = await w.issue("P1")
    waiting = await w.submit()
    card_id = uuid.UUID(card.rsplit("/", 1)[1])

    async with async_session_factory() as other:
        org = OrgContext(
            organisation=await other.get_one(PlatformOrganisation, w.org),
            membership=await _membership(other, w.org, w.manager),
            user=await other.get_one(User, w.manager.id),
        )
        await service.end(other, org, card_id, PassStatus.REVOKED, REASON["reason"])
        approving = asyncio.create_task(w.approve(waiting, code=409))
        await wait_until_blocked()
        await other.commit()
    await approving
    fresh = await async_client.get(API + waiting, headers=headers_for(w.manager, w.org))
    assert fresh.status_code == 200
    assert fresh.json()["revoked_before"] is True
    await w.approve(waiting, version=fresh.json()["version"])


async def test_one_reminder_when_both_thresholds_passed_during_downtime(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    await w.issue("P1")
    midnight = local_to_utc(local_today() + timedelta(days=41), time.min, GRENADA)
    for days in (6, 6, 1):
        await expiry.process(db_async, now=midnight - timedelta(days=days))
        await db_async.commit()
        notices = (
            await db_async.scalars(
                select(Notification).where(
                    Notification.recipient_user_id == w.applicant.id
                )
            )
        ).all()
        assert len(notices) == 1


async def test_text_with_a_nul_character_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """PostgreSQL cannot store NUL: refuse it with a 422, never a server error."""
    w = await _world(async_client, db_async)
    nul = "a\x00b"
    for field in ("applicant_name", "company", "phone", "note", "conditions_version"):
        await w.post(w.applicant, "/applications", FORM | {field: nul}, 422)
    path = await w.submit()
    await w.post(w.manager, path + "/return", {"reason": nul, "version": 1}, 422)
    await w.post(w.manager, "/search", {"q": nul}, 422)
    for field in ("visitor", "company", "host", "escort"):
        await w.post(w.desk, "/visitors", VISIT | {field: nul}, 422)
    level = await async_client.put(
        API + "/levels",
        headers=headers_for(w.manager, w.org),
        json={"code": "gate", "label": nul, "replaces": None},
    )
    assert level.status_code == 422


async def test_the_approver_sets_the_last_day_within_the_level_and_it_leaves_history(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    editor = headers_for(w.manager, w.org)
    levels = (await async_client.get(API + "/levels", headers=editor)).json()
    assert {level["max_months"] for level in levels} == {24}
    level = {"code": "landside", "label": "Landside", "max_months": 1}
    url = API + "/levels"
    [shown] = [one for one in levels if one["code"] == "landside"]

    async def save(body: dict[str, Any]) -> None:
        nonlocal shown
        saved = await async_client.put(
            url, headers=editor, json=body | {"replaces": shown}
        )
        assert saved.status_code == 200, saved.text
        shown = saved.json()

    for body in (level, level | {"label": "Public side"}):
        await save(body)
    path = await w.submit()
    await w.approve(path, last=-1, code=422)
    await w.approve(path, last=40, code=422)
    await w.approve(path, last=20)
    early = {"number": "P1", "valid_from": _day(-60)}
    await w.post(w.desk, path + "/issue", early, 422)
    await w.post(w.desk, path + "/issue", _issue("P1", first=21), 422)
    off = level | {"enabled": False}
    await save(off)
    await w.post(w.desk, path + "/issue", _issue("P1"), 409)
    await save(level)
    issued = await w.post(w.desk, path + "/issue", _issue("P1"))
    assert issued["valid_to"] == _day(20)

    history = f"/api/v1/audit/passes/{w.org}"
    seen = await async_client.get(history, headers=editor)
    assert seen.status_code == 200, seen.text
    assert "Public side" not in seen.text
    entries = await db_async.scalars(
        select(AuditEntry).where(
            AuditEntry.entity_id == w.org, AuditEntry.record_type == "pass_level"
        )
    )
    changes = [change for entry in entries for change in entry.changes]
    assert all(change["field"] != "code" for change in changes)
    assert any(
        change["field"] == "label" and change["old"] == change["new"] == "[redacted]"
        for change in changes
    )
    row = await _membership(db_async, w.org, w.desk)
    row.role = MembershipRole.ADMIN.value
    await db_async.commit()
    for user in (w.desk, w.applicant):
        closed = await async_client.get(history, headers=headers_for(user, w.org))
        assert closed.status_code in (403, 404)
    other = await _world(async_client, db_async)
    foreign = await async_client.get(
        history, headers=headers_for(other.manager, other.org)
    )
    assert foreign.status_code in (403, 404)
    general = await async_client.get(
        f"/api/v1/audit/platform_organisation/{w.org}",
        headers=headers_for(w.desk, w.org),
    )
    assert general.status_code == 200
    assert "access_pass" not in general.text


async def test_a_pass_of_somebody_who_left_is_invalid_at_once_and_to_collect(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    card = await w.issue("P1")
    waiting = await w.submit()
    approved = await w.submit()
    await w.approve(approved)
    collect = {"to_collect": True}
    assert (await w.post(w.desk, "/search", collect))["count"] == 0
    row = await _membership(db_async, w.org, w.applicant)
    row.status = MembershipStatus.REMOVED.value
    await db_async.commit()
    assert await w.check("P1") == (False, "left")
    listed = await w.post(w.desk, "/search", collect)
    assert [p["number"] for p in listed["data"]] == ["P1"]
    await w.approve(waiting, code=409)
    await w.post(w.desk, approved + "/issue", _issue("P2"), 409)
    await w.post(w.desk, "/cards/" + card.split("/")[-1] + "/return")
    assert await w.check("P1") == (False, "returned")
    assert (await w.post(w.desk, "/search", collect))["count"] == 0


@pytest.mark.parametrize("revoked", [False, True])
async def test_a_desk_officer_cannot_record_their_own_card_return(
    async_client: httpx.AsyncClient, db_async: AsyncSession, revoked: bool
) -> None:
    w = await _world(async_client, db_async)
    await _grant(db_async, w.org, w.applicant, "security-desk")
    card = await w.issue("P1")
    if revoked:
        await w.post(w.manager, card + "/revoke", REASON)
    hand_in = f"/cards/{card.split('/')[-1]}/return"
    refusal = await w.post(w.applicant, hand_in, code=403)
    assert refusal["detail"] == "You cannot take back your own card"
    if revoked:
        returned = await w.post(w.desk, hand_in)
        assert returned["status"] == "revoked"
        assert not returned["to_collect"]
    else:
        lost = await w.post(w.applicant, card + "/lost", REASON)
        assert lost["status"] == "lost"


async def test_an_expired_card_is_collected_and_can_be_renewed_after_its_return(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    old = (await w.issue("P1")).split("/")[-1]
    row = await db_async.get_one(AccessPass, uuid.UUID(old))
    yesterday = local_today() - timedelta(days=1)
    row.valid_from = row.valid_to = yesterday
    member = await _membership(db_async, w.org, w.applicant)
    member.status = MembershipStatus.REMOVED.value
    await db_async.commit()
    await expiry.process(db_async, now=utc_now())
    await db_async.commit()
    assert await w.check("P1") == (False, "ended")
    collect = {"to_collect": True}
    listed = await w.post(w.desk, "/search", collect)
    assert [(p["number"], p["status"]) for p in listed["data"]] == [("P1", "expired")]
    await w.post(w.desk, f"/cards/{old}/return")
    assert (await w.post(w.desk, "/search", collect))["count"] == 0

    member.status = MembershipStatus.ACTIVE.value
    await db_async.commit()
    await w.issue("P2", action="renewal", previous_id=old)
    assert await w.check("P2") == (True, None)
    # A card handed in before its last day is not renewed.
    early = (await w.issue("P3", first=41, last=60, action="new")).split("/")[-1]
    await w.post(w.desk, f"/cards/{early}/return")
    again = FORM | {"action": "renewal", "previous_id": early}
    await w.post(w.applicant, "/applications", again, 409)


async def test_one_valid_pass_for_one_person_unless_the_approver_allows_a_second(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    first = await w.issue("P1")
    second = await w.submit()
    await w.approve(second)
    await w.post(w.desk, second + "/issue", _issue("P2"), 409)
    third = await w.submit()
    assert (await w.approve(third, allow_second=True))["second_allowed"]
    await w.post(w.desk, third + "/issue", _issue("P3"))
    assert await w.check("P1") == await w.check("P3") == (True, None)
    await w.post(w.desk, "/cards/" + third.split("/")[-1] + "/return")

    changed = {"action": "change_details"}
    await w.post(w.applicant, "/applications", FORM | changed, 422)
    previous = first.split("/")[-1]
    await w.issue("P4", previous_id=previous, **changed)
    assert await w.check("P1") == (False, "replaced")
    assert await w.check("P4") == (True, None)
    # The old card can still be handed in, and nothing revives it.
    await w.post(w.desk, f"/cards/{previous}/return")
    assert await w.check("P1") == (False, "returned")


async def test_a_damaged_card_that_was_handed_in_can_be_replaced(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    previous = (await w.issue("P1")).split("/")[-1]
    await w.post(w.desk, f"/cards/{previous}/return")
    await w.issue("P2", action="replacement", previous_id=previous)
    assert await w.check("P1") == (False, "returned")
    assert await w.check("P2") == (True, None)


@pytest.mark.parametrize(
    ("action", "reason"), [("lost", "lost"), ("revoke", "revoked")]
)
async def test_the_check_names_one_reason(
    async_client: httpx.AsyncClient, db_async: AsyncSession, action: str, reason: str
) -> None:
    w = await _world(async_client, db_async)
    path = await w.issue("P1")
    actor = w.manager if action == "revoke" else w.desk
    await w.post(actor, f"{path}/{action}", REASON)
    assert await w.check("P1") == (False, reason)
    assert await w.check("UNKNOWN") == (False, None)


async def test_each_reader_sees_what_is_meant_for_them(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    w.applicant.first_name, w.applicant.last_name = "Ada", "Stone"
    db_async.add(w.applicant)
    await db_async.commit()
    path = await w.submit(note="Private note")
    await w.post(w.manager, path + "/reject", _reject())
    await w.issue("P1")

    desk = await w.post(w.desk, "/search", {})
    assert {(p["note"], p["reason"]) for p in desk["data"]} == {(None, None)}
    assert not any(p["mine"] for p in desk["data"])
    one = await async_client.get(API + path, headers=headers_for(w.desk, w.org))
    assert (one.json()["note"], one.json()["reason"]) == (None, None)
    manager = await w.post(w.manager, "/search", {"status": "refused"})
    [refused] = manager["data"]
    assert (refused["note"], refused["reason"]) == ("Private note", "Private reason")
    assert refused["account_name"] == "Ada Stone"
    assert refused["applicant_name"] == FORM["applicant_name"]
    mine = await async_client.get(
        API + "/personal-data", headers=headers_for(w.applicant, w.org)
    )
    assert all(p["mine"] and p["issued_by"] is None for p in mine.json()["data"])
    assert str(w.desk.id) not in mine.text
    assert "Private reason" in mine.text


@pytest.mark.parametrize("gap", [False, True])
async def test_a_renewal_suppresses_the_reminder_only_with_continuous_access(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    gap: bool,
) -> None:
    monkeypatch.setattr(
        timezones, "utc_now", lambda: datetime(2026, 12, 24, 12, tzinfo=UTC)
    )
    w = await _world(async_client, db_async)
    old = (await w.issue("P1")).split("/")[-1]
    new = await w.issue("P2", first=41, last=400, action="renewal", previous_id=old)
    if gap:
        card = await db_async.get_one(AccessPass, uuid.UUID(new.split("/")[-1]))
        card.valid_from = local_today() + timedelta(days=45)
        await db_async.commit()
    midnight = local_to_utc(local_today() + timedelta(days=41), time.min, GRENADA)
    await expiry.process(db_async, now=midnight - timedelta(days=6))
    await db_async.commit()
    notices = await db_async.scalars(
        select(Notification).where(Notification.recipient_user_id == w.applicant.id)
    )
    assert [notice.entity_id for notice in notices] == ([old] if gap else [])
    await expiry.process(db_async, now=midnight)
    assert (await db_async.get_one(AccessPass, uuid.UUID(old))).status == "expired"


async def test_expiry_reminds_for_a_card_restored_after_cancellation(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    old = (await w.issue("P1", last=27)).split("/")[-1]
    replacement = await w.issue("P2", first=3, action="replacement", previous_id=old)
    await w.post(w.desk, replacement + "/lost", REASON)

    await expiry.process(db_async, now=utc_now())
    notice = await db_async.scalar(
        select(Notification).where(Notification.recipient_user_id == w.applicant.id)
    )
    assert notice is not None
    assert notice.entity_id == old


async def test_a_renewal_waits_until_it_can_outlast_the_present_pass(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        timezones, "utc_now", lambda: datetime(2026, 12, 24, 12, tzinfo=UTC)
    )
    w = await _world(async_client, db_async)
    longest = service._months_after(local_today(), 24)
    days = (longest - local_today()).days
    present = await w.issue("LONG", last=days)
    renewal = FORM | {"action": "renewal", "previous_id": present.split("/")[-1]}
    refused = await w.post(w.applicant, "/applications", renewal, 409)
    first = local_today() + timedelta(days=1)
    while service._months_after(first, 24) <= longest:  # 28 February of a leap year
        first += timedelta(days=1)
    assert f"You can ask for the renewal from {first:%-d %B %Y}" in refused["detail"]
    # A replacement ends the present card, so it needs no later day.
    await w.post(w.applicant, "/applications", renewal | {"action": "replacement"}, 201)

    row = await db_async.get_one(AccessPass, uuid.UUID(present.split("/")[-1]))
    row.valid_to = longest - timedelta(days=40)
    await db_async.commit()
    asked = await w.post(w.applicant, "/applications", renewal, 201)
    path = f"/applications/{asked['id']}"
    early = await w.approve(path, last=days - 40, code=422)
    assert "Choose a later last day" in early["detail"]
    await w.approve(path, last=days)
