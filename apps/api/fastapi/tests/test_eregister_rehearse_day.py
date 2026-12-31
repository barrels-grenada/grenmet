"""The staging rehearsal of one full UTC day of 78958 (#3041), against the real API."""

from collections.abc import AsyncGenerator
from contextlib import aclosing
from datetime import UTC, date, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from scripts import rehearse_observation_day as rehearsal
from src.audit.models import AuditEntry
from src.auth.browser import get_browser_or_token_user
from src.auth.models import Role, RoleAssignmentScope, User
from src.auth.models import Session as LoginSession
from src.eregister import observation_date
from src.eregister.dependencies import get_session
from src.eregister.models import ERegisterSend
from src.main import app
from src.notifications.models import OutboundEmail
from tests import test_eregister_send as send_tests
from tests.events.roles import user_with_role
from tests.factories import assign_role

send_client = send_tests.send_client

OBSERVATIONS = "/api/v1/eregister/observations"
PASSWORD = "password123"


@pytest.fixture
def day() -> date:
    """The last day the rehearsal takes: yesterday, from 00:30 UTC."""
    return (datetime.now(UTC) - rehearsal.LAST_HOUR_COUNTS_AFTER).date()


async def _register(sql: str, **values: Any) -> list[dict[str, Any]]:
    """Run one statement in the register database, behind the API's back."""
    async with aclosing(app.dependency_overrides[get_session]()) as sessions:
        register = await anext(sessions)
        result = await register.execute(text(sql), values)
        rows = [dict(row) for row in result.mappings()] if result.returns_rows else []
        await register.commit()
        return rows


async def _rows() -> list[dict[str, Any]]:
    return await _register(
        "SELECT id, state::text AS state, observed_at FROM register_observations"
        " ORDER BY observed_at"
    )


async def _switch(session: AsyncSession, *, enabled: bool, at: datetime) -> None:
    """The station's sending switch and the history entry the API writes for it."""
    await _register("UPDATE observations.stations SET sends_enabled = :on", on=enabled)
    session.add(
        AuditEntry(
            entity_type="eregister_station_settings",
            entity_id="78958",
            record_type="eregister_station_settings",
            record_id="78958",
            action="update",
            changes=[{"field": "sends_enabled", "old": not enabled, "new": enabled}],
            created_at=at.astimezone(UTC).replace(tzinfo=None),
        )
    )
    await session.commit()


@pytest.fixture
async def staff(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession, day: date
) -> User:
    """An observer who is also a GMS lead, with sending off since before the day."""
    del send_client  # the migrated register database it sets up
    app.dependency_overrides.pop(get_browser_or_token_user, None)
    user = await user_with_role(db_async, "eregister-observer")
    lead = await db_async.scalar(select(Role).where(Role.name == "gms-lead"))
    assert lead is not None
    await assign_role(db_async, user=user, role=lead, scope=RoleAssignmentScope.ALL)
    off_since = rehearsal.start_of(day) - timedelta(hours=1)
    await _switch(db_async, enabled=False, at=off_since)
    return user


@pytest.fixture
async def staging() -> AsyncGenerator[tuple[httpx.AsyncClient, list[str]]]:
    """A client for the staging address that answers from the app under test."""
    calls: list[str] = []

    async def note(request: httpx.Request) -> None:
        calls.append(f"{request.method} {request.url.path}")

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url=rehearsal.STAGING,
        event_hooks={"request": [note]},
    ) as client:
        yield client, calls


def _account(user: User) -> dict[str, str]:
    return {"REHEARSAL_EMAIL": user.email, "REHEARSAL_PASSWORD": PASSWORD}


def _left_behind(day: date, hours: int) -> str:
    return (
        f"At least {hours} hours of {day} stay in staging's register. On staging, make"
        " sure that sending is off, look at the sends of these hours and reject a leftover"
        " draft. Change nothing in production. Choose another day next time."
    )


async def _count(session: AsyncSession, model: Any) -> int:
    return int(await session.scalar(select(func.count()).select_from(model)) or 0)


async def _spoil(session: AsyncSession, day: date) -> None:
    """One fault for each check: a draft hour, a changed value, a send, the switch."""
    first, second = [row["id"] for row in await _rows()][:2]
    await _register(
        "UPDATE register_observations SET state = 'draft' WHERE id = :id", id=first
    )
    await _register(
        "UPDATE register_observations SET body ="
        " jsonb_set(body, '{air_temp}', '\"0299\"') WHERE id = :id",
        id=second,
    )
    at = rehearsal.start_of(day).replace(tzinfo=None) + timedelta(hours=1)
    session.add(
        ERegisterSend(
            observation_id=second,
            station_id="78958",
            observed_at=at,
            target="wis2",
            status="sent",
            sent_at=at + timedelta(minutes=5),
        )
    )
    await session.commit()
    await _switch(session, enabled=True, at=datetime.now(UTC))


async def test_a_full_day_passes_and_then_each_check_fails_on_its_own_fault(
    staff: User,
    staging: tuple[httpx.AsyncClient, list[str]],
    db_async: AsyncSession,
    day: date,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, calls = staging
    checks = rehearsal.Rehearsal.checks
    rows: list[dict[str, Any]] = []
    said: list[str] = []
    after: list[str] = []

    async def check_spoil_check(
        self: rehearsal.Rehearsal, say: rehearsal.Say
    ) -> set[int]:
        """The day is filled once: checked as it is, then again with the faults."""
        failed = await checks(self, say)
        rows.extend(await _rows())
        assert await _count(db_async, ERegisterSend) == 0
        assert await _count(db_async, OutboundEmail) == 0
        await _spoil(db_async, day)
        assert await checks(self, after.append) == {1, 2, 3, 5}
        return failed

    monkeypatch.setattr(rehearsal.Rehearsal, "checks", check_spoil_check)
    assert await rehearsal.run(client, day, _account(staff), said.append) == 0, said
    assert said == [
        f"Recorded and approved 24 made-up hours for {day}.",
        "PASS  Check 1, sending is still off.",
        "PASS  Check 2, all 24 hours are recorded and accepted.",
        "PASS  Check 3, nothing was sent or queued.",
        "PASS  Check 5, the export holds the 24 hours as recorded.",
    ]
    assert [row["state"] for row in rows] == ["accepted"] * 24
    assert [row["observed_at"].astimezone(UTC).hour for row in rows] == [*range(24)]
    assert {row["observed_at"].astimezone(UTC).date() for row in rows} == {day}
    # It only signs in, records, approves and reads, and it signs out at the end.
    writes = {c for c in calls if not c.startswith("GET ")}
    approvals = {f"POST {OBSERVATIONS}/{row['id']}/accept" for row in rows}
    assert writes == {
        "POST /api/v1/auth/sessions",
        f"POST {OBSERVATIONS}",
        *approvals,
        "POST /api/v1/auth/sessions/logout",
    }
    assert calls[-1] == "POST /api/v1/auth/sessions/logout"
    login = (await db_async.scalars(select(LoginSession))).one()
    assert login.revoked_at is not None

    assert after == [
        "FAIL  Check 1, sending is still off: sending is on.",
        "FAIL  Check 2, all 24 hours are recorded and accepted:"
        " 00 UTC is recorded (draft); 01 UTC is sent (accepted).",
        "FAIL  Check 3, nothing was sent or queued: the deliveries page counts 23 as"
        " sending off; the deliveries page counts 1 as on time; 01 UTC has a wis2 send,"
        " sent.",
        "FAIL  Check 5, the export holds the 24 hours as recorded: the export holds 23"
        " hours; 00 UTC is not in the export at its own time; 01 UTC air_temp is 0299,"
        " recorded 0251.",
    ]


async def test_one_rejected_hour_makes_the_day_unusable(
    staff: User, staging: tuple[httpx.AsyncClient, list[str]], day: date
) -> None:
    client, _ = staging
    app.dependency_overrides[get_browser_or_token_user] = lambda: staff
    entry = {
        "station_id": "78958",
        "kind": "SYNOP",
        "observed_at": (rehearsal.start_of(day) + timedelta(hours=5)).isoformat(),
        "body": rehearsal.made_up_hour(day, 5),
    }
    assert (await client.post(OBSERVATIONS, json=entry)).status_code == 201
    app.dependency_overrides.pop(get_browser_or_token_user)
    await _register("UPDATE register_observations SET state = 'rejected'")
    said: list[str] = []
    assert await rehearsal.run(client, day, _account(staff), said.append) == 2
    assert said[0].startswith(f"REFUSED  {day} already holds 1 hour(s).")
    assert len(await _rows()) == 1


async def test_it_refuses_while_sending_is_on(
    staff: User,
    staging: tuple[httpx.AsyncClient, list[str]],
    db_async: AsyncSession,
    day: date,
) -> None:
    client, _ = staging
    await _switch(db_async, enabled=True, at=datetime.now(UTC))
    said: list[str] = []
    assert await rehearsal.run(client, day, _account(staff), said.append) == 2
    assert said[0].startswith("REFUSED  Sending is on for 78958.")
    assert await _rows() == []


async def test_it_refuses_a_day_with_fewer_than_24_sending_off_hours(
    staff: User,
    staging: tuple[httpx.AsyncClient, list[str]],
    db_async: AsyncSession,
    day: date,
) -> None:
    client, _ = staging
    noon = rehearsal.start_of(day) + timedelta(hours=12)
    await _switch(db_async, enabled=True, at=noon - timedelta(hours=6))
    await _switch(db_async, enabled=False, at=noon)
    said: list[str] = []
    assert await rehearsal.run(client, day, _account(staff), said.append) == 2
    assert said[0].startswith(
        f"REFUSED  The delivery figures for {day} do not show 24 sending_off hours"
    )
    assert await _rows() == []


@pytest.mark.usefixtures("staff")
async def test_an_account_without_the_gms_lead_role_is_refused_before_it_writes(
    staging: tuple[httpx.AsyncClient, list[str]], db_async: AsyncSession, day: date
) -> None:
    client, _ = staging
    observer = await user_with_role(db_async, "eregister-observer")
    said: list[str] = []
    assert await rehearsal.run(client, day, _account(observer), said.append) == 2
    assert "/org/missing-hours answered 403" in said[0]
    assert await _rows() == []


async def test_a_wrong_password_is_refused_and_never_shown(
    staff: User, staging: tuple[httpx.AsyncClient, list[str]], day: date
) -> None:
    client, calls = staging
    said: list[str] = []
    account = {**_account(staff), "REHEARSAL_PASSWORD": "not-the-password"}
    assert await rehearsal.run(client, day, account, said.append) == 2
    assert calls == ["POST /api/v1/auth/sessions"]
    assert "/auth/sessions answered 400" in said[0]
    assert "not-the-password" not in said[0]
    assert staff.email not in said[0]


@pytest.mark.parametrize(
    "address",
    [
        "https://api.barrels.gd",
        "http://api.staging.barrels.gd",
        "https://api.staging.barrels.gd.example.com",
        "http://localhost:8000",
    ],
)
async def test_it_only_talks_to_staging(address: str, day: date) -> None:
    def unreachable(request: httpx.Request) -> httpx.Response:
        raise AssertionError(f"called {request.url}")

    said: list[str] = []
    transport = httpx.MockTransport(unreachable)
    account = {"REHEARSAL_EMAIL": "a@example.com", "REHEARSAL_PASSWORD": PASSWORD}
    async with httpx.AsyncClient(transport=transport, base_url=address) as client:
        assert await rehearsal.run(client, day, account, said.append) == 2
    assert said[0].startswith(
        f"REFUSED  This command only talks to {rehearsal.STAGING}"
    )


@pytest.mark.parametrize(
    ("days_ago", "account", "reason"),
    [
        (0, True, "has not ended in UTC"),
        (-1, True, "has not ended in UTC"),
        (31, True, "is too old"),
        (2, False, "Set REHEARSAL_EMAIL and REHEARSAL_PASSWORD in the environment"),
    ],
)
async def test_a_day_or_an_account_it_cannot_use_is_refused_without_a_call(
    staging: tuple[httpx.AsyncClient, list[str]],
    days_ago: int,
    account: bool,
    reason: str,
) -> None:
    client, calls = staging
    chosen = datetime.now(UTC).date() - timedelta(days=days_ago)
    names = ("REHEARSAL_EMAIL", "REHEARSAL_PASSWORD")
    said: list[str] = []
    environ = dict.fromkeys(names, "a@example.com") if account else {}
    assert await rehearsal.run(client, chosen, environ, said.append) == 2
    assert reason in said[0]
    assert calls == []


async def test_it_stops_before_an_approval_when_sending_comes_on(
    staff: User,
    staging: tuple[httpx.AsyncClient, list[str]],
    db_async: AsyncSession,
    day: date,
) -> None:
    client, calls = staging

    async def turn_on_after_three_hours(request: httpx.Request) -> None:
        saves = calls.count(f"POST {OBSERVATIONS}")
        if saves == 3 and request.url.path == OBSERVATIONS:
            await _switch(db_async, enabled=True, at=datetime.now(UTC))

    client.event_hooks["request"].append(turn_on_after_three_hours)
    said: list[str] = []
    assert await rehearsal.run(client, day, _account(staff), said.append) == 1
    assert said == [
        "FAIL  Stopped: Sending was turned on during the rehearsal.",
        _left_behind(day, 3),
    ]
    assert [row["state"] for row in await _rows()] == ["accepted", "accepted", "draft"]
    assert await _count(db_async, ERegisterSend) == 0
    assert calls[-1] == "POST /api/v1/auth/sessions/logout"


@pytest.mark.parametrize(
    ("now", "refusal"),
    [
        ("2027-12-30T00:29:59+00:00", "counts from 00:30 UTC"),
        ("2027-12-30T00:30:00+00:00", None),
        ("2027-12-29T23:59:59+00:00", "has not ended in UTC"),
        ("2028-01-28T12:00:00+00:00", None),  # 30 days later
        ("2028-01-29T12:00:00+00:00", "is too old"),
    ],
)
def test_the_day_must_be_over_and_at_most_thirty_days_old(
    now: str, refusal: str | None
) -> None:
    chosen, moment = date(2027, 12, 29), datetime.fromisoformat(now)
    if refusal is None:
        rehearsal.check_day(chosen, moment)
        return
    with pytest.raises(rehearsal.Refused, match=refusal):
        rehearsal.check_day(chosen, moment)


@pytest.mark.real_daily_start
@pytest.mark.parametrize(
    ("chosen", "now"),
    [
        (date(2026, 12, 24), "2026-12-30T12:00:00+00:00"),
        (date(2026, 12, 24), "2026-12-30T23:59:59+00:00"),
        (date(2026, 12, 24), "2026-12-31T00:00:00+00:00"),
        (date(2026, 12, 31), "2027-01-20T12:00:00+00:00"),
        (date(2027, 1, 1), "2027-01-20T12:00:00+00:00"),
    ],
)
def test_it_refuses_a_day_whose_hours_the_register_would_refuse(
    chosen: date, now: str
) -> None:
    moment = datetime.fromisoformat(now)
    # The first hour is the oldest one of the day.
    if observation_date.before_daily(rehearsal.start_of(chosen), now=moment):
        with pytest.raises(rehearsal.Refused, match="only while they are less than 7"):
            rehearsal.check_day(chosen, moment)
    else:
        rehearsal.check_day(chosen, moment)


class FakeStaging:
    """A staging that answers as expected, unless ``answers`` says otherwise for a path."""

    def __init__(self, day: date) -> None:
        self.day = day
        self.answers: dict[str, Any] = {}
        self.calls: list[str] = []
        self.saves = 0
        self.days_asked: set[int] = set()

    def hours(self) -> list[dict[str, str]]:
        return [
            {
                "hour": f"{self.day}T{hour:02d}:00:00Z",
                "status": "recorded",
                "observation_state": "accepted",
            }
            for hour in range(24)
        ]

    def exported_hours(self) -> list[dict[str, Any]]:
        return [
            {
                "id": str(hour + 1),
                "station_id": rehearsal.STATION,
                "kind": "SYNOP",
                "state": "accepted",
                "observed_at": row["hour"],
                "fields": rehearsal.made_up_hour(self.day, hour),
            }
            for hour, row in enumerate(self.hours()[: self.saves])
        ]

    def __call__(self, request: httpx.Request) -> httpx.Response:
        name = request.url.path.rsplit("/", 1)[-1]
        self.calls.append(name)
        if name == "observations" and request.method == "POST":
            self.saves += 1
        if name == "wmo-deliveries":
            self.days_asked.add(int(request.url.params["days"]))
        if name in self.answers:
            answer = self.answers[name]
            answer = answer(self) if callable(answer) else answer
            if isinstance(answer, httpx.Response):
                return answer
            return httpx.Response(200, json=answer)
        zero = {"day": str(self.day), "on_time": 0, "late": 0, "missing": 0}
        usual: dict[str, Any] = {
            "sessions": {"session_token": "session", "access_token": "access"},
            "settings": {"sends_enabled": False},
            "observations": {"id": str(self.saves), "total": 0},
            "accept": {"state": "accepted"},
            "wmo-deliveries": {"days": [{**zero, "sending_off": 24}]},
            "missing-hours": {"hours": self.hours()},
            "export": [],
            "sends": {"sends": []},
            "logout": {},
        }
        return httpx.Response(200, json=usual[name])

    async def rehearse(self, said: list[str], **options: Any) -> int:
        account = {"REHEARSAL_EMAIL": "a@example.com", "REHEARSAL_PASSWORD": PASSWORD}
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(self), base_url=rehearsal.STAGING, **options
        ) as client:
            return await rehearsal.run(client, self.day, account, said.append)


def _no_answer(_: FakeStaging) -> httpx.Response:
    raise httpx.ReadTimeout("slow")


async def test_a_page_without_hours_is_never_a_pass(day: date) -> None:
    fake, said = FakeStaging(day), list[str]()
    fake.answers["missing-hours"] = _no_hours_after_the_last_approval
    assert await fake.rehearse(said) == 1
    assert (
        "FAIL  Check 2, all 24 hours are recorded and accepted: the page lists 0 hours."
        in said
    )


def _send(_: FakeStaging) -> dict[str, Any]:
    return {"sends": [{"target": "wis2", "status": "queued"}]}


def _all_approved(state: FakeStaging) -> bool:
    return state.calls.count("accept") == len(rehearsal.HOURS)


def _on_after_the_last_approval(state: FakeStaging) -> dict[str, Any]:
    return {"sends_enabled": _all_approved(state)}


def _no_hours_after_the_last_approval(state: FakeStaging) -> dict[str, Any]:
    return {"hours": [] if _all_approved(state) else state.hours()}


@pytest.mark.parametrize("after_approval", [False, True], ids=["preflight", "check"])
@pytest.mark.parametrize("problem", ["duplicate", "wrong-day"])
async def test_a_rehearsal_requires_every_utc_hour_exactly_once(
    day: date, after_approval: bool, problem: str
) -> None:
    fake, said = FakeStaging(day), list[str]()

    def wrong_hours(state: FakeStaging) -> dict[str, Any]:
        hours = state.hours()
        if not after_approval or _all_approved(state):
            hours[-1]["hour"] = (
                hours[-2]["hour"]
                if problem == "duplicate"
                else f"{day - timedelta(days=1)}T23:00:00Z"
            )
        return {"hours": hours}

    fake.answers["missing-hours"] = wrong_hours
    fake.answers["export"] = FakeStaging.exported_hours
    reason = "the page does not list each UTC hour of the chosen day once"
    if after_approval:
        assert await fake.rehearse(said) == 1
        assert (
            f"FAIL  Check 2, all 24 hours are recorded and accepted: {reason}." in said
        )
        assert "PASS  Check 5, the export holds the 24 hours as recorded." in said
        assert fake.saves == 24
    else:
        assert await fake.rehearse(said) == 2
        assert said == [f"REFUSED  {reason}. No hour was recorded."]
        assert fake.saves == 0


@pytest.mark.parametrize(
    ("path", "answer", "advice"),
    [
        ("settings", _on_after_the_last_approval, True),  # check 1
        ("missing-hours", _no_hours_after_the_last_approval, False),  # check 2
        ("sends", _send, True),  # check 3
        ("sends", httpx.Response(500), True),  # check 3 could not look
    ],
)
async def test_a_full_day_with_something_sent_ends_with_the_same_advice(
    day: date, path: str, answer: Any, advice: bool
) -> None:
    """Sending may be on, or something may have gone out: as after a run that stopped."""
    fake, said = FakeStaging(day), list[str]()
    fake.answers[path] = answer
    assert await fake.rehearse(said) == 1
    assert fake.calls.count("accept") == 24
    assert (said[-1] == _left_behind(day, 24)) is advice
    assert sum("Change nothing in production" in line for line in said) == advice


async def test_a_server_already_past_midnight_still_lists_the_day(day: date) -> None:
    """It counts the days back from its own clock, today included."""
    fake, said = FakeStaging(day), list[str]()
    await fake.rehearse(said)
    today = datetime.now(UTC).date()
    assert min(fake.days_asked) >= (today + timedelta(days=1) - day).days + 1


async def test_a_day_with_a_filled_export_is_refused(day: date) -> None:
    fake, said = FakeStaging(day), list[str]()
    fake.answers["export"] = [{"id": "1"}]
    assert await fake.rehearse(said) == 2
    assert said == [
        f"REFUSED  The export of {day} is not empty. Choose another day."
        " No hour was recorded."
    ]
    assert fake.saves == 0


@pytest.mark.parametrize(
    ("field", "value"), [("station_id", "99999"), ("kind", "METAR"), ("state", "draft")]
)
async def test_the_export_must_hold_accepted_synop_hours_for_the_station(
    day: date, field: str, value: str
) -> None:
    fake, said = FakeStaging(day), list[str]()

    def wrong_export(state: FakeStaging) -> list[dict[str, Any]]:
        rows = state.exported_hours()
        if rows:
            rows[0][field] = value
        return rows

    fake.answers["export"] = wrong_export
    assert await fake.rehearse(said) == 1
    assert (
        "FAIL  Check 5, the export holds the 24 hours as recorded:"
        " 00 UTC is not an accepted SYNOP for station 78958."
    ) in said
    assert "PASS  Check 2, all 24 hours are recorded and accepted." in said
    assert fake.saves == 24


async def test_a_client_that_follows_redirects_is_refused(day: date) -> None:
    fake, said = FakeStaging(day), list[str]()
    assert await fake.rehearse(said, follow_redirects=True) == 2
    assert fake.calls == []


@pytest.mark.parametrize(
    ("answer", "reason"),
    [(httpx.Response(500), "answered 500."), (_no_answer, "ReadTimeout.")],
)
async def test_a_run_that_stops_says_what_is_left_and_signs_out(
    day: date, answer: Any, reason: str
) -> None:
    fake, said = FakeStaging(day), list[str]()
    fake.answers["accept"] = answer
    assert await fake.rehearse(said) == 1
    assert said[0].startswith("FAIL  Stopped: ")
    assert said[0].endswith(reason)
    assert said[1:] == [_left_behind(day, 1)]
    assert (fake.saves, fake.calls[-1]) == (1, "logout")


async def test_an_unexpected_answer_still_says_what_is_left_and_signs_out(
    day: date,
) -> None:
    fake, said = FakeStaging(day), list[str]()
    fake.answers["accept"] = {}
    with pytest.raises(KeyError):
        await fake.rehearse(said)
    assert said == [_left_behind(day, 1)]
    assert fake.calls[-1] == "logout"


async def test_a_first_save_without_an_answer_may_still_be_there(day: date) -> None:
    fake, said = FakeStaging(day), list[str]()

    def lost(state: FakeStaging) -> Any:
        return _no_answer(state) if state.saves else {"total": 0}

    fake.answers["observations"] = lost
    assert await fake.rehearse(said) == 1
    assert said[1:] == [_left_behind(day, 0)]


async def test_a_refused_sign_out_is_said(day: date) -> None:
    fake, said = FakeStaging(day), list[str]()
    fake.answers["export"] = [{"id": "1"}]
    fake.answers["logout"] = httpx.Response(429)
    assert await fake.rehearse(said) == 2
    assert said[-1] == "Could not sign out (429); the session ends by itself."


async def test_the_real_client_ignores_proxy_settings_and_redirects() -> None:
    async with rehearsal.staging_client() as client:
        assert str(client.base_url).rstrip("/") == rehearsal.STAGING
        assert (client.trust_env, client.follow_redirects) == (False, False)
