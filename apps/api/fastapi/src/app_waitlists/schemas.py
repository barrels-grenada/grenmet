from pydantic import Field

from src.models import BaseModel


class AppOpenRequest(BaseModel):
    """Now open" mail for a launched app. Defaults to a dry run (counts only)."""

    dry_run: bool = Field(
        default=True,
        description="When true, only report the counts. Nothing is queued.",
    )


class AppOpenResult(BaseModel):
    app_id: str
    dry_run: bool
    # Confirmed, not yet mailed, not suppressed: the rows the run will mail.
    to_send: int
    # Confirmed rows already marked as mailed by an earlier run.
    already_sent: int
    # Confirmed rows skipped because the address is suppressed.
    suppressed: int
    queued: bool
