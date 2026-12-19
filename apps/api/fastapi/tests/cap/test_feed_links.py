"""Entry links of a peer's CAP feed, read with defusedxml instead of feedparser (#2627)."""

import time
from pathlib import Path

from src.cap.feed_links import MAX_FEED_DEPTH, entry_links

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


def test_relative_links_resolve_against_the_feed_address() -> None:
    body = (
        b'<rss version="2.0"><channel>'
        b"<item><link>/alerts/a.cap</link></item>"
        b"<item><link>b.cap</link></item>"
        b"<item><link>https://other.test/c.cap</link></item>"
        b"</channel></rss>"
    )
    assert entry_links(body, "https://peer.test/feeds/cap.rss") == [
        "https://peer.test/alerts/a.cap",
        "https://peer.test/feeds/b.cap",
        "https://other.test/c.cap",
    ]


def test_xml_base_on_the_feed_and_on_an_entry_is_honoured() -> None:
    body = (
        b'<feed xmlns="http://www.w3.org/2005/Atom" xml:base="https://cdn.test/cap/">'
        b'<entry><link href="a.cap"/></entry>'
        b'<entry xml:base="https://deep.test/x/"><link href="b.cap"/></entry>'
        b'<entry xml:base="sub/"><link href="c.cap"/></entry>'
        b"</feed>"
    )
    assert entry_links(body, "https://peer.test/feed") == [
        "https://cdn.test/cap/a.cap",
        "https://deep.test/x/b.cap",
        "https://cdn.test/cap/sub/c.cap",
    ]


def test_a_feed_nested_past_the_depth_cap_returns_cleanly_and_fast() -> None:
    depth = 20_000
    body = (
        b"<rss>"
        + b"<g>" * depth
        + b"<item><link>https://peer.test/deep.cap</link></item>"
        + b"</g>" * depth
        + b"</rss>"
    )
    started = time.monotonic()
    assert entry_links(body) == []
    assert time.monotonic() - started < 3


def test_an_entry_within_the_depth_cap_is_still_read() -> None:
    depth = MAX_FEED_DEPTH - 1
    body = (
        b"<rss>"
        + b"<g>" * depth
        + b"<item><link>https://peer.test/ok.cap</link></item>"
        + b"</g>" * depth
        + b"</rss>"
    )
    assert entry_links(body) == ["https://peer.test/ok.cap"]


def test_a_chain_of_relative_bases_stays_bounded() -> None:
    depth = 100_000  # about 1.5 MB of markup
    body = (
        b"<rss>"
        + b'<g xml:base="abcdefgh/">' * depth
        + b"<item><link>x.cap</link></item>"
        + b"</g>" * depth
        + b"</rss>"
    )
    started = time.monotonic()
    assert entry_links(body, "https://peer.test/") == []
    assert time.monotonic() - started < 3


def test_a_long_base_skips_only_its_subtree() -> None:
    long_base = "a" * 3000
    body = (
        b"<rss><channel>"
        + f'<g xml:base="https://x.test/{long_base}/"><item><link>k.cap</link></item></g>'.encode()
        + b"<item><link>https://peer.test/ok.cap</link></item>"
        + b"</channel></rss>"
    )
    assert entry_links(body) == ["https://peer.test/ok.cap"]


def test_a_resolved_link_over_the_length_cap_is_dropped() -> None:
    body = (
        b"<rss><channel>"
        + b"<item><link>https://peer.test/"
        + b"a" * 3000
        + b".cap</link></item>"
        + b"<item><link>https://peer.test/ok.cap</link></item>"
        + b"</channel></rss>"
    )
    assert entry_links(body) == ["https://peer.test/ok.cap"]
