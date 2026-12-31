"""eRegister exceptions for messages that more than one module raises."""

from datetime import datetime, timedelta

from fastapi import status

from src.exceptions import AppException, AuthorizationError, NotFoundError


class ObservationNotFoundError(NotFoundError):
    def __init__(self) -> None:
        super().__init__("Observation not found")


class HourHeldError(AppException):
    """Another observation holds this station and hour (409)."""

    def __init__(self) -> None:
        super().__init__(
            "Another observation now holds this hour; correct that one instead",
            status.HTTP_409_CONFLICT,
        )


class StationOutOfUseError(AuthorizationError):
    """The station was taken out of use in the station register (403)."""

    def __init__(self) -> None:
        super().__init__("This station is out of use, so nothing was stored")


class ReadingBatchTooLargeError(AppException):
    def __init__(self) -> None:
        super().__init__("Reading batch too large", status.HTTP_413_CONTENT_TOO_LARGE)


class UploadCutOffError(AppException):
    """The connection ended before the whole batch had arrived. Nobody reads the
    answer. 408 is not one of the refusals for which a sender sets readings aside."""

    def __init__(self) -> None:
        super().__init__("The upload was cut off", status.HTTP_408_REQUEST_TIMEOUT)


class UploadAllowanceUsedError(AppException):
    """The device has stored all it may on this UTC day (429 until the next)."""

    def __init__(self, now: datetime) -> None:
        midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
        wait = midnight + timedelta(days=1) - now
        super().__init__(
            "This device has stored all it may today",
            status.HTTP_429_TOO_MANY_REQUESTS,
            headers={"Retry-After": str(int(wait.total_seconds()))},
        )


class RegisterDatabaseUnavailableError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "eRegister database is unavailable", status.HTTP_503_SERVICE_UNAVAILABLE
        )


class SendRefusedByPolicyError(AppException):
    """By design this service does not send the observation (409): another
    station's record, or an observation replaced while the hand-off waited.

    Unlike a missing configuration, it is not a fault, so the duty alert for
    failed sends skips it (#2789). ``gate.PublishGateError`` is the other policy
    refusal."""

    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_409_CONFLICT)
