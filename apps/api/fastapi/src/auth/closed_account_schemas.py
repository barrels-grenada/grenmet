"""Requests and replies of the closed-account routes (#5140)."""

from pydantic import EmailStr, Field

from src.auth.app_schemas import CODE_PATTERN
from src.auth.schemas import PersonalExportRequest
from src.models import BaseModel, UtcDateTime


class ClosedAccountCodeStart(BaseModel):
    email: EmailStr = Field(max_length=255)


class ClosedAccountCheck(BaseModel):
    email: EmailStr = Field(max_length=255)
    code: str = Field(pattern=CODE_PATTERN)
    #: An authenticator or recovery code, when the account uses one.
    totp_code: str | None = Field(default=None, max_length=64)


class ClosedAccountPublic(BaseModel):
    #: Proves the check above for ten minutes. Only restore or wipe spends it.
    proof: str
    restorable_until: UtcDateTime


class ClosedAccountRestore(BaseModel):
    proof: str = Field(min_length=32, max_length=256)
    #: "Somebody else did" on the page: the password, passkeys and Google sign-in go too.
    closed_by_someone_else: bool = False


class ClosedAccountWipe(BaseModel):
    proof: str = Field(min_length=32, max_length=256)


class PersonalExportWithProof(ClosedAccountWipe, PersonalExportRequest):
    pass


class DeletionTerms(BaseModel):
    """What "Delete my account" does now."""

    #: Days in which a deleted account can be restored; 0 when it is wiped at once.
    restore_days: int


class DeletedAccount(BaseModel):
    message: str
    #: Set when the account is closed and can still be restored; null when it is gone.
    restorable_until: UtcDateTime | None = None
