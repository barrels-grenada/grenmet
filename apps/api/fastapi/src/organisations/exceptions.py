from fastapi import status

from src.exceptions import AppException


class OrganisationContextRequiredError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "The X-Barrels-Organisation header is required", status.HTTP_400_BAD_REQUEST
        )


class OrganisationNotFoundError(AppException):
    """Also raised for non-members so an organisation's existence is not leaked."""

    def __init__(self) -> None:
        super().__init__("Organisation not found", status.HTTP_404_NOT_FOUND)


class OrganisationNotRejectedError(AppException):
    """Only a rejected organisation can ask for another review (409)."""

    def __init__(self) -> None:
        super().__init__(
            "Only a rejected request can be resubmitted", status.HTTP_409_CONFLICT
        )
        #: Clients match on this code, not on the wording of the message.
        self.extra["code"] = "ORGANISATION_NOT_REJECTED"


class OrganisationRoleError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "Your role in this organisation does not allow this",
            status.HTTP_403_FORBIDDEN,
        )


class OrganisationSuspendedError(AppException):
    def __init__(self) -> None:
        super().__init__("This organisation is suspended", status.HTTP_403_FORBIDDEN)


class EventsAccessFromRoleError(AppException):
    """An Events-only removal cannot end access that comes from an organisation role."""

    def __init__(self) -> None:
        super().__init__(
            "This person's Events access comes from their organisation role "
            "(admin/owner). Change their role in organisation settings to remove it.",
            status.HTTP_403_FORBIDDEN,
        )


class MembershipNotFoundError(AppException):
    def __init__(self) -> None:
        super().__init__("Member not found", status.HTTP_404_NOT_FOUND)


class InvitationNotFoundError(AppException):
    def __init__(self) -> None:
        super().__init__("Invitation not found", status.HTTP_404_NOT_FOUND)


class InvitationInvalidError(AppException):
    """Unknown, expired, used or revoked: one message so a token reveals nothing."""

    def __init__(self) -> None:
        super().__init__(
            "This invitation is invalid or has expired", status.HTTP_400_BAD_REQUEST
        )


class InvitationEmailMismatchError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "This invitation was sent to a different email address",
            status.HTTP_403_FORBIDDEN,
        )


class JoinRequestNotFoundError(AppException):
    def __init__(self) -> None:
        super().__init__("Request not found", status.HTTP_404_NOT_FOUND)


class JoinRequestUnmatchedError(AppException):
    """Nobody can be let into an organisation that was not found (409)."""

    def __init__(self) -> None:
        super().__init__(
            "No organisation has this name, so there is nothing to join",
            status.HTTP_409_CONFLICT,
        )


class TooManyJoinRequestsError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "You already have several open requests. Cancel one first",
            status.HTTP_409_CONFLICT,
        )
        #: Clients match on this code, not on the wording of the message.
        self.extra["code"] = "TOO_MANY_JOIN_REQUESTS"


class AlreadyMemberError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "That person is already a member of this organisation",
            status.HTTP_409_CONFLICT,
        )


class LastOwnerError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "An organisation must keep at least one owner", status.HTTP_409_CONFLICT
        )


class InvitationAcceptedError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "This invitation has already been accepted", status.HTTP_409_CONFLICT
        )


class OrganisationAppNotEntitledError(AppException):
    """Only raised after membership is proven, so it reveals nothing to outsiders."""

    def __init__(self) -> None:
        super().__init__(
            "This organisation is not entitled to this app",
            status.HTTP_403_FORBIDDEN,
        )


class PublicSiteNotFoundError(AppException):
    def __init__(self) -> None:
        super().__init__("Site not found", status.HTTP_404_NOT_FOUND)


class SecretStorageUnavailableError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "Secret storage is not configured; contact the platform operator",
            status.HTTP_503_SERVICE_UNAVAILABLE,
        )


class ApiKeyInvalidError(AppException):
    """Unknown, malformed, expired or revoked: one message so a key reveals nothing."""

    def __init__(self) -> None:
        super().__init__("Invalid or expired API key", status.HTTP_401_UNAUTHORIZED)


class ApiKeyRateLimitedError(AppException):
    def __init__(self) -> None:
        super().__init__("Too many requests", status.HTTP_429_TOO_MANY_REQUESTS)


class ApiKeyScopeMissingError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "This API key does not have the required scope", status.HTTP_403_FORBIDDEN
        )


class ApiKeyScopeInvalidError(AppException):
    def __init__(self, scope: str) -> None:
        super().__init__(
            f"Unknown API key scope: {scope}", status.HTTP_422_UNPROCESSABLE_CONTENT
        )


class ApiKeyScopeNotAllowedError(AppException):
    """The organisation is not entitled to the scope's product, so no key may hold it."""

    def __init__(self, scope: str) -> None:
        super().__init__(
            f"This organisation cannot grant the scope {scope}",
            status.HTTP_403_FORBIDDEN,
        )


class ApiKeyNotFoundError(AppException):
    def __init__(self) -> None:
        super().__init__("API key not found", status.HTTP_404_NOT_FOUND)


class ApiKeyNotActiveError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "This API key is revoked or expired and cannot be rotated",
            status.HTTP_409_CONFLICT,
        )


class OrganisationPermissionError(AppException):
    """The member's roles in this organisation do not include the required key."""

    def __init__(self) -> None:
        super().__init__(
            "Your roles in this organisation do not allow this",
            status.HTTP_403_FORBIDDEN,
        )


class RoleBundleUnknownError(AppException):
    def __init__(self, role_key: str) -> None:
        super().__init__(
            f"Unknown organisation role: {role_key}",
            status.HTTP_422_UNPROCESSABLE_CONTENT,
        )


class GrantExpiryInvalidError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "A grant must expire in the future", status.HTTP_422_UNPROCESSABLE_CONTENT
        )


class GrantNotHeldError(AppException):
    """The grantor does not hold every key of the bundle and the team-manage key."""

    def __init__(self) -> None:
        super().__init__(
            "You can only change roles whose permissions you hold yourself",
            status.HTTP_403_FORBIDDEN,
        )


class GrantNotFoundError(AppException):
    def __init__(self) -> None:
        super().__init__("Role grant not found", status.HTTP_404_NOT_FOUND)


class RoleAlreadyGrantedError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "That member already holds this role", status.HTTP_409_CONFLICT
        )


class SelfGrantError(AppException):
    def __init__(self) -> None:
        super().__init__("You cannot change your own roles", status.HTTP_403_FORBIDDEN)


class GrantExpiryExceedsGrantorError(AppException):
    """The grantor's own access to the bundle ends sooner than the new grant would."""

    def __init__(self) -> None:
        super().__init__(
            "This grant cannot outlast your own access to the role",
            status.HTTP_422_UNPROCESSABLE_CONTENT,
        )


class GrantConflictError(AppException):
    """Another request changed the same member's roles at the same moment."""

    def __init__(self) -> None:
        super().__init__(
            "Roles for this member changed at the same time; try again",
            status.HTTP_409_CONFLICT,
        )


class MemberRemovalConflictError(AppException):
    """Another request changed the same member while they were being removed."""

    def __init__(self) -> None:
        super().__init__(
            "This member changed at the same time; try again",
            status.HTTP_409_CONFLICT,
        )


class GrantCascadeTooLargeError(AppException):
    """The change would end more grants than the cascade may end in one action."""

    def __init__(self, limit: int) -> None:
        super().__init__(
            f"This change would end more than {limit} roles at once. Split it into "
            "smaller changes, or review the roles first.",
            status.HTTP_409_CONFLICT,
        )


# ── On-site push agents (#1314) ──────────────────────────────────────────────────


class PushAgentsOffError(AppException):
    """The push agent routes answer 404 while ``ORG_PUSH_AGENTS_ENABLED`` is off."""

    def __init__(self) -> None:
        super().__init__("Not found", status.HTTP_404_NOT_FOUND)


class PairingCodeInvalidError(AppException):
    """Malformed or unknown code: one message, so a guess learns nothing."""

    def __init__(self) -> None:
        super().__init__("Pairing code not recognised", status.HTTP_401_UNAUTHORIZED)


class PairingCodeNotFoundError(AppException):
    def __init__(self) -> None:
        super().__init__("Pairing code not found", status.HTTP_404_NOT_FOUND)


class PairingCodeUsedError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "This pairing code has already been used. Ask for a new code.",
            status.HTTP_409_CONFLICT,
        )


class PairingCodeExpiredError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "This pairing code has expired. Ask for a new code.", status.HTTP_410_GONE
        )


class PairingCodeCancelledError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "This pairing code was cancelled. Ask for a new code.", status.HTTP_410_GONE
        )


class PairingCodeForOtherUseError(AppException):
    """The agent said what it needs, and the code is for something else. Not spent."""

    def __init__(self) -> None:
        super().__init__(
            "This pairing code is for another purpose, organisation or station. It was "
            "not used.",
            status.HTTP_412_PRECONDITION_FAILED,
        )


class DeviceTokenInvalidError(AppException):
    """Missing, malformed, unknown, expired or revoked device token: one message.

    The agent stops on 401 and waits to be paired again."""

    def __init__(self) -> None:
        super().__init__(
            "Invalid, expired or revoked device token",
            status.HTTP_401_UNAUTHORIZED,
            headers={"WWW-Authenticate": "Bearer"},
        )


class PushAgentUnavailableError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "Device check unavailable", status.HTTP_503_SERVICE_UNAVAILABLE
        )


class PushAgentRateLimitedError(AppException):
    def __init__(self) -> None:
        super().__init__(
            "Too many requests",
            status.HTTP_429_TOO_MANY_REQUESTS,
            headers={"Retry-After": "60"},
        )


class PushAgentDeviceNotFoundError(AppException):
    def __init__(self) -> None:
        super().__init__("Device not found", status.HTTP_404_NOT_FOUND)
