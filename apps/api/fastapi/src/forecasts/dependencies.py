from typing import Annotated

from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from src.dependencies import get_db

# Snapshot rollback must not expire the authenticated User in SessionDep.
AdvisorySessionDep = Annotated[AsyncSession, Depends(get_db, use_cache=False)]
