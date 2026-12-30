"""What feed readers and the WMO Alert Hub need: absolute links and readable dates."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
from defusedxml import ElementTree as DefusedET

from src.cap import router
from src.cap.models import CapMessageType
from src.cap.schemas import CapInfoPublic
from src.utils.datetime import utc_now


def _info(sequence: int = 0, **changes: str) -> CapInfoPublic:
    return CapInfoPublic.model_validate(
        {
            "id": uuid4(),
            "sequence": sequence,
            "language": "en",
            "event": "Heavy rain",
            "headline": "Heavy rain",
            "description": "Rain bands.",
            **changes,
        }
    )


def _alert(identifier: str, xml_url: str | None) -> SimpleNamespace:
    return SimpleNamespace(
        identifier=identifier,
        msg_type=CapMessageType.ALERT,
        references=[],
        info=[_info()],
        sent=datetime(2026, 11, 22, 12, tzinfo=UTC),
        xml_url=xml_url,
        note=None,
    )


def _channel_links(xml: str) -> tuple[str, list[str]]:
    channel = DefusedET.fromstring(xml).find("channel")
    assert channel is not None
    link = channel.findtext("link")
    assert link is not None
    return link, [item.findtext("link") or "" for item in channel.findall("item")]


def test_rss_channel_and_item_links_are_absolute(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(router.settings, "API_BASE_URL", "https://api.example.test/")
    xml = router._rss_xml(
        [_alert("CAP-1", None), _alert("CAP-2", "/api/cap/CAP-2.xml")],
        written=utc_now(),
    )

    channel_link, item_links = _channel_links(xml)
    assert channel_link == "https://api.example.test/api/cap/latest-active"
    assert item_links == [
        "https://api.example.test/api/cap/CAP-1.xml",
        "https://api.example.test/api/cap/CAP-2.xml",
    ]


def test_rss_keeps_an_absolute_xml_url_as_it_is(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(router.settings, "API_BASE_URL", "https://api.example.test")
    xml = router._rss_xml(
        [_alert("CAP-3", "https://cdn.example.test/CAP-3.xml")], written=utc_now()
    )
    _, item_links = _channel_links(xml)
    assert item_links == ["https://cdn.example.test/CAP-3.xml"]


@pytest.mark.parametrize(
    "stored", [True, False], ids=["stored, no zone", "with a zone"]
)
def test_rss_item_date_has_the_rss_format_and_a_zone(stored: bool) -> None:
    sent = datetime(2026, 12, 23, 11, 24, 28, tzinfo=UTC)
    alert = _alert("CAP-6", None)
    alert.sent = sent.replace(tzinfo=None) if stored else sent
    channel = DefusedET.fromstring(router._rss_xml([alert], written=utc_now())).find(
        "channel"
    )
    assert channel is not None
    assert channel.findtext("item/pubDate") == "Wed, 23 Dec 2026 11:24:28 GMT"


def test_rss_item_has_the_title_of_the_most_severe_block() -> None:
    alert = _alert("CAP-4", None)
    alert.info = [
        _info(severity="Moderate"),
        _info(1, severity="Extreme", headline="Red heavy rain warning"),
    ]
    channel = DefusedET.fromstring(router._rss_xml([alert], written=utc_now())).find(
        "channel"
    )
    assert channel is not None
    assert channel.findtext("item/title") == "Red heavy rain warning"


def test_rss_item_says_when_it_starts_and_that_other_areas_have_their_own_level() -> (
    None
):
    now = datetime.now(UTC)
    later = _info(
        1,
        severity="Extreme",
        description="Dangerous rain tonight.",
        effective=(now + timedelta(hours=4)).isoformat(),
    )
    alert = _alert("CAP-5", None)

    def text(*infos: CapInfoPublic) -> str:
        alert.info = list(infos)
        channel = DefusedET.fromstring(
            router._rss_xml([alert], written=utc_now())
        ).find("channel")
        assert channel is not None
        return channel.findtext("item/description") or ""

    more = "Other parts have their own area, level or time. Read the full warning."
    # What is in effect now comes first; the evening is one of the other parts.
    assert text(_info(severity="Moderate"), later) == f"Rain bands.\n\n{more}"
    assert text(later).startswith("Starts ")
    assert text(later).endswith("AST.\n\nDangerous rain tonight.")
