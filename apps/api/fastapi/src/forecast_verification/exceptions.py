"""Errors of the forecast verification routes."""

from src.exceptions import AppException


class ScoringBusy(AppException):
    """Other scores are still being worked out; asking again later is the answer."""

    report_to_sentry = False

    def __init__(self, retry_after: int) -> None:
        super().__init__(
            "Other scores are being worked out. Try again shortly.",
            503,
            headers={"Retry-After": str(retry_after)},
        )


class ScoreUnderWay(AppException):
    """This account already has a score running or waiting."""

    def __init__(self, retry_after: int) -> None:
        super().__init__(
            "Your last score is still being worked out. Wait for it, then ask again.",
            429,
            headers={"Retry-After": str(retry_after)},
        )
