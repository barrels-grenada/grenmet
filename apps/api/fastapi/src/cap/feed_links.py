"""Entry links of a peer's CAP feed (RSS 2.0 or Atom), replacing feedparser (#2627).

Only the link of each entry is used: the alert itself is fetched from it and
validated as CAP. The XML is read with defusedxml, so a DTD, entity expansion or an
external reference refuses the whole document; a feed that is not well formed yields
no entries, as before.
"""

from __future__ import annotations

from urllib.parse import urljoin
from xml.etree.ElementTree import Element, ParseError

from defusedxml import ElementTree as safe_et
from defusedxml.common import DefusedXmlException

_ENTRY_TAGS = frozenset({"item", "entry"})
#: Real Atom and RSS entries sit two or three levels down.
MAX_FEED_DEPTH = 64
MAX_BASE_LENGTH = 2048
#: Entries read per poll; real CAP feeds carry a few dozen.
MAX_FEED_ENTRIES = 200
_XML_BASE = "{http://www.w3.org/XML/1998/namespace}base"


def _local(tag: object) -> str:
    """The element name without its namespace (comments and PIs have a non-str tag)."""
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def _entry_link(entry: Element) -> str | None:
    """RSS: the text of ``<link>``. Atom: the ``href`` of the alternate link."""
    fallback: str | None = None
    for child in entry:
        if _local(child.tag) != "link":
            continue
        href = (child.get("href") or "").strip()
        if href:
            if child.get("rel", "alternate") == "alternate":
                return href
            continue
        text = (child.text or "").strip()
        if text and fallback is None:
            fallback = text
    return fallback


def _walk(root: Element, base_url: str) -> list[str]:
    """Entry links in document order, each against the nearest ``xml:base``.

    An explicit stack, not recursion, and bounded: nothing below ``MAX_FEED_DEPTH``
    is read, and a subtree whose resolved base passes ``MAX_BASE_LENGTH`` is
    skipped, so a hostile feed cannot make the work or memory grow with its depth.
    """
    links: list[str] = []
    stack: list[tuple[Element, str, int]] = [(root, base_url, 0)]
    while stack:
        element, inherited, depth = stack.pop()
        base = urljoin(inherited, element.get(_XML_BASE, ""))
        if len(base) > MAX_BASE_LENGTH:
            continue
        if _local(element.tag) in _ENTRY_TAGS:
            link = _entry_link(element)
            resolved = urljoin(base, link) if link else ""
            if resolved and len(resolved) <= MAX_BASE_LENGTH:
                links.append(resolved)
            continue
        if depth < MAX_FEED_DEPTH:
            stack.extend((child, base, depth + 1) for child in reversed(element))
    return links


def entry_links(body: bytes, base_url: str = "") -> list[str]:
    """The absolute link of every entry that has one, in document order.

    Relative links resolve against ``xml:base`` (on the feed or the entry), then
    against ``base_url``, the address the feed was fetched from.
    """
    try:
        root = safe_et.fromstring(body, forbid_dtd=True)
    except ParseError, DefusedXmlException, ValueError:
        return []
    return _walk(root, base_url)
