from fastapi import status

from src.exceptions import AppException


class CompletedByYouError(AppException):
    """Closing confirms the repair, so somebody else does it (403)."""

    code = "completed_by_you"

    def __init__(self) -> None:
        super().__init__(
            "Work is confirmed by someone other than the person who completed it",
            status.HTTP_403_FORBIDDEN,
        )
        self.extra = {"code": self.code}


class WorkOrderConflictError(AppException):
    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_409_CONFLICT)
