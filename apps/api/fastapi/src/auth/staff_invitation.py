"""The link in "Marlon added you to Harbour Hotel" (one sign-in, step 5).

The link opens nothing. It lets the page say who added the person, where and as what,
before they sign in the usual way; the emailed code still proves the mailbox. So it is
not spent on reading: a person who opens the mail twice sees the same page twice. It
stops after ``LIFETIME_DAYS``, when the address or the employment changes, and when the
account is closed. A person whose link has stopped signs in as usual.
"""

import uuid
from urllib.parse import urlencode

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import modern_service
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.modern_models import AuthChallenge
from src.auth.onboarding_schemas import StaffInvitationPublic
from src.exceptions import AppException
from src.staff.models import (
    Department,
    EmploymentRecord,
    Grade,
    Organisation,
    live_employment_clause,
)
from src.utils.timezones import local_today

PURPOSE = "staff_invitation"
LIFETIME_DAYS = 7
_GONE = "This invitation has ended. Sign in with your email address as usual."


async def issue(
    session: AsyncSession, *, user: User, actor: User, organisation_id: str
) -> str:
    """A fresh link for ``user``, replacing an earlier one. The caller commits."""
    await session.execute(
        delete(AuthChallenge).where(
            AuthChallenge.user_id == user.id, AuthChallenge.purpose == PURPOSE
        )
    )
    token = await modern_service.issue(
        session,
        PURPOSE,
        user_id=user.id,
        data={
            "email": user.email,
            "actor_id": str(actor.id),
            "organisation_id": organisation_id,
        },
        minutes=LIFETIME_DAYS * 24 * 60,
    )
    # In the fragment: it reaches no server log and no other site.
    return (
        f"{auth_settings.AUTH_FRONTEND_URL.rstrip('/')}/invited"
        f"#{urlencode({'token': token})}"
    )


async def read(session: AsyncSession, token: str) -> StaffInvitationPublic:
    """What the page says. Every refusal is the same sentence."""
    try:
        challenge = await modern_service.peek(session, token, PURPOSE)
    except AppException:
        raise AppException(_GONE, 400) from None
    row = (
        await session.execute(
            select(User, Organisation.name, Department.name, Grade.label)
            .join(EmploymentRecord, EmploymentRecord.user_id == User.id)
            .join(Organisation, Organisation.id == EmploymentRecord.organisation_id)
            .outerjoin(Department, Department.id == EmploymentRecord.department_id)
            .outerjoin(Grade, Grade.id == EmploymentRecord.grade_id)
            .where(
                User.id == challenge.user_id,
                User.is_active,
                User.email == challenge.data["email"],
                EmploymentRecord.organisation_id == challenge.data["organisation_id"],
                live_employment_clause(local_today()),
            )
        )
    ).first()
    if row is None:
        raise AppException(_GONE, 400)
    user, organisation, department, job = row
    actor = await session.get(User, uuid.UUID(challenge.data["actor_id"]))
    return StaffInvitationPublic(
        organisation_name=organisation,
        department_name=department,
        job=job,
        invited_by=(actor.full_name or None) if actor and actor.is_active else None,
        email=user.email,
    )
