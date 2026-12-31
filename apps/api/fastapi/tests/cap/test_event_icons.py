"""OCHA event icons for the OASIS event terms (#1308)."""

from collections.abc import Iterator
from pathlib import Path

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap import event_icons
from src.cap.event_term_map import FALLBACK_TERM, OET_TERM_BY_EVENT
from src.cap.event_terms import OET_CODE_BY_TERM
from src.feature_flags import service as flag_service
from src.feature_flags.keys import CAP_OASIS_EVENT_TERMS
from tests.payments.conftest import set_flag


@pytest.fixture(autouse=True)
def _forget_flags() -> Iterator[None]:
    """The flag snapshot is process-wide: leave none behind for the next test."""
    flag_service.clear_cache()
    yield
    flag_service.clear_cache()


ICON_FILES = sorted(event_icons.ICON_DIR.glob("OET-*.svg"))
NOTICE = Path(__file__).parents[2] / "src" / "cap" / "standards" / "NOTICE-cap-oet.md"


def test_every_icon_file_is_a_known_code_and_plain_shapes() -> None:
    assert len(ICON_FILES) == 69
    for path in ICON_FILES:
        assert path.stem in set(OET_CODE_BY_TERM.values())
        icon = event_icons.icon_for_code(path.stem)
        assert icon is not None
        assert icon.shapes
        assert len(icon.view_box.split()) == 4
        for shape in icon.shapes:
            assert shape.attributes
            assert "fill" not in shape.attributes


def test_no_icon_file_carries_script_style_or_links() -> None:
    for path in ICON_FILES:
        text = path.read_text(encoding="utf-8").lower()
        for forbidden in ("<script", "<style", "href", "<image", " onload", "<use"):
            assert forbidden not in text, path.name


def test_a_code_without_a_file_has_no_icon() -> None:
    assert event_icons.icon_for_code("OET-004") is None  # Font Awesome upstream
    assert event_icons.icon_for_code("OET-999") is None


def test_every_mapped_ocha_term_has_its_file_and_the_notice_credits_ocha() -> None:
    assert event_icons.icon_for_code("OET-079") is not None  # flash flood
    assert event_icons.icon_for_code("OET-000") is not None  # other event
    notice = NOTICE.read_text(encoding="utf-8")
    assert "CC BY 3.0 IGO" in notice
    assert event_icons.CREDIT in notice


async def test_flag_off_serves_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await set_flag(db_async, CAP_OASIS_EVENT_TERMS, enabled=False)
    response = await async_client.get("/api/cap/event-icons")
    assert response.status_code == 200
    body = response.json()
    assert body["enabled"] is False
    assert body["items"] == []
    assert body["fallback"] is None
    assert body["credit"] == "Source: OCHA"
    assert "stale-if-error=86400" in response.headers["cache-control"]


async def test_flag_on_serves_each_mapped_event_with_its_icon(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await set_flag(db_async, CAP_OASIS_EVENT_TERMS, enabled=True)
    body = (await async_client.get("/api/cap/event-icons")).json()
    assert body["enabled"] is True
    assert len(body["items"]) == len(OET_TERM_BY_EVENT)
    by_event = {item["event"]: item for item in body["items"]}
    flood = by_event["flash flood warning"]
    assert (flood["code"], flood["term"]) == ("OET-079", "flash flood")
    assert flood["icon"]["view_box"]
    assert flood["icon"]["shapes"][0]["tag"] in {"path", "circle", "rect"}
    assert all(item["code"] in set(OET_CODE_BY_TERM.values()) for item in body["items"])
    # A mapped term whose upstream icon is not OCHA has no icon, not a borrowed one.
    assert by_event["lightning"]["icon"] is None
    assert body["fallback"]["term"] == FALLBACK_TERM
    assert body["fallback"]["icon"] is not None
    assert body["credit_url"].startswith("https://")


@pytest.mark.parametrize("event", sorted(OET_TERM_BY_EVENT))
def test_icon_lookup_never_raises_for_a_mapped_event(event: str) -> None:
    code = OET_CODE_BY_TERM[OET_TERM_BY_EVENT[event]]
    icon = event_icons.icon_for_code(code)
    assert icon is None or icon.shapes
