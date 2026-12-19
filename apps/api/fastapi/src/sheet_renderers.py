"""Product sheets drawn by a module other than wxproducts (#3001, ADR-0077).

wxproducts renders the weather product PDFs (WeasyPrint). A product module that
owns one sheet (``climate_bulletins``) registers its template folder and context
function here from its manifest's ``registrations``; wxproducts asks this module
without knowing who answers, so the two never import each other. A kind with no
registered renderer is refused by wxproducts as an unsupported sheet (422).

Plain data in, plain data out: the context function takes the form values and
returns the template's variables. wxproducts adds the shared ones (contact block,
guidance, graphics).
"""

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

#: ``(values, status=..., revision=...)`` to the template variables.
SheetContext = Callable[..., dict[str, Any]]


@dataclass(frozen=True)
class SheetRenderer:
    templates: Path
    template: str
    context: SheetContext


_renderers: dict[str, SheetRenderer] = {}


def register(
    kind: str, *, templates: Path, template: str, context: SheetContext
) -> None:
    """Install the one renderer of ``kind``; a second, different one is an error."""
    new = SheetRenderer(templates, template, context)
    if _renderers.get(kind, new) != new:
        raise ValueError(f"Sheet kind {kind!r} already has a renderer")
    _renderers[kind] = new


def renderer(kind: str) -> SheetRenderer | None:
    return _renderers.get(kind)


def template_dirs() -> tuple[Path, ...]:
    """Template folders of every registered renderer, in registration order."""
    return tuple(dict.fromkeys(r.templates for r in _renderers.values()))
