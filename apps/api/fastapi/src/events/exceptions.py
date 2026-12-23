from src.exceptions import AppException


class EventsNotFound(AppException):
    def __init__(self, what: str = "Not found") -> None:
        super().__init__(what, 404)


class EventsInvalid(AppException):
    """The request is well formed but the event's terms or the cancel is not valid."""

    def __init__(self, detail: str) -> None:
        super().__init__(detail, 422)


class EventsForbidden(AppException):
    def __init__(
        self, detail: str = "You can't do that here", *, code: str | None = None
    ) -> None:
        super().__init__(detail, 403)
        if code is not None:
            self.extra["code"] = code


class EventsConflict(AppException):
    def __init__(self, detail: str, *, code: str | None = None) -> None:
        super().__init__(detail, 409)
        if code is not None:
            self.extra["code"] = code


class HandleChangeLimited(AppException):
    def __init__(self, when: str, retry_after: int) -> None:
        super().__init__(
            "You can change your page address 3 times in 30 days. "
            f"You can change it again on {when} Grenada time.",
            429,
            headers={"Retry-After": str(retry_after)},
        )


class EventsPaymentUnavailable(AppException):
    """Online card payment is configured but could not start (503, retryable).

    The order's hold is released, so the buyer can simply try again."""

    def __init__(self) -> None:
        super().__init__(
            "Online payment is temporarily unavailable. Please try again shortly.",
            503,
        )
        self.extra["code"] = "CARD_PAYMENT_UNAVAILABLE"


class EventsScanUnavailable(AppException):
    """Scan jobs are not configured on this server (no scan signing key): 503."""

    def __init__(self) -> None:
        super().__init__("Scan jobs are not available right now.", 503)
        self.extra["code"] = "SCAN_NOT_CONFIGURED"


class EventsGrantGone(AppException):
    """A grant link that is unknown, expired or whose job ended: always the same 410
    and code, so a guessed token reveals nothing. An already-used link is
    ``EventsGrantUsed``: only the holder of the token can reach that answer."""

    def __init__(
        self, detail: str = "This link has expired or is no longer valid."
    ) -> None:
        super().__init__(detail, 410)
        self.extra["code"] = "SCAN_GRANT_GONE"


class EventsGrantUsed(AppException):
    """The grant link was already redeemed (410, code ``SCAN_GRANT_USED``)."""

    def __init__(self) -> None:
        super().__init__("This link was already used.", 410)
        self.extra["code"] = "SCAN_GRANT_USED"


class EventsScanJobEnded(AppException):
    """The Scan job has ended: its list and scans are refused and the device clears."""

    def __init__(self) -> None:
        super().__init__("This Scan job has ended.", 410)
        self.extra["code"] = "SCAN_JOB_ENDED"
