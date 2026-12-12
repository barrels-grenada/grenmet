from fastapi import status

from src.exceptions import AppException


class VenueNotFoundError(AppException):
    def __init__(self) -> None:
        super().__init__("Venue not found", status.HTTP_404_NOT_FOUND)


class TrailNotFoundError(AppException):
    def __init__(self) -> None:
        super().__init__("Trail not found", status.HTTP_404_NOT_FOUND)


class InvalidCheckInCodeError(AppException):
    """One message for unknown venue, tampered, expired or inactive: no oracle."""

    def __init__(self) -> None:
        super().__init__(
            "This check-in code is not valid or has expired",
            status.HTTP_400_BAD_REQUEST,
        )
