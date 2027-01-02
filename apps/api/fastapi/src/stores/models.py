"""Stores tables (main database, ``stores`` schema).

Everything is scoped to an organisation; requisitions also carry the
requester's department. Quantities are whole units.
"""

import uuid
from datetime import date, datetime
from enum import Enum

import sqlalchemy as sa
from sqlalchemy import ForeignKey, String
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from src.orm import Base
from src.utils.datetime import utc_now


class MovementKind(str, Enum):
    RECEIPT = "RECEIPT"
    ISSUE = "ISSUE"
    ADJUSTMENT = "ADJUSTMENT"


class RequisitionStatus(str, Enum):
    DRAFT = "DRAFT"
    SUBMITTED = "SUBMITTED"
    APPROVED = "APPROVED"
    REJECTED = "REJECTED"
    PARTIALLY_DELIVERED = "PARTIALLY_DELIVERED"
    DELIVERED = "DELIVERED"
    CANCELLED = "CANCELLED"


class BudgetRequestStatus(str, Enum):
    DRAFT = "draft"
    WAITING_MANAGER = "waiting_manager"
    WAITING_DIRECTOR = "waiting_director"
    WAITING_GENERAL = "waiting_general"
    APPROVED = "approved"
    RECEIVED = "received"
    REJECTED = "rejected"
    CANCELLED = "cancelled"


class BudgetBasis(str, Enum):
    BUDGETED = "budgeted"
    SUBSTITUTE = "substitute"


class BudgetStep(str, Enum):
    MANAGER = "manager"
    DIRECTOR = "director"
    GENERAL = "general"


class BudgetCurrency(str, Enum):
    """The currencies a budget request may be written in."""

    XCD = "XCD"
    USD = "USD"
    EUR = "EUR"
    GBP = "GBP"


class BudgetDecisionKind(str, Enum):
    APPROVED = "approved"
    REJECTED = "rejected"
    RETURNED = "returned"
    #: The person who asked holds this step, so nobody signs it this round.
    NOT_NEEDED = "not_needed"


#: Largest money amount a budget request may hold, in minor units.
MAX_BUDGET_AMOUNT_MINOR = 100_000_000_000


def _enum(enum_class: type[Enum]) -> sa.Enum:
    return sa.Enum(enum_class, native_enum=False, length=20, create_constraint=False)


def _stored_values(enum_class: type[Enum]) -> sa.Enum:
    """An enum stored as its lower-case values (the budget request tables)."""
    return sa.Enum(
        enum_class,
        native_enum=False,
        length=20,
        create_constraint=False,
        values_callable=lambda members: [member.value for member in members],
    )


def _values(enum_class: type[Enum]) -> str:
    return ", ".join(f"'{member.value}'" for member in enum_class)


class StoreLocation(Base):
    """A physical store room that holds stock."""

    __tablename__ = "store_location"
    __table_args__ = (
        sa.UniqueConstraint(
            "organisation_id", "code", name="uq_stores_store_location_org_code"
        ),
        {"schema": "stores"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("hr.organisation.id"), index=True
    )
    code: Mapped[str] = mapped_column(String(40))
    name: Mapped[str] = mapped_column(String(150))
    is_active: Mapped[bool] = mapped_column(default=True)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)


class StoreItem(Base):
    """Catalogue entry; retired with ``is_active`` rather than deleted."""

    __tablename__ = "item"
    __table_args__ = (
        sa.UniqueConstraint("organisation_id", "sku", name="uq_stores_item_org_sku"),
        {"schema": "stores"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("hr.organisation.id"), index=True
    )
    sku: Mapped[str] = mapped_column(String(60))
    name: Mapped[str] = mapped_column(String(200))
    category: Mapped[str] = mapped_column(String(100))
    unit: Mapped[str] = mapped_column(String(30))
    is_active: Mapped[bool] = mapped_column(default=True)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)


class StockLevel(Base):
    """On-hand quantity of one item at one location. Never negative."""

    __tablename__ = "stock_level"
    __table_args__ = (
        sa.CheckConstraint("quantity >= 0", name="ck_stores_stock_level_quantity"),
        {"schema": "stores"},
    )

    item_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("stores.item.id"), primary_key=True
    )
    location_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("stores.store_location.id"), primary_key=True
    )
    quantity: Mapped[int] = mapped_column(default=0)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)


class StockMovement(Base):
    """Append-only ledger of every change to a stock level."""

    __tablename__ = "stock_movement"
    __table_args__ = (
        sa.CheckConstraint(
            "quantity_delta <> 0", name="ck_stores_stock_movement_delta"
        ),
        sa.CheckConstraint(
            "balance_after >= 0", name="ck_stores_stock_movement_balance"
        ),
        sa.Index("ix_stores_stock_movement_item_created", "item_id", "created_at"),
        {"schema": "stores"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("hr.organisation.id"), index=True
    )
    item_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("stores.item.id"))
    location_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("stores.store_location.id"), index=True
    )
    kind: Mapped[MovementKind] = mapped_column(_enum(MovementKind))
    quantity_delta: Mapped[int]
    balance_after: Mapped[int]
    reason: Mapped[str | None] = mapped_column(String(500), nullable=True)
    requisition_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("stores.requisition.id"), nullable=True, index=True
    )
    created_by_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"))
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class Requisition(Base):
    """A department request for supplies from the stores."""

    __tablename__ = "requisition"
    __table_args__ = (
        sa.Index("ix_stores_requisition_org_status", "organisation_id", "status"),
        sa.ForeignKeyConstraint(
            ["department_id", "organisation_id"],
            ["hr.department.id", "hr.department.organisation_id"],
            name="fk_stores_requisition_department_org",
        ),
        {"schema": "stores"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    number: Mapped[int] = mapped_column(sa.Integer, sa.Identity(), unique=True)
    organisation_id: Mapped[str] = mapped_column(String(100), index=True)
    department_id: Mapped[str] = mapped_column(String(100), index=True)
    requester_user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id"), index=True
    )
    status: Mapped[RequisitionStatus] = mapped_column(
        _enum(RequisitionStatus), default=RequisitionStatus.DRAFT
    )
    purpose: Mapped[str | None] = mapped_column(String(500), nullable=True)
    needed_by: Mapped[date | None]
    submitted_at: Mapped[datetime | None]
    decided_at: Mapped[datetime | None]
    decided_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id"), nullable=True
    )
    decision_note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    delivered_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)

    lines: Mapped[list[RequisitionLine]] = relationship(
        back_populates="requisition",
        cascade="all, delete-orphan",
        order_by="RequisitionLine.position",
        lazy="selectin",
    )


class RequisitionLine(Base):
    __tablename__ = "requisition_line"
    __table_args__ = (
        sa.UniqueConstraint(
            "requisition_id", "item_id", name="uq_stores_requisition_line_item"
        ),
        sa.CheckConstraint(
            "requested_quantity > 0", name="ck_stores_requisition_line_requested"
        ),
        sa.CheckConstraint(
            "approved_quantity IS NULL OR "
            "(approved_quantity >= 0 AND approved_quantity <= requested_quantity)",
            name="ck_stores_requisition_line_approved",
        ),
        sa.CheckConstraint(
            "delivered_quantity >= 0 AND delivered_quantity <= "
            "COALESCE(approved_quantity, 0)",
            name="ck_stores_requisition_line_delivered",
        ),
        {"schema": "stores"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    requisition_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("stores.requisition.id", ondelete="CASCADE"), index=True
    )
    item_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("stores.item.id"))
    position: Mapped[int] = mapped_column(default=0)
    requested_quantity: Mapped[int]
    approved_quantity: Mapped[int | None]
    delivered_quantity: Mapped[int] = mapped_column(default=0)

    requisition: Mapped[Requisition] = relationship(
        back_populates="lines", lazy="raise"
    )
    item: Mapped[StoreItem] = relationship(lazy="joined")


class BudgetRequest(Base):
    """A department's request to spend from its budget on one item.

    Asked by one person, decided in three steps (department manager, director,
    general manager), then taken over by the accounts office. ``round`` counts the
    times the request was returned for changes: a return starts a new round and the
    steps begin again at the first. The balance (budgeted less requested) is worked
    out when read, never stored.
    """

    __tablename__ = "budget_request"
    __table_args__ = (
        sa.CheckConstraint(
            f"status IN ({_values(BudgetRequestStatus)})", name="status"
        ),
        sa.CheckConstraint(f"basis IN ({_values(BudgetBasis)})", name="basis"),
        sa.CheckConstraint(
            "budgeted_amount_minor >= 0 AND "
            f"budgeted_amount_minor <= {MAX_BUDGET_AMOUNT_MINOR} AND "
            "requested_amount_minor > 0 AND "
            f"requested_amount_minor <= {MAX_BUDGET_AMOUNT_MINOR}",
            name="amounts",
        ),
        sa.CheckConstraint(f"currency IN ({_values(BudgetCurrency)})", name="currency"),
        sa.CheckConstraint("budget_year BETWEEN 2000 AND 2200", name="budget_year"),
        sa.CheckConstraint("round >= 1", name="round"),
        sa.CheckConstraint(
            "basis = 'budgeted' OR "
            "(replaces_item IS NOT NULL AND substitute_reason IS NOT NULL)",
            name="substitute",
        ),
        sa.CheckConstraint(
            "(received_at IS NULL) = (received_by_user_id IS NULL)", name="receipt"
        ),
        sa.Index("ix_stores_budget_request_org_status", "organisation_id", "status"),
        sa.Index(
            "ix_stores_budget_request_department_org_status",
            "department_id",
            "organisation_id",
            "status",
        ),
        sa.Index("ix_stores_budget_request_requester", "requester_user_id"),
        sa.UniqueConstraint(
            "requester_user_id",
            "client_key",
            name="uq_stores_budget_request_client_key",
        ),
        sa.CheckConstraint(
            "(client_key IS NULL) = (client_hash IS NULL)", name="client_key"
        ),
        sa.Index("ix_stores_budget_request_received_by", "received_by_user_id"),
        sa.Index("ix_stores_budget_request_deputy", "deputy_user_id"),
        sa.ForeignKeyConstraint(
            ["department_id", "organisation_id"],
            ["hr.department.id", "hr.department.organisation_id"],
            name="fk_stores_budget_request_department_org",
        ),
        {"schema": "stores"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    number: Mapped[int] = mapped_column(sa.Integer, sa.Identity(), unique=True)
    organisation_id: Mapped[str] = mapped_column(String(100))
    department_id: Mapped[str] = mapped_column(String(100))
    requester_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"))
    status: Mapped[BudgetRequestStatus] = mapped_column(
        _stored_values(BudgetRequestStatus), default=BudgetRequestStatus.DRAFT
    )
    round: Mapped[int] = mapped_column(default=1)
    #: Counts the changes of the draft. A submit names the one the person saw.
    revision: Mapped[int] = mapped_column(default=1)
    budget_year: Mapped[int]
    item: Mapped[str] = mapped_column(String(200))
    details: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    budget_line: Mapped[str | None] = mapped_column(String(100), nullable=True)
    basis: Mapped[BudgetBasis] = mapped_column(_stored_values(BudgetBasis))
    replaces_item: Mapped[str | None] = mapped_column(String(200), nullable=True)
    substitute_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)
    currency: Mapped[str] = mapped_column(String(3))
    budgeted_amount_minor: Mapped[int] = mapped_column(sa.BigInteger)
    requested_amount_minor: Mapped[int] = mapped_column(sa.BigInteger)
    #: Worked out at submit: the person who asked holds the last step, so the
    #: organisation's deputy signs it.
    general_by_deputy: Mapped[bool] = mapped_column(default=False)
    #: Who was the deputy when the request reached the last step. A request stays
    #: with that person when the organisation names another deputy later. Empty
    #: while the request has not reached the last step, and when there was no deputy
    #: who could sign: it then waits for the next person named.
    deputy_user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id"), nullable=True
    )
    #: Since when nobody can take the step the request waits at (``budget_signers``).
    #: Empty while somebody can, and after every move until it is checked again.
    nobody_since: Mapped[datetime | None]
    submitted_at: Mapped[datetime | None]
    received_at: Mapped[datetime | None]
    received_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id"), nullable=True
    )
    receipt_note: Mapped[str | None] = mapped_column(String(100), nullable=True)
    #: The key the person sent with a new request and what they sent with it, so that
    #: the same request sent again finds the first one.
    client_key: Mapped[str | None] = mapped_column(String(255), nullable=True)
    client_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)


class BudgetRequestDecision(Base):
    """One decision at one step in one round. Inserted, never changed or deleted.

    A person decides at most once in a round, and each step once in a round.
    """

    __tablename__ = "budget_request_decision"
    __table_args__ = (
        sa.UniqueConstraint(
            "request_id",
            "round",
            "step",
            name="uq_stores_budget_request_decision_step",
        ),
        sa.UniqueConstraint(
            "request_id",
            "round",
            "decided_by_user_id",
            name="uq_stores_budget_request_decision_person",
        ),
        sa.CheckConstraint(f"step IN ({_values(BudgetStep)})", name="step"),
        sa.CheckConstraint(
            f"decision IN ({_values(BudgetDecisionKind)})", name="decision"
        ),
        sa.CheckConstraint("round >= 1", name="round"),
        sa.CheckConstraint(
            f"requested_amount_minor > 0 AND "
            f"requested_amount_minor <= {MAX_BUDGET_AMOUNT_MINOR}",
            name="amount",
        ),
        sa.CheckConstraint(f"currency IN ({_values(BudgetCurrency)})", name="currency"),
        sa.CheckConstraint(
            "decision IN ('approved', 'not_needed') OR note IS NOT NULL", name="note"
        ),
        sa.CheckConstraint(
            "(decision = 'not_needed') = (decided_by_user_id IS NULL)", name="person"
        ),
        sa.Index("ix_stores_budget_request_decision_decided_by", "decided_by_user_id"),
        {"schema": "stores"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    request_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("stores.budget_request.id")
    )
    round: Mapped[int]
    step: Mapped[BudgetStep] = mapped_column(_stored_values(BudgetStep))
    decision: Mapped[BudgetDecisionKind] = mapped_column(
        _stored_values(BudgetDecisionKind)
    )
    #: Empty only for ``not_needed`` (a check says so).
    decided_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id"), nullable=True
    )
    note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    #: What the decision was made on: the requested amount and currency of that
    #: round (for a ``not_needed`` row, as submitted), and whether the deputy signed.
    requested_amount_minor: Mapped[int] = mapped_column(sa.BigInteger)
    currency: Mapped[str] = mapped_column(String(3))
    by_deputy: Mapped[bool] = mapped_column(default=False)
    decided_at: Mapped[datetime] = mapped_column(default=utc_now)


class BudgetDeputy(Base):
    """The person an organisation named to sign the last step of a budget request
    when the person who asks holds that step themselves. One row per organisation."""

    __tablename__ = "budget_deputy"
    __table_args__ = (
        sa.Index("ix_stores_budget_deputy_user", "user_id"),
        sa.Index("ix_stores_budget_deputy_named_by", "named_by_user_id"),
        {"schema": "stores"},
    )

    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("hr.organisation.id"), primary_key=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"))
    named_by_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"))
    named_at: Mapped[datetime] = mapped_column(default=utc_now)
    #: What the last check found, so that a change is told once.
    can_sign: Mapped[bool] = mapped_column(default=True, server_default=sa.true())
    can_sign_changed_at: Mapped[datetime | None]


class PurchaseStatus(str, Enum):
    DRAFT = "draft"
    WAITING = "waiting"
    APPROVED = "approved"
    WITHDRAWN = "withdrawn"
    REJECTED = "rejected"


LIVE_PURCHASE_STATUSES = (
    PurchaseStatus.DRAFT,
    PurchaseStatus.WAITING,
    PurchaseStatus.APPROVED,
)


class PurchaseAction(str, Enum):
    SUBMIT = "submit"
    APPROVE = "approve"
    RETURN = "return"
    REJECT = "reject"
    WITHDRAW = "withdraw"


class PurchasePolicy(Base):
    __tablename__ = "purchase_policy"
    __table_args__ = (
        sa.UniqueConstraint(
            "organisation_id",
            "department_id",
            "currency",
            "version",
            name="purchase_policy_version",
        ),
        {"schema": "stores"},
    )
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str]
    department_id: Mapped[str]
    currency: Mapped[str] = mapped_column(String(3))
    version: Mapped[int]
    levels: Mapped[list[dict[str, object]]] = mapped_column(JSONB)
    set_by: Mapped[uuid.UUID]
    set_at: Mapped[datetime] = mapped_column(default=utc_now)


class PurchaseOrder(Base):
    __tablename__ = "purchase_order"
    __table_args__ = (
        sa.UniqueConstraint(
            "organisation_id", "issue_year", "number", name="purchase_number"
        ),
        sa.CheckConstraint("total_minor > 0", name="total"),
        sa.CheckConstraint(f"status IN ({_values(PurchaseStatus)})", name="status"),
        sa.CheckConstraint(
            "(status = 'approved' AND number IS NOT NULL AND issue_year IS NOT NULL) OR (status <> 'approved' AND number IS NULL AND issue_year IS NULL)",
            name="issued",
        ),
        sa.Index(
            "purchase_live_requisition",
            "requisition_id",
            unique=True,
            postgresql_where=sa.column("status", String).in_(LIVE_PURCHASE_STATUSES),
        ),
        sa.Index(
            "purchase_waiting",
            "organisation_id",
            "department_id",
            "created_at",
            "id",
            postgresql_where=sa.text("status = 'waiting'"),
        ),
        sa.Index(
            "purchase_department_page",
            "organisation_id",
            "department_id",
            "created_at",
            "id",
        ),
        {"schema": "stores"},
    )
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str]
    department_id: Mapped[str]
    requisition_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("stores.requisition.id"), index=True
    )
    requester_id: Mapped[uuid.UUID]
    preparer_id: Mapped[uuid.UUID]
    supplier: Mapped[str]
    budget_reference: Mapped[str]
    budget_year: Mapped[int]
    asset_id: Mapped[str]
    currency: Mapped[str] = mapped_column(String(3))
    total_minor: Mapped[int] = mapped_column(sa.BigInteger)
    status: Mapped[PurchaseStatus] = mapped_column(
        _stored_values(PurchaseStatus), default=PurchaseStatus.DRAFT
    )
    version: Mapped[int] = mapped_column(default=1)
    round: Mapped[int] = mapped_column(default=0)
    step: Mapped[int | None]
    # Current assignment, excluding conflicted and earlier signers. Grants stay live.
    candidates: Mapped[list[uuid.UUID]] = mapped_column(ARRAY(sa.Uuid), default=list)
    issue_year: Mapped[int | None]
    number: Mapped[int | None]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    lines: Mapped[list[PurchaseLine]] = relationship(
        order_by="PurchaseLine.id", lazy="selectin"
    )


class PurchaseLine(Base):
    __tablename__ = "purchase_line"
    __table_args__ = (
        sa.UniqueConstraint("order_id", "source_line_id", name="purchase_line_source"),
        sa.CheckConstraint("quantity > 0 AND amount_minor > 0", name="positive"),
        {"schema": "stores"},
    )
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    order_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("stores.purchase_order.id"))
    source_line_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("stores.requisition_line.id"), index=True
    )
    item: Mapped[str]
    unit: Mapped[str]
    quantity: Mapped[int]
    amount_minor: Mapped[int] = mapped_column(sa.BigInteger)
    currency: Mapped[str] = mapped_column(String(3))


class PurchaseRound(Base):
    """One immutable copy of all terms and levels, including those above the total."""

    __tablename__ = "purchase_round"
    __table_args__ = {"schema": "stores"}
    order_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("stores.purchase_order.id"), primary_key=True
    )
    round: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    content: Mapped[dict[str, object]] = mapped_column(JSONB)
    policy_version: Mapped[int]
    levels: Mapped[list[dict[str, object]]] = mapped_column(JSONB)
    submitted_at: Mapped[datetime] = mapped_column(default=utc_now)


class PurchaseDecision(Base):
    __tablename__ = "purchase_decision"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["order_id", "round"],
            ["stores.purchase_round.order_id", "stores.purchase_round.round"],
        ),
        sa.UniqueConstraint(
            "order_id", "round", "actor_id", name="purchase_one_signature"
        ),
        {"schema": "stores"},
    )
    order_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    round: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    step: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    actor_id: Mapped[uuid.UUID]
    action: Mapped[PurchaseAction] = mapped_column(_stored_values(PurchaseAction))
    reason: Mapped[str | None]
    decided_at: Mapped[datetime] = mapped_column(default=utc_now)


class PurchaseCounter(Base):
    __tablename__ = "purchase_counter"
    __table_args__ = {"schema": "stores"}
    organisation_id: Mapped[str] = mapped_column(primary_key=True)
    year: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    last_number: Mapped[int]
