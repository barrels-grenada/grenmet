from fastapi import status

from src.exceptions import AppException


class InspectionNotFoundError(AppException):
    def __init__(self, what: str = "Inspection") -> None:
        super().__init__(f"{what} not found", status.HTTP_404_NOT_FOUND)


class InspectionConflictError(AppException):
    """A change the record's state refuses (409)."""

    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_409_CONFLICT)
