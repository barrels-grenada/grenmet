from typing import Annotated

from fastapi import Depends

from src.auth.browser import BrowserUser
from src.auth.models import User
from src.baseline import product_access
from src.dependencies import SessionDep
from src.exceptions import AuthorizationError

from .service import TRACKED_KIND


async def get_author(user: BrowserUser, session: SessionDep) -> User:
    """The signed-in user, if the desk lets them author outlooks.

    Same rule as ``wxproducts.dependencies.get_author`` plus
    ``require_kind("outlook")``: the desk's per-kind access comes from the
    baseline, so this module needs no wxproducts code.
    """
    kinds = await product_access.allowed_kinds(session, user)
    if TRACKED_KIND not in kinds:
        raise AuthorizationError(
            "Your account is not authorized to author GMS products."
        )
    return user


AuthorDep = Annotated[User, Depends(get_author)]
