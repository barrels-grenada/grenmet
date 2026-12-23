from fastapi import status

from src.exceptions import AppException


class CaseNotFoundError(AppException):
    def __init__(self, what: str = "Case") -> None:
        super().__init__(f"{what} not found", status.HTTP_404_NOT_FOUND)


class CaseProgrammeNotFoundError(AppException):
    def __init__(self) -> None:
        super().__init__("Programme not found", status.HTTP_404_NOT_FOUND)


class CaseConflictError(AppException):
    """A change the case's state or the risk rules refuse (409)."""

    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_409_CONFLICT)


class CaseForbiddenError(AppException):
    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_403_FORBIDDEN)


class PublicNotAvailableError(AppException):
    """The one answer the public report form gives for every reason it cannot be used:
    an unknown code, a place switched off, reports without sign-in off, a suspended
    organisation, a programme the organisation does not hold. Nobody can tell which."""

    def __init__(self) -> None:
        super().__init__("Not found", status.HTTP_404_NOT_FOUND)


class PublicBodyError(AppException):
    """The request body is refused before it is read (no length, or too long)."""

    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message, status_code)


class PublicLimitError(AppException):
    """This address has sent as many reports this hour as it may (429)."""

    def __init__(self) -> None:
        super().__init__(
            "Too many reports from this address. Try again in a while.",
            status.HTTP_429_TOO_MANY_REQUESTS,
        )


class PublicFormUsedError(AppException):
    """The same form id arrived with another content (409). Nothing says what was sent
    before."""

    def __init__(self) -> None:
        super().__init__(
            "This form was sent already. Open the form again to send another report.",
            status.HTTP_409_CONFLICT,
        )


class PublicPhotoUnavailableError(AppException):
    """The photo could not be stored (or removed); nothing was saved (or changed) (503)."""

    def __init__(self, *, removal: bool = False) -> None:
        super().__init__(
            "The photo could not be removed. Nothing was changed; try again in a few "
            "minutes."
            if removal
            else "The photo could not be saved. Send the report without it, or try "
            "again in a few minutes.",
            status.HTTP_503_SERVICE_UNAVAILABLE,
        )
