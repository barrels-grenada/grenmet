"""Bodies of the "Confirm it's you" routes (#3083). Rules: ``confirm_identity``."""

from pydantic import BaseModel, Field

from src.models import UtcDateTime


class ConfirmIdentity(BaseModel):
    """The proof this account needs: its password, or the ``email_code`` mailed to it
    when it has none, and ``code`` (an authenticator code) when two-step is on."""

    password: str | None = Field(default=None, max_length=128)
    email_code: str | None = Field(default=None, min_length=6, max_length=64)
    code: str | None = Field(default=None, min_length=6, max_length=10)


class IdentityConfirmed(BaseModel):
    """This session is confirmed until ``expires_at``."""

    expires_at: UtcDateTime
