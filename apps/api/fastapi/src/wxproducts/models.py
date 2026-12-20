"""The weather tables moved to the kernel (``src/weather_models.py``, #3001) so a
product module (``tropical_systems``) can read them without importing wxproducts.
This re-export keeps the old import path working."""

from src.weather_models import (
    AuthoredProduct,
    AviationDraft,
    AviationDraftRevision,
    ProductRevision,
    TropicalSystem,
    TropicalSystemChange,
    TropicalSystemEntry,
    WeatherModel,
    weather_metadata,
)

__all__ = [
    "AuthoredProduct",
    "AviationDraft",
    "AviationDraftRevision",
    "ProductRevision",
    "TropicalSystem",
    "TropicalSystemChange",
    "TropicalSystemEntry",
    "WeatherModel",
    "weather_metadata",
]
