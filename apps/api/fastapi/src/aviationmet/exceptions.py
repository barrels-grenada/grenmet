from fastapi import status

from src.exceptions import AppException


class WarningNotFoundError(AppException):
    def __init__(self) -> None:
        super().__init__("Warning not found", status.HTTP_404_NOT_FOUND)


class WarningConflictError(AppException):
    """A move or edit the warning's state refuses (409)."""

    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_409_CONFLICT)


class SecondPersonError(AppException):
    """The check or issue would break the two-person rule, when the organisation turns it on (403)."""

    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_403_FORBIDDEN)


class TafNotFoundError(AppException):
    def __init__(self) -> None:
        super().__init__("TAF not found", status.HTTP_404_NOT_FOUND)


class RecordNotFoundError(AppException):
    def __init__(self, what: str) -> None:
        super().__init__(f"{what} not found", status.HTTP_404_NOT_FOUND)


class HandoverAuthorError(AppException):
    """Somebody else than its writer tries to correct a shift handover (403)."""

    def __init__(self) -> None:
        super().__init__(
            "Only the person who wrote a handover can correct it. Say what differs "
            "when you take over, or in your own handover.",
            status.HTTP_403_FORBIDDEN,
        )
