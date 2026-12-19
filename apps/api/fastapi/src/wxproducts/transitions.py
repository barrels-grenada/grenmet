"""Weather product lifecycle as a declared table (the tracked tropical system
lifecycle is in ``src/tropical_systems/transitions.py``). No database access.

Authored product (one row per product id). The draft is always kept; the published
snapshot exists only while the product is published:

    draft     unpublished, published -> unchanged   saves a draft; a snapshot is kept
    publish   unpublished, published -> published   the new revision becomes the snapshot
    withdraw  published -> unpublished              the snapshot is removed; the draft is kept

Published-state reads (``is_current`` expiry, issue times, SQL filters on the
``action`` column of revisions and entries) stay in their modules: they are queries
or side effects, not refusals.
"""

from typing import Literal, NamedTuple

from .exceptions import RevisionConflict
from .models import AuthoredProduct

ProductState = Literal["unpublished", "published"]
ProductAction = Literal["draft", "publish", "withdraw"]

UNPUBLISHED: ProductState = "unpublished"
PUBLISHED: ProductState = "published"

PRODUCT_ACTIONS: tuple[ProductAction, ...] = ("draft", "publish", "withdraw")


class ProductTransition(NamedTuple):
    allowed_from: frozenset[ProductState]
    # None: the state is unchanged by the action.
    target: ProductState | None


PRODUCT_TRANSITIONS: dict[ProductAction, ProductTransition] = {
    "draft": ProductTransition(frozenset({UNPUBLISHED, PUBLISHED}), None),
    "publish": ProductTransition(frozenset({UNPUBLISHED, PUBLISHED}), PUBLISHED),
    "withdraw": ProductTransition(frozenset({PUBLISHED}), UNPUBLISHED),
}


def product_state(previous: AuthoredProduct | None) -> ProductState:
    """A product with no saved row, or no published snapshot, is unpublished."""
    return PUBLISHED if previous is not None and previous.published else UNPUBLISHED


def product_allowed(state: ProductState, action: ProductAction) -> bool:
    return state in PRODUCT_TRANSITIONS[action].allowed_from


def guard_product(state: ProductState, action: ProductAction, *, refusal: str) -> None:
    """Raise ``refusal`` as a 409 unless the product's state allows ``action``."""
    if not product_allowed(state, action):
        raise RevisionConflict(refusal)


def product_allowed_actions(state: ProductState) -> list[ProductAction]:
    """The actions the state allows, for the staff read (``allowed_actions``)."""
    return [action for action in PRODUCT_ACTIONS if product_allowed(state, action)]
