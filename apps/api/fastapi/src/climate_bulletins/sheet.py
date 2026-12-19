"""Installs the climate bulletin sheet in the kernel sheet registry (#3001)."""

from pathlib import Path

from src import sheet_renderers

from .context import climate_bulletin_context

KIND = "climate-bulletin"
TEMPLATES = Path(__file__).parent / "templates"


def register() -> None:
    sheet_renderers.register(
        KIND,
        templates=TEMPLATES,
        template="climate.html.j2",
        context=climate_bulletin_context,
    )
