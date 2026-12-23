from fastapi import status

from src.exceptions import AppException


class WorkOrderConflictError(AppException):
    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_409_CONFLICT)
