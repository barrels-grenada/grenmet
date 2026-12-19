"""Tracked tropical system lifecycle as declared tables: every (state, action)
pair. The expected values are written out by hand, so a change to
``src.tropical_systems.transitions`` shows up here as a failing case. No database.
"""

from uuid import uuid4

import pytest

from src.tropical_systems import service, transitions
from src.tropical_systems.exceptions import TropicalSystemConflict
from src.tropical_systems.schemas import TropicalSystemUpdate
from src.weather_models import TropicalSystem

ACTIVE = transitions.ACTIVE
CLOSED = transitions.CLOSED

# Tracked systems: active or closed.
SYSTEM_STATES = [ACTIVE, CLOSED]


@pytest.mark.parametrize("stored", ["", "Active", "archived", "deleted"])
def test_an_unknown_stored_system_status_is_a_conflict(stored: str) -> None:
    with pytest.raises(TropicalSystemConflict) as refused:
        transitions.stored_system_state(stored)
    assert refused.value.status_code == 409


@pytest.mark.parametrize("stored", SYSTEM_STATES)
def test_known_system_statuses_are_read(stored: str) -> None:
    assert transitions.stored_system_state(stored) == stored


@pytest.mark.parametrize("state", SYSTEM_STATES)
def test_only_an_active_system_can_be_linked_into_an_outlook(state: str) -> None:
    assert transitions.can_link(state) is (state == ACTIVE)


@pytest.mark.parametrize("state", SYSTEM_STATES)
@pytest.mark.parametrize("reason", [None, "dissipated", "merged", "out_of_area"])
def test_only_a_duplicate_closure_blocks_a_merge_target(
    state: str, reason: str | None
) -> None:
    refused = state == CLOSED and reason == "duplicate"
    assert transitions.can_merge_into(state, reason) is (not refused)
    assert transitions.can_merge_into(state, "duplicate") is (state == ACTIVE)


def _system(status: str) -> TropicalSystem:
    return TropicalSystem(
        id=uuid4(),
        season=2026,
        sequence=1,
        name="Test",
        feature_type="tropical_storm",
        status=status,
        closed_reason=None,
        continued_as_id=None,
        created_by="test",
        updated_by="test",
    )


def test_a_closure_read_with_an_unknown_stored_status_is_a_conflict() -> None:
    with pytest.raises(TropicalSystemConflict) as refused:
        service._closure(_system("archived"), TropicalSystemUpdate())
    assert refused.value.status_code == 409


def test_a_closure_keeps_an_active_system_active() -> None:
    status, reason, continued = service._closure(
        _system(ACTIVE), TropicalSystemUpdate()
    )
    assert (status, reason, continued) == (ACTIVE, None, None)


def test_the_moves_are_close_and_reopen() -> None:
    assert {ACTIVE: {CLOSED}, CLOSED: {ACTIVE}} == transitions.SYSTEM_MOVES


def test_a_closure_only_makes_a_declared_move() -> None:
    closed, reason, _ = service._closure(
        _system(ACTIVE),
        TropicalSystemUpdate(status="closed", closed_reason="dissipated"),
    )
    assert closed in transitions.SYSTEM_MOVES[ACTIVE]
    assert reason == "dissipated"
    stored = _system(CLOSED)
    stored.closed_reason = "dissipated"
    reopened, _, _ = service._closure(stored, TropicalSystemUpdate(status="active"))
    assert reopened in transitions.SYSTEM_MOVES[CLOSED]
