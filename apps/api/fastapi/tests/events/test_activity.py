"""Events activity log (F7): append-only, one row per organiser/moderation mutation."""

import uuid
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.events import activity
from src.events.models import Activity, MemberProfile, Organiser
from src.utils.datetime import utc_now
from tests.events.roles import user_with_role
from tests.events.support import (
    ALEX,
    BASE,
    ActivityRow,
    SessionFactory,
    activity_rows,
    client_as,
    client_with_real_roles,
)
from tests.events.test_organiser_admin import _organiser, _payload

MANAGE = f"{BASE}/manage/listings"


async def _rows(factory: SessionFactory) -> list[ActivityRow]:
    return await activity_rows(factory)


@pytest.mark.asyncio
async def test_each_listing_mutation_writes_exactly_one_row(
    events_db: SessionFactory, db_async: AsyncSession
):
    organiser = await _organiser(events_db, db_async)
    async with client_with_real_roles(organiser) as client:
        body = _payload(status="draft")
        listing_id = (await client.post(MANAGE, json=body)).json()["id"]
        assert [row.action for row in await _rows(events_db)] == ["listing.created"]

        renamed = {**body, "title": "Harbour Lights Fete 2"}
        await client.put(f"{MANAGE}/{listing_id}", json=renamed)
        published = {**renamed, "status": "published"}
        await client.put(f"{MANAGE}/{listing_id}", json=published)
        moved = {
            **published,
            "starts_at": "2031-01-01T20:00:00Z",
            "ends_at": "2031-01-02T01:00:00Z",
        }
        await client.put(f"{MANAGE}/{listing_id}", json=moved)
        await client.put(
            f"{MANAGE}/{listing_id}", json={**moved, "status": "cancelled"}
        )
        await client.put(
            f"{MANAGE}/{listing_id}", json={**moved, "status": "cancelled"}
        )

        # Rejected saves leave no trace.
        assert (
            await client.put(f"{MANAGE}/{listing_id}", json={**moved, "tiers": []})
        ).status_code == 409

    rows = await _rows(events_db)
    assert [row.action for row in rows] == [
        "listing.created",
        "listing.updated",
        "listing.published",
        "listing.rescheduled",
        "listing.cancelled",
        "listing.updated",
    ]
    assert {row.actor_id for row in rows} == {organiser.id}
    renamed_row = rows[1]
    assert renamed_row.summary["changed"] == ["title"]
    assert renamed_row.summary["from"] == {"title": "Harbour Lights Fete"}
    assert renamed_row.summary["to"] == {"title": "Harbour Lights Fete 2"}
    assert rows[2].summary["to"] == {"status": "published"}


@pytest.mark.asyncio
async def test_history_endpoint_is_scoped_and_names_the_actor(
    events_db: SessionFactory, db_async: AsyncSession
):
    organiser = await _organiser(events_db, db_async)
    other = await _organiser(events_db, db_async, slug="other-crew")
    async with events_db() as db:
        db.add(
            MemberProfile(
                user_id=organiser.id, handle="harbour", display_name="Harbour Host"
            )
        )
        await db.commit()
    async with client_with_real_roles(organiser) as client:
        body = _payload()
        listing_id = (await client.post(MANAGE, json=body)).json()["id"]
        await client.put(f"{MANAGE}/{listing_id}", json={**body, "title": "Renamed"})
        history = await client.get(f"{BASE}/manage/{listing_id}/activity")
        assert history.status_code == 200
        entries = history.json()
        assert [entry["action"] for entry in entries] == [
            "listing.updated",
            "listing.published",
        ]
        assert entries[0]["actor_name"] == "Harbour Host"
        assert entries[0]["actor_id"] == str(organiser.id)
        assert "email" not in str(entries)
        assert (
            await client.get(f"{BASE}/manage/{uuid.uuid4()}/activity")
        ).status_code == 404
    async with client_with_real_roles(other) as client:
        assert (
            await client.get(f"{BASE}/manage/{listing_id}/activity")
        ).status_code == 404


@pytest.mark.asyncio
async def test_history_leaves_out_a_name_the_shared_rule_hides(
    events_db: SessionFactory, db_async: AsyncSession
):
    organiser = await _organiser(events_db, db_async)
    async with events_db() as db:
        db.add(
            MemberProfile(
                user_id=organiser.id, handle="harbour-host", display_name="harbour.host"
            )
        )
        await db.commit()
    async with client_with_real_roles(organiser) as client:
        listing_id = (await client.post(MANAGE, json=_payload())).json()["id"]
        history = await client.get(f"{BASE}/manage/{listing_id}/activity")
    assert history.status_code == 200, history.text
    assert {entry["actor_name"] for entry in history.json()} == {None}


@pytest.mark.asyncio
async def test_history_needs_organiser_access(
    events_db: SessionFactory, db_async: AsyncSession
):
    _ = events_db
    member = await user_with_role(db_async, "events-member")
    async with client_with_real_roles(member) as client:
        response = await client.get(f"{BASE}/manage/{uuid.uuid4()}/activity")
        assert response.status_code == 403


@pytest.mark.asyncio
async def test_organiser_requests_and_reviews_are_recorded(
    events_db: SessionFactory,
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    mfa_admin,
):
    member = await user_with_role(db_async, None)
    async with client_with_real_roles(member) as client:
        created = (
            await client.post(f"{BASE}/manage/organiser", json={"name": "Island Beats"})
        ).json()
    moderator, headers = await mfa_admin()
    url = f"{BASE}/moderation/organisers/{created['id']}"
    for verified in (True, True, False):  # the repeat changes nothing, no row
        done = await async_client.patch(
            url, json={"verified": verified}, headers=headers
        )
        assert done.status_code == 200, done.text
    rows = await _rows(events_db)
    assert [(row.action, row.actor_id) for row in rows] == [
        ("organiser.created", member.id),
        ("organiser.verified", moderator.id),
        ("organiser.unverified", moderator.id),
    ]
    assert {row.entity_id for row in rows} == {created["id"]}


@pytest.mark.asyncio
async def test_moderation_resolutions_are_recorded(
    events_db: SessionFactory, db_async: AsyncSession
):
    async with client_as(ALEX) as client:
        assert (
            await client.post(
                f"{BASE}/reports",
                json={"subject_type": "listing", "subject_id": "x", "reason": "Scam"},
            )
        ).status_code == 201
        assert (
            await client.post(
                f"{BASE}/suggestions",
                json={
                    "title": "Fish Friday",
                    "event_date": "2026-11-06",
                    "venue": "Gouyave",
                    "category": "food",
                    "parish": "st-john",
                },
            )
        ).status_code == 201
    moderator = await user_with_role(db_async, "events-moderator")
    async with client_with_real_roles(moderator) as client:
        report = (await client.get(f"{BASE}/moderation/reports")).json()[0]
        suggestion = (await client.get(f"{BASE}/moderation/suggestions")).json()[0]
        reviewed = await client.patch(
            f"{BASE}/moderation/reports/{report['id']}", json={"status": "actioned"}
        )
        assert reviewed.status_code == 200
        approved = await client.patch(
            f"{BASE}/moderation/suggestions/{suggestion['id']}",
            json={"status": "approved"},
        )
        assert approved.status_code == 200
    rows = await _rows(events_db)
    assert [(row.action, row.actor_id) for row in rows] == [
        ("report.actioned", moderator.id),
        ("suggestion.approved", moderator.id),
    ]
    assert "reason" not in str(rows[0].summary)


@pytest.mark.asyncio
async def test_new_rows_go_to_the_audit_table_not_the_legacy_one(
    events_db: SessionFactory, db_async: AsyncSession
):
    organiser = await _organiser(events_db, db_async)
    async with client_with_real_roles(organiser) as client:
        listing_id = (await client.post(MANAGE, json=_payload())).json()["id"]
    async with events_db() as db:
        legacy = (await db.scalars(select(Activity))).all()
        stored = (
            await db.scalars(
                select(AuditEntry).where(AuditEntry.entity_id == listing_id)
            )
        ).all()
    assert legacy == []
    assert [(e.entity_type, e.action, e.actor_user_id) for e in stored] == [
        ("events.listing", "published", organiser.id)
    ]


@pytest.mark.asyncio
async def test_history_reads_legacy_rows_with_new_ones(
    events_db: SessionFactory, db_async: AsyncSession
):
    organiser = await _organiser(events_db, db_async)
    async with client_with_real_roles(organiser) as client:
        body = _payload()
        listing_id = (await client.post(MANAGE, json=body)).json()["id"]
        async with events_db() as db:
            db.add(
                Activity(
                    entity_type="listing",
                    entity_id=listing_id,
                    action="listing.legacy",
                    actor_id=organiser.id,
                    summary={"changed": ["title"]},
                    created_at=utc_now() - timedelta(days=30),
                )
            )
            await db.commit()
        await client.put(f"{MANAGE}/{listing_id}", json={**body, "title": "Renamed"})
        history = (await client.get(f"{BASE}/manage/{listing_id}/activity")).json()
    assert [entry["action"] for entry in history] == [
        "listing.updated",
        "listing.published",
        "listing.legacy",
    ]


@pytest.mark.asyncio
async def test_legacy_rows_cannot_be_changed_or_deleted(
    events_db: SessionFactory, db_async: AsyncSession
):
    organiser = await _organiser(events_db, db_async)
    async with client_with_real_roles(organiser) as client:
        listing_id = (await client.post(MANAGE, json=_payload())).json()["id"]
    async with events_db() as db:
        db.add(
            Activity(
                entity_type="listing",
                entity_id=listing_id,
                action="listing.legacy",
                actor_id=organiser.id,
            )
        )
        await db.commit()
        with pytest.raises(DBAPIError, match="append-only"):
            await db.execute(text("UPDATE events.activity SET action = 'x'"))
        await db.rollback()
        with pytest.raises(DBAPIError, match="append-only"):
            await db.execute(text("DELETE FROM events.activity"))
        await db.rollback()
    assert len(await _rows(events_db)) == 1


@pytest.mark.asyncio
async def test_order_and_ticket_refunds_are_told_apart(
    events_db: SessionFactory, db_async: AsyncSession
):
    organiser = await _organiser(events_db, db_async)
    async with events_db() as db:
        row = await db.scalar(select(Organiser).limit(1))
        assert row is not None
        row.organisation_id = "org-test-01"
        await db.commit()
        organiser_id, order_id, ticket_id = row.id, uuid.uuid4(), uuid.uuid4()
        for action, summary in (
            ("order.refunded", {"order_id": str(order_id)}),
            ("ticket.refunded", {"ticket_id": str(ticket_id)}),
        ):
            await activity.record(
                db,
                actor_id=organiser.id,
                action=action,
                entity_type="listing",
                entity_id="listing-1",
                organiser_id=organiser_id,
                summary=summary,
            )
        await db.commit()
    assert [
        r.action for r in await activity_rows(events_db, action="ticket.refunded")
    ] == ["ticket.refunded"]
    assert [
        r.action for r in await activity_rows(events_db, action="order.refunded")
    ] == ["order.refunded"]
    async with events_db() as db:
        stored = (
            await db.scalars(
                select(AuditEntry)
                .where(AuditEntry.entity_id == "listing-1")
                .order_by(AuditEntry.record_type)
            )
        ).all()
    assert [
        (e.record_type, e.action, e.record_id, e.organisation_id) for e in stored
    ] == [
        ("events.order", "refunded", str(order_id), "org-test-01"),
        ("events.ticket", "refunded", str(ticket_id), "org-test-01"),
    ]
