"""Guard for weakening an approval policy (#3905).

An approval policy decides who may approve leave and other requests. Two flags
weaken it: letting a requester approve their own request, and letting one person
approve at several stages. Turning either on is a privilege of its own, so it needs
``hr.setup.policy.self_approval`` (held organisation-wide, no default role has it)
and a fresh step-up. Turning either back to the safe value, or leaving it as it is,
needs only the caller's ordinary setup permission.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import step_up
from src.auth.models import User
from src.auth.policy import require_permission
from src.baseline import service
from src.dependencies import _token_app

SELF_APPROVAL_KEY = "hr.setup.policy.self_approval"


def weakens(
    *,
    before_self: bool,
    before_distinct: bool,
    after_self: bool,
    after_distinct: bool,
) -> bool:
    """True when the change turns self-approval on or distinct approvers off."""
    return (after_self and not before_self) or (before_distinct and not after_distinct)


async def require_to_weaken(
    session: AsyncSession,
    actor: User,
    token: str,
    organisation_id: str | None,
    *,
    before_self: bool,
    before_distinct: bool,
    after_self: bool,
    after_distinct: bool,
) -> None:
    """Refuse a weakening change unless the caller holds the key and has stepped up.

    Does nothing for a change in the safe direction. The key is checked first, so a
    caller without it is never asked to step up for something they could not do."""
    if not weakens(
        before_self=before_self,
        before_distinct=before_distinct,
        after_self=after_self,
        after_distinct=after_distinct,
    ):
        return
    require_permission(current_user=actor, permission_key=SELF_APPROVAL_KEY)
    await service.require_setup_organisation(
        session, actor, organisation_id, key=SELF_APPROVAL_KEY
    )
    await step_up.require_step_up(session, actor, token, app_key=_token_app(token))


def audit_details(
    key: str,
    *,
    before_self: bool,
    before_distinct: bool,
    after_self: bool,
    after_distinct: bool,
) -> dict[str, object]:
    return {
        "key": key,
        "before": {
            "allow_self_approval": before_self,
            "require_distinct_approvers": before_distinct,
        },
        "after": {
            "allow_self_approval": after_self,
            "require_distinct_approvers": after_distinct,
        },
    }
