"""Only change the state of a locked record here."""

from src.exceptions import AppException

from . import models as m

KEY_TRANSITIONS = {
    "signed_out": {"in": "out"},
    "offered": {"out": "out"},
    "declined": {"out": "out"},
    "withdrawn": {"out": "out"},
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

#: Why a key cannot make a move, and what to do instead. The state decides first,
#: then the action within it.
_KEY_RETIRED = "This key is retired. Use another key, or register a new one."
_KEY_NOT_OUT = "This key is not signed out. Sign it out first."
KEY_REFUSALS = {
    (
        "signed_out",
        "out",
    ): "This key is already signed out. Take it back first, or hand it over.",
    (
        "signed_out",
        "lost",
    ): "This key is reported lost. Record that it was found first.",
    ("taken_back", "in"): "This key is already back. There is nothing left to do.",
    (
        "taken_back",
        "lost",
    ): "This key is reported lost. Record that it was found instead.",
    (
        "reported_lost",
        "lost",
    ): "This key is already reported lost. Record it when it is found.",
    ("found", "in"): "This key is not reported lost. There is nothing left to do.",
    ("found", "out"): "This key is signed out, not lost. Take it back instead.",
    (
        "retired",
        "out",
    ): "This key is still signed out. Take it back first, then retire it.",
}
VEHICLE_REFUSALS = {
    (
        "blocked",
        "blocked",
    ): "This vehicle is already blocked. Release it when the reason is gone.",
    (
        "released",
        "in_service",
    ): "This vehicle is not blocked. There is nothing left to do.",
}
_VEHICLE_RETIRED = "This vehicle is retired and stays as it is. Choose another vehicle."


class Conflict(AppException):
    def __init__(self, message: str) -> None:
        super().__init__(message, 409)


def move_key(row: m.Key, action: str) -> None:
    target = KEY_TRANSITIONS[action].get(row.status)
    if target is None:
        error = Conflict(
            _KEY_RETIRED
            if row.status == "retired"
            else KEY_REFUSALS.get((action, row.status), _KEY_NOT_OUT)
        )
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
    if action != "offered":
        row.offered_to = None
        row.offered_at = None
        row.offer_id = None


def move_vehicle(row: m.Vehicle, action: str) -> None:
    target = VEHICLE_TRANSITIONS[action].get(row.status)
    if target is None:
        raise Conflict(VEHICLE_REFUSALS.get((action, row.status), _VEHICLE_RETIRED))
    row.status = target


def move_defect(row: m.Defect) -> None:
    if row.status not in DEFECT_TRANSITIONS:
        raise Conflict(
            "This fault is already repaired. Record a new one if it is back."
        )
    row.status = DEFECT_TRANSITIONS[row.status]


def order_state(row: m.Defect, status: str) -> None:
    row.work_order_status = status
