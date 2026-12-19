"""Product hooks for the production bootstrap (#2873).

Baseline seeds organisations, departments and grades, but owns no product
data. A product that keeps its own defaults registers them here from its
manifest (``registrations``): HR registers the GAA pay items and the default
approval workflows of a department (``src/hr/baseline_setup.py``). With HR
left out, baseline still seeds the organisation and its departments, and the
catalogue lists no HR workflows.

Add Staff also asks here which roles are bounded by their assignment scope
beyond their permission keys (#4255): HR names workflow approval roles and
notifications names audience roles (``register_scope_bound_roles``).
"""

import uuid
from collections.abc import Awaitable, Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from src.auth.models import Role


@dataclass(frozen=True)
class OrganisationSeed:
    """Product defaults added when the installation organisation is seeded.

    ``sync`` runs from ``init_db`` and ``async_`` from ``init_db_async``; both
    must be idempotent, as the seed runs again on every start.
    """

    name: str
    sync: Callable[[Session], None]
    async_: Callable[[AsyncSession], Awaitable[None]]


@dataclass(frozen=True)
class DepartmentWorkflows:
    """The default approval workflows of a department.

    ``kinds`` names each workflow type; baseline keeps one approval policy per
    kind (``hr:<department>:<kind>``). ``preview`` returns the missing kinds and
    any conflicts, ``apply`` adds the missing kinds' default workflows, and
    ``seed`` adds every missing default during the create-once production seed
    (``roles`` maps role names to rows).
    """

    kinds: tuple[str, ...]
    preview: Callable[[AsyncSession, str], Awaitable[tuple[list[str], list[str]]]]
    apply: Callable[[AsyncSession, str, list[str]], Awaitable[None]]
    seed: Callable[[Session, str, Mapping[str, Role]], None]


# Given the roles being granted, the ids of those whose assignment scope bounds
# something besides their keys, so Add Staff must not widen them to ALL (#4255).
ScopeBoundRoles = Callable[
    [AsyncSession, Sequence[Role]], Awaitable[Iterable[uuid.UUID]]
]

_ORGANISATION_SEEDS: dict[str, OrganisationSeed] = {}
_SCOPE_BOUND_ROLES: dict[str, ScopeBoundRoles] = {}
_department_workflows: list[DepartmentWorkflows] = []


def register_organisation_seed(seed: OrganisationSeed) -> None:
    """Add a product's organisation defaults; the same seed again is a no-op."""
    existing = _ORGANISATION_SEEDS.get(seed.name)
    if existing is not None and existing is not seed:
        raise ValueError(f"organisation seed {seed.name!r} is already registered")
    _ORGANISATION_SEEDS[seed.name] = seed


def organisation_seeds() -> tuple[OrganisationSeed, ...]:
    return tuple(_ORGANISATION_SEEDS.values())


def set_department_workflows(workflows: DepartmentWorkflows) -> None:
    """Install the department workflow defaults; one product owns them."""
    if _department_workflows and _department_workflows[0] is not workflows:
        raise ValueError("department workflows are already registered")
    _department_workflows[:] = [workflows]


def department_workflows() -> DepartmentWorkflows | None:
    return _department_workflows[0] if _department_workflows else None


def register_scope_bound_roles(name: str, finder: ScopeBoundRoles) -> None:
    """Add a module's scope-bounded roles; the same finder again is a no-op."""
    existing = _SCOPE_BOUND_ROLES.get(name)
    if existing is not None and existing is not finder:
        raise ValueError(f"scope-bound roles {name!r} are already registered")
    _SCOPE_BOUND_ROLES[name] = finder


async def scope_bound_role_ids(
    session: AsyncSession, roles: Sequence[Role]
) -> frozenset[uuid.UUID]:
    """The ids among ``roles`` that any registered module bounds by scope."""
    blocked: set[uuid.UUID] = set()
    for finder in _SCOPE_BOUND_ROLES.values():
        blocked.update(await finder(session, roles))
    return frozenset(blocked)
