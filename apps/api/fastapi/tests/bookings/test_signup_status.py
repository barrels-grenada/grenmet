"""``GET /bookings/public/businesses/sign-up`` says whether self sign-up is on (#2048).

The home page and the Studio offer "Start your business" only while the switch is on;
otherwise they say Barrels staff set businesses up. The answer follows the switch and
needs no sign-in.
"""

import httpx
import pytest

from src.bookings import config as bookings_config
from src.bookings import signup

URL = "/api/v1/bookings/public/businesses/sign-up"


@pytest.mark.usefixtures("db_async")
@pytest.mark.parametrize("enabled", [True, False])
async def test_it_follows_the_switch_without_a_sign_in(
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    enabled: bool,
) -> None:
    monkeypatch.setattr(
        bookings_config.bookings_settings, "SELF_SIGNUP_ENABLED", enabled
    )

    response = await async_client.get(URL)

    assert response.status_code == 200, response.text
    assert response.json() == {"enabled": enabled, "trial_days": signup.TRIAL_DAYS}


@pytest.mark.usefixtures("db_async")
async def test_the_path_is_not_read_as_a_business_slug(
    async_client: httpx.AsyncClient,
) -> None:
    """`/public/{slug}` must not swallow it: the answer is the status, not a 404 for a
    business called "businesses"."""
    response = await async_client.get(URL)

    assert set(response.json()) == {"enabled", "trial_days"}
