"""Barrels-wide rewards summary (#2729): level and points derived on every read.

Points come from real, non-reversed actions in every app, read from the records
that already hold them. Nothing is stored, nothing is earned by opening the app,
and a payment's size does not change its points.
"""

import uuid
from datetime import date, datetime, timedelta

import httpx
import pytest
from cryptography.fernet import Fernet
from sqlalchemy import event, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service as auth_service
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.utils import create_access_token
from src.bookings import completions, lifecycle
from src.bookings.models import (
    Booking,
    BookingEvent,
    BookingStatus,
    Customer,
    Provider,
    Service,
)
from src.contacts import service as contacts_service
from src.database import async_engine
from src.events.models import Admission, Listing, Order, Organiser, Ticket, TicketTier
from src.organisations.config import organisations_settings
from src.organisations.models import Membership, MembershipRole, MembershipStatus
from src.rewards import service, sources, summary
from src.rewards.schemas import ProgramCreate
from src.rewards_gamification import service as gamification
from src.rewards_gamification.models import CheckIn
from src.utils.datetime import utc_now
from tests.events.support import SessionFactory
from tests.factories import assign_role, make_role_with_permission, make_user
from tests.naive_time import naive_utc
from tests.organisations.support import headers_for, make_org

API = "/api/v1/rewards"
APPS = ("rewards", "events", "bookings")


@pytest.fixture(autouse=True)
def secret_keys(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    keys = [Fernet.generate_key().decode()]
    monkeypatch.setattr(organisations_settings, "ORG_SECRET_ENCRYPTION_KEYS", keys)
    return keys


async def _org(db: AsyncSession, *members: tuple[User, MembershipRole]):
    return await make_org(db, f"Org {uuid.uuid4().hex[:6]}", members=members, apps=APPS)


async def _admit(
    factory: SessionFactory,
    *,
    user: User,
    organisation_id: str,
    total_minor: int = 0,
    ticket_status: str = "valid",
) -> None:
    """One ticket for ``user`` at a listing of the organisation, admitted at the door."""
    now = utc_now()
    async with factory() as db:
        suffix = uuid.uuid4().hex[:8]
        organiser = await db.scalar(
            select(Organiser).where(Organiser.organisation_id == organisation_id)
        )
        if organiser is None:
            organiser = Organiser(
                slug=f"org-{suffix}",
                name="Org",
                verified=True,
                organisation_id=organisation_id,
            )
            db.add(organiser)
            await db.flush()
        listing = Listing(
            slug=f"ev-{suffix}",
            title="Event",
            category="fete",
            parish="st-george",
            venue="Stadium",
            starts_at=now,
            ends_at=now + timedelta(hours=2),
            admission="free",
            organiser_id=organiser.id,
            status="published",
        )
        db.add(listing)
        await db.flush()
        tier = TicketTier(
            listing_id=listing.id,
            name="General",
            price_minor=total_minor,
            allocation=10,
        )
        order = Order(listing_id=listing.id, user_id=user.id, total_minor=total_minor)
        db.add_all([tier, order])
        await db.flush()
        ticket = Ticket(
            order_id=order.id,
            listing_id=listing.id,
            tier_id=tier.id,
            user_id=user.id,
            code=uuid.uuid4().hex,
            status=ticket_status,
        )
        db.add(ticket)
        await db.flush()
        db.add(
            Admission(
                ticket_id=ticket.id, listing_id=listing.id, admitted_by=uuid.uuid4()
            )
        )
        await db.commit()


async def _check_in(db: AsyncSession, user: User, organisation_id: str) -> None:
    venue = await gamification.create_venue(
        db, organisation_id=organisation_id, name=f"Venue {uuid.uuid4().hex[:6]}"
    )
    db.add(
        CheckIn(
            user_id=user.id,
            venue_id=venue.id,
            local_date=date(2026, 10, 20),
        )
    )
    await db.commit()


async def _completed_booking(
    db: AsyncSession,
    user: User,
    org_id: str,
    *,
    note: str,
    actor: User | None,
    completed_at: datetime,
) -> None:
    """A booking for ``user`` through a contact of the organisation, completed at
    ``completed_at`` with the completion note ``note``. ``actor`` is the signed-in
    staff member, or None (an API key, or the automatic closure)."""
    starts = naive_utc(2026, 10, 20, 14, 0)
    provider = Provider(organisation_id=org_id, name="Ana")
    service_row = Service(organisation_id=org_id, name="Trim", duration_min=60)
    db.add_all([provider, service_row])
    await db.flush()
    contact = await contacts_service.create_without_email(
        db, org_id, name="Client", source="test"
    )
    contact.user_id = user.id
    customer = Customer(organisation_id=org_id, contact_id=contact.id)
    db.add(customer)
    await db.flush()
    booking = Booking(
        organisation_id=org_id,
        provider_id=provider.id,
        service_id=service_row.id,
        customer_id=customer.id,
        starts_at=starts,
        ends_at=starts + timedelta(minutes=60),
        blocked_from=starts,
        blocked_until=starts + timedelta(minutes=75),
        status=BookingStatus.COMPLETED.value,
        currency="XCD",
    )
    db.add(booking)
    await db.flush()
    db.add(
        BookingEvent(
            booking_id=booking.id,
            organisation_id=org_id,
            from_status=BookingStatus.CONFIRMED.value,
            to_status=BookingStatus.COMPLETED.value,
            note=note,
            actor_user_id=actor.id if actor else None,
            created_at=completed_at,
        )
    )
    await db.commit()


async def _summary(client: httpx.AsyncClient, headers: dict[str, str]) -> dict:
    resp = await client.get(f"{API}/me/summary", headers=headers)
    assert resp.status_code == 200, resp.text
    return resp.json()


def _by_app(body: dict) -> dict[str, dict]:
    return {row["key"]: row for row in body["by_app"]}


# --- pure rules -----------------------------------------------------------------


@pytest.mark.parametrize(
    ("points", "level", "into", "band"),
    [
        (0, 1, 0, 20),
        (19, 1, 19, 20),
        (20, 2, 0, 30),
        (49, 2, 29, 30),
        (50, 3, 0, 50),
        (799, 6, 399, 400),
        (800, 7, 0, None),
        (10_000, 7, 9_200, None),
    ],
)
def test_level_boundaries(points: int, level: int, into: int, band: int | None) -> None:
    current = summary.level_for(points)
    assert current.number == level
    assert current.points_into_level == into
    assert current.points_for_next_level == band


def test_every_source_has_a_weight_and_an_app() -> None:
    for source in sources.QUALIFYING_SOURCES.values():
        assert source.points > 0, source.key
        assert source.app in summary.APPS, source.key
    assert {source.app for source in sources.QUALIFYING_SOURCES.values()} == set(
        summary.APPS
    )


def test_ledger_reads_every_source_without_a_direct_reader() -> None:
    direct = set(summary.DIRECT_READERS)
    assert direct <= set(sources.QUALIFYING_SOURCES)
    ledger = set(summary.ledger_sources())
    assert ledger == set(sources.QUALIFYING_SOURCES) - direct


# --- the route ------------------------------------------------------------------


@pytest.mark.asyncio
async def test_points_and_level_from_two_apps(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    events_db: SessionFactory,
) -> None:
    person = await make_user(db_async)
    org = await _org(db_async, (person, MembershipRole.MEMBER))
    await _admit(events_db, user=person, organisation_id=org.id)
    await _check_in(db_async, person, org.id)

    body = await _summary(async_client, headers_for(person))

    # Event admission 10 + venue check-in 5.
    assert body["points"] == 15
    assert body["level"] == 1
    assert body["level_name"] == "Newcomer"
    assert body["points_into_level"] == 15
    assert body["points_for_next_level"] == 20
    apps = _by_app(body)
    assert apps["events"] == {
        "key": "events",
        "label": "Events",
        "points": 10,
        "actions": 1,
    }
    assert apps["check-ins"]["points"] == 5
    assert apps["check-ins"]["actions"] == 1
    assert apps["bookings"] == {
        "key": "bookings",
        "label": "Bookings",
        "points": 0,
        "actions": 0,
    }
    assert [row["app"] for row in body["recent"]] == ["check-ins", "events"]
    assert {row["kind"] for row in body["recent"]} == {
        "events.admission",
        "rewards.venue_check_in",
    }


@pytest.mark.asyncio
async def test_automatic_closure_earns_and_business_completions_do(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    person = await make_user(db_async)
    owner = await make_user(db_async)
    org = await _org(
        db_async, (person, MembershipRole.MEMBER), (owner, MembershipRole.OWNER)
    )
    # The automatic closure (lifecycle) earns nothing.
    await _completed_booking(
        db_async,
        person,
        org.id,
        note=lifecycle.COMPLETED_NOTE,
        actor=None,
        completed_at=naive_utc(2026, 10, 22, 9, 0),
    )
    # A staff completion earns, at its completion time (not the 15:00 scheduled end).
    await _completed_booking(
        db_async,
        person,
        org.id,
        note=completions.BUSINESS_COMPLETED_NOTE,
        actor=owner,
        completed_at=naive_utc(2026, 10, 21, 15, 30),
    )
    # An API-key completion has no actor but is still business-marked: it earns.
    await _completed_booking(
        db_async,
        person,
        org.id,
        note=completions.BUSINESS_COMPLETED_NOTE,
        actor=None,
        completed_at=naive_utc(2026, 10, 19, 11, 0),
    )

    body = await _summary(async_client, headers_for(person))

    assert body["points"] == 20
    assert _by_app(body)["bookings"]["actions"] == 2
    booking_rows = [row for row in body["recent"] if row["app"] == "bookings"]
    assert len(booking_rows) == 2
    assert "2026-10-21" in booking_rows[0]["occurred_at"]
    assert "15:30" in booking_rows[0]["occurred_at"]


@pytest.mark.asyncio
async def test_zero_state_for_a_new_account(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    person = await make_user(db_async)

    body = await _summary(async_client, headers_for(person))

    assert body["points"] == 0
    assert body["level"] == 1
    assert body["points_into_level"] == 0
    assert body["points_for_next_level"] == 20
    assert body["recent"] == []
    assert [row["key"] for row in body["by_app"]] == list(summary.APPS)
    assert all(row["points"] == 0 and row["actions"] == 0 for row in body["by_app"])


@pytest.mark.asyncio
async def test_payment_size_does_not_change_points(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    events_db: SessionFactory,
) -> None:
    person = await make_user(db_async)
    org = await _org(db_async, (person, MembershipRole.MEMBER))
    await _admit(events_db, user=person, organisation_id=org.id, total_minor=0)
    await _admit(events_db, user=person, organisation_id=org.id, total_minor=500000)

    body = await _summary(async_client, headers_for(person))

    assert body["points"] == 20
    assert _by_app(body)["events"]["actions"] == 2


@pytest.mark.asyncio
async def test_cancelled_ticket_counts_for_nothing(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    events_db: SessionFactory,
) -> None:
    person = await make_user(db_async)
    org = await _org(db_async, (person, MembershipRole.MEMBER))
    await _admit(
        events_db,
        user=person,
        organisation_id=org.id,
        ticket_status="cancelled",
    )

    body = await _summary(async_client, headers_for(person))

    assert body["points"] == 0
    assert body["recent"] == []


@pytest.mark.asyncio
async def test_payment_counts_once_per_source_and_reversal_removes_it(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    person = await make_user(db_async)
    owner = await make_user(db_async)
    org = await _org(
        db_async, (person, MembershipRole.MEMBER), (owner, MembershipRole.OWNER)
    )
    for name in ("Card one", "Card two"):
        await service.create_program(
            db_async,
            organisation_id=org.id,
            actor=owner,
            payload=ProgramCreate(
                name=name,
                stamps_required=2,
                reward_description="A treat",
                qualifying_source_type=sources.PAYMENTS_SUCCEEDED,
            ),
        )
    await db_async.commit()
    await service.earn_for_source(
        db_async,
        account_id=person.id,
        organisation_id=org.id,
        source_type=sources.PAYMENTS_SUCCEEDED,
        source_id="pay-1",
    )
    await db_async.commit()

    body = await _summary(async_client, headers_for(person))
    assert _by_app(body)["payments"]["actions"] == 1
    assert _by_app(body)["payments"]["points"] == 5

    await service.reverse_for_source(db_async, sources.PAYMENTS_SUCCEEDED, "pay-1")
    await db_async.commit()
    body = await _summary(async_client, headers_for(person))
    assert body["points"] == 0


@pytest.mark.asyncio
async def test_activity_in_an_organisation_the_person_left_still_counts(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    events_db: SessionFactory,
) -> None:
    person = await make_user(db_async)
    org = await _org(db_async, (person, MembershipRole.MEMBER))
    await _admit(events_db, user=person, organisation_id=org.id)
    await db_async.execute(
        update(Membership)
        .where(Membership.user_id == person.id)
        .values(status=MembershipStatus.REMOVED.value)
    )
    await db_async.commit()

    body = await _summary(async_client, headers_for(person))

    assert body["points"] == 10
    assert _by_app(body)["events"]["actions"] == 1


@pytest.mark.asyncio
async def test_another_person_cannot_read_it(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    events_db: SessionFactory,
) -> None:
    mine = await make_user(db_async)
    theirs = await make_user(db_async)
    org = await _org(
        db_async, (mine, MembershipRole.MEMBER), (theirs, MembershipRole.MEMBER)
    )
    await _admit(events_db, user=mine, organisation_id=org.id)
    await _check_in(db_async, mine, org.id)

    other = await _summary(async_client, headers_for(theirs))
    own = await _summary(async_client, headers_for(mine))

    assert other["points"] == 0
    assert other["recent"] == []
    assert own["points"] == 15


@pytest.mark.asyncio
@pytest.mark.no_db_reset
async def test_summary_needs_sign_in(async_client: httpx.AsyncClient) -> None:
    resp = await async_client.get(f"{API}/me/summary")
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_an_events_app_session_is_refused_by_the_gate(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """A real Events app session for a real person. The same person's account
    token reads the summary, so the only reason for the 401 is the app gate."""
    person = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, "app.events.access")
    await assign_role(db_async, user=person, role=role)
    row, _ = await auth_service.create_session(
        session=db_async, user=person, app_name="events", enforce_approval=False
    )
    await db_async.commit()
    events_token = create_access_token(
        person.id,
        timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES),
        app="events",
        session_id=str(row.id),
    )

    refused = await async_client.get(
        f"{API}/me/summary", headers={"Authorization": f"Bearer {events_token}"}
    )
    assert refused.status_code == 401, refused.text
    assert "limited to another app" in refused.text

    allowed = await async_client.get(f"{API}/me/summary", headers=headers_for(person))
    assert allowed.status_code == 200, allowed.text


@pytest.mark.asyncio
async def test_statement_count_does_not_grow_with_activity(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    events_db: SessionFactory,
) -> None:
    person = await make_user(db_async)
    org = await _org(db_async, (person, MembershipRole.MEMBER))
    headers = headers_for(person)
    statements: list[str] = []

    def count(*args: object) -> None:
        statements.append(str(args[2]))

    async def measure() -> int:
        statements.clear()
        await _summary(async_client, headers)
        return len(statements)

    event.listen(async_engine.sync_engine, "before_cursor_execute", count)
    try:
        await _admit(events_db, user=person, organisation_id=org.id)
        one = await measure()
        for _ in range(5):
            await _admit(events_db, user=person, organisation_id=org.id)
        many = await measure()
    finally:
        event.remove(async_engine.sync_engine, "before_cursor_execute", count)

    assert one == many


@pytest.mark.asyncio
async def test_check_in_row_belongs_to_its_person(db_async: AsyncSession) -> None:
    person = await make_user(db_async)
    org = await _org(db_async, (person, MembershipRole.MEMBER))
    await _check_in(db_async, person, org.id)
    rows = (await db_async.scalars(select(CheckIn))).all()
    assert len(rows) == 1
    assert rows[0].user_id == person.id
