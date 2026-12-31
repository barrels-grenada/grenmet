from datetime import UTC, datetime
from uuid import UUID

from pydantic import BaseModel

from src.fleet import schemas as fleet
from src.passes import schemas as passes
from src.stores import schemas as stores
from src.tenancies import schemas as tenancies

ID = UUID("00000000-0000-4000-8000-0000000000aa")


def base_requests() -> tuple[tuple[type[BaseModel], dict[str, object]], ...]:
    phone = {"client_key": ID, "client_time": datetime.now(UTC)}
    return (
        (
            tenancies.TenancyUnitUpdate,
            {
                "code": "A",
                "name": "Room",
                "kind": "office",
                "site": "Main",
                "place": "Hall",
            },
        ),
        (
            tenancies.TenancyTenantUpdate,
            {"company_name": "Company", "activity": "Retail"},
        ),
        (
            tenancies.TenancyHandoverUpdate,
            {"lines": [{"area": "Office", "item": "Door", "condition": "Good"}]},
        ),
        (fleet.KeyChange, {"note": "Stored here"}),
        (fleet.VehicleChange, {"registration": "123"}),
        (fleet.Custody, phone),
        (fleet.Loss, phone | {"loan_id": ID, "reason": "Missing"}),
        (fleet.HandOver, phone | {"loan_id": ID, "holder_user_id": ID}),
        (stores.BudgetDeputySet, {"user_id": ID}),
        (passes.PassLevelSave, {"code": "a", "label": "Level A", "max_months": 1}),
    )


def test_existing_writes_accept_base_request_shapes() -> None:
    for schema, body in base_requests():
        assert schema.model_validate(body).model_fields_set == body.keys()
