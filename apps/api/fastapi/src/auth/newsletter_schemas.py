"""The signed-in person's newsletter choice (#3976)."""

from typing import Literal

from src.models import BaseModel


class NewsletterChoice(BaseModel):
    opt_in: bool


class NewsletterStatus(BaseModel):
    list_key: str
    list_name: str
    #: ``none``, ``pending`` (an older confirmation mail was never followed) or
    #: ``confirmed``. Newsletter mail goes only to ``confirmed``.
    status: Literal["none", "pending", "confirmed"]
