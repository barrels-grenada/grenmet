"""Who may author GMS products, as a route dependency (ADR-0077).

Platform: the authoring desk (``wxproducts``) and ``nhc`` both ask it, on top of
the grade policy in ``product_access``.
"""

from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends

from src.auth.browser import BrowserUser
from src.auth.models import User
from src.auth.policy import require_permission
from src.baseline import product_access
from src.dependencies import SessionDep
from src.exceptions import AuthorizationError

# One key per authoring action (#3424 B1), required on top of the grade policy.
PRODUCT_ACTION_KEYS = {
    "draft": "wxproducts.products.draft",
    "publish": "wxproducts.products.publish",
    "withdraw": "wxproducts.products.withdraw",
}


@dataclass
class ProductAuthor:
    user: User
    allowed_kinds: list[str]

    def require_kind(self, kind: str) -> None:
        if kind not in self.allowed_kinds:
            raise AuthorizationError(
                "Your account is not authorized to author GMS products."
            )

    def require_action(self, action: str) -> None:
        """Saving, publishing or withdrawing needs its own key as well as the kind."""
        require_permission(
            current_user=self.user, permission_key=PRODUCT_ACTION_KEYS[action]
        )

    def require_key(self, permission_key: str) -> None:
        require_permission(current_user=self.user, permission_key=permission_key)


async def get_author(user: BrowserUser, session: SessionDep) -> ProductAuthor:
    kinds = await product_access.allowed_kinds(session, user)
    if not kinds:
        raise AuthorizationError(
            "Your account is not authorized to author GMS products."
        )
    return ProductAuthor(user, kinds)


AuthorDep = Annotated[ProductAuthor, Depends(get_author)]
