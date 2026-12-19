# ``ProductValidationError`` lives in the kernel (``src/exceptions.py``, #3001) so the
# tropical_systems module can raise it; it is re-exported for existing callers.
from src.exceptions import AppException, ProductValidationError

__all__ = [
    "ProductValidationError",
    "RevisionConflict",
    "UnsupportedSheetKind",
    "WeatherUnavailable",
]


class RevisionConflict(AppException):
    def __init__(self, message: str = "This product changed. Reload it before saving."):
        super().__init__(message, 409)


class WeatherUnavailable(AppException):
    def __init__(self) -> None:
        super().__init__("Weather products are unavailable. Try again.", 503)


class UnsupportedSheetKind(AppException):
    """A PDF sheet was requested for a product kind that has no layout."""

    def __init__(self, kind: str) -> None:
        super().__init__(f"No PDF layout exists for product kind '{kind}'", 422)
