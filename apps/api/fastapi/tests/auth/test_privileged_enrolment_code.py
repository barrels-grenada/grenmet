"""Issue #625: a privileged account confirms its first authenticator with an emailed code.

The attack this closes: a stolen password for a privileged account with no
authenticator used to be enough to enrol the attacker's own authenticator.
"""

import asyncio
from typing import Any

import pyotp
import pytest
from cryptography.fernet import Fernet
from sqlalchemy import select

from src.audit.models import AuditEntry
from src.auth import app_service, devices, service, totp_enrolment
from src.auth.config import auth_settings
from src.auth.modern_models import AuthChallenge
from src.exceptions import AppException
from src.utils.datetime import utc_now
from tests.audit_triggers import audit_trigger_lifted_session
from tests.email_change_proof import code_for
from tests.factories import make_user
from tests.totp_codes import wrong_authenticator_code

SETUP = "/api/v1/auth/users/me/security/2fa/setup"
ACTIVATE = "/api/v1/auth/users/me/security/2fa/activate"
CODE = "424242"


@pytest.fixture(autouse=True)
def encryption(monkeypatch):
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "disabled")
    monkeypatch.setattr(app_service, "new_code", lambda: CODE)


async def login(client, user):
    return await client.post(
        "/api/v1/auth/sessions",
        json={"email": user.email, "password": "password123"},
    )


async def bearer(client, user) -> dict[str, str]:
    token = (await login(client, user)).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


async def _record(sink: list[str], code: str) -> None:
    sink.append(code)


async def enrolment_challenges(db):
    return (
        await db.scalars(
            select(AuthChallenge).where(
                AuthChallenge.purpose == totp_enrolment.ENROLMENT_CODE_PURPOSE
            )
        )
    ).all()


async def audit_actions(db, user) -> list[str]:
    return list(
        (
            await db.scalars(
                select(AuditEntry.action)
                .where(
                    AuditEntry.record_type == "account_security",
                    AuditEntry.record_id == str(user.id),
                )
                .order_by(AuditEntry.created_at)
            )
        ).all()
    )


async def test_password_alone_cannot_enrol_a_privileged_authenticator(
    async_client, db_async
):
    """The attack path: password sign-in, setup, then activate with a TOTP only."""
    victim = await make_user(db_async, superuser=True)
    headers = await bearer(async_client, victim)
    setup = await async_client.post(SETUP, headers=headers)
    assert setup.status_code == 200
    assert setup.json()["email_code_required"] is True
    attacker_code = pyotp.TOTP(setup.json()["secret"]).now()

    activated = await async_client.post(
        ACTIVATE, json={"code": attacker_code}, headers=headers
    )
    assert activated.status_code == 400
    await db_async.refresh(victim)
    assert victim.totp_enabled is False


async def test_emailed_code_and_totp_enable_a_privileged_account(
    async_client, db_async, monkeypatch
):
    added: list[str] = []
    monkeypatch.setattr(
        devices,
        "schedule_authenticator_added_alert",
        lambda *, email_to, **_ids: added.append(email_to),
    )
    user = await make_user(db_async, superuser=True)
    headers = await bearer(async_client, user)
    secret = (await async_client.post(SETUP, headers=headers)).json()["secret"]

    activated = await async_client.post(
        ACTIVATE,
        json={"code": pyotp.TOTP(secret).now(), "email_code": CODE},
        headers=headers,
    )
    assert activated.status_code == 200
    assert activated.json()["enabled"] is True
    await db_async.refresh(user)
    assert user.totp_enabled is True
    # The notification to the account goes out when an authenticator is added.
    assert added == [user.email]
    # The code is single use: the stored challenge is gone after success.
    assert await enrolment_challenges(db_async) == []
    assert "totp_enabled" in await audit_actions(db_async, user)


async def test_missing_email_code_is_refused_and_audited(async_client, db_async):
    user = await make_user(db_async, superuser=True)
    headers = await bearer(async_client, user)
    secret = (await async_client.post(SETUP, headers=headers)).json()["secret"]

    response = await async_client.post(
        ACTIVATE, json={"code": pyotp.TOTP(secret).now()}, headers=headers
    )
    assert response.status_code == 400
    assert "emailed you" in response.json()["detail"]
    assert "enrol_code_bad" in await audit_actions(db_async, user)
    await db_async.refresh(user)
    assert user.totp_enabled is False


async def test_wrong_email_code_is_refused_and_correct_one_still_works(
    async_client, db_async
):
    user = await make_user(db_async, superuser=True)
    headers = await bearer(async_client, user)
    secret = (await async_client.post(SETUP, headers=headers)).json()["secret"]

    wrong = await async_client.post(
        ACTIVATE,
        json={"code": pyotp.TOTP(secret).now(), "email_code": "000000"},
        headers=headers,
    )
    assert wrong.status_code == 400
    ok = await async_client.post(
        ACTIVATE,
        json={"code": pyotp.TOTP(secret).now(), "email_code": CODE},
        headers=headers,
    )
    assert ok.status_code == 200


async def test_a_wrong_totp_does_not_use_up_the_emailed_code(async_client, db_async):
    user = await make_user(db_async, superuser=True)
    headers = await bearer(async_client, user)
    secret = (await async_client.post(SETUP, headers=headers)).json()["secret"]

    bad_totp = await async_client.post(
        ACTIVATE,
        json={"code": wrong_authenticator_code(secret), "email_code": CODE},
        headers=headers,
    )
    assert bad_totp.status_code == 400
    assert len(await enrolment_challenges(db_async)) == 1
    ok = await async_client.post(
        ACTIVATE,
        json={"code": pyotp.TOTP(secret).now(), "email_code": CODE},
        headers=headers,
    )
    assert ok.status_code == 200


async def test_a_newer_setup_replaces_the_older_code(
    async_client, db_async, monkeypatch
):
    user = await make_user(db_async, superuser=True)
    headers = await bearer(async_client, user)
    await async_client.post(SETUP, headers=headers)
    monkeypatch.setattr(app_service, "new_code", lambda: "515151")
    secret = (await async_client.post(SETUP, headers=headers)).json()["secret"]

    old = await async_client.post(
        ACTIVATE,
        json={"code": pyotp.TOTP(secret).now(), "email_code": CODE},
        headers=headers,
    )
    assert old.status_code == 400
    new = await async_client.post(
        ACTIVATE,
        json={"code": pyotp.TOTP(secret).now(), "email_code": "515151"},
        headers=headers,
    )
    assert new.status_code == 200


async def test_an_expired_code_is_refused(async_client, db_async):
    from datetime import timedelta

    user = await make_user(db_async, superuser=True)
    headers = await bearer(async_client, user)
    secret = (await async_client.post(SETUP, headers=headers)).json()["secret"]
    for challenge in await enrolment_challenges(db_async):
        challenge.expires_at = utc_now() - timedelta(seconds=1)
    await db_async.commit()

    response = await async_client.post(
        ACTIVATE,
        json={"code": pyotp.TOTP(secret).now(), "email_code": CODE},
        headers=headers,
    )
    assert response.status_code == 400
    await db_async.refresh(user)
    assert user.totp_enabled is False


async def test_five_wrong_guesses_lock_the_enrolment_then_setup_restarts(
    async_client, db_async
):
    user = await make_user(db_async, superuser=True)
    headers = await bearer(async_client, user)
    secret = (await async_client.post(SETUP, headers=headers)).json()["secret"]

    for _ in range(app_service.MAX_CODE_ATTEMPTS):
        response = await async_client.post(
            ACTIVATE,
            json={"code": pyotp.TOTP(secret).now(), "email_code": "000000"},
            headers=headers,
        )
        assert response.status_code == 400
    assert "set up two-step verification again" in response.json()["detail"]
    locked = await async_client.post(
        ACTIVATE,
        json={"code": pyotp.TOTP(secret).now(), "email_code": CODE},
        headers=headers,
    )
    assert locked.status_code == 429
    refused = await async_client.post(SETUP, headers=headers)
    assert refused.status_code == 429
    assert "30 minutes" in refused.json()["detail"]

    await _age_audit(db_async, user, totp_enrolment.ENROLMENT_CODE_REJECTED, minutes=31)
    restarted = await async_client.post(SETUP, headers=headers)
    assert restarted.status_code == 200


async def _age_audit(db, user, action: str, *, minutes: int) -> None:
    from datetime import timedelta

    # Ageing a row is a test-only rewrite of an append-only table (#2920).
    async with audit_trigger_lifted_session(db):
        for entry in (
            await db.scalars(
                select(AuditEntry).where(
                    AuditEntry.record_id == str(user.id), AuditEntry.action == action
                )
            )
        ).all():
            entry.created_at = utc_now() - timedelta(minutes=minutes)
        await db.flush()


async def test_a_failed_send_does_not_use_up_a_try(async_client, db_async, monkeypatch):
    from src.exceptions import AppException

    async def failing(**_kwargs):
        raise AppException("We couldn't send the code. Try again shortly.", 503)

    user = await make_user(db_async, superuser=True)
    headers = await bearer(async_client, user)
    monkeypatch.setattr(totp_enrolment, "_send_enrolment_code", failing)
    for _ in range(totp_enrolment.ENROLMENT_CODES_PER_WINDOW + 1):
        assert (await async_client.post(SETUP, headers=headers)).status_code == 503
    assert await _tries_used(db_async, user) == 0
    # The undelivered code is deleted, so activation asks for a new set-up.
    assert await enrolment_challenges(db_async) == []

    sent: list[str] = []
    monkeypatch.setattr(
        totp_enrolment, "_send_enrolment_code", lambda **kw: _record(sent, kw["code"])
    )
    assert (await async_client.post(SETUP, headers=headers)).status_code == 200
    assert await _tries_used(db_async, user) == 1


async def _tries_used(db, user) -> int:
    """Codes counted less the ones a failed send gave back."""
    return await _count(db, user, totp_enrolment.ENROLMENT_CODE_SENT) - await _count(
        db, user, totp_enrolment.ENROLMENT_CODE_UNSENT
    )


async def _count(db, user, action: str) -> int:
    return len(
        (
            await db.scalars(
                select(AuditEntry).where(
                    AuditEntry.record_id == str(user.id), AuditEntry.action == action
                )
            )
        ).all()
    )


async def test_daily_cap_limits_setups_to_ten_a_day(
    async_client, db_async, monkeypatch
):
    monkeypatch.setattr(
        totp_enrolment, "_send_enrolment_code", lambda **kw: _record([], kw["code"])
    )
    user = await make_user(db_async, superuser=True)
    headers = await bearer(async_client, user)
    for _batch in range(
        totp_enrolment.ENROLMENT_CODES_PER_DAY
        // totp_enrolment.ENROLMENT_CODES_PER_WINDOW
        + 1
    ):
        for _ in range(totp_enrolment.ENROLMENT_CODES_PER_WINDOW):
            if (
                await _count(db_async, user, totp_enrolment.ENROLMENT_CODE_SENT)
                >= totp_enrolment.ENROLMENT_CODES_PER_DAY
            ):
                break
            assert (await async_client.post(SETUP, headers=headers)).status_code == 200
        await _age_audit(db_async, user, totp_enrolment.ENROLMENT_CODE_SENT, minutes=20)
    capped = await async_client.post(SETUP, headers=headers)
    assert capped.status_code == 429
    assert "tomorrow" in capped.json()["detail"]


async def test_email_change_is_blocked_until_two_step_is_on(async_client, db_async):
    user = await make_user(db_async, superuser=True)
    headers = await bearer(async_client, user)
    blocked = await async_client.patch(
        "/api/v1/auth/users/me",
        json={"email": "moved@example.com", "email_code": "123456"},
        headers=headers,
    )
    assert blocked.status_code == 403
    assert "email_change_blocked" in blocked.json()["detail"]
    await db_async.refresh(user)
    assert user.email != "moved@example.com"


async def test_an_ordinary_account_can_change_its_email(async_client, db_async):
    user = await make_user(db_async)
    headers = await bearer(async_client, user)
    code = await code_for(db_async, user.id, "moved@example.com")
    response = await async_client.patch(
        "/api/v1/auth/users/me",
        json={"email": "moved@example.com", "email_code": code},
        headers=headers,
    )
    assert response.status_code == 200


async def test_setup_is_rate_limited_per_account(async_client, db_async, monkeypatch):
    sent: list[str] = []
    monkeypatch.setattr(
        totp_enrolment,
        "_send_enrolment_code",
        lambda **kwargs: _record(sent, kwargs["code"]),
    )
    user = await make_user(db_async, superuser=True)
    headers = await bearer(async_client, user)
    for _ in range(totp_enrolment.ENROLMENT_CODES_PER_WINDOW):
        assert (await async_client.post(SETUP, headers=headers)).status_code == 200
    limited = await async_client.post(SETUP, headers=headers)
    assert limited.status_code == 429
    assert len(sent) == totp_enrolment.ENROLMENT_CODES_PER_WINDOW


async def test_parallel_setups_share_the_window_cap(
    async_client, db_async, monkeypatch
):
    """Issue #952: parallel setup calls for one account cannot all pass the count.

    The send is slowed. Each try is counted under the row lock and committed before
    its send (#2842), so a later call always sees the earlier tries and exactly the
    window cap of codes goes out."""
    sent: list[str] = []

    async def slow_send(**kwargs: str) -> None:
        await asyncio.sleep(0.05)  # sleep-ok: stub slow send
        sent.append(kwargs["code"])

    monkeypatch.setattr(totp_enrolment, "_send_enrolment_code", slow_send)
    user = await make_user(db_async, superuser=True)
    headers = await bearer(async_client, user)
    responses = await asyncio.gather(
        *(async_client.post(SETUP, headers=headers) for _ in range(6))
    )

    statuses = sorted(response.status_code for response in responses)
    cap = totp_enrolment.ENROLMENT_CODES_PER_WINDOW
    assert statuses == [200] * cap + [429] * (6 - cap)
    assert len(sent) == cap
    assert await _count(db_async, user, totp_enrolment.ENROLMENT_CODE_SENT) == cap


async def test_a_hung_send_does_not_queue_other_setups(
    async_client, db_async, monkeypatch
):
    """#952 review M1, #2842: a hung mail send holds no account lock and no
    transaction, so other setups go ahead at once instead of queuing. The hung try
    still counts toward the window cap, and it finishes once the send returns."""
    monkeypatch.setattr(totp_enrolment, "ENROLMENT_LOCK_WAIT", "200ms")
    entered = asyncio.Event()
    release = asyncio.Event()
    calls = 0

    async def first_send_hangs(**_kwargs: str) -> None:
        nonlocal calls
        calls += 1
        if calls == 1:
            entered.set()
            await release.wait()

    monkeypatch.setattr(totp_enrolment, "_send_enrolment_code", first_send_hangs)
    user = await make_user(db_async, superuser=True)
    headers = await bearer(async_client, user)
    first = asyncio.create_task(async_client.post(SETUP, headers=headers))
    await asyncio.wait_for(entered.wait(), timeout=5)

    # The first one still hangs while these are answered. The limit only ends a test in
    # which they queue behind it: a tight one fails on a busy machine.
    async with asyncio.timeout(30):
        others = await asyncio.gather(
            *(async_client.post(SETUP, headers=headers) for _ in range(3))
        )

    # The hung try is counted, so two more fit in the window and the third is capped.
    assert sorted(response.status_code for response in others) == [200, 200, 429]
    assert not release.is_set()
    release.set()
    assert (await first).status_code == 200


async def test_busy_send_slots_bound_the_lock_hold_and_count_nothing(
    async_client, db_async, monkeypatch
):
    """When every send slot is taken (a hung provider), the setup gives up after
    SEND_SLOT_WAIT_SECONDS with 503 and the try is given back."""
    import anyio

    import src.email as email_module
    from src.email_config import email_settings

    full = anyio.CapacityLimiter(1)
    await full.acquire_on_behalf_of(object())
    monkeypatch.setattr(email_module, "_slots", lambda: full)
    monkeypatch.setattr(email_module, "SEND_SLOT_WAIT_SECONDS", 0.2)
    sent: list[dict] = []
    monkeypatch.setattr(email_module, "send_email", lambda **kw: sent.append(kw))
    monkeypatch.setattr(
        type(email_settings), "EMAILS_ENABLED", property(lambda _self: True)
    )
    user = await make_user(db_async, superuser=True)
    headers = await bearer(async_client, user)
    # The slot is never given back, so a setup without a bound would hang until this limit.
    async with asyncio.timeout(30):
        response = await async_client.post(SETUP, headers=headers)
    assert response.status_code == 503
    assert sent == []
    assert await _tries_used(db_async, user) == 0


async def test_old_codes_outside_the_window_do_not_count(async_client, db_async):
    from datetime import timedelta

    user = await make_user(db_async, superuser=True)
    headers = await bearer(async_client, user)
    for _ in range(totp_enrolment.ENROLMENT_CODES_PER_WINDOW):
        await async_client.post(SETUP, headers=headers)
    async with audit_trigger_lifted_session(db_async):
        for entry in (
            await db_async.scalars(
                select(AuditEntry).where(
                    AuditEntry.action == totp_enrolment.ENROLMENT_CODE_SENT
                )
            )
        ).all():
            entry.created_at = utc_now() - timedelta(hours=1)
        await db_async.flush()
    assert (await async_client.post(SETUP, headers=headers)).status_code == 200


async def test_non_privileged_account_is_unchanged(async_client, db_async, monkeypatch):
    sent: list[str] = []
    monkeypatch.setattr(
        totp_enrolment,
        "_send_enrolment_code",
        lambda **kwargs: _record(sent, kwargs["code"]),
    )
    user = await make_user(db_async)
    headers = await bearer(async_client, user)
    setup = await async_client.post(SETUP, headers=headers)
    assert setup.status_code == 200
    assert setup.json()["email_code_required"] is False
    activated = await async_client.post(
        ACTIVATE,
        json={"code": pyotp.TOTP(setup.json()["secret"]).now()},
        headers=headers,
    )
    assert activated.status_code == 200
    assert sent == []
    assert await enrolment_challenges(db_async) == []


async def test_enrolment_code_is_emailed_to_the_account(
    async_client, db_async, monkeypatch
):
    sent: list[dict] = []

    def fake_send(**kwargs):
        sent.append(kwargs)

    import src.email as email_module
    from src.email_config import email_settings

    monkeypatch.setattr(email_module, "send_email", fake_send)
    monkeypatch.setattr(
        type(email_settings), "EMAILS_ENABLED", property(lambda _self: True)
    )
    user = await make_user(db_async, superuser=True)
    headers = await bearer(async_client, user)
    assert (await async_client.post(SETUP, headers=headers)).status_code == 200
    assert len(sent) == 1
    assert sent[0]["email_to"] == user.email
    assert sent[0]["subject"].startswith(CODE)
    assert CODE in sent[0]["html_content"]


async def test_service_level_activation_needs_the_emailed_code_for_privileged(
    db_async,
):
    user = await make_user(db_async, superuser=True)
    secret = await service.begin_totp_setup(session=db_async, user=user)
    with pytest.raises(AppException, match="emailed you"):
        await service.activate_totp(
            session=db_async, user=user, code=pyotp.TOTP(secret).now()
        )
    assert await service.activate_totp(
        session=db_async,
        user=user,
        code=pyotp.TOTP(secret).now(),
        email_code=CODE,
    )


async def test_the_code_is_mailed_with_no_transaction_open(db_async, monkeypatch):
    """#2842: the try is committed (and the account lock released) before the mail
    goes out, so no connection or lock is held while the provider answers.

    The external sender is patched, so the real delivery path runs (#2866). The
    observation is recorded and asserted afterwards: a failed send is given back, so
    an AssertionError raised inside the send would be swallowed."""
    import src.email
    from src.database import async_session_factory
    from src.email_config import email_settings

    user = await make_user(db_async, superuser=True)
    subjects: list[str] = []
    open_during_send: list[bool] = []

    async with async_session_factory() as session:

        def recording_send(**kwargs: Any) -> None:
            open_during_send.append(session.in_transaction())
            subjects.append(kwargs["subject"])

        monkeypatch.setattr(src.email, "send_email", recording_send)
        monkeypatch.setattr(
            type(email_settings), "EMAILS_ENABLED", property(lambda _self: True)
        )
        signed_in = await session.get(type(user), user.id)
        assert signed_in is not None
        secret = await totp_enrolment.begin_totp_setup(session=session, user=signed_in)

    assert secret
    assert open_during_send == [False]
    assert len(subjects) == 1
    assert subjects[0].startswith(CODE)
    assert await _tries_used(db_async, user) == 1
    assert len(await enrolment_challenges(db_async)) == 1
