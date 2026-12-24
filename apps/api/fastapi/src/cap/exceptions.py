from fastapi import status

from src.exceptions import AppException, NotFoundError


class CapAlertNotFoundError(NotFoundError):
    def __init__(self) -> None:
        super().__init__("CAP alert not found")


class CapDeliveryChannelNotFoundError(NotFoundError):
    def __init__(self) -> None:
        super().__init__("CAP delivery channel not found")


class CapSnapshotNotFoundError(NotFoundError):
    def __init__(self) -> None:
        super().__init__("CAP XML not found")


class CapStateError(AppException):
    def __init__(self, message: str) -> None:
        super().__init__(message, 409)


class CapAlertChangedError(AppException):
    """The saved warning no longer says what the person read (409, #4753)."""

    CODE = "CAP_ALERT_CHANGED"

    def __init__(self) -> None:
        super().__init__(
            "This warning was changed after you opened it. Read it again before you "
            "go on.",
            409,
        )
        self.extra["code"] = self.CODE


class CapDisseminationTimeError(AppException):
    """A dissemination log time that cannot be right (422). The desk shows this text.

    The body is the request-validation envelope, so the route keeps one 422 shape.
    """

    def __init__(self, reason: str) -> None:
        super().__init__(f"That time is {reason}. Check the date and time.", 422)
        self.extra = {
            "errors": [{"type": "log_time", "loc": ["body"], "msg": self.message}]
        }


class SelfApprovalRefusedError(AppException):
    """The CAP approval policy does not let an author approve their own warning (403)."""

    CODE = "CAP_SELF_APPROVAL_NOT_ALLOWED"

    def __init__(self) -> None:
        super().__init__(
            "The CAP approval policy does not allow you to approve your own "
            "warning. Ask a colleague who holds cap.alert.approve to approve it.",
            403,
        )
        self.extra["code"] = self.CODE


class CapValidationFailedError(AppException):
    def __init__(self, errors: list[str]) -> None:
        super().__init__(f"Validation failed: {'; '.join(errors)}", 422)


class CapImportError(AppException):
    """Raised when external CAP XML cannot be parsed/imported (400).

    ``temporary`` says that the source did not answer just now (no connection, a timeout,
    a server error): the same address may work later, so a feed is read again.
    """

    def __init__(self, message: str, *, temporary: bool = False) -> None:
        super().__init__(f"CAP import failed: {message}", 400)
        self.temporary = temporary


class CapHostRefusedError(CapImportError):
    """A source URL whose scheme, credentials or host is refused by the SSRF guard.

    A subclass of ``CapImportError`` so callers keep their handling. Feed ingestion
    stores a generic ``host refused`` message and logs the detail.
    """


class CapFeedUrlError(AppException):
    """A feed URL refused when it is saved (422). The message never names the host."""

    def __init__(self) -> None:
        super().__init__(
            "Feed URL must be an https address on port 443 on a public host, "
            "with no username or password.",
            422,
        )


class CapNonConformingAlertError(AppException):
    """An imported alert that does not fully follow the CAP 1.2 schema is never published or copied (422)."""

    def __init__(self, message: str) -> None:
        super().__init__(message, 422)


class CapSchemaValidationError(AppException):
    """Well-formed CAP XML that does not conform to the official CAP 1.2 schema (422).

    Raised when a message is about to be published or imported. Malformed XML
    stays a ``CapImportError`` (400).
    """

    def __init__(self, errors: list[str]) -> None:
        super().__init__(
            f"CAP XML does not conform to the official CAP 1.2 schema: {'; '.join(errors)}",
            422,
        )


class CapWebhookUrlError(AppException):
    """A webhook URL refused by the SSRF guard (422). The message never names the host."""

    def __init__(self) -> None:
        super().__init__(
            "Webhook URL must be an https address on a public host, "
            "with no username or password and no fragment.",
            422,
        )


class CapWebhookSecretStorageUnavailableError(AppException):
    """No ``ORG_SECRET_ENCRYPTION_KEYS`` configured: a signing secret cannot be stored (503)."""

    def __init__(self) -> None:
        super().__init__(
            "Secret storage is not configured; contact the platform operator",
            status.HTTP_503_SERVICE_UNAVAILABLE,
        )


class CapSigningFailedError(AppException):
    """Signing is configured but the XML could not be signed and verified (503).

    Only a normal publish stops on this; emergency publish and cancellation go
    out unsigned instead (ADR-0089). The message names the class of problem,
    never key or certificate material.
    """

    def __init__(self, problem: str) -> None:
        super().__init__(
            f"The alert was not published: CAP XML signing failed ({problem}). "
            "Nothing was sent. Tell the platform operator, or use emergency "
            "publish if the warning cannot wait.",
            status.HTTP_503_SERVICE_UNAVAILABLE,
        )


class CapWebhookNotFoundError(NotFoundError):
    def __init__(self) -> None:
        super().__init__("CAP webhook not found")


class CapPredefinedAreaNotFoundError(NotFoundError):
    def __init__(self) -> None:
        super().__init__("CAP predefined area not found")


class CapPredefinedAreaInUseError(AppException):
    """A predefined area a PUBLISHED alert uses cannot be deleted (409)."""

    def __init__(self) -> None:
        super().__init__(
            "This predefined area is used by a published alert and cannot be deleted",
            409,
        )


class CapPredefinedAreaNameTakenError(AppException):
    def __init__(self) -> None:
        super().__init__("Another predefined area already has this name", 409)


class CapOfficesChangedError(AppException):
    """A save made from an older list would drop what someone else added (409)."""

    def __init__(self) -> None:
        super().__init__(
            "The list of offices was changed after you opened it. Open the page "
            "again in a new tab, and make your change there.",
            409,
        )


class CapFeedNotFoundError(NotFoundError):
    def __init__(self) -> None:
        super().__init__("CAP feed not found")
