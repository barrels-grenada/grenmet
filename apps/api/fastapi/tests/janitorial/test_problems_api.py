"""Problem reports (cleaner and public QR), supervisor list and resolve, photo proof."""

import asyncio
from collections.abc import Callable
from datetime import datetime, time
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import Engine, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src import rate_limit
from src.audit import service as audit_service
from src.audit.models import AuditEntry
from src.database import async_session_factory
from src.janitorial.work import problems, qr
from src.janitorial.work import problems_router as router_module
from src.main import app
from src.rate_limit import _parse_visitor_ip, limiter
from src.storage import uploads
from src.turnstile import VerificationFailedError

from .test_cleaner_api import TODAY, WORK, _at, _roster
from .test_portal_api import BASE, MANAGER, SUPERVISOR, Accounts

pytestmark = pytest.mark.usefixtures("clock")

REPORT = {"areaId": 10, "category": "spill", "description": "Water on the floor"}
PUBLIC = "/public/problems"
VISIT_PHOTOS = "janitorial.visit_photos.open"
VISIT_VIEWER = (*SUPERVISOR, VISIT_PHOTOS)


@pytest.fixture(autouse=True)
def supervisor_names(monkeypatch: pytest.MonkeyPatch, accounts: Accounts) -> None:
    monkeypatch.setattr(problems, "auth_service", accounts)


@pytest.fixture(autouse=True)
def sender_address(monkeypatch: pytest.MonkeyPatch) -> None:
    """A trusted web host's X-Visitor-IP, chosen per request by a test header; the
    route still groups it as the rate limiter does (IPv6 per /64)."""
    monkeypatch.setattr(
        rate_limit,
        "_trusted_visitor_ip",
        lambda request, **_k: _parse_visitor_ip(
            request.headers.get("x-test-address", "198.51.100.1")
        ),
    )


def _signed(code: str) -> str:
    return qr.sign_area(code)


async def _public(payload: dict[str, Any]) -> httpx.Response:
    return await _public_from("198.51.100.1", payload)


async def _public_from(address: str, payload: dict[str, Any]) -> httpx.Response:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        return await client.post(
            f"{BASE}{PUBLIC}", json=payload, headers={"x-test-address": address}
        )


def _public_body(code: str = "GND-A0010", **extra: Any) -> dict[str, Any]:
    return {
        "qrToken": _signed(code),
        "category": "odour",
        "description": "Smell in the restroom",
        **extra,
    }


def _rows(engine: Engine, sql: str, **params: Any) -> list[Any]:
    with engine.begin() as connection:
        return list(connection.execute(text(sql), params))


# --- cleaner reports ------------------------------------------------------------


async def test_a_cleaner_reports_a_problem_on_their_shift_and_sees_only_their_own(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    async with api(*WORK, user_id=ids["maria"]) as client:
        made = await client.post(f"{BASE}/me/problems", json=REPORT)
        mine = (await client.get(f"{BASE}/me/problems")).json()
    async with api(*WORK, user_id=ids["sam"]) as client:
        theirs = (await client.get(f"{BASE}/me/problems")).json()
    assert made.status_code == 201, made.text
    assert made.json()["status"] == "open"
    assert made.json()["areaCode"] == "GND-A0010"
    assert [row["id"] for row in mine] == [made.json()["id"]]
    assert theirs == []


async def test_a_retry_with_the_same_key_returns_the_first_report_once(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    fresh_weather_engine: Engine,
) -> None:
    ids = await _roster(api, accounts)
    keyed = {**REPORT, "idempotencyKey": "outbox-key-0001"}
    async with api(*WORK, user_id=ids["maria"]) as client:
        first = await client.post(f"{BASE}/me/problems", json=keyed)
        again = await client.post(f"{BASE}/me/problems", json=keyed)
        other = await client.post(
            f"{BASE}/me/problems", json={**keyed, "description": "Something else"}
        )
    assert first.status_code == again.status_code == 201, again.text
    assert again.json()["id"] == first.json()["id"]
    assert other.status_code == 409  # the key belongs to the first report
    assert len(_rows(fresh_weather_engine, "SELECT 1 FROM problems")) == 1


@pytest.mark.parametrize(
    ("area_id", "expected"),
    [(11, 200), (20, 403), (10, 403)],
)
async def test_the_area_must_be_on_the_cleaners_current_shift(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    clock: Callable[..., None],
    area_id: int,
    expected: int,
) -> None:
    ids = await _roster(api, accounts)
    if (area_id, expected) == (10, 403):
        clock(_at(TODAY, time(20, 0)))  # long after the shift's grace
    async with api(*WORK, user_id=ids["maria"]) as client:
        sent = await client.post(
            f"{BASE}/me/problems", json={**REPORT, "areaId": area_id}
        )
    # Area 11 is in Maria's zone: created. 20 is another zone, 10 is out of hours.
    assert sent.status_code == (201 if expected == 200 else expected)


async def test_an_unknown_area_answers_like_one_off_the_shift(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    fresh_weather_engine: Engine,
) -> None:
    ids = await _roster(api, accounts)
    async with api(*WORK, user_id=ids["maria"]) as client:
        unknown = await client.post(
            f"{BASE}/me/problems", json={**REPORT, "areaId": 9999}
        )
        off_shift = await client.post(
            f"{BASE}/me/problems", json={**REPORT, "areaId": 20}
        )
    assert unknown.status_code == off_shift.status_code == 403
    assert unknown.json() == off_shift.json()  # no telling which area ids exist
    assert _rows(fresh_weather_engine, "SELECT 1 FROM problems") == []


@pytest.mark.parametrize("blank", ["   ", "\n\t ", "\u00a0 ", "a\x00b"])
async def test_blank_text_is_no_text_for_a_cleaner_and_a_422_in_public(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    fresh_weather_engine: Engine,
    blank: str,
) -> None:
    ids = await _roster(api, accounts)
    async with api(*WORK, user_id=ids["maria"]) as client:
        mine = await client.post(
            f"{BASE}/me/problems", json={**REPORT, "description": blank}
        )
    async with api(*MANAGER) as client:
        sup = await client.post(
            f"{BASE}/problems/{uuid4()}/resolve", json={"note": blank}
        )
    public = await _public({**_public_body(), "description": blank})
    assert public.status_code == 422
    if "\x00" in blank:
        assert mine.status_code == sup.status_code == 422
        assert _rows(fresh_weather_engine, "SELECT 1 FROM problems") == []
    else:
        assert mine.status_code == 201, mine.text
        assert mine.json()["description"] == ""


async def test_the_text_is_stored_stripped(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
) -> None:
    ids = await _roster(api, accounts)
    async with api(*WORK, user_id=ids["maria"]) as client:
        made = await client.post(
            f"{BASE}/me/problems", json={**REPORT, "description": "  wet floor \n"}
        )
    assert made.json()["description"] == "wet floor"


@pytest.mark.parametrize(
    "bad",
    [
        {"category": "weather"},
        {"description": "wet\x00"},
        {"description": "x" * 1001},
        {"areaId": "ten"},
    ],
)
async def test_the_report_fields_are_bounded(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts, bad: dict[str, Any]
) -> None:
    ids = await _roster(api, accounts)
    async with api(*WORK, user_id=ids["maria"]) as client:
        sent = await client.post(f"{BASE}/me/problems", json={**REPORT, **bad})
    assert sent.status_code == 422


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("POST", "me/problems"),
        ("GET", "me/problems"),
        ("GET", "me/photo-upload"),
        ("POST", f"me/visits/{UUID(int=1)}/photos"),
        ("POST", f"me/problems/{UUID(int=1)}/photos"),
    ],
)
async def test_cleaner_problem_routes_need_the_work_key_and_a_staff_record(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    method: str,
    path: str,
) -> None:
    ids = await _roster(api, accounts)
    body = {"json": REPORT if path == "me/problems" else {"fileId": str(uuid4())}}
    async with api(*MANAGER, user_id=ids["maria"]) as client:  # no work key
        assert (
            await client.request(method, f"{BASE}/{path}", **body)
        ).status_code == 403
    async with api(*WORK) as client:  # key, but not cleaning staff
        assert (
            await client.request(method, f"{BASE}/{path}", **body)
        ).status_code == 403


async def test_signed_out_callers_are_refused_on_the_private_routes() -> None:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        for path in ("me/problems", "me/photo-upload", "problems"):
            assert (await client.get(f"{BASE}/{path}")).status_code == 401, path
        resolve = await client.post(f"{BASE}/problems/{UUID(int=1)}/resolve", json={})
        assert resolve.status_code == 401


# --- supervisors: scope, list, resolve ------------------------------------------


async def _two_reports(
    api: Callable[..., httpx.AsyncClient], ids: dict[str, UUID]
) -> tuple[str, str]:
    async with api(*WORK, user_id=ids["maria"]) as client:
        terminal = (await client.post(f"{BASE}/me/problems", json=REPORT)).json()
    async with api(*WORK, user_id=ids["sam"]) as client:
        tower = (
            await client.post(f"{BASE}/me/problems", json={**REPORT, "areaId": 20})
        ).json()
    return terminal["id"], tower["id"]


async def test_supervisors_see_only_the_buildings_they_hold(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    terminal, tower = await _two_reports(api, ids)
    sup = accounts.add("sup@gaa.example.com", "Sam", "Supervisor")
    async with api(*MANAGER) as client:
        everything = (await client.get(f"{BASE}/problems")).json()
        await client.post(
            f"{BASE}/grants", json={"email": "sup@gaa.example.com", "buildingIds": [2]}
        )
    async with api(*SUPERVISOR, user_id=sup.id) as client:
        scoped = (await client.get(f"{BASE}/problems")).json()
        other = await client.get(f"{BASE}/problems", params={"buildingId": 1})
    assert {row["id"] for row in everything} == {terminal, tower}
    assert [row["id"] for row in scoped] == [tower]
    assert scoped[0]["source"] == "cleaner"
    assert scoped[0]["buildingId"] == 2
    assert other.status_code == 200
    assert other.json() == []


async def test_a_supervisor_without_grants_sees_nothing_and_needs_the_key(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    await _two_reports(api, ids)
    async with api(*SUPERVISOR) as client:
        assert (await client.get(f"{BASE}/problems")).json() == []
    for keys in ((), WORK, ("janitorial.view",)):
        async with api(*keys, user_id=ids["maria"]) as client:
            assert (await client.get(f"{BASE}/problems")).status_code == 403


async def test_the_list_filters_by_status_and_is_paged(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    first, _second = await _two_reports(api, ids)
    async with api(*MANAGER) as client:
        await client.post(f"{BASE}/problems/{first}/resolve", json={})
        opened = (
            await client.get(f"{BASE}/problems", params={"status": "open"})
        ).json()
        done = (
            await client.get(f"{BASE}/problems", params={"status": "resolved"})
        ).json()
        paged = (await client.get(f"{BASE}/problems", params={"limit": 1})).json()
        too_big = await client.get(f"{BASE}/problems", params={"limit": 500})
    assert [row["id"] for row in done] == [first]
    assert first not in {row["id"] for row in opened}
    assert len(paged) == 1
    assert too_big.status_code == 422


async def test_resolving_is_scoped_and_happens_once(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    terminal, tower = await _two_reports(api, ids)
    sup = accounts.add("sup@gaa.example.com", "Sam", "Supervisor")
    async with api(*MANAGER) as client:
        await client.post(
            f"{BASE}/grants", json={"email": "sup@gaa.example.com", "buildingIds": [2]}
        )
    async with api(*SUPERVISOR, user_id=sup.id) as client:
        outside = await client.post(f"{BASE}/problems/{terminal}/resolve", json={})
        done = await client.post(
            f"{BASE}/problems/{tower}/resolve", json={"note": " Mopped "}
        )
        again = await client.post(f"{BASE}/problems/{tower}/resolve", json={})
        missing = await client.post(f"{BASE}/problems/{uuid4()}/resolve", json={})
    async with api(*WORK, user_id=ids["sam"]) as client:  # a cleaner cannot resolve
        by_cleaner = await client.post(f"{BASE}/problems/{tower}/resolve", json={})
    assert outside.status_code == 404  # same as missing: no probing other sites
    assert missing.status_code == 404
    assert done.status_code == 200
    assert done.json()["status"] == "resolved"
    assert done.json()["resolutionNote"] == "Mopped"
    assert again.status_code == 409
    assert by_cleaner.status_code == 403


async def test_the_text_may_be_left_out_and_a_retry_still_matches(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    bare = {"areaId": 10, "category": "spill", "idempotencyKey": "outbox-key-0002"}
    async with api(*WORK, user_id=ids["maria"]) as client:
        made = await client.post(f"{BASE}/me/problems", json=bare)
        again = await client.post(
            f"{BASE}/me/problems", json={**bare, "description": "  "}
        )
        other = await client.post(
            f"{BASE}/me/problems", json={**bare, "description": "Now with text"}
        )
        no_kind = await client.post(f"{BASE}/me/problems", json={"areaId": 10})
        mine = (await client.get(f"{BASE}/me/problems")).json()
    assert made.status_code == 201, made.text
    assert made.json()["description"] == ""
    assert again.json()["id"] == made.json()["id"]
    assert other.status_code == 409
    assert no_kind.status_code == 422
    assert [row["description"] for row in mine] == [""]


async def test_a_report_says_who_has_it_since_when_and_how_it_ended(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
) -> None:
    ids = await _roster(api, accounts)
    terminal, tower = await _two_reports(api, ids)
    sup = accounts.add("sup@gaa.example.com", "Sam", "Supervisor")
    async with api(*MANAGER) as client:
        await client.post(
            f"{BASE}/grants", json={"email": "sup@gaa.example.com", "buildingIds": [2]}
        )
    async with api(*SUPERVISOR, user_id=sup.id) as client:
        outside = await client.post(f"{BASE}/problems/{terminal}/acknowledge")
        missing = await client.post(f"{BASE}/problems/{uuid4()}/acknowledge")
        taken = await client.post(f"{BASE}/problems/{tower}/acknowledge")
        repeated = await client.post(f"{BASE}/problems/{tower}/acknowledge")
        listed = (await client.get(f"{BASE}/problems")).json()
    async with api(*WORK, user_id=ids["sam"]) as client:
        by_cleaner = await client.post(f"{BASE}/problems/{tower}/acknowledge")
        waiting = (await client.get(f"{BASE}/me/problems")).json()[0]
    async with api(*SUPERVISOR, user_id=sup.id) as client:
        done = await client.post(f"{BASE}/problems/{tower}/resolve", json={})
        late = await client.post(f"{BASE}/problems/{tower}/acknowledge")
    async with api(*WORK, user_id=ids["sam"]) as client:
        sorted_ = (await client.get(f"{BASE}/me/problems")).json()[0]
    assert outside.status_code == missing.status_code == 404
    assert by_cleaner.status_code == 403
    assert taken.status_code == 200, taken.text
    assert taken.json()["handledBy"] == "Sam Supervisor"
    assert repeated.json()["handledSince"] == taken.json()["handledSince"]
    assert listed[0]["handledBy"] == "Sam Supervisor"
    assert waiting["status"] == "open"
    assert waiting["handledBy"] == "Sam Supervisor"
    assert "handledByMe" not in waiting
    assert waiting["handledSince"] == taken.json()["handledSince"]
    assert done.status_code == 200, done.text
    assert late.status_code == 409
    assert sorted_["resolvedAt"] is not None
    assert sorted_["handledBy"] == "Sam Supervisor"
    assert sorted_["resolvedBy"] == "Sam Supervisor"
    assert waiting["resolvedBy"] is None


async def test_supervisors_with_the_same_name_see_their_own_handling_state(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    _, tower = await _two_reports(api, ids)
    first_email = "supervisor-one@example.com"
    second_email = "supervisor-two@example.com"
    first = accounts.add(first_email, "Sam", "Supervisor")
    second = accounts.add(second_email, "Sam", "Supervisor")
    async with api(*MANAGER) as client:
        for email in (first_email, second_email):
            grant = await client.post(
                f"{BASE}/grants", json={"email": email, "buildingIds": [2]}
            )
            assert grant.status_code < 300, grant.text

    async with api(*SUPERVISOR, user_id=first.id) as client:
        taken = await client.post(f"{BASE}/problems/{tower}/acknowledge")
        assert taken.status_code == 200, taken.text
        assert taken.json()["handledBy"] == "Sam Supervisor"
        assert taken.json()["handledByMe"] is True

    async with api(*SUPERVISOR, user_id=second.id) as client:
        other = (await client.get(f"{BASE}/problems")).json()[0]
        assert other["handledBy"] == "Sam Supervisor"
        assert other["handledByMe"] is False
        takeover = await client.post(f"{BASE}/problems/{tower}/acknowledge")
        assert takeover.status_code == 200, takeover.text
        assert takeover.json()["handledByMe"] is True

    async with api(*SUPERVISOR, user_id=first.id) as client:
        former = (await client.get(f"{BASE}/problems")).json()[0]
        assert former["handledBy"] == "Sam Supervisor"
        assert former["handledByMe"] is False


async def test_a_report_sent_late_needs_the_cleaners_own_shift(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    clock: Callable[..., None],
) -> None:
    ids = await _roster(api, accounts)  # 06:00 to 14:00
    clock(_at(TODAY, time(18, 0)))
    made_at = _at(TODAY, time(13, 0)).isoformat()
    async with api(*WORK, user_id=ids["maria"]) as client:
        unsaid = await client.post(f"{BASE}/me/problems", json=REPORT)
        late = await client.post(
            f"{BASE}/me/problems", json={**REPORT, "scannedAt": made_at}
        )
        elsewhere = await client.post(
            f"{BASE}/me/problems",
            json={**REPORT, "areaId": 20, "scannedAt": made_at},
        )
        stale = await client.post(
            f"{BASE}/me/problems",
            json={**REPORT, "scannedAt": _at(TODAY, time(5, 0)).isoformat()},
        )
        unzoned = await client.post(
            f"{BASE}/me/problems",
            json={**REPORT, "scannedAt": f"{TODAY}T13:00:00"},
        )
    assert unsaid.status_code == 403
    assert late.status_code == 201, late.text
    assert datetime.fromisoformat(late.json()["scannedAt"]) == _at(TODAY, time(13, 0))
    assert elsewhere.status_code == 403
    assert stale.status_code == unzoned.status_code == 422


# --- public report through the QR label ----------------------------------------


@pytest.mark.usefixtures("api")
async def test_a_public_report_needs_no_sign_in_and_stores_no_personal_data(
    fresh_weather_engine: Engine,
) -> None:
    sent = await _public(_public_body())
    assert sent.status_code == 202
    assert sent.json() == {"received": True}
    (row,) = _rows(
        fresh_weather_engine,
        "SELECT area_id, source, reported_by_staff_id, status FROM problems",
    )
    assert tuple(row) == (10, "public", None, "open")


async def test_public_reports_reach_the_supervisors_list(
    api: Callable[..., httpx.AsyncClient],
) -> None:
    await _public(_public_body())
    async with api(*MANAGER) as client:
        listed = (await client.get(f"{BASE}/problems")).json()
    assert listed[0]["source"] == "public"
    assert listed[0]["reporterStaffId"] is None


@pytest.mark.usefixtures("api")
async def test_every_unusable_label_gets_the_same_answer(
    fresh_weather_engine: Engine,
) -> None:
    with fresh_weather_engine.begin() as connection:
        connection.execute(text("UPDATE areas SET active = false WHERE id = 11"))
    good = _signed("GND-A0010")
    version, code, signature = good.split(".")
    bad = [
        "GND-A0010",  # bare printed code
        f"{version}.{code}.{'0' * len(signature)}",  # forged
        f"{version}.GND-A0011.{signature}",  # signature moved
        _signed("GND-A9999"),  # genuine signature, no such area
        _signed("GND-A0011"),  # genuine signature, area retired
        "",
    ]
    answers = set()
    for token in bad:
        sent = await _public({**_public_body(), "qrToken": token})
        assert sent.status_code == 422, token
        answers.add(sent.text)
    assert len(answers) == 1
    assert _rows(fresh_weather_engine, "SELECT 1 FROM problems") == []


@pytest.mark.usefixtures("api")
async def test_a_public_report_is_bounded_in_what_it_accepts() -> None:
    for extra in (
        {"category": "weather"},
        {"description": ""},
        {"description": "x" * 1001},
        {"qrToken": "v1." + "a" * 200},
    ):
        assert (await _public({**_public_body(), **extra})).status_code == 422


@pytest.mark.usefixtures("api")
async def test_turnstile_failure_stores_nothing(
    fresh_weather_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: list[str | None] = []

    async def refuse(
        _request: object, token: str | None, *_a: object, **_k: object
    ) -> None:
        seen.append(token)
        raise VerificationFailedError

    monkeypatch.setattr(router_module, "require_turnstile", refuse)
    sent = await _public(_public_body(turnstileToken="bad"))
    assert sent.status_code == 400
    assert seen == ["bad"]
    assert _rows(fresh_weather_engine, "SELECT 1 FROM problems") == []


@pytest.mark.usefixtures("api")
async def test_the_address_rate_limit_is_enforced_before_any_work(
    fresh_weather_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
    patch_limiter_hit: Callable[..., None],
) -> None:
    monkeypatch.setattr(limiter, "enabled", True)
    patch_limiter_hit(lambda *_a, **_k: False)
    sent = await _public(_public_body())
    assert sent.status_code == 429
    assert _rows(fresh_weather_engine, "SELECT 1 FROM problems") == []


def test_the_public_route_declares_a_per_minute_and_a_per_hour_limit() -> None:
    assert router_module.PUBLIC_REPORT_LIMIT == "5/minute"
    assert router_module.PUBLIC_REPORT_HOURLY_LIMIT == "30/hour"
    declared = {
        limit.limit.__str__()
        for limits in vars(limiter)["_route_limits"].values()
        for limit in limits
        if limit.scope and str(limit.scope).startswith("janitorial-public-problem")
    }
    assert declared == {"5 per 1 minute", "30 per 1 hour"}


@pytest.mark.usefixtures("api")
async def test_one_area_takes_a_bounded_number_of_public_reports_an_hour(
    fresh_weather_engine: Engine,
) -> None:
    for number in range(problems.PUBLIC_PER_AREA_PER_HOUR):
        sent = await _public_from(f"203.0.113.{number}", _public_body())
        assert sent.status_code == 202
    over = await _public_from("203.0.113.200", _public_body())
    other_area = await _public_from("203.0.113.200", _public_body("GND-A0020"))
    assert over.status_code == 429
    assert other_area.status_code == 202
    (count,) = _rows(
        fresh_weather_engine, "SELECT count(*) FROM problems WHERE area_id = 10"
    )[0]
    assert count == problems.PUBLIC_PER_AREA_PER_HOUR


@pytest.mark.usefixtures("api")
async def test_one_address_cannot_use_up_an_areas_allowance(
    fresh_weather_engine: Engine,
) -> None:
    limit = problems.PUBLIC_PER_ADDRESS_PER_AREA_PER_HOUR
    for _ in range(limit):
        assert (await _public_from("192.0.2.7", _public_body())).status_code == 202
    assert (await _public_from("192.0.2.7", _public_body())).status_code == 429
    # Another address still reports, and the same address may report elsewhere.
    assert (await _public_from("192.0.2.8", _public_body())).status_code == 202
    assert (
        await _public_from("192.0.2.7", _public_body("GND-A0020"))
    ).status_code == 202
    stored = _rows(fresh_weather_engine, "SELECT reporter_key FROM problems")
    assert all("192.0.2" not in str(row[0]) for row in stored)  # never the address


@pytest.mark.usefixtures("api")
async def test_an_ipv6_sender_shares_one_allowance_per_64(
    fresh_weather_engine: Engine,
) -> None:
    # Rotating through one /64 is one sender; another /64 is another.
    for number in range(problems.PUBLIC_PER_ADDRESS_PER_AREA_PER_HOUR):
        sent = await _public_from(f"2001:db8:1:2::{number + 1}", _public_body())
        assert sent.status_code == 202
    assert (
        await _public_from("2001:db8:1:2:ffff::9", _public_body())
    ).status_code == 429
    assert (await _public_from("2001:db8:1:3::1", _public_body())).status_code == 202
    keys = {
        row[0]
        for row in _rows(fresh_weather_engine, "SELECT reporter_key FROM problems")
    }
    assert len(keys) == 2


@pytest.mark.usefixtures("api")
async def test_sender_keys_are_cleared_after_the_cap_window(
    fresh_weather_engine: Engine,
) -> None:
    assert (await _public_from("192.0.2.50", _public_body())).status_code == 202
    with fresh_weather_engine.begin() as connection:
        connection.execute(
            text("UPDATE problems SET created_at = now() - interval '61 minutes'")
        )
    # The old report no longer counts toward the cap, and its key is cleared by
    # the next report; the new one keeps its key for the window.
    assert (
        await _public_from("192.0.2.51", _public_body("GND-A0020"))
    ).status_code == 202
    rows = _rows(
        fresh_weather_engine,
        "SELECT area_id, reporter_key IS NULL FROM problems ORDER BY area_id",
    )
    assert [tuple(row) for row in rows] == [(10, True), (20, False)]
    for _ in range(problems.PUBLIC_PER_ADDRESS_PER_AREA_PER_HOUR):
        assert (await _public_from("192.0.2.50", _public_body())).status_code == 202


@pytest.mark.usefixtures("api")
async def test_parallel_reports_cannot_exceed_the_area_cap(
    fresh_weather_engine: Engine,
) -> None:
    sent = await asyncio.gather(
        *(
            _public_from(f"203.0.113.{number}", _public_body())
            for number in range(problems.PUBLIC_PER_AREA_PER_HOUR + 8)
        )
    )
    codes = sorted(response.status_code for response in sent)
    assert codes.count(202) == problems.PUBLIC_PER_AREA_PER_HOUR
    assert set(codes) == {202, 429}
    (count,) = _rows(
        fresh_weather_engine, "SELECT count(*) FROM problems WHERE area_id = 10"
    )[0]
    assert count == problems.PUBLIC_PER_AREA_PER_HOUR


@pytest.mark.usefixtures("api")
async def test_parallel_reports_from_one_address_cannot_exceed_its_cap(
    fresh_weather_engine: Engine,
) -> None:
    sent = await asyncio.gather(
        *(_public_from("192.0.2.9", _public_body()) for _ in range(6))
    )
    codes = [response.status_code for response in sent]
    assert codes.count(202) == problems.PUBLIC_PER_ADDRESS_PER_AREA_PER_HOUR
    stored = _rows(fresh_weather_engine, "SELECT count(*) FROM problems")[0][0]
    assert stored == problems.PUBLIC_PER_ADDRESS_PER_AREA_PER_HOUR


# --- photo proof ------------------------------------------------------------------


@pytest.fixture
def usable(monkeypatch: pytest.MonkeyPatch) -> list[tuple[UUID, str, str]]:
    """Stand in for the storage check: every file is a finished upload; calls recorded."""
    calls: list[tuple[UUID, str, str]] = []

    async def fake(
        file_id: UUID,
        *,
        organisation_id: str,
        purpose: str,
        **_uploader: object,
    ) -> bool:
        calls.append((file_id, organisation_id, purpose))
        return True

    monkeypatch.setattr(uploads, "file_is_usable", fake)
    return calls


async def _own(api: Callable[..., httpx.AsyncClient], name: str, slug: str) -> None:
    """Link a contractor to its organisation through the API, as an admin would."""
    async with api(*MANAGER) as client:
        listed = (await client.get(f"{BASE}/staff")).json()["contractors"]
        contractor = next(row for row in listed if row["name"] == name)
        linked = await client.put(
            f"{BASE}/contractors/{contractor['id']}/organisation",
            json={
                "organisationSlug": slug,
                "expectedRevision": contractor["revision"],
            },
        )
    assert linked.status_code == 200, linked.text


async def _visit(client: httpx.AsyncClient, token: str) -> str:
    return (await client.post(f"{BASE}/me/visits", json={"qrToken": token})).json()[
        "id"
    ]


async def test_a_contractor_without_an_organisation_cannot_attach_a_photo(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    fresh_weather_engine: Engine,
    usable: list[tuple[UUID, str, str]],
) -> None:
    ids = await _roster(api, accounts)
    async with api(*WORK, user_id=ids["maria"]) as client:
        problem = (await client.post(f"{BASE}/me/problems", json=REPORT)).json()["id"]
        setup = await client.get(f"{BASE}/me/photo-upload")
        sent = await client.post(
            f"{BASE}/me/problems/{problem}/photos", json={"fileId": str(uuid4())}
        )
    assert setup.json() == {"ready": False, "organisationId": None}
    assert sent.status_code == 409
    assert sent.json()["code"] == "PHOTO_PROOF_UNAVAILABLE"
    assert usable == []  # storage was never asked
    assert _rows(fresh_weather_engine, "SELECT 1 FROM proof_photos") == []


@pytest.mark.usefixtures("fresh_weather_engine")
async def test_a_photo_must_be_owned_by_the_contractors_organisation(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    orgs: dict[str, str],
    usable: list[tuple[UUID, str, str]],
) -> None:
    ids = await _roster(api, accounts)
    await _own(api, "CleanCo", "cleanco")
    await _own(api, "Other Cleaners", "other-cleaners")
    first, second = uuid4(), uuid4()
    async with api(*WORK, user_id=ids["maria"]) as client:
        visit = await _visit(client, qr.sign_area("GND-A0010"))
        setup = (await client.get(f"{BASE}/me/photo-upload")).json()
        on_visit = await client.post(
            f"{BASE}/me/visits/{visit}/photos", json={"fileId": str(first)}
        )
    async with api(*WORK, user_id=ids["sam"]) as client:
        sams_visit = await _visit(client, qr.sign_area("GND-A0020"))
        on_theirs = await client.post(
            f"{BASE}/me/visits/{sams_visit}/photos", json={"fileId": str(second)}
        )
    assert setup == {"ready": True, "organisationId": orgs["cleanco"]}
    assert on_visit.status_code == 201
    assert on_theirs.status_code == 201
    assert on_visit.json()["organisationId"] == orgs["cleanco"]
    # The organisation is the contractor's, never anything the client sent.
    assert usable == [
        (first, orgs["cleanco"], "janitorial-photo"),
        (second, orgs["other-cleaners"], "janitorial-photo"),
    ]


@pytest.mark.usefixtures("orgs")
async def test_an_upload_storage_does_not_accept_is_refused(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    fresh_weather_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def none(*_a: object, **_k: object) -> bool:
        return False

    monkeypatch.setattr(uploads, "file_is_usable", none)
    ids = await _roster(api, accounts)
    await _own(api, "CleanCo", "cleanco")
    async with api(*WORK, user_id=ids["maria"]) as client:
        visit = await _visit(client, qr.sign_area("GND-A0010"))
        sent = await client.post(
            f"{BASE}/me/visits/{visit}/photos", json={"fileId": str(uuid4())}
        )
    assert sent.status_code == 422
    assert _rows(fresh_weather_engine, "SELECT 1 FROM proof_photos") == []


@pytest.mark.usefixtures("usable")
@pytest.mark.usefixtures("orgs")
@pytest.mark.usefixtures("fresh_weather_engine")
async def test_photos_attach_only_to_the_cleaners_own_records_once_and_up_to_a_cap(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
) -> None:
    ids = await _roster(api, accounts)
    await _own(api, "CleanCo", "cleanco")
    await _own(api, "Other Cleaners", "other-cleaners")
    async with api(*WORK, user_id=ids["maria"]) as client:
        visit = await _visit(client, qr.sign_area("GND-A0010"))
        problem = (await client.post(f"{BASE}/me/problems", json=REPORT)).json()["id"]
    async with api(*WORK, user_id=ids["sam"]) as client:
        on_visit = await client.post(
            f"{BASE}/me/visits/{visit}/photos", json={"fileId": str(uuid4())}
        )
        on_problem = await client.post(
            f"{BASE}/me/problems/{problem}/photos", json={"fileId": str(uuid4())}
        )
    assert on_visit.status_code == 404
    assert on_problem.status_code == 404
    same = str(uuid4())
    async with api(*WORK, user_id=ids["maria"]) as client:
        one = await client.post(
            f"{BASE}/me/problems/{problem}/photos", json={"fileId": same}
        )
        twice = await client.post(
            f"{BASE}/me/problems/{problem}/photos", json={"fileId": same}
        )
        for _ in range(4):
            await client.post(
                f"{BASE}/me/problems/{problem}/photos", json={"fileId": str(uuid4())}
            )
        capped = await client.post(
            f"{BASE}/me/problems/{problem}/photos", json={"fileId": str(uuid4())}
        )
        mine = (await client.get(f"{BASE}/me/problems")).json()
    assert one.status_code == 201
    assert twice.status_code == 409
    assert capped.status_code == 409
    assert len(mine[0]["photos"]) == 5
    assert mine[0]["photos"][0]["fileId"] == same
    async with api(*MANAGER) as client:
        listed = (await client.get(f"{BASE}/problems")).json()
    assert len(listed[0]["photos"]) == 5


@pytest.mark.usefixtures("usable")
@pytest.mark.usefixtures("orgs")
async def test_parallel_photo_attaches_cannot_exceed_the_cap(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    fresh_weather_engine: Engine,
) -> None:
    ids = await _roster(api, accounts)
    await _own(api, "CleanCo", "cleanco")
    async with api(*WORK, user_id=ids["maria"]) as client:
        problem = (await client.post(f"{BASE}/me/problems", json=REPORT)).json()["id"]
        sent = await asyncio.gather(
            *(
                client.post(
                    f"{BASE}/me/problems/{problem}/photos",
                    json={"fileId": str(uuid4())},
                )
                for _ in range(9)
            )
        )
    codes = [response.status_code for response in sent]
    assert codes.count(201) == 5
    assert codes.count(409) == 4
    stored = _rows(fresh_weather_engine, "SELECT count(*) FROM proof_photos")[0][0]
    assert stored == 5


async def test_an_oversized_area_id_is_a_validation_error_not_a_server_error(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
) -> None:
    ids = await _roster(api, accounts)
    async with api(*WORK, user_id=ids["maria"]) as client:
        report = await client.post(
            f"{BASE}/me/problems", json={**REPORT, "areaId": 2**31}
        )
    async with api(*MANAGER) as client:
        qr_code = await client.get(f"{BASE}/areas/{2**31}/qr")
    assert report.status_code == 422
    assert qr_code.status_code == 422


@pytest.mark.usefixtures("usable")
@pytest.mark.usefixtures("fresh_weather_engine")
async def test_a_supervisor_with_the_building_can_fetch_its_problem_photo(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    orgs: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ids = await _roster(api, accounts)
    await _own(api, "CleanCo", "cleanco")
    await _own(api, "Other Cleaners", "other-cleaners")
    terminal, tower = await _two_reports(api, ids)
    sup = accounts.add("sup@gaa.example.com", "Sam", "Supervisor")
    outsider = accounts.add("out@gaa.example.com", "Olu", "Outsider")
    file_ids = {"terminal": uuid4(), "tower": uuid4()}
    async with api(*WORK, user_id=ids["maria"]) as client:
        await client.post(
            f"{BASE}/me/problems/{terminal}/photos",
            json={"fileId": str(file_ids["terminal"])},
        )
    async with api(*WORK, user_id=ids["sam"]) as client:
        await client.post(
            f"{BASE}/me/problems/{tower}/photos",
            json={"fileId": str(file_ids["tower"])},
        )
    served: list[tuple[UUID, str, str]] = []

    async def link(
        file_id: UUID,
        *,
        organisation_id: str,
        purpose: str,
        session: AsyncSession,
        **_audit: object,  # actor and subject; test accounts are not main users
    ) -> str:
        served.append((file_id, organisation_id, purpose))
        # What the real helper does: stage on the session it is given. The route must
        # hand it the main database session (the janitorial one has no audit table).
        audit_service.stage_entry(
            session,
            entity_type="storage.upload",
            entity_id=str(file_id),
            record_type=purpose,
            record_id=str(file_id),
            action="link_issued",
            changes=[],
        )
        return f"https://files.example.test/{file_id}"

    monkeypatch.setattr(uploads, "authorised_private_link", link)
    async with api(*MANAGER) as client:
        await client.post(
            f"{BASE}/grants", json={"email": "sup@gaa.example.com", "buildingIds": [2]}
        )
        listed = (await client.get(f"{BASE}/problems")).json()
    photo = {row["id"]: row["photos"][0]["id"] for row in listed}
    # The supervisor is not a member of the contractor's organisation and holds no
    # janitorial.photos.read: the building grant alone decides.
    async with api(*SUPERVISOR, user_id=sup.id) as client:
        own = await client.get(f"{BASE}/problems/{tower}/photos/{photo[tower]}/link")
        other_site = await client.get(
            f"{BASE}/problems/{terminal}/photos/{photo[terminal]}/link"
        )
        crossed = await client.get(
            f"{BASE}/problems/{tower}/photos/{photo[terminal]}/link"
        )
        unknown = await client.get(f"{BASE}/problems/{tower}/photos/{uuid4()}/link")
    async with api(*SUPERVISOR, user_id=outsider.id) as client:  # no grants
        ungranted = await client.get(
            f"{BASE}/problems/{tower}/photos/{photo[tower]}/link"
        )
    async with api(*WORK, user_id=ids["maria"]) as client:  # not a supervisor
        by_cleaner = await client.get(
            f"{BASE}/problems/{tower}/photos/{photo[tower]}/link"
        )
    assert own.status_code == 200
    assert own.json()["url"] == f"https://files.example.test/{file_ids['tower']}"
    assert served == [(file_ids["tower"], orgs["other-cleaners"], "janitorial-photo")]
    async with async_session_factory() as check:
        stored = (
            await check.scalars(
                select(AuditEntry).where(AuditEntry.action == "link_issued")
            )
        ).all()
    assert [e.entity_id for e in stored] == [str(file_ids["tower"])]
    assert other_site.status_code == 404
    assert crossed.status_code == 404
    assert unknown.status_code == 404
    assert ungranted.status_code == 404
    assert by_cleaner.status_code == 403


@pytest.mark.usefixtures("usable")
@pytest.mark.usefixtures("fresh_weather_engine")
async def test_a_supervisor_with_the_building_can_fetch_its_visit_photo(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    orgs: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ids = await _roster(api, accounts)
    await _own(api, "CleanCo", "cleanco")
    await _own(api, "Other Cleaners", "other-cleaners")
    sup = accounts.add("sup@gaa.example.com", "Sam", "Supervisor")
    outsider = accounts.add("out@gaa.example.com", "Olu", "Outsider")
    file_ids = {"terminal": uuid4(), "tower": uuid4()}
    visits: dict[str, str] = {}
    photo: dict[str, str] = {}
    async with api(*WORK, user_id=ids["maria"]) as client:
        visits["terminal"] = await _visit(client, qr.sign_area("GND-A0010"))
        sent = await client.post(
            f"{BASE}/me/visits/{visits['terminal']}/photos",
            json={"fileId": str(file_ids["terminal"])},
        )
        photo["terminal"] = sent.json()["id"]
    async with api(*WORK, user_id=ids["sam"]) as client:
        visits["tower"] = await _visit(client, qr.sign_area("GND-A0020"))
        sent = await client.post(
            f"{BASE}/me/visits/{visits['tower']}/photos",
            json={"fileId": str(file_ids["tower"])},
        )
        photo["tower"] = sent.json()["id"]
    served: list[tuple[UUID, str, str]] = []

    async def link(
        file_id: UUID,
        *,
        organisation_id: str,
        purpose: str,
        session: AsyncSession,
        **_audit: object,  # actor and subject; test accounts are not main users
    ) -> str:
        served.append((file_id, organisation_id, purpose))
        # What the real helper does: stage on the session it is given. The route must
        # hand it the main database session (the janitorial one has no audit table).
        audit_service.stage_entry(
            session,
            entity_type="storage.upload",
            entity_id=str(file_id),
            record_type=purpose,
            record_id=str(file_id),
            action="link_issued",
            changes=[],
        )
        return f"https://files.example.test/{file_id}"

    monkeypatch.setattr(uploads, "authorised_private_link", link)
    async with api(*MANAGER) as client:
        await client.post(
            f"{BASE}/grants", json={"email": "sup@gaa.example.com", "buildingIds": [2]}
        )
    tower, terminal = visits["tower"], visits["terminal"]
    async with api(*VISIT_VIEWER, user_id=sup.id) as client:
        own = await client.get(f"{BASE}/visits/{tower}/photos/{photo['tower']}/link")
        other_site = await client.get(
            f"{BASE}/visits/{terminal}/photos/{photo['terminal']}/link"
        )
        crossed = await client.get(
            f"{BASE}/visits/{tower}/photos/{photo['terminal']}/link"
        )
        unknown = await client.get(f"{BASE}/visits/{tower}/photos/{uuid4()}/link")
    async with api(*VISIT_VIEWER, user_id=outsider.id) as client:  # no grants
        ungranted = await client.get(
            f"{BASE}/visits/{tower}/photos/{photo['tower']}/link"
        )
    async with api(*WORK, user_id=ids["maria"]) as client:  # not a supervisor
        by_cleaner = await client.get(
            f"{BASE}/visits/{tower}/photos/{photo['tower']}/link"
        )
    async with api(*SUPERVISOR, user_id=sup.id) as client:  # grant, but no key
        no_key = await client.get(f"{BASE}/visits/{tower}/photos/{photo['tower']}/link")
    async with api(*MANAGER) as client:  # scope.manage sees all buildings, no key
        manager_no_key = await client.get(
            f"{BASE}/visits/{tower}/photos/{photo['tower']}/link"
        )
    async with api(*MANAGER, VISIT_PHOTOS, user_id=uuid4()) as client:
        manager_with_key = await client.get(
            f"{BASE}/visits/{terminal}/photos/{photo['terminal']}/link"
        )
    async with api(*SUPERVISOR, superuser=True, user_id=uuid4()) as client:
        root = await client.get(
            f"{BASE}/visits/{terminal}/photos/{photo['terminal']}/link"
        )
    async with api(*MANAGER) as client:
        grants = (await client.get(f"{BASE}/grants")).json()
        for grant in grants:
            if grant["userId"] == str(sup.id):
                await client.post(f"{BASE}/grants/{grant['id']}/revoke")
    async with api(*VISIT_VIEWER, user_id=sup.id) as client:
        revoked = await client.get(
            f"{BASE}/visits/{tower}/photos/{photo['tower']}/link"
        )
    assert no_key.status_code == 403
    assert manager_no_key.status_code == 403
    assert manager_with_key.status_code == 200
    assert root.status_code == 200
    assert revoked.status_code == 404
    assert own.status_code == 200
    assert own.json()["url"] == f"https://files.example.test/{file_ids['tower']}"
    assert served[0] == (
        file_ids["tower"],
        orgs["other-cleaners"],
        "janitorial-photo",
    )
    assert len(served) == 3  # own, manager with the key, superuser
    assert other_site.status_code == 404
    assert crossed.status_code == 404
    assert unknown.status_code == 404
    assert ungranted.status_code == 404
    assert by_cleaner.status_code == 403


def test_the_janitor_photo_purpose_is_private_and_owned_by_an_organisation_product() -> (
    None
):
    purpose = uploads.PURPOSES["janitorial-photo"]
    assert purpose.public is False
    assert purpose.strip_metadata is True
    assert purpose.read_key == "janitorial.photos.read"
    assert purpose.max_bytes <= 10 * 1024 * 1024


@pytest.mark.usefixtures("fresh_weather_engine")
async def test_the_upload_must_have_been_started_by_the_acting_cleaner(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    orgs: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ids = await _roster(api, accounts)
    await _own(api, "CleanCo", "cleanco")
    mine, colleagues = uuid4(), uuid4()
    # file id -> (organisation, uploader), as the storage table would answer.
    table = {
        mine: (orgs["cleanco"], ids["maria"]),
        colleagues: (orgs["cleanco"], uuid4()),
    }

    async def fake(
        file_id: UUID,
        *,
        organisation_id: str,
        purpose: str,
        uploader_id: UUID | None = None,
    ) -> bool:
        found = table.get(file_id)
        return (
            found is not None
            and found[0] == organisation_id
            and purpose == "janitorial-photo"
            and (uploader_id is None or found[1] == uploader_id)
        )

    monkeypatch.setattr(uploads, "file_is_usable", fake)
    async with api(*WORK, user_id=ids["maria"]) as client:
        problem = (await client.post(f"{BASE}/me/problems", json=REPORT)).json()["id"]
        own = await client.post(
            f"{BASE}/me/problems/{problem}/photos", json={"fileId": str(mine)}
        )
        other = await client.post(
            f"{BASE}/me/problems/{problem}/photos", json={"fileId": str(colleagues)}
        )
        unknown = await client.post(
            f"{BASE}/me/problems/{problem}/photos", json={"fileId": str(uuid4())}
        )
    assert own.status_code == 201
    assert other.status_code == unknown.status_code == 422
    assert other.json() == unknown.json()  # a colleague's upload id is not revealed
