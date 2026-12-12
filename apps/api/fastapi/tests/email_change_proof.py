"""A helper for tests that change an email address (#3083).

A changed email needs the code mailed to the NEW address. Tests that are about
something else issue that code directly, as ``POST /auth/users/me/email-change/code``
would, and send it with the change."""

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import app_service, email_change


async def code_for(db: AsyncSession, user_id: uuid.UUID, new_email: str) -> str:
    """The live email-change code for ``new_email``, as sent to that address."""
    code = await app_service._issue_code(
        db, purpose=email_change.CODE_PURPOSE, target=new_email, user_id=user_id
    )
    await db.commit()
    return code
