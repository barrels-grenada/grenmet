"""Release switches: unfinished work is in the code, and off in production.

The rules are in docs/agents/landing-switched-off.md. The checks on the real list keep
it short: a switch without a use, an issue or a near end date is refused.
"""

import re
from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.config import settings
from src.feature_flags import releases, service
from src.feature_flags.models import FeatureFlag
from src.feature_flags.releases import ReleaseSwitch
from src.feature_flags.schemas import KEY_PATTERN
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.organisations.support import headers_for

URL = "/api/v1/feature-flags"
SOURCE = Path(releases.__file__).parents[1]
LONGEST = timedelta(days=90)

BUILDING = ReleaseSwitch(
    key="test-building", issue=1, remove_by=(utc_now() + timedelta(days=30)).date()
)
TRYING = ReleaseSwitch(
    key="test-trying", issue=1, remove_by=BUILDING.remove_by, staging=True
)


@pytest.fixture
def _switches(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(releases, "RELEASE_SWITCHES", (BUILDING, TRYING))
    service.clear_cache()
    yield
    service.clear_cache()


async def _row(db: AsyncSession, **values: object) -> None:
    db.add(FeatureFlag(**values))
    await db.flush()
    service.clear_cache()


@pytest.mark.usefixtures("_switches")
@pytest.mark.parametrize(
    ("environment", "building", "trying"),
    [("local", True, True), ("staging", False, True), ("production", False, False)],
)
async def test_without_a_row_the_environment_decides(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    environment: str,
    building: bool,
    trying: bool,
) -> None:
    monkeypatch.setattr(settings, "ENVIRONMENT", environment)
    assert await service.is_enabled(db_async, BUILDING.key) is building
    assert await service.is_enabled(db_async, TRYING.key) is trying
    # A subject changes nothing, so routes with and without one agree.
    assert await service.is_enabled(db_async, TRYING.key, organisation_id="o") is trying

    answer = await async_client.get(
        f"{URL}/public/evaluate", params={"keys": f"{BUILDING.key},{TRYING.key}"}
    )
    assert answer.json() == {"flags": {BUILDING.key: building, TRYING.key: trying}}


@pytest.mark.usefixtures("_switches")
async def test_it_is_off_when_the_environment_is_not_set(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    unset = settings.model_copy()
    unset.__pydantic_fields_set__.discard("ENVIRONMENT")
    monkeypatch.setattr(service, "settings", unset)
    assert unset.ENVIRONMENT == "local"
    assert not await service.is_enabled(db_async, BUILDING.key)
    assert not await service.is_enabled(db_async, TRYING.key)


@pytest.mark.usefixtures("_switches")
async def test_a_row_decides_in_both_directions(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _row(db_async, key=TRYING.key, enabled=False, audience={"everyone": True})
    await _row(db_async, key=BUILDING.key, enabled=True, audience={"everyone": True})
    monkeypatch.setattr(settings, "ENVIRONMENT", "staging")
    assert not await service.is_enabled(db_async, TRYING.key)
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    assert await service.is_enabled(db_async, BUILDING.key)
    # Its screens may ask, although the row was not marked as exposed.
    assert await service.evaluate_public(db_async, [BUILDING.key]) == {
        BUILDING.key: True
    }


@pytest.mark.usefixtures("_switches")
async def test_a_new_row_is_reviewed_on_the_day_of_removal(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    headers = headers_for(await make_user(db_async, superuser=True))
    created = await async_client.post(
        f"{URL}/admin", headers=headers, json={"key": BUILDING.key}
    )
    assert created.status_code == 201, created.text
    row = created.json()
    assert row["review_by"].startswith(BUILDING.remove_by.isoformat())

    # What is stored is what counts: its screens ask for it, so it cannot be hidden.
    hidden = await async_client.patch(
        f"{URL}/admin/{row['id']}", headers=headers, json={"exposed": False}
    )
    assert hidden.json()["exposed"] is True

    # The live row outlives the switch, and a web app that still asks sees it.
    monkeypatch.setattr(releases, "RELEASE_SWITCHES", ())
    on = {"enabled": True, "audience": {"everyone": True}}
    changed = await async_client.patch(
        f"{URL}/admin/{row['id']}", headers=headers, json=on
    )
    assert changed.status_code == 200, changed.text
    assert await service.evaluate_public(db_async, [BUILDING.key]) == {
        BUILDING.key: True
    }


def _code(*, without: Path) -> str:
    return "\n".join(
        path.read_text(encoding="utf-8")
        for path in SOURCE.rglob("*.py")
        if path != without
    )


def _declared_names() -> dict[str, ReleaseSwitch]:
    return {
        name: value
        for name, value in vars(releases).items()
        if isinstance(value, ReleaseSwitch)
    }


def test_the_list_holds_every_switch_once() -> None:
    declared = [switch.key for switch in _declared_names().values()]
    listed = [switch.key for switch in releases.RELEASE_SWITCHES]
    assert sorted(declared) == sorted(listed)
    assert len(set(listed)) == len(listed)


def test_no_switch_takes_the_key_of_a_lasting_flag() -> None:
    # Lasting keys are written in many modules, and their rows may be on in production.
    code = _code(without=Path(releases.__file__))
    assert '"social-live-posting"' in code, "the search finds lasting keys"
    for switch in releases.RELEASE_SWITCHES:
        assert f'"{switch.key}"' not in code, f"{switch.key}: use the constant"


def test_every_switch_names_its_issue_and_a_near_end() -> None:
    # Only a new or moved date can fail: a date that comes nearer never does.
    latest = utc_now().date() + LONGEST
    for switch in releases.RELEASE_SWITCHES:
        assert re.fullmatch(KEY_PATTERN, switch.key), switch.key
        assert len(switch.key) <= 80, switch.key
        assert switch.issue > 0, switch.key
        assert switch.remove_by <= latest, f"{switch.key}: 90 days at most"


def _asked_by_a_page(key: str) -> bool:
    web = Path(__file__).parents[5] / "apps" / "web"
    return any(
        f'switchedOn(["{key}"' in page.read_text(encoding="utf-8")
        for page in web.glob("*/src/app/**/*.tsx")
    )


def test_every_switch_guards_something() -> None:
    # The screens only follow the API, so a switch the API never asks guards nothing.
    code = _code(without=Path(releases.__file__))
    for name, switch in _declared_names().items():
        if switch.screen_only:
            assert _asked_by_a_page(switch.key), f"{name}: no page asks it"
        else:
            assert re.search(rf"\b{name}\.key\b", code), f"{name} is not used"
