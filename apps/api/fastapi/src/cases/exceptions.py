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
