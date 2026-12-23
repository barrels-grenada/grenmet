"""Real JWTs and the main database."""

import asyncio
import logging
import uuid
from dataclasses import dataclass
from datetime import time, timedelta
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
from src.organisations.models import (
    Membership,
    MembershipGrant,
    MembershipRole,
    new_grant_id,
)
from src.passes import expiry
from src.passes.models import AccessPass, VisitorPass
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
    "conditions_version": "private-version",
}
VISIT = {
    "visitor": "Private visitor",
    "company": "Private company",
    "host": "Private host",
    "escort": "Private escort",
    "hours": 2,
}
REASON = {"reason": "Private reason"}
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


def _issue(number: str) -> dict[str, str]:
    today = local_today()
    return {
        "number": number,
        "valid_from": today.isoformat(),
        "valid_to": (today + timedelta(days=40)).isoformat(),
    }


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

    async def issue(self, number: str, **changes: object) -> str:
        path = await self.submit(**changes)
        await self.post(self.manager, path + "/approve")
        row = await self.post(self.desk, path + "/issue", _issue(number))
        assert row["issued_by"] == str(self.desk.id)
        return path


async def _world(client: httpx.AsyncClient, db: AsyncSession) -> World:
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
    return World(client, org.id, *users)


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
    for user in (owner, admin, member):
        response = await async_client.get(
            API + "/levels", headers=headers_for(user, org.id)
        )
        assert response.status_code == 403
    target = await _membership(db_async, org.id, member)
    url = f"/api/v1/organisations/org/members/{target.id}/grants"
    body = {"role_key": "passes-applicant"}
    for user in (owner, admin):
        assert (
            await async_client.post(url, headers=headers_for(user, org.id), json=body)
        ).status_code == 403
    headers["X-Barrels-Organisation"] = org.id
    granted = await async_client.post(url, headers=headers, json=body)
    assert granted.status_code == 201, granted.text
    assert (
        await async_client.get(API + "/levels", headers=headers_for(member, org.id))
    ).status_code == 200
    revoke = f"/api/v1/organisations/org/grants/{granted.json()['id']}/revoke"
    assert (
        await async_client.post(revoke, headers=headers_for(owner, org.id))
    ).status_code == 403
    assert (await async_client.post(revoke, headers=headers)).status_code == 200
    assert (
        await async_client.get(API + "/levels", headers=headers_for(member, org.id))
    ).status_code == 403
    assert (await async_client.post(url, headers=headers, json=body)).status_code == 201
    # The applicant also manages an independent team. Losing applicant
    # access cannot break a grant supported by that role.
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
        await async_client.get(API + "/levels", headers=headers_for(member, org.id))
    ).status_code == 403


async def test_review_and_competing_decisions(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    for change in ({"action": "other"}, {"action": "renewal"}, {"agreed": False}):
        await w.post(w.applicant, "/applications", FORM | change, 422)
    path = await w.submit()
    await w.post(w.desk, path + "/approve", code=403)
    await _grant(db_async, w.org, w.applicant, "security-manager")
    await w.post(w.applicant, path + "/approve", code=403)
    assert (await w.post(w.applicant, "/search", {"waiting": True}))["count"] == 0
    await w.post(w.manager, path + "/return", {"reason": " "}, 422)
    await w.post(w.manager, path + "/return", REASON)
    await w.post(w.applicant, path + "/resubmit", FORM)
    await _grant(db_async, w.org, w.desk, "security-manager")
    results = await asyncio.gather(
        async_client.post(
            API + path + "/approve", headers=headers_for(w.manager, w.org)
        ),
        async_client.post(
            API + path + "/reject", headers=headers_for(w.desk, w.org), json=REASON
        ),
    )
    assert sorted(r.status_code for r in results) == [200, 409]
    await w.post(w.manager, path + "/issue", _issue("P1"), 403)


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
        "level": "Landside",
        "valid_from": _issue("P1")["valid_from"],
        "valid_to": _issue("P1")["valid_to"],
    }
    new = await a.submit(**previous)
    await a.post(a.manager, new + "/approve")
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
    edit = {"code": "landside", "label": "Public concourse", "enabled": False}
    assert (await async_client.put(url, headers=reader, json=edit)).status_code == 403
    assert (await async_client.put(url, headers=editor, json=edit)).status_code == 200
    await w.post(w.applicant, "/applications", FORM, 422)
    assert (
        await async_client.get(url, headers=headers_for(other.applicant, other.org))
    ).json() == levels
    edit["enabled"] = True
    assert (await async_client.put(url, headers=editor, json=edit)).status_code == 200
    previous = old.split("/")[-1]
    renewed = await w.issue("NEXT", action="renewal", previous_id=previous)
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
    for secret in ("Private", "5550001234", "private-version", "HIDDEN"):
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


async def test_an_approval_can_be_withdrawn_and_never_revives_a_revoked_pass(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """A renewal approved before its predecessor was revoked can no longer be issued;
    without a way out it would wait at the desk for ever."""
    w = await _world(async_client, db_async)
    old = await w.issue("P1")
    previous = old.split("/")[-1]
    new = await w.submit(action="renewal", previous_id=previous)
    await w.post(w.manager, new + "/approve")
    await w.post(w.manager, old + "/revoke", REASON)
    await w.post(w.desk, new + "/issue", _issue("P2"), 409)
    assert (await w.post(w.desk, "/search", {"waiting": True}))["count"] == 1
    # A plain refusal never overturns an approval the person has not seen.
    await w.post(w.manager, new + "/reject", REASON, 409)
    withdraw = REASON | {"withdraw_approval": True}
    refused = await w.post(w.manager, new + "/reject", withdraw)
    assert refused["status"] == "refused"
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
    await w.post(w.manager, new + "/approve")
    headers = headers_for(w.desk, w.org)
    lost, issued = await asyncio.gather(
        async_client.post(API + old + "/lost", headers=headers, json=REASON),
        async_client.post(API + new + "/issue", headers=headers, json=_issue("P2")),
    )
    assert issued.status_code == 200, issued.text
    assert lost.status_code in (200, 409)
    assert not (await w.post(w.desk, "/check", {"number": "P1"}))["valid"]
    assert (await w.post(w.desk, "/check", {"number": "P2"}))["valid"]


async def test_issue_waits_for_an_account_deletion_in_progress(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """Both lock several passes of one person. Issue takes the account lock first, so
    it queues behind the deletion instead of deadlocking, and then issues nothing."""
    w = await _world(async_client, db_async)
    old = await w.issue("P1")
    new = await w.submit(action="replacement", previous_id=old.split("/")[-1])
    await w.post(w.manager, new + "/approve")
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
    await w.post(w.manager, path + "/return", {"reason": nul}, 422)
    await w.post(w.manager, "/search", {"q": nul}, 422)
    for field in ("visitor", "company", "host", "escort"):
        await w.post(w.desk, "/visitors", VISIT | {field: nul}, 422)
    level = await async_client.put(
        API + "/levels",
        headers=headers_for(w.manager, w.org),
        json={"code": "gate", "label": nul},
    )
    assert level.status_code == 422
