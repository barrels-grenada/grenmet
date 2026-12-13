"""Per-provider offers (#2054, gap 6): the pure rules, no database.

A provider can override a service's price and length (``provider_service``). The one
resolver ``offers.effective_offer`` turns the service and the link into the values a
booking uses, and the pure availability engine gives each provider slots of their own
length.
"""

import uuid
from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from src.bookings import availability, offers
from src.bookings.models import ProviderService, Service
from tests.bookings.booking_day import MONDAY
from tests.naive_time import naive_utc

GRENADA = ZoneInfo("America/Grenada")


def _service(**values: object) -> Service:
    fields: dict[str, object] = {
        "name": "Classic full set",
        "duration_min": 120,
        "price_minor": 21000,
        "buffer_before_min": 0,
        "buffer_after_min": 15,
        "deposit_minor": 0,
    }
    fields.update(values)
    return Service(**fields)


def _link(**values: object) -> ProviderService:
    return ProviderService(provider_id=uuid.uuid4(), service_id=uuid.uuid4(), **values)


def test_without_a_link_the_services_own_price_and_length_apply() -> None:
    assert offers.effective_offer(_service(), None) == offers.Offer(
        price_minor=21000, duration_min=120
    )


def test_an_override_replaces_only_the_field_it_sets() -> None:
    service = _service()

    price_only = offers.effective_offer(service, _link(price_minor=30000))
    length_only = offers.effective_offer(service, _link(duration_minutes=60))

    assert price_only == offers.Offer(price_minor=30000, duration_min=120)
    assert length_only == offers.Offer(price_minor=21000, duration_min=60)


def test_a_zero_price_is_a_real_override_not_a_missing_one() -> None:
    offer = offers.effective_offer(_service(), _link(price_minor=0))

    assert offer.price_minor == 0


def test_each_provider_gets_slots_of_their_own_length() -> None:
    day = MONDAY
    tz = GRENADA
    calendar_for = {
        "long": availability.ProviderCalendar(
            provider_id="long",
            periods=[availability.WorkingPeriod(0, time(9, 0), time(12, 0))],
            duration=timedelta(minutes=120),
        ),
        "short": availability.ProviderCalendar(
            provider_id="short",
            periods=[availability.WorkingPeriod(0, time(9, 0), time(12, 0))],
            duration=timedelta(minutes=60),
        ),
    }
    rules = availability.SlotRules(
        duration=timedelta(minutes=120),
        step=timedelta(minutes=30),
        horizon=timedelta(days=365),
    )
    now = naive_utc(2026, 11, 30, 12, 0)

    slots = availability.open_slots(
        list(calendar_for.values()),
        rules,
        first_day=day,
        last_day=day,
        tz=tz,
        now=now,
    )

    by_start = {slot.starts_at: slot for slot in slots}
    nine = datetime.combine(day, time(9, 0), tzinfo=tz).astimezone(UTC)
    nine = nine.replace(tzinfo=None)
    half_past_nine = nine + timedelta(minutes=30)
    ten = nine + timedelta(hours=1)
    half_past_ten = nine + timedelta(minutes=90)

    # 09:00 local: both fit; each provider's end follows its own length, and the
    # slot's own end is the earliest of them.
    first = by_start[nine]
    assert first.provider_ids == ["long", "short"]
    assert first.provider_ends == {
        "long": nine + timedelta(minutes=120),
        "short": nine + timedelta(minutes=60),
    }
    assert first.ends_at == nine + timedelta(minutes=60)
    # 09:30 and 10:00 local: the two-hour provider still fits before 12:00 local.
    assert by_start[half_past_nine].provider_ids == ["long", "short"]
    assert by_start[ten].provider_ids == ["long", "short"]
    # 10:30 local: the two-hour provider would end after 12:00, so only the
    # one-hour provider can take it.
    assert by_start[half_past_ten].provider_ids == ["short"]
    assert by_start[half_past_ten].provider_ends == {
        "short": half_past_ten + timedelta(minutes=60)
    }
