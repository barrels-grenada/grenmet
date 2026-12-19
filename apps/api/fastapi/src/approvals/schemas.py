"""Response bodies of the approvals inbox (ADR-0025 schema names)."""

from src.models import BaseModel, UtcDateTime

from .sources import ApprovalKind


class PendingApprovalPublic(BaseModel):
    """One draft the caller may approve. link_path is a path in the desk app."""

    kind: ApprovalKind
    id: str
    title: str
    author_name: str
    submitted_at: UtcDateTime
    link_path: str


class PendingApprovalList(BaseModel):
    data: list[PendingApprovalPublic]
    count: int
