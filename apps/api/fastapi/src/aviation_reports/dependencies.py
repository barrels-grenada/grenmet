from typing import Annotated

from fastapi import Depends

from src.auth.browser import BrowserUser
from src.baseline import product_access
from src.dependencies import SessionDep
from src.exceptions import AuthorizationError


async def require_aviation_author(user: BrowserUser, session: SessionDep) -> None:
    """Refuse an account that may not author GMS aviation products.

    Same rule as ``wxproducts.dependencies.get_author`` plus
    ``require_kind("aviation")``: the desk's per-kind access comes from the
    baseline, so this module needs no wxproducts code.
    """
    kinds = await product_access.allowed_kinds(session, user)
    if "aviation" not in kinds:
        raise AuthorizationError(
            "Your account is not authorized to author GMS products."
        )


AviationAuthorDep = Annotated[None, Depends(require_aviation_author)]
