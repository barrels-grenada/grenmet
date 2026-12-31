from fastapi import status

from src.exceptions import AppException


class GuardingNotFoundError(AppException):
    def __init__(self, what: str) -> None:
        super().__init__(f"{what} not found", status.HTTP_404_NOT_FOUND)


class GuardingConflictError(AppException):
    """The record moved on, or the step is not possible now (409)."""

    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_409_CONFLICT)
