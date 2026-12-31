from src.exceptions import AppException, AuthorizationError, NotFoundError


class TicketNotFoundError(NotFoundError):
    def __init__(self) -> None:
        super().__init__("Ticket not found")


class NotStaffError(AuthorizationError):
    def __init__(self) -> None:
        super().__init__("Tickets need an active employment record")


class NotYourTicketError(AuthorizationError):
    def __init__(
        self, message: str = "Only the team of this ticket can do that"
    ) -> None:
        super().__init__(message)


class TicketConflictError(AppException):
    """The ticket is not as the person saw it, or its state does not allow the step."""

    def __init__(self, message: str) -> None:
        super().__init__(message, 409)


class TooManyTicketsError(AppException):
    def __init__(self) -> None:
        super().__init__("Too many tickets in one hour. Try again later.", 429)
