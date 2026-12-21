from src.exceptions import AppException


class ProfileStateError(AppException):
    """A profile version is stale, concurrently saved or not in the state a move needs (409)."""

    def __init__(self, message: str) -> None:
        super().__init__(message, 409)


class ProfileValidationFailedError(AppException):
    """An approval refused because the definition is incomplete (422)."""

    def __init__(self, errors: list[str]) -> None:
        super().__init__(f"Validation failed: {'; '.join(errors)}", 422)
