"""Auth exceptions for messages that more than one route raises."""

from fastapi import status

from src.exceptions import AppException, AuthenticationError, AuthorizationError


class SignInAgainError(AuthenticationError):
    def __init__(self) -> None:
        super().__init__("Sign in again")


class PasswordSetupPendingError(AuthorizationError):
    def __init__(self) -> None:
        super().__init__("Finish setting your password before signing in")


class SuperuserByInvitationError(AppException):
    """403: superuser status is never granted by a generic route (ADR-0059 rule 1)."""

    def __init__(self) -> None:
        super().__init__(
            "Superuser access is granted only by invitation. Send one from the admin "
            "app (POST /api/v1/auth/superuser-invitations).",
            status.HTTP_403_FORBIDDEN,
        )


class LastSuperuserError(AppException):
    """409: removing this superuser would leave no active superuser."""

    def __init__(self) -> None:
        super().__init__(
            "At least one other active superuser must remain. Invite another superuser "
            "first (POST /api/v1/auth/superuser-invitations).",
            status.HTTP_409_CONFLICT,
        )


class SignalCmsOffError(AppException):
    """409: nobody is given Signal's CMS grant before its content is open."""

    def __init__(self) -> None:
        super().__init__(
            "cms_signal_off: Grenada Signal's content is not open yet.",
            status.HTTP_409_CONFLICT,
        )


class AccountLockedError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "Account temporarily locked due to repeated failed logins",
            status.HTTP_429_TOO_MANY_REQUESTS,
        )


#: Stable prefix of the detail for a changed email with no proof (#1535). Clients branch
#: on it; the readable reason follows it.
EMAIL_CHANGE_PROOF_CODE = "email_change_proof_required"


class EmailChangeProofRequiredError(AppException):
    """400: changing the account email needs the code sent to the new address."""

    def __init__(self) -> None:
        super().__init__(
            f"{EMAIL_CHANGE_PROOF_CODE}: Enter the 6-digit code we sent to the new "
            "address to change your email address.",
            status.HTTP_400_BAD_REQUEST,
        )


class EmailChangeRateLimitedError(AppException):
    """429: too many email change attempts or code requests for this account."""

    def __init__(
        self,
        message: str = "Too many email change attempts. Try again later.",
    ) -> None:
        super().__init__(message, status.HTTP_429_TOO_MANY_REQUESTS)


class NoExportForDeletedAccountError(AppException):
    """404: a deleted account has nothing to download; its data is gone (ADR-0058)."""

    def __init__(self) -> None:
        super().__init__(
            "This account was deleted, so there is no data to download.",
            status.HTTP_404_NOT_FOUND,
        )


class PersonalExportLimitError(AppException):
    """429: five downloads of the person's data are made in the last 24 hours."""

    def __init__(self, retry_after_seconds: int) -> None:
        super().__init__(
            "You have downloaded your data five times in the last 24 hours. "
            "Try again later.",
            status.HTTP_429_TOO_MANY_REQUESTS,
            headers={"Retry-After": str(max(1, retry_after_seconds))},
        )
