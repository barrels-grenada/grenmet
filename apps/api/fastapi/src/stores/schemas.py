import uuid
from datetime import date
from enum import Enum
from typing import Annotated, Self

from pydantic import Field, field_validator, model_validator

from src.models import BaseModel, TextInput, UtcDateTime

from .models import (
    MAX_BUDGET_AMOUNT_MINOR,
    BudgetBasis,
    BudgetCurrency,
    BudgetDecisionKind,
    BudgetRequestStatus,
    BudgetStep,
    MovementKind,
    RequisitionStatus,
)


class BudgetStepState(str, Enum):
    PENDING = "pending"
    WAITING = "waiting"
    APPROVED = "approved"
    REJECTED = "rejected"
    RETURNED = "returned"
    NOT_NEEDED = "not_needed"


def _clean(value: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise ValueError("Must not be blank")
    return cleaned


# --- Catalogue and locations ---------------------------------------------------


class ItemCreate(BaseModel):
    sku: str = Field(max_length=60)
    name: str = Field(max_length=200)
    category: str = Field(max_length=100)
    unit: str = Field(max_length=30)

    _strip = field_validator("sku", "name", "category", "unit")(_clean)


class ItemUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=200)
    category: str | None = Field(default=None, max_length=100)
    unit: str | None = Field(default=None, max_length=30)
    is_active: bool | None = None

    @field_validator("name", "category", "unit")
    @classmethod
    def _strip(cls, value: str | None) -> str | None:
        return None if value is None else _clean(value)


class ItemPublic(BaseModel):
    id: uuid.UUID
    sku: str
    name: str
    category: str
    unit: str
    is_active: bool
    on_hand: int = Field(description="Total on hand across all store locations")


class ItemListPublic(BaseModel):
    data: list[ItemPublic]
    count: int
    page: int
    size: int


class LocationCreate(BaseModel):
    code: str = Field(max_length=40)
    name: str = Field(max_length=150)

    _strip = field_validator("code", "name")(_clean)


class LocationUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=150)
    is_active: bool | None = None

    @field_validator("name")
    @classmethod
    def _strip(cls, value: str | None) -> str | None:
        return None if value is None else _clean(value)


class LocationPublic(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    is_active: bool


class LocationListPublic(BaseModel):
    data: list[LocationPublic]
    count: int


# --- Stock ---------------------------------------------------------------------


class StockLevelPublic(BaseModel):
    item_id: uuid.UUID
    sku: str
    item_name: str
    category: str
    unit: str
    location_id: uuid.UUID
    location_name: str
    quantity: int


class StockLevelListPublic(BaseModel):
    data: list[StockLevelPublic]
    count: int
    page: int
    size: int


class StockMovementCreate(BaseModel):
    """RECEIPT adds ``quantity``; ISSUE removes it; ADJUSTMENT sets the counted level."""

    item_id: uuid.UUID
    location_id: uuid.UUID
    kind: MovementKind
    quantity: int = Field(ge=0, le=1_000_000)
    reason: str | None = Field(default=None, max_length=500)


class StockMovementPublic(BaseModel):
    id: uuid.UUID
    item_id: uuid.UUID
    sku: str
    item_name: str
    location_id: uuid.UUID
    location_name: str
    kind: MovementKind
    quantity_delta: int
    balance_after: int
    reason: str | None
    requisition_id: uuid.UUID | None
    created_by_user_id: uuid.UUID
    created_at: UtcDateTime


class StockMovementListPublic(BaseModel):
    data: list[StockMovementPublic]
    count: int
    page: int
    size: int


# --- Requisitions --------------------------------------------------------------


class RequisitionLineCreate(BaseModel):
    item_id: uuid.UUID
    quantity: int = Field(gt=0, le=1_000_000)


class RequisitionCreate(BaseModel):
    purpose: str | None = Field(default=None, max_length=500)
    needed_by: date | None = None
    lines: list[RequisitionLineCreate] = Field(min_length=1, max_length=100)
    submit: bool = Field(
        default=False,
        description="Submit for approval immediately instead of saving a draft",
    )


class RequisitionUpdate(BaseModel):
    purpose: str | None = Field(default=None, max_length=500)
    needed_by: date | None = None
    lines: list[RequisitionLineCreate] = Field(min_length=1, max_length=100)


class ApprovalLine(BaseModel):
    line_id: uuid.UUID
    approved_quantity: int = Field(ge=0, le=1_000_000)


class RequisitionApprove(BaseModel):
    lines: list[ApprovalLine] | None = Field(
        default=None,
        description="Per-line approved quantities; omitted lines are approved as requested",
    )
    note: str | None = Field(default=None, max_length=500)


class RequisitionReject(BaseModel):
    note: str = Field(max_length=500)

    _strip = field_validator("note")(_clean)


class DeliveryLine(BaseModel):
    line_id: uuid.UUID
    quantity: int = Field(gt=0, le=1_000_000)


class RequisitionDeliver(BaseModel):
    location_id: uuid.UUID
    lines: list[DeliveryLine] = Field(min_length=1, max_length=100)
    note: str | None = Field(default=None, max_length=500)


class RequisitionLinePublic(BaseModel):
    id: uuid.UUID
    item_id: uuid.UUID
    sku: str
    item_name: str
    category: str
    unit: str
    requested_quantity: int
    approved_quantity: int | None
    delivered_quantity: int


class RequisitionPublic(BaseModel):
    id: uuid.UUID
    number: int
    reference: str
    status: RequisitionStatus
    organisation_id: str
    department_id: str
    department_name: str
    requester_user_id: uuid.UUID
    requester_name: str
    purpose: str | None
    needed_by: date | None
    lines: list[RequisitionLinePublic]
    submitted_at: UtcDateTime | None
    decided_at: UtcDateTime | None
    decided_by_user_id: uuid.UUID | None
    decision_note: str | None
    delivered_at: UtcDateTime | None
    created_at: UtcDateTime
    updated_at: UtcDateTime
    can_edit: bool
    can_cancel: bool
    can_approve: bool
    can_deliver: bool


class RequisitionListPublic(BaseModel):
    data: list[RequisitionPublic]
    count: int
    page: int
    size: int


class StoresAccessPublic(BaseModel):
    """UI hint: the API still enforces every permission."""

    organisation_id: str
    department_id: str
    department_name: str
    can_view: bool
    can_request: bool
    can_approve: bool
    can_manage: bool
    can_read_budget_requests: bool = False
    can_write_budget_requests: bool = False
    budget_steps_held: list[BudgetStep] = Field(
        default_factory=list,
        description="Approval steps of a budget request the caller may sign for at least one department",
    )
    is_budget_deputy: bool = False
    can_receive_budget_requests: bool = False
    can_manage_budget_deputy: bool = False


# --- Budget requests -----------------------------------------------------------

Amount = Annotated[int, Field(ge=0, le=MAX_BUDGET_AMOUNT_MINOR)]
#: What is asked for is more than nothing.
RequestedAmount = Annotated[int, Field(gt=0, le=MAX_BUDGET_AMOUNT_MINOR)]


class BudgetRequestFields(TextInput):
    """What a person writes on a budget request. The organisation and department are
    never sent: they come from the employment record of the person who asks."""

    budget_year: int = Field(ge=2000, le=2200)
    item: str = Field(max_length=200)
    details: str | None = Field(default=None, max_length=1000)
    budget_line: str | None = Field(default=None, max_length=100)
    basis: BudgetBasis
    replaces_item: str | None = Field(
        default=None, max_length=200, description="What the item stands in for"
    )
    substitute_reason: str | None = Field(default=None, max_length=500)
    currency: BudgetCurrency = BudgetCurrency.XCD
    budgeted_amount_minor: Amount
    requested_amount_minor: RequestedAmount

    @field_validator("item")
    @classmethod
    def _item(cls, value: str) -> str:
        return _clean(value)

    @field_validator(
        "details", "budget_line", "replaces_item", "substitute_reason", mode="before"
    )
    @classmethod
    def _blank_is_none(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = str(value).strip()
        return cleaned or None

    @model_validator(mode="after")
    def _substitute(self) -> Self:
        if self.basis is BudgetBasis.SUBSTITUTE:
            if not self.replaces_item or not self.substitute_reason:
                msg = "A substitute needs what it replaces and the reason"
                raise ValueError(msg)
        else:
            self.replaces_item = None
            self.substitute_reason = None
        return self


class BudgetRequestCreate(BudgetRequestFields):
    """Saves a draft; sending it for decision is a separate step (``submit``)."""


class BudgetSeen(TextInput):
    """The request the caller was looking at. One that changed since, or a step sent
    again after the request came back for changes, answers 409."""

    revision: int = Field(ge=1)
    round: int = Field(ge=1)


class BudgetRequestUpdate(BudgetSeen, BudgetRequestFields):
    """Replaces the content of a draft."""


class BudgetSubmit(BudgetSeen):
    """Sends the draft the caller was looking at for decision."""


class BudgetCancel(BudgetSeen):
    """Ends the request the caller was looking at."""


class BudgetNote(TextInput):
    #: The step and round the caller was looking at. A decision is taken on what the
    #: caller saw: if the request has moved on, the answer is 409.
    step: BudgetStep
    round: int = Field(ge=1)
    note: str = Field(max_length=500)

    _strip = field_validator("note")(_clean)


class BudgetApprove(TextInput):
    step: BudgetStep
    round: int = Field(ge=1)
    note: str | None = Field(default=None, max_length=500)

    @field_validator("note")
    @classmethod
    def _blank_is_none(cls, value: str | None) -> str | None:
        return (value or "").strip() or None


class BudgetReceive(TextInput):
    note: str | None = Field(
        default=None,
        max_length=100,
        description="A note or the accounts office's own reference",
    )

    @field_validator("note")
    @classmethod
    def _blank_is_none(cls, value: str | None) -> str | None:
        return (value or "").strip() or None


class BudgetStepPublic(BaseModel):
    """One approval step of the current round."""

    step: BudgetStep
    state: BudgetStepState
    decided_by_user_id: uuid.UUID | None
    decided_by_name: str | None
    note: str | None
    decided_at: UtcDateTime | None
    by_deputy: bool = Field(
        description="The organisation's deputy signs this step, not the usual holders"
    )


class BudgetDecisionPublic(BaseModel):
    """A row of the decision history (every round)."""

    id: uuid.UUID
    round: int
    step: BudgetStep
    decision: BudgetDecisionKind
    decided_by_user_id: uuid.UUID | None
    decided_by_name: str | None
    note: str | None
    requested_amount_minor: int = Field(
        description="The amount the decision was made on (that round's)"
    )
    currency: BudgetCurrency
    by_deputy: bool = Field(description="The deputy signed this step")
    decided_at: UtcDateTime


class BudgetRequestPublic(BaseModel):
    id: uuid.UUID
    number: int
    reference: str
    status: BudgetRequestStatus
    round: int
    revision: int = Field(description="Counts the changes of the draft")
    organisation_id: str
    department_id: str
    department_name: str
    requester_user_id: uuid.UUID
    requester_name: str
    budget_year: int
    item: str
    details: str | None
    budget_line: str | None
    basis: BudgetBasis
    replaces_item: str | None
    substitute_reason: str | None
    currency: BudgetCurrency
    budgeted_amount_minor: int
    requested_amount_minor: int
    balance_minor: int = Field(description="Budgeted less requested; negative is over")
    over_budget: bool
    general_by_deputy: bool
    waiting_for_deputy: bool = Field(
        description="The last step is the deputy's and nobody who can sign holds it: "
        "it goes to the next person the organisation names deputy"
    )
    nobody_can_sign: bool = Field(
        description="It waits for a step (or for the accounts office) that nobody who "
        "holds the role may take: the organisation gives the role to one more person"
    )
    steps: list[BudgetStepPublic]
    decisions: list[BudgetDecisionPublic]
    submitted_at: UtcDateTime | None
    received_at: UtcDateTime | None
    received_by_user_id: uuid.UUID | None
    received_by_name: str | None
    receipt_note: str | None
    created_at: UtcDateTime
    updated_at: UtcDateTime
    can_edit: bool
    can_submit: bool
    can_cancel: bool
    can_decide: bool
    can_receive: bool


class BudgetRequestListPublic(BaseModel):
    data: list[BudgetRequestPublic]
    count: int
    page: int
    size: int


class BudgetDeputySet(BaseModel):
    user_id: uuid.UUID
    replaces: uuid.UUID | None = Field(
        default=None,
        description="The deputy that was shown, null when nobody was named. 409 when it is somebody else now.",
    )
    state_key: str | None = Field(
        default=None,
        max_length=64,
        description="The appointment shown, or null for none",
    )


class BudgetDeputyPerson(BaseModel):
    """Somebody who can be named: a name and where they work, nothing more."""

    user_id: uuid.UUID
    name: str | None
    department_name: str | None


class BudgetDeputyPublic(BaseModel):
    user_id: uuid.UUID | None
    name: str | None
    named_by_name: str | None
    named_at: UtcDateTime | None
    state_key: str | None = None
    can_sign: bool = Field(
        description="The named deputy still works here and still holds the role that "
        "opens the requests; false when nobody is named"
    )
    waiting_count: int = Field(description="Requests that wait for this deputy now")
    waiting_for_other_count: int = Field(
        description="Requests that wait for a deputy named earlier, who can still sign"
    )
    waiting_for_nobody_count: int = Field(
        description="Requests at the last step that wait for a deputy to be named: with "
        "none, or with one named earlier who can no longer sign"
    )
