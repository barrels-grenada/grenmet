from fastapi import status

from src.exceptions import AppException


class InspectionNotFoundError(AppException):
    def __init__(self, what: str = "Inspection") -> None:
        super().__init__(f"{what} not found", status.HTTP_404_NOT_FOUND)


class InspectionConflictError(AppException):
    """A change the record's state refuses (409)."""

    def __init__(self, message: str, code: str | None = None, **data: object) -> None:
        super().__init__(message, status.HTTP_409_CONFLICT)
        if code is not None:
            self.extra = {"code": code, **data}


class InspectionRepairerError(AppException):
    """The person who repaired it is not the person who checks it (403)."""

    def __init__(self) -> None:
        super().__init__(
            "The person who did or had the work cannot mark it solved",
            status.HTTP_403_FORBIDDEN,
        )
        self.extra = {"code": "repaired_by_you"}


class InspectionRaiserError(AppException):
    """Whoever raised a finding cannot accept it as it is (403)."""

    def __init__(self) -> None:
        super().__init__(
            "The person who raised this finding cannot accept it",
            status.HTTP_403_FORBIDDEN,
        )
