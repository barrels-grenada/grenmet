from fastapi import status

from src.exceptions import AppException


class JanitorialConflict(AppException):
    """The request conflicts with the current janitorial records (409)."""

    def __init__(self, message: str):
        super().__init__(message, status.HTTP_409_CONFLICT)


class CatalogueUnavailableError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "Janitorial catalogue is unavailable", status.HTTP_503_SERVICE_UNAVAILABLE
        )


class PhotoProofUnavailable(AppException):
    """The cleaner's contractor has no organisation to own uploads (409)."""

    def __init__(self) -> None:
        super().__init__(
            "Photo uploads are not set up for your company yet",
            status.HTTP_409_CONFLICT,
        )
        self.extra["code"] = "PHOTO_PROOF_UNAVAILABLE"


class TooManyReports(AppException):
    def __init__(self) -> None:
        super().__init__(
            "Too many reports for this area right now; try again later",
            status.HTTP_429_TOO_MANY_REQUESTS,
        )
