"""Changing the business's WiPay account needs a fresh "Confirm it's you" (#3672).

``PUT /payments/org/merchant-accounts/{provider}`` sets where the business is paid, the
most sensitive payment change, so it asks for the same proof as the Bookings payment
settings: a confirmation on the request's own session within
``AUTH_STEP_UP_MAX_AGE_MINUTES``. A recent sign-in alone does not count.
"""

import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service as auth_service
from src.auth.config import auth_settings
from src.auth.models import User
from src.organisations.models import MembershipRole, PlatformOrganisation
from src.payments import merchant_accounts
from tests.events.roles import user_with_role
from tests.organisations.support import make_org
from tests.payments import wipay_support
from tests.payments.wipay_support import WIPAY_ACCOUNT_NUMBER, WIPAY_API_KEY

pytestmark = pytest.mark.real_payment_confirmation

wipay_env = wipay_support.wipay_env
org_secret_keys = wipay_support.org_secret_keys

WIPAY = "/api/v1/payments/org/merchant-accounts/wipay"
BODY = {
    "environment": "sandbox",
    "enabled": True,
    "account_number": WIPAY_ACCOUNT_NUMBER,
    "api_key": WIPAY_API_KEY,
}


async def _admin(db: AsyncSession) -> tuple[User, PlatformOrganisation]:
    user = await user_with_role(db, "bookings-member")
    org = await make_org(
        db,
        f"Studio {uuid.uuid4().hex[:6]}",
        members=((user, MembershipRole.ADMIN),),
        apps=("bookings", "payments"),
    )
    return user, org


async def _studio_headers(
    db: AsyncSession,
    user: User,
    organisation_id: str,
    *,
    confirmed_ago: timedelta | None,
) -> dict[str, str]:
    """A Bookings Studio session signed in just now; ``confirmed_ago`` stamps its
    "Confirm it's you"."""
    db_session, _ = await auth_service.create_session(
        session=db,
        user=user,
        client_type="web",
        app_name="bookings",
        enforce_approval=False,
    )
    if confirmed_ago is not None:
        db_session.identity_confirmed_at = datetime.now(UTC) - confirmed_ago
        db.add(db_session)
        await db.commit()
    token, _ = auth_service.issue_access_token_for_user(
        user=user,
        expires_delta=auth_service.get_session_access_token_expires_delta(),
        db_session=db_session,
        app="bookings",
    )
    return {
        "Authorization": f"Bearer {token}",
        "X-Barrels-Organisation": organisation_id,
    }


@pytest.mark.usefixtures("wipay_env")
async def test_an_unconfirmed_session_cannot_change_the_wipay_account(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    admin, org = await _admin(db_async)
    # Signed in a moment ago: a recent sign-in is not the proof.
    headers = await _studio_headers(db_async, admin, org.id, confirmed_ago=None)

    response = await async_client.put(WIPAY, headers=headers, json=BODY)

    assert response.status_code == 403, response.text
    assert response.json()["code"] == "recent_sign_in_required"
    assert await merchant_accounts._row(db_async, org.id) is None


@pytest.mark.usefixtures("wipay_env")
async def test_a_stale_confirmation_cannot_change_the_wipay_account(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    admin, org = await _admin(db_async)
    window = timedelta(minutes=auth_settings.AUTH_STEP_UP_MAX_AGE_MINUTES)
    headers = await _studio_headers(
        db_async, admin, org.id, confirmed_ago=window + timedelta(minutes=1)
    )

    response = await async_client.put(WIPAY, headers=headers, json=BODY)

    assert response.status_code == 403, response.text
    assert await merchant_accounts._row(db_async, org.id) is None


@pytest.mark.usefixtures("wipay_env")
async def test_a_confirmed_session_changes_the_wipay_account(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    admin, org = await _admin(db_async)
    headers = await _studio_headers(
        db_async, admin, org.id, confirmed_ago=timedelta(minutes=1)
    )

    response = await async_client.put(WIPAY, headers=headers, json=BODY)

    assert response.status_code == 200, response.text
    assert await merchant_accounts._row(db_async, org.id) is not None
