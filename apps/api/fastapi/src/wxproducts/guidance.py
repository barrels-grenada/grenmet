"""Reviewed GMS guidance composes legacy summaries without losing structured evidence."""

import base64

from starlette.concurrency import run_in_threadpool

from src import guidance_sources, weather_archive
from src.guidance_schemas import ProductGuidance

from .exceptions import ProductValidationError, WeatherUnavailable


def compose(
    kind: str, values: dict[str, str], guidance: ProductGuidance | None
) -> dict[str, str]:
    if guidance is None:
        return values
    if kind not in {"outlook", "cyclone", "marine", "marine-forecast"}:
        raise ProductValidationError(
            [
                "NHC guidance is supported for outlook, cyclone, marine and marine forecast products"
            ]
        )
    result = dict(values)
    if kind == "outlook" and guidance.systems:
        paragraphs = []
        for system in guidance.systems:
            lines = [system.name + ": " + system.narrative]
            for fact in system.facts:
                if fact.key == "formation_probability":
                    amount = (
                        f"{fact.value:g}%"
                        if fact.value is not None
                        else fact.source_text or fact.description
                    )
                    lines.append(
                        f"Formation through {fact.horizon_hours} hours: {amount}"
                        + (f" ({fact.qualifier})" if fact.qualifier else "")
                    )
            if system.local_assessment:
                lines.append("GMS assessment: " + system.local_assessment)
            paragraphs.append("\n".join(lines))
        result["systems"] = "\n\n".join(paragraphs)
        # Structured systems own their probabilities. Never render a legacy bulletin-level pair.
        result.pop("formationChance48h", None)
        result.pop("formationChance7d", None)
    if guidance.sources and kind == "outlook":
        result["source"] = "NHC guidance; GMS assessment. " + "; ".join(
            f"{source.title} ({source.issued_at.isoformat() if source.issued_at else 'issue time unknown'})"
            for source in guidance.sources
        )
    return result


async def validate(guidance: ProductGuidance | None) -> ProductGuidance | None:
    if guidance is None or not guidance.sources:
        return guidance
    check = guidance_sources.validator()
    session = weather_archive.create_session()
    if check is None or session is None:
        raise WeatherUnavailable()
    async with session:
        try:
            return await check(session, guidance)
        except ValueError as error:
            raise ProductValidationError([str(error)]) from error


async def images(guidance: ProductGuidance | None) -> dict[str, str]:
    if guidance is None or not guidance.graphics:
        return {}
    session = weather_archive.create_session()
    if session is None:
        raise WeatherUnavailable()
    result = {}
    async with session:
        for graphic in guidance.graphics:
            found = await weather_archive.open_graphic(
                session, graphic.edition_id, graphic.asset_id
            )
            if found is None:
                raise WeatherUnavailable()
            stream, media = found
            try:
                if not media.startswith("image/"):
                    raise ProductValidationError(
                        ["Selected graphic is not a verified image"]
                    )
                result[str(graphic.asset_id)] = (
                    "data:"
                    + media
                    + ";base64,"
                    + base64.b64encode(await run_in_threadpool(stream.read)).decode()
                )
            finally:
                stream.close()
    return result
