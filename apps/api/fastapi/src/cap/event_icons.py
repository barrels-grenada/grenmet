"""OCHA Humanitarian Icons for OASIS event terms (#1308).

The SVG files in ``event_icons/`` are the OCHA-sourced icons of wmo-raf/cap-oet (commit
a01f5cf2546f731c8843c92988dd37e24ac34a30, MIT code; the icons are CC BY 3.0 IGO, credit
"Source: OCHA", licence text in ``standards/NOTICE-cap-oet.md``). Only icons for terms
that ``event_term_map`` uses are kept, and no Font Awesome icon: a term without an OCHA
icon has none. Each file is turned into plain data (view box plus path, circle and rect
attributes from an allow-list) so the web draws it as elements, never as markup.

``event_icon_catalogue`` is what ``GET /api/cap/event-icons`` serves; it is empty while
the ``cap-oasis-event-terms`` flag is off, so the desk and public pages show nothing then.
"""

from functools import cache
from pathlib import Path
from typing import Any, Literal, get_args

from lxml import etree
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.event_term_map import FALLBACK_TERM, OET_TERM_BY_EVENT
from src.cap.event_terms import OET_CODE_BY_TERM
from src.cap.schemas import (
    CapEventIcon,
    CapEventIconItem,
    CapEventIconShape,
    CapEventIconsPublic,
)
from src.feature_flags.keys import CAP_OASIS_EVENT_TERMS
from src.feature_flags.service import is_enabled as is_flag_enabled

ICON_DIR = Path(__file__).parent / "event_icons"
CREDIT = "Source: OCHA"
CREDIT_URL = "https://brand.unocha.org/d/xEPytAUjC3sH/icons"

_SVG = "{http://www.w3.org/2000/svg}"
ShapeTag = Literal["path", "circle", "rect"]
_ALLOWED_ATTRIBUTES: dict[str, frozenset[str]] = {
    "path": frozenset({"d"}),
    "circle": frozenset({"cx", "cy", "r"}),
    "rect": frozenset({"x", "y", "width", "height", "rx", "ry"}),
}
_TAGS: dict[str, ShapeTag] = {tag: tag for tag in get_args(ShapeTag)}


def _shapes(element: Any) -> list[CapEventIconShape]:
    shapes: list[CapEventIconShape] = []
    for child in element:
        name = str(child.tag).removeprefix(_SVG)
        if name == "g":
            shapes.extend(_shapes(child))
            continue
        tag = _TAGS.get(name)
        if tag is None:
            raise ValueError(f"unsupported SVG element <{name}>")
        shapes.append(
            CapEventIconShape(
                tag=tag,
                attributes={
                    key: value
                    for key, value in child.attrib.items()
                    if key in _ALLOWED_ATTRIBUTES[tag]
                },
            )
        )
    return shapes


@cache
def icon_for_code(code: str) -> CapEventIcon | None:
    """The OCHA icon of an OET code, or ``None`` when the repository has none."""
    path = ICON_DIR / f"{code}.svg"
    if not path.is_file():
        return None
    parser = etree.XMLParser(
        resolve_entities=False, no_network=True, dtd_validation=False
    )
    root = etree.fromstring(path.read_bytes(), parser=parser)
    return CapEventIcon(view_box=str(root.attrib["viewBox"]), shapes=_shapes(root))


def _item(event: str, term: str) -> CapEventIconItem:
    code = OET_CODE_BY_TERM[term]
    return CapEventIconItem(event=event, code=code, term=term, icon=icon_for_code(code))


async def event_icon_catalogue(session: AsyncSession) -> CapEventIconsPublic:
    """Every mapped event with its term and icon; empty while the flag is off."""
    if not await is_flag_enabled(session, CAP_OASIS_EVENT_TERMS):
        return CapEventIconsPublic(
            enabled=False, credit=CREDIT, credit_url=CREDIT_URL, items=[]
        )
    return CapEventIconsPublic(
        enabled=True,
        credit=CREDIT,
        credit_url=CREDIT_URL,
        items=[_item(event, term) for event, term in sorted(OET_TERM_BY_EVENT.items())],
        fallback=_item("", FALLBACK_TERM),
    )
