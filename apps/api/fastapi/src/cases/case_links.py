"""Where a notice about a case leads in the operations app."""

from urllib.parse import quote, urlsplit

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import apps
from src.auth.config import auth_settings
from src.organisations.models import PlatformOrganisation

from .models import Programme

_LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1", "0.0.0.0"})


async def cases_address(session: AsyncSession, organisation_id: str) -> str | None:
    """The cases of the organisation in the operations app, or None when that app has
    no address a person can open: a process without ``OPS_APP_URL`` has the local
    default, which must never go into a notification outside local development (as in
    ``opslog/category_follow.py``)."""
    base = apps.get_app("ops").url
    host = urlsplit(base).hostname or ""
    if not host or (auth_settings.ENVIRONMENT != "local" and host in _LOCAL_HOSTS):
        return None
    slug = await session.scalar(
        select(PlatformOrganisation.slug).where(
            PlatformOrganisation.id == organisation_id
        )
    )
    return f"{base}/{quote(slug, safe='')}/safety" if slug else None


def case_link(address: str | None, programme: str, case_id: str) -> str | None:
    """One case. The app has pages for the safety programme only."""
    if address is None or programme != Programme.SAFETY.value:
        return None
    return f"{address}/{programme}/{quote(case_id, safe='')}"
