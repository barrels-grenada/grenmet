import pytest

from src.fleet import transitions as moves
from src.fleet.models import Defect, Key, Vehicle


def test_key_moves() -> None:
    expected = {
        "in": {"signed_out": "out", "reported_lost": "lost", "retired": "retired"},
        "out": {
            "handed_over": "out",
            "taken_back": "in",
            "reported_lost": "lost",
            "offered": "out",
            "declined": "out",
            "withdrawn": "out",
        },
        "lost": {"found": "in", "retired": "retired"},
        "retired": {},
    }
    for status, allowed in expected.items():
        for action in moves.KEY_TRANSITIONS:
            row = Key(status=status)
            if action in allowed:
                moves.move_key(row, action)
                assert row.status == allowed[action]
            else:
                with pytest.raises(moves.Conflict):
                    moves.move_key(row, action)
                assert row.status == status


def test_vehicle_moves() -> None:
    expected = {
        "in_service": {"blocked": "blocked", "retired": "retired"},
        "blocked": {"released": "in_service", "retired": "retired"},
        "retired": {},
    }
    for status, allowed in expected.items():
        for action in moves.VEHICLE_TRANSITIONS:
            row = Vehicle(status=status)
            if action in allowed:
                moves.move_vehicle(row, action)
                assert row.status == allowed[action]
            else:
                with pytest.raises(moves.Conflict):
                    moves.move_vehicle(row, action)
                assert row.status == status


def test_only_one_repair() -> None:
    defect = Defect(status="open")
    moves.move_defect(defect)
    assert defect.status == "repaired"
    with pytest.raises(moves.Conflict):
        moves.move_defect(defect)
