"""The demo studio and events get new dates once the old ones have passed."""

import uuid
from datetime import timedelta

import pytest
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from scripts import seed_staging_demo as demo
from scripts.sample_data import bookings, common
from src.auth.models import User
from src.bookings import deposits, lifecycle, reminders, studio
from src.bookings.models import Booking, BookingProfile
from src.bookings.schemas import BookingStudioCreate
from src.events import reminders as event_reminders
from src.events.models import Listing, Order, OrderItem, Organiser, Ticket
from src.events.service import create_organiser
from src.organisations import service as organisations
from src.organisations.models import OrganisationApp, PlatformOrganisation
from src.outbox import Outbox, OutboxStatus
from src.payments import service as payments_service
from src.payments.models import Intent
from src.utils.datetime import utc_now
from tests.factories import make_user


async def load(db: AsyncSession) -> common.SeedResult:
    result = common.SeedResult()
    await bookings.seed(db, result)
    return result


async def count(db: AsyncSession, model: type) -> int:
    return await db.scalar(select(func.count()).select_from(model)) or 0


async def move_back(db: AsyncSession) -> None:
    """Thirty days pass."""
    past = timedelta(days=30)
    await db.execute(
        update(Booking).values(
            starts_at=Booking.starts_at - past,
            ends_at=Booking.ends_at - past,
            blocked_from=Booking.blocked_from - past,
            blocked_until=Booking.blocked_until - past,
        )
    )
    await db.execute(
        update(Listing).values(
            starts_at=Listing.starts_at - past, ends_at=Listing.ends_at - past
        )
    )
    await db.commit()


async def test_a_second_run_adds_nothing(db_async: AsyncSession) -> None:
    await load(db_async)
    before = [await count(db_async, model) for model in (Booking, Listing, Order)]
    second = await load(db_async)
    assert (second.created, second.skipped) == ([], [])
    after = [await count(db_async, model) for model in (Booking, Listing, Order)]
    assert after == before


async def test_new_dates_are_added_beside_the_old_ones(
    db_async: AsyncSession,
) -> None:
    await load(db_async)
    await move_back(db_async)
    old = set(await db_async.scalars(select(Booking.id)))
    old_events = set(await db_async.scalars(select(Listing.id)))

    result = await load(db_async)

    assert result.skipped == []
    assert old < set(await db_async.scalars(select(Booking.id)))
    assert await count(db_async, Booking) == 2 * len(demo.BOOKINGS)
    assert old_events < set(await db_async.scalars(select(Listing.id)))
    ahead = (
        select(func.count()).select_from(Listing).where(Listing.starts_at > utc_now())
    )
    assert await db_async.scalar(ahead) == len(demo.LISTINGS)
    pending = (
        select(func.count())
        .select_from(Outbox)
        .where(Outbox.status == OutboxStatus.PENDING.value)
    )
    assert await db_async.scalar(pending) == 0
    assert (await load(db_async)).created == []


async def test_an_hour_somebody_took_is_left_to_them(db_async: AsyncSession) -> None:
    await load(db_async)
    await move_back(db_async)
    now = utc_now()
    earlier = (
        await db_async.scalars(
            select(Booking).where(Booking.notes == f"{demo.NOTE_PREFIX}confirmed-1")
        )
    ).one()
    _, taken = await studio.create_booking(
        db_async,
        demo.STUDIO_ID,
        BookingStudioCreate(
            service_id=earlier.service_id,
            provider_id=earlier.provider_id,
            starts_at=demo.at(now, 1, 13, demo.PROVIDERS[0][1]),
            customer_name="A Tester",
            customer_email="tester@example.com",
        ),
        actor_user_id=None,
        now=now,
    )
    await db_async.commit()
    result = await load(db_async)
    [line] = result.skipped
    assert line.startswith("booking:confirmed-1 ")
    kept = await db_async.get(Booking, uuid.UUID(str(taken["id"])))
    assert kept is not None
    assert kept.booked_name == "A Tester"


async def test_no_job_mails_the_demo_customers_later(db_async: AsyncSession) -> None:
    await load(db_async)
    other = (
        await db_async.scalars(
            select(Booking).where(Booking.notes == f"{demo.NOTE_PREFIX}confirmed-2")
        )
    ).one()
    _, theirs = await studio.create_booking(
        db_async,
        demo.STUDIO_ID,
        BookingStudioCreate(
            service_id=other.service_id,
            provider_id=other.provider_id,
            starts_at=other.starts_at + timedelta(days=7),
            customer_name="A Tester",
            customer_email="tester@example.com",
            # Looks like one of the demo's, and is not.
            notes=f"{demo.NOTE_PREFIX}confirmed-1",
        ),
        actor_user_id=None,
        now=utc_now(),
    )
    await db_async.execute(
        update(BookingProfile).values(notify_email="studio@example.com")
    )
    created = set(await db_async.scalars(select(Outbox.id)))
    for hours in range(0, 24 * 16, 6):
        now = utc_now() + timedelta(hours=hours)
        await reminders.enqueue_due_reminders(db_async, now=now)
        await event_reminders.enqueue_due_reminders(db_async, now=now)
        await deposits.expire_unpaid(db_async, now=now)
        await lifecycle.expire_stale_requests(db_async, now=now)
    mails = select(Outbox.dedupe_key).where(
        Outbox.topic == "email.send",
        Outbox.status == OutboxStatus.PENDING.value,
        Outbox.id.not_in(created),
    )
    # A booking that a tester made themselves is still reminded.
    assert list(await db_async.scalars(mails)) == [f"booking-reminder:{theirs['id']}"]


@pytest.mark.parametrize("step", ["seed_bookings", "seed_events"])
@pytest.mark.parametrize("later", [False, True])
async def test_a_run_that_breaks_off_leaves_nothing_behind(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, step: str, later: bool
) -> None:
    """The first run, and one that adds a new set beside the old one."""
    if later:
        await load(db_async)
        await move_back(db_async)
    models = (Booking, Listing, Order)
    before = [await count(db_async, model) for model in models]
    original = getattr(demo, step)
    calls = 0

    async def stop_late(*args: object) -> None:
        nonlocal calls
        await original(*args)
        calls += 1
        # The first call makes the demo itself, the others the new set.
        if calls == (2 if later else 1):
            raise RuntimeError("stopped")

    with monkeypatch.context() as patch:
        patch.setattr(demo, step, stop_late)
        with pytest.raises(RuntimeError, match="stopped"):
            await load(db_async)
    await db_async.rollback()
    assert [await count(db_async, model) for model in models] == before

    await load(db_async)
    sets = 2 if later else 1
    assert await count(db_async, Booking) == sets * len(demo.BOOKINGS)
    assert await count(db_async, Order) == sets * len(demo.ORDERS)


async def test_a_moderator_who_withdraws_the_approval_is_respected(
    db_async: AsyncSession,
) -> None:
    await load(db_async)
    await move_back(db_async)
    organiser = (
        await db_async.scalars(
            select(Organiser).where(Organiser.slug == demo.ORGANISER_SLUG)
        )
    ).one()
    assert organiser.organisation_id is not None
    moderator = await make_user(db_async)
    await organisations.admin_set_verified(
        db_async,
        moderator,
        organiser.organisation_id,
        verified=False,
        reason="A test",
    )
    await db_async.commit()
    before = await count(db_async, Listing)

    result = await load(db_async)

    assert len(result.skipped) == 1
    assert "not approved" in result.skipped[0]
    assert await count(db_async, Listing) == before
    platform = await db_async.get(
        PlatformOrganisation, organiser.organisation_id, populate_existing=True
    )
    assert platform is not None
    assert platform.verified_at is None


async def test_no_payment_provider_is_called(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Also when somebody has connected WiPay to the demo studio."""

    async def ready(*_args: object) -> bool:
        return True

    monkeypatch.setattr(payments_service, "wipay_ready", ready)
    await load(db_async)
    assert set(await db_async.scalars(select(Intent.provider))) == {"manual"}
    assert payments_service.wipay_ready is ready


@pytest.mark.parametrize("old_names", [False, True])
async def test_the_demos_own_accounts_are_accepted(
    db_async: AsyncSession, old_names: bool
) -> None:
    """Also with the usernames they got before 5 December 2026, which staging has."""
    await load(db_async)
    if old_names:
        for key in ("moderator", "customer-cf", "customer-cg", "customer-ch"):
            await db_async.execute(
                update(User)
                .where(User.email == demo.email_for(key))
                .values(username=f"demo_{key}")
            )
        await db_async.commit()
    names = set(await db_async.scalars(select(User.username)))
    assert ("demo_customer-cf" in names) is old_names

    await bookings.check(db_async)
    result = await load(db_async)

    assert (result.created, result.skipped) == ([], [])
    assert set(await db_async.scalars(select(User.username))) == names


async def test_a_demo_account_with_another_username_is_refused(
    db_async: AsyncSession,
) -> None:
    await load(db_async)
    await db_async.execute(
        update(User)
        .where(User.email == demo.email_for("moderator"))
        .values(username="demo_mod")
    )
    await db_async.commit()
    with pytest.raises(common.SampleSeedRefusedError, match="demo-moderator@"):
        await bookings.check(db_async)


@pytest.mark.parametrize(
    ("slug", "name"),
    [
        (demo.ORGANISER_SLUG, demo.ORGANISER_NAME),
        (demo.PENDING_ORGANISER_SLUG, demo.PENDING_ORGANISER_NAME),
    ],
)
async def test_an_organiser_of_somebody_else_gets_nothing(
    db_async: AsyncSession, slug: str, name: str
) -> None:
    tester = await make_user(db_async)
    organiser = await create_organiser(db_async, tester, name=name, slug=slug, bio="")
    await db_async.commit()
    apps = select(OrganisationApp.app_key).where(
        OrganisationApp.organisation_id == organiser.organisation_id
    )
    before = set(await db_async.scalars(apps))

    with pytest.raises(common.SampleSeedRefusedError, match=name):
        await bookings.check(db_async)
    with pytest.raises(demo.DemoSeedRefusedError, match=name):
        await demo.seed_demo(db_async)

    assert set(await db_async.scalars(apps)) == before
    verified = select(PlatformOrganisation.verified_at).where(
        PlatformOrganisation.id == organiser.organisation_id
    )
    assert await db_async.scalar(verified) is None
    assert await db_async.get(PlatformOrganisation, demo.STUDIO_ID) is None


async def test_an_ended_event_without_orders_stops_nothing(
    db_async: AsyncSession,
) -> None:
    """An older version of the script broke off before the orders."""
    await load(db_async)
    await move_back(db_async)
    await db_async.execute(delete(Ticket))
    await db_async.execute(delete(OrderItem))
    await db_async.execute(delete(Order))
    await db_async.commit()

    first = await load(db_async)
    assert first.skipped == []
    assert await count(db_async, Order) == len(demo.ORDERS)
    second = await load(db_async)
    assert (second.created, second.skipped) == ([], [])


async def test_events_that_were_taken_down_are_replaced(
    db_async: AsyncSession,
) -> None:
    await load(db_async)
    await db_async.execute(update(Listing).values(status="cancelled"))
    await db_async.commit()
    result = await load(db_async)
    assert result.skipped == []
    published = select(func.count()).where(Listing.status == "published")
    assert await db_async.scalar(published) == len(demo.LISTINGS)


async def test_a_testers_booking_does_not_count_as_one_of_the_demos(
    db_async: AsyncSession,
) -> None:
    await load(db_async)
    await move_back(db_async)
    svc, provider = (
        await db_async.execute(
            select(Booking.service_id, Booking.provider_id).where(
                Booking.notes == f"{demo.NOTE_PREFIX}confirmed-2"
            )
        )
    ).one()
    now = utc_now()
    await studio.create_booking(
        db_async,
        demo.STUDIO_ID,
        BookingStudioCreate(
            service_id=svc,
            provider_id=provider,
            starts_at=demo.at(now, 20, 14, demo.PROVIDERS[1][1]),
            customer_name="A Tester",
            customer_email="tester@example.com",
            notes=f"{demo.NOTE_PREFIX}mine",
        ),
        actor_user_id=None,
        now=now,
    )
    await db_async.commit()
    await load(db_async)
    assert await count(db_async, Booking) == 2 * len(demo.BOOKINGS) + 1


@pytest.mark.parametrize("app_key", ["events", "payments"])
async def test_what_a_tester_switched_off_is_skipped(
    db_async: AsyncSession, app_key: str
) -> None:
    await load(db_async)
    await move_back(db_async)
    organisation_id = await db_async.scalar(
        select(Organiser.organisation_id).where(Organiser.slug == demo.ORGANISER_SLUG)
    )
    assert organisation_id is not None
    for owner in (organisation_id, demo.STUDIO_ID):
        await organisations.set_app_enabled(
            db_async, organisation_id=owner, app_key=app_key, enabled=False
        )
    await db_async.commit()
    before = await count(db_async, Listing)

    result = await load(db_async)

    [events] = [line for line in result.skipped if line.startswith("events:")]
    assert app_key in events
    assert await count(db_async, Listing) == before
    assert await count(db_async, Booking) == 2 * len(demo.BOOKINGS)
    without = [line for line in result.skipped if "without its deposit" in line]
    assert len(without) == (app_key == "payments")


async def test_a_studio_that_collects_deposits_itself_is_no_error(
    db_async: AsyncSession,
) -> None:
    await load(db_async)
    await move_back(db_async)
    await db_async.execute(update(BookingProfile).values(deposit_collection="business"))
    await db_async.commit()
    result = await load(db_async)
    [line] = result.skipped
    assert "without its deposit" in line
    assert await count(db_async, Booking) == 2 * len(demo.BOOKINGS)


async def test_an_account_of_somebody_else_is_refused(db_async: AsyncSession) -> None:
    await make_user(db_async, email=demo.email_for("studio"))
    with pytest.raises(common.SampleSeedRefusedError, match="demo-studio@"):
        await bookings.check(db_async)


async def test_a_studio_of_somebody_else_is_refused(db_async: AsyncSession) -> None:
    db_async.add(
        PlatformOrganisation(
            id="org_other", name="A Real Studio", slug=demo.STUDIO_SLUG, kind="client"
        )
    )
    await db_async.commit()
    with pytest.raises(common.SampleSeedRefusedError, match="A Real Studio"):
        await bookings.check(db_async)
