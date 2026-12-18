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


def _walk(element: Element, base: str, out: list[str]) -> None:
    """Collect entry links, resolving each against the nearest ``xml:base``."""
    base = urljoin(base, element.get(_XML_BASE, ""))
    if _local(element.tag) in _ENTRY_TAGS:
        link = _entry_link(element)
        if link:
            out.append(urljoin(base, link))
        return
    for child in element:
        _walk(child, base, out)


def entry_links(body: bytes, base_url: str = "") -> list[str]:
    """The absolute link of every entry that has one, in document order.

    Relative links resolve against ``xml:base`` (on the feed or the entry), then
    against ``base_url``, the address the feed was fetched from.
    """
    try:
        root = safe_et.fromstring(body, forbid_dtd=True)
    except ParseError, DefusedXmlException, ValueError:
        return []
    links: list[str] = []
    _walk(root, base_url, links)
    return links
