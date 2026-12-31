"""Who checks reviewed guidance against its archived sources (ADR-0077).

``nhc`` owns the check (source checksums, sampling evidence, origin of
graphics) and registers it from its manifest's ``registrations``;
``wxproducts`` asks here before it saves guidance, so the two never import each
other.
"""

from collections.abc import Awaitable, Callable

from sqlalchemy.ext.asyncio import AsyncSession

from src.guidance_schemas import ProductGuidance

#: Returns the guidance with canonical sources; ``ValueError`` when evidence differs.
SourceValidator = Callable[[AsyncSession, ProductGuidance], Awaitable[ProductGuidance]]

_validator: SourceValidator | None = None


def register(validator: SourceValidator) -> None:
    """Install the one check; a second, different one is an error."""
    global _validator
    if _validator is not None and _validator is not validator:
        raise ValueError("A guidance source check is already registered")
    _validator = validator


def validator() -> SourceValidator | None:
    return _validator
