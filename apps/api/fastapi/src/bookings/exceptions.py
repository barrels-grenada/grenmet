from fastapi import status

from src.exceptions import AppException


class BookingNotFoundError(AppException):
    def __init__(self, what: str = "Booking resource") -> None:
        super().__init__(f"{what} not found", status.HTTP_404_NOT_FOUND)


class BookingConflictError(AppException):
    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_409_CONFLICT)


class BookingSetupIncompleteError(AppException):
    """409 when a self-created business tries to open online booking before its setup
    checklist is complete (ADR-0066 item 3). ``missing`` names the items, in checklist
    order, so Studio can point at them."""

    def __init__(self, missing: list[str]) -> None:
        names = {
            "services": "an active service",
            "hours": "working hours for someone who offers a service",
            "contact": "a way for customers to reach you",
        }
        listed = ", ".join(names.get(key, key) for key in missing)
        super().__init__(
            f"Finish setting up before opening online booking: add {listed}.",
            status.HTTP_409_CONFLICT,
        )
        self.extra["code"] = "SETUP_INCOMPLETE"
        self.extra["missing"] = list(missing)


class BookingDepositRecordError(AppException):
    """A refused mark or undo of a deposit paid to the business. ``code`` says why
    (for example ``DEPOSIT_ALREADY_RECEIVED``) so Studio can explain it."""

    def __init__(self, message: str, code: str, status_code: int = 409) -> None:
        super().__init__(message, status_code)
        self.extra["code"] = code


class BookingValidationError(AppException):
    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_422_UNPROCESSABLE_CONTENT)


class SelfSignupDisabledError(AppException):
    """404 while business self sign-up is off (ADR-0066): the same answer as a route that
    does not exist, so nothing about the switch shows."""

    def __init__(self) -> None:
        super().__init__("Not Found", status.HTTP_404_NOT_FOUND)


class BusinessPausedError(AppException):
    """409 on public booking routes while the business is paused (ADR-0066 item 6)."""

    def __init__(self) -> None:
        super().__init__(
            "This business is not taking online bookings right now",
            status.HTTP_409_CONFLICT,
        )
        self.extra["code"] = "BUSINESS_PAUSED"


class WaitlistRefusedError(BookingConflictError):
    """A waitlist join refused for a reason the customer can act on. ``code`` is
    stable (``WAITLIST_CLOSED``, ``WAITLIST_FULL`` or ``WAITLIST_DAY_CLOSED``) so clients
    can branch on it."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.extra["code"] = code


class ExternalCalendarLimitError(AppException):
    """409 when an organisation already has its maximum of external calendars (#1977)."""

    def __init__(self, limit: int) -> None:
        super().__init__(
            f"An organisation can connect at most {limit} external calendars",
            status.HTTP_409_CONFLICT,
        )
        self.extra["code"] = "EXTERNAL_CALENDAR_LIMIT"


class PremiumRequiredError(AppException):
    """402 when a Premium-only feature (#2898) is used without the Premium add-on.
    ``code`` is ``PREMIUM_REQUIRED`` and ``feature`` names the feature key."""

    def __init__(self, feature: str) -> None:
        super().__init__(
            "This feature is part of Bookings Premium.",
            status.HTTP_402_PAYMENT_REQUIRED,
        )
        self.extra["code"] = "PREMIUM_REQUIRED"
        self.extra["feature"] = feature


class LoginsRequiredError(AppException):
    """402 when a Bookings business has no login slot left for a new invitation
    (#3460). ``code`` is ``LOGINS_REQUIRED``; ``reason`` says why so the plan page can
    offer "add a login" or "fix payment"."""

    def __init__(self, reason: str) -> None:
        super().__init__(
            "This business needs a paid login to invite another person.",
            status.HTTP_402_PAYMENT_REQUIRED,
        )
        self.extra["code"] = "LOGINS_REQUIRED"
        self.extra["reason"] = reason
