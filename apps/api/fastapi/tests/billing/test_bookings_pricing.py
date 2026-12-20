"""Bookings price list and calculation (#2898, ADR-0065 amendment)."""

import httpx
import pytest

from src.billing import bookings_pricing

_URL = "/api/v1/billing/public/plans/bookings"


@pytest.mark.parametrize(
    ("logins", "premium", "total"),
    [
        (1, False, 2000),
        (2, False, 3000),
        (5, False, 6000),
        (1, True, 5000),
        (2, True, 6000),
        (5, True, 9000),
    ],
)
def test_quote_totals(logins: int, premium: bool, total: int) -> None:
    q = bookings_pricing.quote(staff_logins=logins, premium=premium)
    assert q.total_minor == total
    assert q.extra_logins == logins - 1
    assert q.total_minor == q.base_minor + q.extra_logins_minor + q.premium_minor


def test_no_logins_is_refused() -> None:
    with pytest.raises(ValueError, match="at least one"):
        bookings_pricing.quote(staff_logins=0, premium=False)


@pytest.mark.usefixtures("db_async")
async def test_price_list_is_public(async_client: httpx.AsyncClient) -> None:
    resp = await async_client.get(_URL)
    assert resp.status_code == 200
    body = resp.json()
    assert body["currency"] == "XCD"
    assert body["base_monthly_minor"] == 2000
    assert body["extra_login_monthly_minor"] == 1000
    assert body["premium_monthly_minor"] == 3000
    assert body["premium_messages_included"] == 200
    assert body["quote"] is None


@pytest.mark.usefixtures("db_async")
async def test_price_list_quotes_a_team(async_client: httpx.AsyncClient) -> None:
    resp = await async_client.get(_URL, params={"staff_logins": 5, "premium": True})
    assert resp.status_code == 200
    quote = resp.json()["quote"]
    assert quote["extra_logins"] == 4
    assert quote["total_minor"] == 9000


@pytest.mark.usefixtures("db_async")
@pytest.mark.parametrize("logins", [0, 101])
async def test_quote_rejects_out_of_range_logins(
    async_client: httpx.AsyncClient, logins: int
) -> None:
    resp = await async_client.get(_URL, params={"staff_logins": logins})
    assert resp.status_code == 422


@pytest.mark.usefixtures("db_async")
async def test_hundred_logins_is_the_limit(async_client: httpx.AsyncClient) -> None:
    resp = await async_client.get(_URL, params={"staff_logins": 100})
    assert resp.status_code == 200
    assert resp.json()["quote"]["total_minor"] == 2000 + 99 * 1000


@pytest.mark.usefixtures("db_async")
async def test_fractional_logins_are_refused(async_client: httpx.AsyncClient) -> None:
    resp = await async_client.get(_URL, params={"staff_logins": 1.5})
    assert resp.status_code == 422


@pytest.mark.usefixtures("db_async")
async def test_premium_without_logins_is_refused(
    async_client: httpx.AsyncClient,
) -> None:
    resp = await async_client.get(_URL, params={"premium": True})
    assert resp.status_code == 422


@pytest.mark.usefixtures("db_async")
async def test_premium_features_are_new_features_only(
    async_client: httpx.AsyncClient,
) -> None:
    resp = await async_client.get(_URL)
    body = resp.json()
    assert body["premium_features"] == [
        "text_whatsapp_reminders",
        "full_branding",
        "locations",
        "marketing",
    ]
    for existing in ("reminders", "waitlist", "branding"):
        assert existing not in body["premium_features"]
    assert "max-age" in resp.headers["cache-control"]


@pytest.mark.usefixtures("db_async")
async def test_unbuilt_premium_features_are_not_listed_as_available(
    async_client: httpx.AsyncClient,
) -> None:
    body = (await async_client.get(_URL)).json()
    # Nothing is built yet: a feature joins the tuple only with its require_premium
    # gate, and that change updates this test.
    assert body["premium_features_available"] == []
    assert bookings_pricing.PREMIUM_FEATURES_AVAILABLE == ()
    assert set(body["premium_features_available"]) <= set(body["premium_features"])
