"""Where a role works when it is given with a person's job (Add staff, job roles)."""

import uuid

from src.auth.delegation import DEPARTMENT_AUTHORITY_ROLES, ordinary_role
from src.auth.models import Role, RoleAssignmentScope
from src.auth.permissions import SCOPE_BOUNDED_KEYS, SCOPE_READING_KEYS


def scope_for(
    role: Role, workflow_role_ids: frozenset[uuid.UUID] = frozenset()
) -> RoleAssignmentScope:
    """Where a role works: ordinary staff roles on the person's own records, every
    other role in the department being set up (a self-scope grant of an
    administrator role would carry no authority). A role with
    no scope-bounded key is purely organisation-wide, so department scoping means
    nothing for it and it is granted at ALL scope (#4255); otherwise add staff never
    grants organisation-wide scope (#3284)."""
    keys = {permission.key.lower() for permission in role.permissions}
    if (
        keys
        and not keys & SCOPE_BOUNDED_KEYS
        and not keys & set(SCOPE_READING_KEYS)
        and role.name not in DEPARTMENT_AUTHORITY_ROLES
        # A workflow approval role is bounded by the assignment scope (can_act_on_user_for_role).
        and role.id not in workflow_role_ids
    ):
        return RoleAssignmentScope.ALL
    if ordinary_role(role) and role.name not in DEPARTMENT_AUTHORITY_ROLES:
        return RoleAssignmentScope.SELF
    return RoleAssignmentScope.DEPARTMENT
