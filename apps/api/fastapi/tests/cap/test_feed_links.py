"""Entry links of a peer's CAP feed, read with defusedxml instead of feedparser (#2627)."""

from pathlib import Path

from src.cap.feed_links import entry_links

FIXTURES = Path(__file__).parent / "fixtures"


def test_an_atom_feed_gives_the_alternate_link_of_each_entry() -> None:
    body = (FIXTURES / "peer_atom_feed.xml").read_bytes()
    assert entry_links(body) == [
        "https://alerts.example.test/cap/alerts/urn-0001.cap",
        "https://alerts.example.test/cap/alerts/urn-0002.cap",
    ]


def test_an_rss_feed_gives_the_link_text_of_each_item() -> None:
    body = (
        b'<?xml version="1.0"?><rss version="2.0"><channel>'
        b"<title>peer</title><link>https://peer.test/</link>"
        b"<item><link> https://peer.test/a.cap </link></item>"
        b"<item><title>no link</title></item>"
        b"<item><link>https://peer.test/b.cap</link></item>"
        b"</channel></rss>"
    )
    assert entry_links(body) == ["https://peer.test/a.cap", "https://peer.test/b.cap"]


def test_a_feed_that_is_not_well_formed_has_no_entries() -> None:
    assert entry_links(b"<rss><channel><item><link>x</link>") == []
    assert entry_links(b"") == []
    assert entry_links(b"not xml at all") == []


def test_a_dtd_or_entity_refuses_the_whole_feed() -> None:
    body = (
        b'<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY a "x">]>'
        b"<rss><channel><item><link>https://peer.test/&a;</link></item></channel></rss>"
    )
    assert entry_links(body) == []
