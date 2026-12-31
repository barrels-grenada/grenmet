"""The roles that may be granted for another department, pinned on purpose.

Such a grant lets a person act in a department that is not their own, so the list
and what each role carries are fixed here: whoever adds a role to
``OTHER_DEPARTMENT_ROLES``, or a key to a role in it, has to change this case and so
look at what that reach means.
"""

from src.auth.delegation import OTHER_DEPARTMENT_ROLES
from src.auth.permissions import DEFAULT_ROLES

PINNED: dict[str, frozenset[str]] = {
    "stores-budget-director": frozenset(
        {"stores.budget_request.read", "stores.budget_request.approve_director"}
    ),
}


def test_the_roles_grantable_for_another_department_are_exactly_these() -> None:
    assert frozenset(PINNED) == OTHER_DEPARTMENT_ROLES


def test_each_of_them_carries_exactly_these_keys() -> None:
    for name, keys in PINNED.items():
        assert frozenset(DEFAULT_ROLES[name][1]) == keys, name
