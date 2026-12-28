"""A TAF with a coding error is stopped before it goes out, and so is one that is too
early (#4980). Off, the findings are advice, as before."""

from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from src.aviationmet import service_taf, taf_remaining, taf_schedule
from src.aviationmet.models import Taf
from src.aviationmet.rendering_taf import render_taf
from src.aviationmet.schemas_taf import TafCreate
from src.aviationmet.taf_schedule import TafIssueTime
from src.exceptions import AppValidationError
from src.iwxxm import taf as taf_reader
from src.iwxxm.aviation_rules import validate_aviation
from tests.aviationmet.test_taf import TAFS, _body, _check, _draft, _issue
from tests.aviationmet.test_warning_routes import World, _world

START = datetime(2026, 12, 24, 18, tzinfo=UTC)
BASE: dict[str, Any] = {
    "wind_direction_deg": 120,
    "wind_speed_kt": 12,
    "visibility_m": 9999,
    "clouds": [{"amount": "FEW", "height_ft": 2000}],
}


def _hours(first: int, last: int) -> dict[str, datetime]:
    return {
        "from_time": START + timedelta(hours=first),
        "to_time": START + timedelta(hours=last),
    }


def _text(base: dict[str, Any], *changes: dict[str, Any]) -> str:
    payload = TafCreate.model_validate(
        {
            "aerodrome": "TGPY",
            "valid_from": START,
            "valid_to": START + timedelta(hours=24),
            "forecast": {"base": BASE | base, "changes": list(changes)},
        }
    )
    taf = Taf(
        message_type="TAF",
        aerodrome=payload.aerodrome,
        valid_from=payload.valid_from.replace(tzinfo=None),
        valid_to=payload.valid_to.replace(tzinfo=None),
        forecast=payload.forecast.model_dump(mode="json"),
    )
    return render_taf(taf, now=START.replace(hour=16))


def _errors(text: str) -> list[str]:
    found = validate_aviation("TAF", "TGPY", text)
    return [issue.code for issue in found if issue.severity == "error"]


# --- what the desk writes ----------------------------------------------------------


@pytest.mark.parametrize(
    ("base", "changes", "text"),
    [
        ({"wind_speed_kt": 105, "gust_kt": 130}, [], "120P99GP99KT 9999 FEW020"),
        ({"wind_direction_deg": None, "wind_speed_kt": 0}, [], "00000KT 9999 FEW020"),
        ({"wind_speed_kt": 80, "gust_kt": 100}, [], "12080GP99KT 9999 FEW020"),
        ({"wind_speed_kt": 80, "gust_kt": 99}, [], "12080G99KT 9999 FEW020"),
        (
            {
                "visibility_m": 300,
                "weather": ["FG"],
                "clouds": [],
                "vertical_visibility_ft": 200,
            },
            [],
            "12012KT 0300 FG VV002",
        ),
        ({"weather": ["NSC", "-RA"], "clouds": []}, [], "12012KT 9999 -RA NSC"),
        (
            {},
            [
                {
                    "indicator": "PROB30 TEMPO",
                    **_hours(2, 6),
                    "visibility_m": 3000,
                    "weather": ["SHRA"],
                }
            ],
            "12012KT 9999 FEW020 PROB30 TEMPO 2420/2424 3000 SHRA",
        ),
    ],
)
def test_the_desk_writes_it_and_both_readers_accept_it(
    base: dict[str, Any], changes: list[dict[str, Any]], text: str
) -> None:
    written = _text(base, *changes)
    assert written == f"TAF TGPY 241600Z 2418/2518 {text}="
    assert _errors(written) == []
    assert taf_reader.parse(written, START).base is not None


@pytest.mark.parametrize(
    "base",
    [
        {"vertical_visibility_ft": 200},  # beside a cloud layer
        {"vertical_visibility_ft": 250, "clouds": []},
        {
            "cavok": True,
            "visibility_m": None,
            "clouds": [],
            "vertical_visibility_ft": 100,
        },
    ],
)
def test_the_desk_refuses_what_its_text_could_not_say(base: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        _text(base)


@pytest.mark.parametrize("direction", [None, 0])
def test_a_calm_wind_is_written_as_zeros(direction: int | None) -> None:
    text = _text({"wind_direction_deg": direction, "wind_speed_kt": 0})
    assert " 00000KT " in f" {text} "


@pytest.mark.asyncio
async def test_a_gust_without_a_wind_stops_the_check_but_saves(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    body = _body()
    body["forecast"]["changes"][0]["gust_kt"] = 30
    draft = await _draft(async_client, world, forecast=body["forecast"])
    answer = await _check(async_client, world, draft["id"])
    assert answer.status_code == 422, answer.text
    assert "Change group 1: A gust needs a wind speed" in answer.json()["detail"]


@pytest.mark.parametrize(("first", "last"), [(-2, 2), (22, 26), (24, 26)])
def test_a_change_outside_the_validity_is_refused(first: int, last: int) -> None:
    change = {"indicator": "TEMPO", **_hours(first, last), "visibility_m": 3000}
    with pytest.raises(ValidationError, match="inside the TAF's validity"):
        _text({}, change)


def test_an_amendment_takes_over_the_vertical_visibility() -> None:
    fog = {**BASE, "visibility_m": 300, "weather": ["FG"], "clouds": []}
    fog["vertical_visibility_ft"] = 200
    lifted = {
        "indicator": "BECMG",
        **_hours(1, 3),
        "visibility_m": 9999,
        "weather": ["NSW"],
        "clouds": BASE["clouds"],
    }
    later = (START + timedelta(hours=4)).replace(tzinfo=None)
    left = taf_remaining.remaining({"base": fog, "changes": [lifted]}, later)
    assert left["base"]["vertical_visibility_ft"] is None
    assert left["base"]["clouds"][0]["height_ft"] == 2000

    back = {**lifted, "visibility_m": 300, "weather": ["FG"], "clouds": []}
    back["vertical_visibility_ft"] = 200
    for base in (BASE, {"wind_speed_kt": 5, "cavok": True}):
        left = taf_remaining.remaining({"base": base, "changes": [back]}, later)
        assert left["base"]["vertical_visibility_ft"] == 200
        assert left["base"]["clouds"] == []
        assert left["base"]["weather"] == ["FG"]


# --- the stop ----------------------------------------------------------------------


async def _faulty(
    client: httpx.AsyncClient, world: World, **base: object
) -> dict[str, Any]:
    body = _body()
    body["forecast"]["base"].update(base)
    return await _draft(client, world, forecast=body["forecast"])


@pytest.mark.asyncio
async def test_a_coding_error_stops_the_check_and_says_where(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _faulty(async_client, world, wind_direction_deg=95)
    assert draft["stopped"] is True
    refused = await _check(async_client, world, draft["id"])
    assert refused.status_code == 422, refused.text
    detail = refused.json()["detail"]
    assert detail.startswith("Correct the TAF first. 09512G22KT: Wind direction")
    assert "WMO-No. 306 FM 51" in detail

    # Corrected, it goes on.
    body = _body()
    mended = await async_client.put(
        f"{TAFS}/{draft['id']}", headers=world.h(world.forecaster), json=body
    )
    assert mended.json()["stopped"] is False
    checked = await _check(async_client, world, draft["id"], revision=2)
    assert checked.status_code == 200, checked.text


@pytest.mark.asyncio
async def test_three_errors_are_named_and_the_rest_counted(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _faulty(
        async_client,
        world,
        wind_direction_deg=95,
        gust_kt=14,
        visibility_m=4950,
        clouds=[],
    )
    refused = await _check(async_client, world, draft["id"])
    errors = [f for f in draft["findings"] if f["severity"] == "error"]
    assert len(errors) == 4
    assert refused.json()["detail"].endswith("And 1 more.")


@pytest.mark.asyncio
async def test_advice_does_not_stop_a_taf(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _faulty(async_client, world, wind_direction_deg=None)
    assert [f["severity"] for f in draft["findings"]] == ["warning"]
    assert draft["stopped"] is False
    assert (await _check(async_client, world, draft["id"])).status_code == 200


@pytest.mark.asyncio
async def test_a_taf_checked_before_the_stop_is_not_issued_and_can_be_discarded(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = await _world(db_async)
    _opens(monkeypatch, timedelta(hours=24))
    draft = await _faulty(async_client, world, wind_direction_deg=95)
    with monkeypatch.context() as before:
        before.setattr(service_taf, "code_rules_on", _off)
        assert (await _check(async_client, world, draft["id"])).status_code == 200
        kept = await async_client.post(
            f"{TAFS}/{draft['id']}/discard", headers=world.h(world.forecaster)
        )
        assert kept.status_code == 409
    refused = await _issue(async_client, world, draft["id"])
    assert refused.status_code == 422, refused.text
    assert "09512G22KT" in refused.json()["detail"]
    gone = await async_client.post(
        f"{TAFS}/{draft['id']}/discard", headers=world.h(world.forecaster)
    )
    assert gone.status_code == 200, gone.text
    assert gone.json()["stopped"] is False


async def _off(_session: object) -> bool:
    return False


def _opens(monkeypatch: pytest.MonkeyPatch, before: timedelta) -> None:
    monkeypatch.setitem(
        taf_schedule._LEADS, TafIssueTime.UNDECIDED, (before, timedelta(0))
    )


@pytest.mark.asyncio
async def test_switched_off_the_findings_are_advice_as_before(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(service_taf, "code_rules_on", _off)
    world = await _world(db_async)
    draft = await _faulty(async_client, world, wind_direction_deg=95)
    assert [f["code"] for f in draft["findings"]] == ["wind_direction"]
    assert (draft["stopped"], draft["issue_from"]) == (False, None)
    checked = await _check(async_client, world, draft["id"])
    assert checked.status_code == 200, checked.text
    issued = await _issue(async_client, world, draft["id"])
    assert issued.status_code == 200, issued.text
    # The text is out and cannot change: no findings, which is not "none found".
    assert issued.json()["findings"] is None


@pytest.mark.parametrize("new_value", ["PROB30 TEMPO", "PROB40 TEMPO", "VV002"])
@pytest.mark.asyncio
async def test_new_values_wait_for_the_switch(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    new_value: str,
) -> None:
    world = await _world(db_async)
    headers = world.h(world.forecaster)
    draft = await _draft(async_client, world)
    body = _body()
    if new_value == "VV002":
        body["forecast"]["base"].update(clouds=[], vertical_visibility_ft=200)
    else:
        body["forecast"]["changes"][0]["indicator"] = new_value
    with monkeypatch.context() as disabled:
        disabled.setattr(service_taf, "code_rules_on", _off)
        for refused in (
            await async_client.post(TAFS, headers=headers, json=body),
            await async_client.put(f"{TAFS}/{draft['id']}", headers=headers, json=body),
        ):
            assert refused.status_code == 422, refused.text
            assert "TAF coding rules are off" in refused.json()["detail"]
        saved = await async_client.get(f"{TAFS}/{draft['id']}", headers=headers)
        assert saved.json()["forecast"] == draft["forecast"]
    allowed = await async_client.post(TAFS, headers=headers, json=body)
    assert allowed.status_code == 201, allowed.text


@pytest.mark.asyncio
async def test_switching_off_never_holds_back_an_amendment(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = await _world(db_async)
    _opens(monkeypatch, timedelta(hours=24))
    body = _body()
    body["forecast"]["base"].update(clouds=[], vertical_visibility_ft=200)
    draft = await _draft(async_client, world, forecast=body["forecast"])
    assert (await _check(async_client, world, draft["id"])).status_code == 200
    assert (await _issue(async_client, world, draft["id"])).status_code == 200
    monkeypatch.setattr(service_taf, "code_rules_on", _off)
    amended = await async_client.post(
        f"{TAFS}/{draft['id']}/amend",
        headers=world.h(world.forecaster),
        json={"reason": "Fog clears earlier"},
    )
    assert amended.status_code == 201, amended.text
    assert amended.json()["forecast"]["base"]["vertical_visibility_ft"] == 200


@pytest.mark.asyncio
async def test_a_calm_legacy_draft_saves_with_or_without_rules(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = await _world(db_async)
    body = _body()
    body["forecast"]["base"].update(wind_speed_kt=0, gust_kt=None)
    headers = world.h(world.forecaster)
    with monkeypatch.context() as disabled:
        disabled.setattr(service_taf, "code_rules_on", _off)
        saved = await async_client.post(TAFS, headers=headers, json=body)
        assert saved.status_code == 201, saved.text
        draft = saved.json()
        assert "09000KT" in draft["text"]
        assert draft["forecast"]["base"]["wind_direction_deg"] == 90
    saved = await async_client.put(f"{TAFS}/{draft['id']}", headers=headers, json=body)
    assert saved.status_code == 200, saved.text
    assert saved.json()["stopped"] is True
    refused = await _check(async_client, world, draft["id"], revision=2)
    assert refused.status_code == 422, refused.text
    assert "A calm wind" in refused.json()["detail"]


# --- the earliest time of issue ------------------------------------------------------


@pytest.mark.parametrize(
    ("office", "opens"),
    [
        (TafIssueTime.UNDECIDED, "16:00"),
        (TafIssueTime.TWO_HOURS, "16:00"),
        (TafIssueTime.ONE_HOUR, "17:00"),
    ],
)
def test_a_routine_taf_is_not_issued_before_its_time(
    office: TafIssueTime, opens: str
) -> None:
    first = datetime.fromisoformat(f"2026-12-24T{opens}")
    begins = START.replace(tzinfo=None)
    with pytest.raises(AppValidationError, match=f"from {opens}Z on 24"):
        taf_schedule.require_issue_time(begins, first - timedelta(minutes=1), office)
    taf_schedule.require_issue_time(begins, first, office)
    # Late is late, and still better than none.
    taf_schedule.require_issue_time(begins, begins + timedelta(hours=1), office)


@pytest.mark.parametrize(
    ("office", "opens", "due", "after_two_hours"),
    [
        # Who issues at one hour still finds this TAF on the desk at 16:30Z.
        (TafIssueTime.UNDECIDED, 16, 17, 18),
        (TafIssueTime.TWO_HOURS, 16, 16, 0),
        (TafIssueTime.ONE_HOUR, 17, 17, 18),
    ],
)
def test_the_next_taf_follows_the_time_of_the_office(
    office: TafIssueTime, opens: int, due: int, after_two_hours: int
) -> None:
    window = taf_schedule.next_window(START.replace(hour=15), office)
    assert (window["issue_from"].hour, window["issue_at"].hour) == (opens, due)
    later = taf_schedule.next_window(START.replace(hour=16, minute=30), office)
    assert later["valid_from"].hour == after_two_hours


@pytest.mark.asyncio
async def test_the_issue_time_is_a_setting(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    settings = "/api/v1/aviationmet/org/settings"

    async def lead(field: str) -> timedelta:
        window = (
            await async_client.get(
                f"{TAFS}/next-window", headers=world.h(world.forecaster)
            )
        ).json()
        start = datetime.fromisoformat(window["valid_from"])
        return start - datetime.fromisoformat(window[field])

    shown = await async_client.get(settings, headers=world.h(world.forecaster))
    assert shown.json()["taf_issue_time"] == "undecided"
    assert [await lead(f) for f in ("issue_from", "issue_at")] == [
        timedelta(hours=2),
        timedelta(hours=1),
    ]
    one_hour = {"taf_issue_time": "one_hour"}
    refused = await async_client.put(
        settings, headers=world.h(world.forecaster), json=one_hour
    )
    assert refused.status_code == 403
    changed = await async_client.put(
        settings, headers=world.h(world.owner), json=one_hour
    )
    assert changed.status_code == 200, changed.text
    # What was left out stays as it was, and who changed it is known.
    assert changed.json()["require_second_person"] is False
    assert changed.json()["updated_by"] == str(world.owner.id)
    assert await lead("issue_from") == timedelta(hours=1)
    draft = await _draft(async_client, world)
    begins = datetime.fromisoformat(draft["valid_from"])
    assert begins - datetime.fromisoformat(draft["issue_from"]) == timedelta(hours=1)
    second = await async_client.put(
        settings, headers=world.h(world.owner), json={"require_second_person": True}
    )
    assert second.json()["taf_issue_time"] == "one_hour"
    for nothing in ({}, {"taf_issue_time": None}):
        empty = await async_client.put(
            settings, headers=world.h(world.owner), json=nothing
        )
        assert empty.status_code == 422


@pytest.mark.asyncio
async def test_switched_off_the_next_taf_is_two_hours_before_whatever_was_chosen(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(service_taf, "code_rules_on", _off)
    world = await _world(db_async)
    window = (
        await async_client.get(f"{TAFS}/next-window", headers=world.h(world.forecaster))
    ).json()
    assert window["issue_from"] == window["issue_at"]
    start = datetime.fromisoformat(window["valid_from"])
    assert start - datetime.fromisoformat(window["issue_at"]) == timedelta(hours=2)


@pytest.mark.asyncio
async def test_too_early_the_issue_is_refused_and_later_it_goes_out(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = await _world(db_async)
    _opens(monkeypatch, timedelta(0))
    draft = await _draft(async_client, world)
    assert draft["issue_from"] == draft["valid_from"]
    assert (await _check(async_client, world, draft["id"])).status_code == 200
    refused = await _issue(async_client, world, draft["id"])
    assert refused.status_code == 422, refused.text
    assert "issue time set on this desk" in refused.json()["detail"]
    _opens(monkeypatch, timedelta(hours=24))
    issued = await _issue(async_client, world, draft["id"])
    assert issued.status_code == 200, issued.text
    assert issued.json()["issue_from"] is None

    # An amendment of a TAF that has not begun goes out at once.
    _opens(monkeypatch, timedelta(0))
    amended = await async_client.post(
        f"{TAFS}/{draft['id']}/amend",
        headers=world.h(world.forecaster),
        json={"reason": "Wind change"},
    )
    assert amended.json()["issue_from"] is None
    amd = amended.json()["id"]
    assert (await _check(async_client, world, amd)).status_code == 200
    assert (await _issue(async_client, world, amd)).status_code == 200
