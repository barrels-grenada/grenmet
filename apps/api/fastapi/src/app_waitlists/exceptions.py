from fastapi import status

from src.exceptions import AppException


class AppNoticeNotFoundError(AppException):
    """Notify-me is only for coming-soon apps. A live, hidden or unknown id gets this."""

    def __init__(self) -> None:
        super().__init__("That app is not coming soon.", status.HTTP_404_NOT_FOUND)


class AppOpenNotLaunchedError(AppException):
    """The "now open" mail needs the app in ``app_waitlist.LAUNCHED_APPS`` (its name and URL)."""

    def __init__(self) -> None:
        super().__init__(
            "That app has not been moved to the launched list yet, so there is no "
            "name or link to send.",
            status.HTTP_409_CONFLICT,
        )


class AppOpenAlreadyQueuedError(AppException):
    """A "now open" send for this app is still queued. Wait for it to finish."""

    def __init__(self) -> None:
        super().__init__(
            "A now-open send for this app is already queued. Wait for it to finish "
            "before requesting another.",
            status.HTTP_409_CONFLICT,
        )
