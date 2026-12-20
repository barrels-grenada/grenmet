"""Weather product lifecycle as a declared table: every (state, action) pair.
(The tracked system lifecycle is tested in ``tests/tropical_systems``.) The expected values are written out by hand, so a change to
``src.wxproducts.transitions`` shows up here as a failing case. No database.
"""

from uuid import uuid4

import pytest

from src.wxproducts import transitions
from src.wxproducts.exceptions import RevisionConflict
from src.wxproducts.models import AuthoredProduct

UN = transitions.UNPUBLISHED
PUB = transitions.PUBLISHED
PRODUCT_STATES = [UN, PUB]
ProductAction = transitions.ProductAction

# product action -> states it may start from.
EXPECTED_PRODUCT_FROM: dict[ProductAction, set[str]] = {
    "draft": {UN, PUB},
    "publish": {UN, PUB},
    "withdraw": {PUB},
}
PRODUCT_CASES = [
    (state, action) for state in PRODUCT_STATES for action in EXPECTED_PRODUCT_FROM
]


def test_every_product_action_is_declared() -> None:
    assert set(transitions.PRODUCT_TRANSITIONS) == set(EXPECTED_PRODUCT_FROM)
    assert transitions.PRODUCT_ACTIONS == ("draft", "publish", "withdraw")


@pytest.mark.parametrize(("state", "action"), PRODUCT_CASES)
def test_product_action_is_allowed_only_from_its_declared_states(
    state: str, action: ProductAction
) -> None:
    allowed = state in EXPECTED_PRODUCT_FROM[action]
    assert transitions.product_allowed(state, action) is allowed
    if allowed:
        transitions.guard_product(state, action, refusal="refused")
        return
    with pytest.raises(RevisionConflict) as refused:
        transitions.guard_product(state, action, refusal="refused")
    assert refused.value.status_code == 409
    assert refused.value.message == "refused"


@pytest.mark.parametrize("state", PRODUCT_STATES)
def test_staff_allowed_actions_follow_the_table(state: str) -> None:
    expected = [
        action
        for action in transitions.PRODUCT_ACTIONS
        if state in EXPECTED_PRODUCT_FROM[action]
    ]
    assert transitions.product_allowed_actions(state) == expected


def test_a_saved_draft_is_unpublished_and_a_snapshot_makes_it_published() -> None:
    draft_only = AuthoredProduct(id=uuid4(), kind="marine", draft={}, revision=1)
    assert transitions.product_state(draft_only) is UN
    assert transitions.product_state(None) is UN
    published = AuthoredProduct(
        id=uuid4(),
        kind="marine",
        draft={},
        revision=2,
        published={"revision": 2},
    )
    assert transitions.product_state(published) is PUB
