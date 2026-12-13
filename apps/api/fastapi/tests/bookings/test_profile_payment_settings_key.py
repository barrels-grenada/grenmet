"""The studio profile's payment and notification fields need their own key (#3424 B7).

``bookings.profile.update`` covers the public page (name, hours rules, about text,
contact details). The other fields of the same PUT steer money or customer links: the
deposit link, instructions, collection and rule, the deposit hold, payment at booking,
late fee and grace, currency, the cancellation cutoff (it decides refunds), whether a
request needs confirmation (it decides when the deposit is taken), how long a request
waits before it expires, the booking policy
(free text shown before checkout and in the confirmation mail, so it can carry payment
instructions), the manage-booking address (it receives booking tokens), the
notification address and the on/off switch, and moving an existing booking address. A
request that changes any of them needs ``bookings.payment_settings.update`` too,
compared with the stored values, so a front end that re-sends the whole profile
unchanged still works.
"""

import uuid
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import role_bundles
from tests.bookings.test_deposits import DEPOSIT_LINK
from tests.bookings.test_setup_action_keys import _grant, _setup
from tests.organisations.support import headers_for

PROFILE = "/api/v1/bookings/org/profile"
PUBLIC_BUNDLE = "bookings-profile-update"
PAYMENT_BUNDLE = "bookings-payment-settings-update"

SENSITIVE_CHANGES: dict[str, dict[str, Any]] = {
    "deposit_payment_link": {"deposit_payment_link": DEPOSIT_LINK},
    "deposit_instructions": {"deposit_instructions": "Pay by bank transfer"},
    "deposit_collection": {"deposit_collection": "business"},
    "manage_url_template": {"manage_url_template": "https://studio.test/m/{token}"},
    "notify_email": {"notify_email": "owner@example.com"},
    "enabled": {"enabled": True},
    "currency": {"currency": "USD"},
    "payment_at_booking": {"payment_at_booking": "full_price"},
    "deposit_mode": {"deposit_mode": "percent", "deposit_percent": 50},
    "deposit_percent": {"deposit_percent": 50},
    "deposit_fixed_minor": {"deposit_fixed_minor": 500},
    "deposit_min_price_minor": {"deposit_min_price_minor": 1000},
    "deposit_non_refundable": {"deposit_non_refundable": True},
    "deposit_hold_minutes": {"deposit_hold_minutes": 60},
    "late_fee_minor": {"late_fee_minor": 500},
    "late_grace_min": {"late_grace_min": 15},
    "cancel_cutoff_hours": {"cancel_cutoff_hours": 48},
    "requires_confirmation": {"requires_confirmation": True},
    "booking_policy": {"booking_policy": "Pay the rest by bank transfer"},
    "pending_expiry_hours": {"pending_expiry_hours": 48},
}


def _body(**changes: Any) -> dict[str, Any]:
    return {
        "public_slug": f"studio-{uuid.uuid4().hex[:8]}",
        "display_name": "Studio",
    } | changes


async def _put(
    client: httpx.AsyncClient, user: Any, org: Any, body: dict[str, Any]
) -> httpx.Response:
    return await client.put(PROFILE, headers=headers_for(user, org.id), json=body)


async def _studio_with_profile(
    client: httpx.AsyncClient, db: AsyncSession, **changes: Any
) -> tuple[dict[str, Any], dict[str, Any]]:
    setup = await _setup(db)
    body = _body(**changes)
    response = await _put(client, setup["admin"], setup["org"], body)
    assert response.status_code == 200, response.text
    return setup, body


def test_the_payment_settings_key_has_a_bundle_and_is_not_in_the_member_bundle() -> (
    None
):
    assert PAYMENT_BUNDLE in role_bundles.ROLE_BUNDLES
    assert (
        "bookings.payment_settings.update" in role_bundles.ROLE_BUNDLES[PAYMENT_BUNDLE]
    )
    for name in ("bookings-member", PUBLIC_BUNDLE):
        assert "bookings.payment_settings.update" not in role_bundles.ROLE_BUNDLES[name]


async def test_a_member_with_only_the_profile_key_edits_the_public_fields(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup, body = await _studio_with_profile(async_client, db_async)
    await _grant(db_async, setup["org"], setup["owner"], setup["member"], PUBLIC_BUNDLE)
    response = await _put(
        async_client,
        setup["member"],
        setup["org"],
        body | {"display_name": "Renamed", "contact_phone": "+14734401234"},
    )
    assert response.status_code == 200, response.text
    assert response.json()["display_name"] == "Renamed"


@pytest.mark.parametrize("field", list(SENSITIVE_CHANGES))
async def test_a_member_with_only_the_profile_key_cannot_change_a_payment_field(
    async_client: httpx.AsyncClient, db_async: AsyncSession, field: str
) -> None:
    setup, body = await _studio_with_profile(async_client, db_async)
    await _grant(db_async, setup["org"], setup["owner"], setup["member"], PUBLIC_BUNDLE)
    response = await _put(
        async_client, setup["member"], setup["org"], body | SENSITIVE_CHANGES[field]
    )
    assert response.status_code == 403, field
    stored = await _put(async_client, setup["admin"], setup["org"], body)
    assert stored.json().get(field) != SENSITIVE_CHANGES[field][field], field


async def test_a_member_may_resend_the_stored_payment_fields_unchanged(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup, body = await _studio_with_profile(
        async_client,
        db_async,
        deposit_payment_link=DEPOSIT_LINK,
        notify_email="owner@example.com",
        manage_url_template="https://studio.test/m/{token}",
    )
    await _grant(db_async, setup["org"], setup["owner"], setup["member"], PUBLIC_BUNDLE)
    response = await _put(
        async_client, setup["member"], setup["org"], body | {"display_name": "Again"}
    )
    assert response.status_code == 200, response.text


async def test_a_member_cannot_clear_a_stored_payment_field(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup, body = await _studio_with_profile(
        async_client, db_async, deposit_payment_link=DEPOSIT_LINK
    )
    await _grant(db_async, setup["org"], setup["owner"], setup["member"], PUBLIC_BUNDLE)
    response = await _put(
        async_client,
        setup["member"],
        setup["org"],
        body | {"deposit_payment_link": None},
    )
    assert response.status_code == 403


async def test_a_member_creating_the_profile_cannot_set_a_payment_field(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup = await _setup(db_async)
    await _grant(db_async, setup["org"], setup["owner"], setup["member"], PUBLIC_BUNDLE)
    response = await _put(
        async_client,
        setup["member"],
        setup["org"],
        _body(notify_email="owner@example.com"),
    )
    assert response.status_code == 403
    created = await _put(async_client, setup["member"], setup["org"], _body())
    assert created.status_code == 200, created.text


async def test_a_member_with_both_keys_changes_a_payment_field(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup, body = await _studio_with_profile(async_client, db_async)
    for bundle in (PUBLIC_BUNDLE, PAYMENT_BUNDLE):
        await _grant(db_async, setup["org"], setup["owner"], setup["member"], bundle)
    response = await _put(
        async_client,
        setup["member"],
        setup["org"],
        body | {"deposit_payment_link": DEPOSIT_LINK},
    )
    assert response.status_code == 200, response.text


async def test_the_payment_key_alone_does_not_edit_the_profile(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup, body = await _studio_with_profile(async_client, db_async)
    await _grant(
        db_async, setup["org"], setup["owner"], setup["member"], PAYMENT_BUNDLE
    )
    response = await _put(async_client, setup["member"], setup["org"], body)
    assert response.status_code == 403


async def test_owners_and_admins_change_a_payment_field_without_a_grant(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup, body = await _studio_with_profile(async_client, db_async)
    for who in ("owner", "admin"):
        response = await _put(
            async_client,
            setup[who],
            setup["org"],
            body | {"notify_email": f"{who}@example.com"},
        )
        assert response.status_code == 200, (who, response.text)


async def test_moving_an_existing_booking_address_needs_the_payment_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup, body = await _studio_with_profile(async_client, db_async)
    await _grant(db_async, setup["org"], setup["owner"], setup["member"], PUBLIC_BUNDLE)
    moved = body | {"public_slug": f"moved-{uuid.uuid4().hex[:8]}"}
    refused = await _put(async_client, setup["member"], setup["org"], moved)
    assert refused.status_code == 403
    await _grant(
        db_async, setup["org"], setup["owner"], setup["member"], PAYMENT_BUNDLE
    )
    allowed = await _put(async_client, setup["member"], setup["org"], moved)
    assert allowed.status_code == 200, allowed.text
    assert allowed.json()["public_slug"] == moved["public_slug"]


async def test_the_first_booking_address_stays_with_the_profile_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup = await _setup(db_async)
    await _grant(db_async, setup["org"], setup["owner"], setup["member"], PUBLIC_BUNDLE)
    created = await _put(async_client, setup["member"], setup["org"], _body())
    assert created.status_code == 200, created.text


SERVICES = "/api/v1/bookings/org/services"
SERVICES_BUNDLES = ("bookings-services-create", "bookings-services-update")


def _service(**changes: Any) -> dict[str, Any]:
    return {"name": "Cut", "duration_min": 30, "price_minor": 5000} | changes


async def _member_with_services_keys(
    db: AsyncSession, setup: dict[str, Any], *extra: str
) -> None:
    for bundle in (*SERVICES_BUNDLES, *extra):
        await _grant(db, setup["org"], setup["owner"], setup["member"], bundle)


async def test_a_services_key_alone_cannot_set_a_service_deposit(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup = await _setup(db_async)
    await _member_with_services_keys(db_async, setup)
    headers = headers_for(setup["member"], setup["org"].id)
    refused = await async_client.post(
        SERVICES, headers=headers, json=_service(deposit_minor=1000)
    )
    assert refused.status_code == 403
    priced = await async_client.post(SERVICES, headers=headers, json=_service())
    assert priced.status_code == 201, priced.text
    service_id = priced.json()["id"]
    refused = await async_client.patch(
        f"{SERVICES}/{service_id}", headers=headers, json={"deposit_minor": 1000}
    )
    assert refused.status_code == 403
    repriced = await async_client.patch(
        f"{SERVICES}/{service_id}", headers=headers, json={"price_minor": 6000}
    )
    assert repriced.status_code == 200, repriced.text
    assert repriced.json()["price_minor"] == 6000


async def test_resending_the_stored_deposit_needs_no_payment_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup = await _setup(db_async)
    created = await async_client.post(
        SERVICES,
        headers=headers_for(setup["admin"], setup["org"].id),
        json=_service(deposit_minor=1000),
    )
    assert created.status_code == 201, created.text
    await _member_with_services_keys(db_async, setup)
    same = await async_client.patch(
        f"{SERVICES}/{created.json()['id']}",
        headers=headers_for(setup["member"], setup["org"].id),
        json={"deposit_minor": 1000, "name": "Cut and finish"},
    )
    assert same.status_code == 200, same.text


async def test_both_keys_set_a_service_deposit(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup = await _setup(db_async)
    await _member_with_services_keys(db_async, setup, PAYMENT_BUNDLE)
    headers = headers_for(setup["member"], setup["org"].id)
    created = await async_client.post(
        SERVICES, headers=headers, json=_service(deposit_minor=1000)
    )
    assert created.status_code == 201, created.text
    changed = await async_client.patch(
        f"{SERVICES}/{created.json()['id']}",
        headers=headers,
        json={"deposit_minor": 2000},
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["deposit_minor"] == 2000


async def test_a_services_key_alone_cannot_turn_on_new_clients_only(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup = await _setup(db_async)
    await _member_with_services_keys(db_async, setup)
    headers = headers_for(setup["member"], setup["org"].id)
    refused = await async_client.post(
        SERVICES, headers=headers, json=_service(new_clients_only=True)
    )
    assert refused.status_code == 403
    created = await async_client.post(SERVICES, headers=headers, json=_service())
    assert created.status_code == 201, created.text
    refused = await async_client.patch(
        f"{SERVICES}/{created.json()['id']}",
        headers=headers,
        json={"new_clients_only": True},
    )
    assert refused.status_code == 403


async def test_resending_the_stored_new_clients_only_needs_no_payment_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup = await _setup(db_async)
    created = await async_client.post(
        SERVICES,
        headers=headers_for(setup["admin"], setup["org"].id),
        json=_service(new_clients_only=True),
    )
    assert created.status_code == 201, created.text
    await _member_with_services_keys(db_async, setup)
    same = await async_client.patch(
        f"{SERVICES}/{created.json()['id']}",
        headers=headers_for(setup["member"], setup["org"].id),
        json={"new_clients_only": True, "name": "Cut and finish"},
    )
    assert same.status_code == 200, same.text


async def test_both_keys_turn_on_new_clients_only(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup = await _setup(db_async)
    await _member_with_services_keys(db_async, setup, PAYMENT_BUNDLE)
    headers = headers_for(setup["member"], setup["org"].id)
    created = await async_client.post(SERVICES, headers=headers, json=_service())
    assert created.status_code == 201, created.text
    changed = await async_client.patch(
        f"{SERVICES}/{created.json()['id']}",
        headers=headers,
        json={"new_clients_only": True},
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["new_clients_only"] is True
