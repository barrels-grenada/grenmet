"""The code email's Continue link and the newsletter at sign-in (#3976, ADR-0086).

One front door: email, 6-digit code, account made at verify. The link is a second
way to finish the same challenge: single use, ten minutes, only for the browser that
started it (the website newsletter box sends no sign-in link at all). Ticking the newsletter box confirms the list when the mailbox is proven.
"""

from datetime import timedelta
from urllib.parse import parse_qs, urlparse

import pytest
from sqlalchemy import func, select

from src.auth import app_service
from src.auth.models import Session, User
from src.auth.modern_models import AuthChallenge
from src.email_config import email_settings
from src.exceptions import AppException
from src.subscriptions.models import ListSubscription, SubscriptionStatus
from src.utils.datetime import utc_now
from tests.auth.agreed import AGREED
from tests.factories import make_user

pytestmark = pytest.mark.usefixtures("db_async")

BASE = "/api/v1/auth"
EMAIL = "link.person@example.com"
CODE = "123456"
NONCE = "n" * 43
OTHER_NONCE = "o" * 43


@pytest.fixture(autouse=True)
def mail(monkeypatch):
    sent: list[dict] = []
    monkeypatch.setattr(app_service, "new_code", lambda: CODE)
    monkeypatch.setattr(
        type(email_settings), "EMAILS_ENABLED", property(lambda _self: True)
    )

    def record(**kwargs):
        sent.append(kwargs)

    monkeypatch.setattr(app_service, "_schedule_code_email", record)
    return sent


@pytest.fixture(autouse=True)
def news(monkeypatch):
    sent: list[dict] = []
    monkeypatch.setattr(
        app_service, "_schedule_newsletter_email", lambda **kwargs: sent.append(kwargs)
    )
    return sent


def token_of(message: dict) -> str:
    return parse_qs(urlparse(message["link"]).query)["token"][0]


async def start(async_client, email=EMAIL, **extra):
    return await async_client.post(
        f"{BASE}/email-code/start",
        json={"email": email, **AGREED, "browser_nonce": NONCE, **extra},
    )


async def use_link(async_client, token, nonce=NONCE, **extra):
    body = {"token": token, **extra}
    if nonce is not None:
        body["browser_nonce"] = nonce
    return await async_client.post(f"{BASE}/email-code/link", json=body)


async def verify_code(async_client, email=EMAIL, code=CODE):
    return await async_client.post(
        f"{BASE}/email-code/verify", json={"email": email, "code": code}
    )


async def rows(db_async) -> list[ListSubscription]:
    db_async.expire_all()
    return list((await db_async.scalars(select(ListSubscription))).all())


async def user_of(db_async, email=EMAIL) -> User | None:
    db_async.expire_all()
    return await db_async.scalar(select(User).where(User.email == email))


# --- The Continue link ----------------------------------------------------------


async def test_the_mail_carries_the_code_and_a_link_to_the_auth_app(async_client, mail):
    await start(async_client)
    assert len(mail) == 1
    assert mail[0]["code"] == CODE
    link = urlparse(mail[0]["link"])
    assert link.path == "/code/link"
    assert EMAIL not in mail[0]["link"]
    assert len(token_of(mail[0])) >= 48


async def test_no_browser_nonce_means_no_link(async_client, mail):
    await async_client.post(f"{BASE}/email-code/start", json={"email": EMAIL, **AGREED})
    assert mail[0]["link"] is None


async def test_the_link_signs_in_the_browser_that_started_and_makes_the_account(
    async_client, db_async, mail
):
    await start(async_client)
    response = await use_link(async_client, token_of(mail[0]))
    assert response.status_code == 200, response.text
    assert response.json()["session_token"]
    user = await user_of(db_async)
    assert user is not None
    assert user.email_verified_at is not None


async def test_using_the_link_spends_the_code_and_the_link_itself(async_client, mail):
    await start(async_client)
    token = token_of(mail[0])
    assert (await use_link(async_client, token)).status_code == 200
    assert (await verify_code(async_client)).status_code == 400
    assert (await use_link(async_client, token)).status_code == 400


async def test_using_the_code_spends_the_link(async_client, mail):
    await start(async_client)
    assert (await verify_code(async_client)).status_code == 200
    assert (await use_link(async_client, token_of(mail[0]))).status_code == 400


async def test_another_device_cannot_use_the_link_and_does_not_spend_it(
    async_client, db_async, mail
):
    await start(async_client)
    token = token_of(mail[0])
    for nonce in (None, OTHER_NONCE):
        refused = await use_link(async_client, token, nonce=nonce)
        assert refused.status_code == 403
        assert refused.json()["detail"].startswith("other_device")
    assert await user_of(db_async) is None
    # Still usable by the browser that started, and the code still works as well.
    assert (await use_link(async_client, token)).status_code == 200


async def test_a_new_code_request_replaces_the_old_link(async_client, mail):
    await start(async_client)
    await start(async_client)
    assert (await use_link(async_client, token_of(mail[0]))).status_code == 400
    assert (await use_link(async_client, token_of(mail[1]))).status_code == 200


async def test_the_link_expires_with_the_code(async_client, db_async, mail):
    await start(async_client)
    for row in (await db_async.scalars(select(AuthChallenge))).all():
        row.expires_at = utc_now() - timedelta(seconds=1)
    await db_async.commit()
    assert (await use_link(async_client, token_of(mail[0]))).status_code == 400


async def test_a_made_up_token_is_the_same_refusal(async_client):
    response = await use_link(async_client, "x" * 64)
    assert response.status_code == 400


async def test_the_address_is_matched_whatever_its_letter_case(async_client, db_async):
    await make_user(db_async, email=EMAIL)
    await start(async_client, EMAIL.upper())
    assert (await verify_code(async_client, EMAIL.upper())).status_code == 200
    count = await db_async.scalar(
        select(func.count(User.id)).where(func.lower(User.email) == EMAIL)
    )
    assert count == 1


async def test_an_address_in_any_letter_case_finds_the_one_account(db_async):
    # Addresses are stored lower-case and unique ignoring case (#4008), so two
    # accounts can no longer differ only by case.
    user = await make_user(db_async, email="Case.Twin@example.com")
    assert user.email == "case.twin@example.com"
    with pytest.raises(AppException):
        await make_user(db_async, email="CASE.twin@example.com", verified=False)
    await db_async.rollback()
    found = await app_service._account_by_email(db_async, "CASE.TWIN@example.com")
    assert found is not None
    assert found.id == user.id


# --- Newsletter at sign-in ------------------------------------------------------


async def test_unticked_subscribes_nobody(async_client, db_async):
    await start(async_client)
    await verify_code(async_client)
    assert await rows(db_async) == []


async def test_ticked_confirms_the_list_when_the_code_proves_the_mailbox(
    async_client, db_async
):
    await start(async_client, newsletter_opt_in=True)
    assert await rows(db_async) == []  # nothing before the mailbox is proven
    await verify_code(async_client)
    found = await rows(db_async)
    assert len(found) == 1
    assert found[0].list_key == "barrels"
    assert found[0].status == SubscriptionStatus.CONFIRMED.value
    assert found[0].confirmed_at is not None


async def test_ticked_confirms_the_list_through_the_link_too(
    async_client, db_async, mail
):
    await start(async_client, newsletter_opt_in=True)
    await use_link(async_client, token_of(mail[0]))
    found = await rows(db_async)
    assert [row.status for row in found] == [SubscriptionStatus.CONFIRMED.value]


async def test_a_wrong_code_confirms_nothing(async_client, db_async):
    await start(async_client, newsletter_opt_in=True)
    await verify_code(async_client, code="000000")
    assert await rows(db_async) == []


# --- The public subscribe box ---------------------------------------------------
# Its mail is a newsletter confirmation: following it only confirms the list. It
# never signs anyone in, makes an account or records Terms (a link no browser is
# bound to must not open a session for whoever presses it).


async def subscribe(async_client, email=EMAIL, **extra):
    return await async_client.post(
        f"{BASE}/newsletter/subscribe", json={"email": email, **extra}
    )


async def confirm(async_client, token):
    return await async_client.post(f"{BASE}/newsletter/confirm", json={"token": token})


async def test_the_box_answers_the_same_for_every_address(async_client, db_async, news):
    await make_user(db_async, email="known.box@example.com")
    known = await subscribe(async_client, "known.box@example.com")
    unknown = await subscribe(async_client, "unknown.box@example.com")
    assert known.status_code == unknown.status_code == 200
    assert known.json() == unknown.json()
    assert "check your email" in known.json()["message"].lower()
    assert len(news) == 2
    assert await rows(db_async) == []  # nothing until the link is followed


async def test_the_box_sends_a_newsletter_confirmation_not_a_sign_in_mail(
    async_client, mail, news
):
    await subscribe(async_client)
    assert mail == []  # no code, no Continue link
    assert urlparse(news[0]["link"]).path == "/newsletter/confirm"
    assert len(token_of(news[0])) >= 48


async def test_the_box_makes_no_account_and_records_no_terms(async_client, db_async):
    await subscribe(async_client)
    assert await user_of(db_async) is None


async def test_following_the_box_mail_only_confirms_the_list(
    async_client, db_async, news
):
    known = await make_user(db_async, email="known.box@example.com")
    await subscribe(async_client, "known.box@example.com")
    response = await confirm(async_client, token_of(news[0]))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body == {"email": "known.box@example.com"}  # no session, no tokens
    assert "set-cookie" not in response.headers
    assert [row.status for row in await rows(db_async)] == [
        SubscriptionStatus.CONFIRMED.value
    ]
    sessions = await db_async.scalar(select(func.count(Session.id)))
    assert sessions == 0
    assert await user_of(db_async, "known.box@example.com") is not None
    assert known.id is not None


async def test_following_the_box_mail_for_a_stranger_makes_no_account(
    async_client, db_async, news
):
    await subscribe(async_client)
    assert (await confirm(async_client, token_of(news[0]))).status_code == 200
    assert await user_of(db_async) is None
    assert await db_async.scalar(select(func.count(Session.id))) == 0


async def test_looking_at_the_link_confirms_nothing(async_client, db_async, news):
    await subscribe(async_client)
    token = token_of(news[0])
    for _ in range(2):  # a mail scanner may look any number of times
        looked = await async_client.post(
            f"{BASE}/newsletter/confirm/preview", json={"token": token}
        )
        assert looked.status_code == 200
        assert looked.json() == {"email": EMAIL}
    assert await rows(db_async) == []
    assert (await confirm(async_client, token)).status_code == 200
    assert len(await rows(db_async)) == 1


async def test_looking_at_a_bad_link_is_refused(async_client):
    looked = await async_client.post(
        f"{BASE}/newsletter/confirm/preview", json={"token": "x" * 64}
    )
    assert looked.status_code == 400


async def test_a_confirmation_link_works_once(async_client, news):
    await subscribe(async_client)
    token = token_of(news[0])
    assert (await confirm(async_client, token)).status_code == 200
    assert (await confirm(async_client, token)).status_code == 400


async def test_a_confirmation_link_is_not_a_sign_in_link(async_client, news):
    await subscribe(async_client)
    response = await use_link(async_client, token_of(news[0]), nonce=None)
    assert response.status_code == 400


async def test_a_made_up_confirmation_token_is_refused(async_client):
    assert (await confirm(async_client, "x" * 64)).status_code == 400


async def test_a_confirmation_link_expires(async_client, db_async, news):
    await subscribe(async_client)
    token = token_of(news[0])
    row = await db_async.scalar(
        select(AuthChallenge).where(
            AuthChallenge.purpose == app_service.NEWSLETTER_PURPOSE
        )
    )
    row.expires_at = utc_now() - timedelta(minutes=1)
    await db_async.commit()
    assert (await confirm(async_client, token)).status_code == 400
    assert await rows(db_async) == []


# --- Switch on the Account home -------------------------------------------------


async def signed_in(async_client):
    await start(async_client)
    login = (await verify_code(async_client)).json()
    return {"Authorization": f"Bearer {login['access_token']}"}


async def test_a_verified_account_can_switch_the_newsletter_on_and_off(
    async_client, db_async
):
    headers = await signed_in(async_client)
    status = await async_client.get(f"{BASE}/users/me/newsletter", headers=headers)
    assert status.json()["status"] == "none"
    on = await async_client.put(
        f"{BASE}/users/me/newsletter", headers=headers, json={"opt_in": True}
    )
    assert on.json()["status"] == "confirmed"
    assert [row.status for row in await rows(db_async)] == [
        SubscriptionStatus.CONFIRMED.value
    ]
    off = await async_client.put(
        f"{BASE}/users/me/newsletter", headers=headers, json={"opt_in": False}
    )
    assert off.json()["status"] == "none"
    again = await async_client.put(
        f"{BASE}/users/me/newsletter", headers=headers, json={"opt_in": True}
    )
    assert again.json()["status"] == "confirmed"


async def test_opting_out_never_deletes_a_pending_row(async_client, db_async):
    from src.subscriptions import service as subscriptions

    headers = await signed_in(async_client)
    await subscriptions.subscribe(session=db_async, list_key="barrels", email=EMAIL)
    before = (await rows(db_async))[0]
    sent_at = before.last_confirmation_sent_at
    await async_client.put(
        f"{BASE}/users/me/newsletter", headers=headers, json={"opt_in": False}
    )
    after = await rows(db_async)
    assert len(after) == 1
    assert after[0].last_confirmation_sent_at == sent_at
    assert after[0].status == SubscriptionStatus.PENDING.value


async def test_an_unverified_account_cannot_use_the_switch(async_client, db_async):
    from tests.auth.test_account_lifecycle import make_self_signup_user

    await make_self_signup_user(
        db_async,
        email="unverified.sw@example.com",
        username="unverifiedsw",
        password="a-long-enough-password-1",
        first_name="U",
        last_name="V",
    )
    login = await async_client.post(
        f"{BASE}/sessions",
        json={
            "email": "unverified.sw@example.com",
            "password": "a-long-enough-password-1",
        },
    )
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    put = await async_client.put(
        f"{BASE}/users/me/newsletter", headers=headers, json={"opt_in": True}
    )
    assert put.status_code == 403
    assert await rows(db_async) == []
