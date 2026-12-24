from fastapi import status

from src.exceptions import AppException


class RequestNotFoundError(AppException):
    def __init__(self, what: str = "Request") -> None:
        super().__init__(f"{what} not found", status.HTTP_404_NOT_FOUND)


class RequestConflictError(AppException):
    """A change the record's state refuses (409)."""

    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_409_CONFLICT)


class LookupFailedError(AppException):
    """One answer for an unknown reference, a wrong email and a removed contact."""

    def __init__(self) -> None:
        super().__init__(
            "No request matches this reference and email", status.HTTP_404_NOT_FOUND
        )


class PublicBodyError(AppException):
    """A public form's body of unknown (411), malformed (400) or too large size (413)."""


class TooManyRequestsError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "Too many requests. Please try again in an hour.",
            status.HTTP_429_TOO_MANY_REQUESTS,
        )


class SendingBusyError(AppException):
    """Too many senders wait for the same organisation's lock (503)."""

    report_to_sentry = False  # anybody can cause it by sending many forms at once

    def __init__(self) -> None:
        super().__init__(
            "The form is busy. Please try again in a minute.",
            status.HTTP_503_SERVICE_UNAVAILABLE,
            headers={"Retry-After": "60"},
        )


class FormNotOpenError(AppException):
    """The organisation does not take this kind of request from the public."""

    def __init__(self) -> None:
        super().__init__("This form is not open", status.HTTP_404_NOT_FOUND)
