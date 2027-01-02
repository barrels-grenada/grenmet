"""Purchase order contract. The quoted amount includes every charge."""

from typing import Annotated, Self
from uuid import UUID

from pydantic import Field, StringConstraints, model_validator

from src.models import BaseModel, TextInput, UtcDateTime
from src.pagination import PaginatedResponse

from .models import (
    MAX_BUDGET_AMOUNT_MINOR,
    BudgetCurrency,
    PurchaseAction,
    PurchaseStatus,
)

Label = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
]
Minor = Annotated[int, Field(strict=True, ge=0, le=MAX_BUDGET_AMOUNT_MINOR)]


class PurchaseLevel(TextInput):
    name: Label
    minimum_minor: Minor
    signers: list[UUID] = Field(min_length=1)
    backups: list[UUID] = Field(default_factory=list)

    @model_validator(mode="after")
    def distinct(self) -> Self:
        people = self.signers + self.backups
        if len(set(people)) != len(people):
            raise ValueError("Name each person only once per level")
        return self


class PurchaseSettings(BaseModel):
    currency: BudgetCurrency
    version: int = Field(ge=0)
    levels: list[PurchaseLevel] = Field(min_length=1)

    @model_validator(mode="after")
    def baseline(self) -> Self:
        amounts = [level.minimum_minor for level in self.levels]
        if amounts[0] or amounts != sorted(amounts):
            raise ValueError(
                "Start with a required level and list minimum totals in ascending order"
            )
        return self


class PurchaseLineInput(BaseModel):
    source_line_id: UUID
    amount_minor: Minor = Field(gt=0)


class PurchaseTerms(TextInput):
    asset_id: Label
    supplier: Label
    budget_reference: Label
    budget_year: int = Field(ge=2000, le=2200)
    currency: BudgetCurrency


class PurchaseDraft(PurchaseTerms):
    requisition_id: UUID
    lines: list[PurchaseLineInput] = Field(min_length=1)


class PurchaseEdit(PurchaseDraft):
    version: int = Field(ge=1)


class PurchaseSeen(BaseModel):
    version: int = Field(ge=1)


class PurchaseVote(PurchaseSeen):
    round: int = Field(ge=1)
    step: int = Field(ge=1)


class PurchaseReason(PurchaseVote, TextInput):
    reason: Label


class PurchaseLinePublic(PurchaseLineInput):
    item: str
    unit: str
    quantity: int
    currency: BudgetCurrency


class PurchaseContent(PurchaseTerms):
    total_minor: int
    requisition_id: UUID
    requester_id: UUID
    preparer_id: UUID
    lines: list[PurchaseLinePublic]


class PurchaseDecisionPublic(BaseModel):
    action: PurchaseAction
    actor_id: UUID
    step: int
    reason: str | None
    decided_at: UtcDateTime


class PurchaseRoundPublic(BaseModel):
    round: int
    policy_version: int
    submitted_at: UtcDateTime
    content: PurchaseContent
    levels: list[PurchaseLevel]
    decisions: list[PurchaseDecisionPublic] = Field(default_factory=list)


class PurchaseSummary(PurchaseTerms):
    id: UUID
    department_id: str
    preparer_id: UUID
    requester_id: UUID
    requisition_id: UUID
    total_minor: int
    version: int
    round: int
    step: int | None
    created_at: UtcDateTime
    status: PurchaseStatus
    number: int | None
    issue_year: int | None


class PurchasePage(PaginatedResponse[PurchaseSummary]):
    can_create: bool
    can_manage_settings: bool


class PurchasePerson(BaseModel):
    id: UUID
    name: str | None


class PurchaseDetail(PurchaseSummary):
    lines: list[PurchaseLinePublic]
    rounds: list[PurchaseRoundPublic]
    people: list[PurchasePerson]
    eligible: list[PurchasePerson]
    blocked: bool
    remedy: str | None
    can_edit: bool
    can_submit: bool
    can_withdraw: bool
    can_approve: bool
    can_reject: bool
    can_return: bool
    can_print: bool


class PurchasePrint(PurchaseTerms):
    organisation_id: str
    department_id: str
    number: int
    issue_year: int
    approved_at: UtcDateTime
    total_minor: int
    lines: list[PurchaseLinePublic]
