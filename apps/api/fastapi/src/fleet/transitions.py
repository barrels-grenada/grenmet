"""Only change the state of a locked record here."""

from src.exceptions import AppException

from . import models as m

KEY_TRANSITIONS = {
    "signed_out": {"in": "out"},
    "handed_over": {"out": "out"},
    "taken_back": {"out": "in"},
    "reported_lost": {"in": "lost", "out": "lost"},
    "found": {"lost": "in"},
    "retired": {"in": "retired", "lost": "retired"},
}
VEHICLE_TRANSITIONS = {
    "blocked": {"in_service": "blocked"},
    "released": {"blocked": "in_service"},
    "retired": {"in_service": "retired", "blocked": "retired"},
}
DEFECT_TRANSITIONS = {"open": "repaired"}


class Conflict(AppException):
    def __init__(self, message: str) -> None:
        super().__init__(message, 409)


def move_key(row: m.Key, action: str) -> None:
    target = KEY_TRANSITIONS[action].get(row.status)
    if target is None:
        error = Conflict("The key cannot make this move")
        if action == "signed_out" and row.status == "out":
            error.extra = {
                "holder_user_id": str(row.holder_user_id)
                if row.holder_user_id
                else None,
                "holder_name": row.holder_name,
                "holder_company": row.holder_company,
            }
        raise error
    row.status = target


def move_vehicle(row: m.Vehicle, action: str) -> None:
    target = VEHICLE_TRANSITIONS[action].get(row.status)
    if target is None:
        raise Conflict("The vehicle cannot make this move")
    row.status = target


def move_defect(row: m.Defect) -> None:
    if row.status not in DEFECT_TRANSITIONS:
        raise Conflict("The defect is already repaired")
    row.status = DEFECT_TRANSITIONS[row.status]


def order_state(row: m.Defect, status: str) -> None:
    row.work_order_status = status
