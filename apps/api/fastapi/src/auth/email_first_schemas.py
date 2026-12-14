"""Shapes for email-first sign-up and the limited account (#3976)."""

from typing import Literal

from pydantic import EmailStr, Field

from src.auth.app_schemas import CODE_PATTERN
from src.auth.schemas import SessionLoginResponse
from src.models import BaseModel


class EmailFirstStart(BaseModel):
    email: EmailStr
    #: The Terms and Privacy Notice versions the button agreed to (#3419). Needed
    #: whatever the address, so a missing version never says the address is new.
    terms_version: str | None = Field(default=None, max_length=20)
    privacy_version: str | None = Field(default=None, max_length=20)
    #: An explicit, unticked choice. Only queues the double opt-in mail; nothing is
    #: mailed until the address confirms from its own mailbox.
    newsletter_opt_in: bool = False
    #: Required while AUTH_TURNSTILE_SECRET_KEY is set on the API.
    turnstile_token: str | None = Field(default=None, max_length=2048)


class EmailFirstResult(BaseModel):
    """``signed_in``: a new limited account and its session. ``code_sent``: anything
    else (a known address, a limit, a refused address); a code may have been mailed."""

    status: Literal["signed_in", "code_sent"]
    message: str
    login: SessionLoginResponse | None = None


class EmailVerificationConfirm(BaseModel):
    code: str = Field(pattern=CODE_PATTERN)


class NewsletterChoice(BaseModel):
    opt_in: bool


class NewsletterStatus(BaseModel):
    list_key: str
    list_name: str
    #: ``none``, ``pending`` (confirmation mail sent, not yet confirmed) or
    #: ``confirmed``. Newsletter mail goes only to ``confirmed``.
    status: Literal["none", "pending", "confirmed"]
