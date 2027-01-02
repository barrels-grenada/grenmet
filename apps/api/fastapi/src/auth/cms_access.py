"""Explicit CMS grants, independent of employment and general role assignments.

GAA's editors have grant-only organisation roles. Two other offices have account grants:
``cms_access`` for the weather content of the Met Office and ``cms_signal_access`` for
Grenada Signal. Neither grant gives a key of the other office. Every key is listed here
by name, so a new ``cms.`` key reaches nobody but superusers until it is added to a list.

Signal's content is behind a release switch. While that is off, its keys reach nobody,
its grant opens no sign-in and nobody can be given it. The CMS shows the content only to
superusers and to people whose keys name it, so it needs no switch of its own.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.auth.permissions import PERMISSIONS
from src.feature_flags import service as feature_flags
from src.feature_flags.releases import CMS_GAA_NEWS, CMS_SIGNAL

#: The account columns that hold the grants, one for each office.
GRANT_FIELDS = frozenset({"cms_access", "cms_signal_access"})
GRANTED = frozenset({"writer", "publisher"})

WRITER_KEYS = frozenset(
    {
        "cms.article.create",
        "cms.article.edit.own",
        "cms.article.submit",
    }
)
PUBLISHER_KEYS = WRITER_KEYS | {
    "cms.article.edit.all",
    "cms.article.manage",
    "cms.article.social.manage",
    "cms.article.unpublish",
    "cms.homepage.manage",
    "cms.publish.desk-updates",
    "cms.publish.discover",
    "cms.publish.live-posts",
    "cms.publish.questions",
    "cms.publish.report-notes",
    "cms.publish.stories",
    "cms.weather-now.note",
}
SIGNAL_WRITER_KEYS = frozenset({"cms.signal.write"})
SIGNAL_PUBLISHER_KEYS = SIGNAL_WRITER_KEYS | {"cms.signal.publish"}

_WEATHER = {"writer": WRITER_KEYS, "publisher": PUBLISHER_KEYS}
_SIGNAL = {"writer": SIGNAL_WRITER_KEYS, "publisher": SIGNAL_PUBLISHER_KEYS}


async def is_signal_open(session: AsyncSession) -> bool:
    """Whether Signal's content is switched on."""
    return await feature_flags.is_enabled(session, CMS_SIGNAL.key)


async def _gaa_keys(session: AsyncSession, user: User) -> frozenset[str]:
    """Only the active owner of the existing airport site can staff GAA news."""
    from src.organisations import grants, role_bundles, service, sites

    if not await feature_flags.is_enabled(session, CMS_GAA_NEWS.key):
        return frozenset()
    site = await sites.resolve_public_site(session, "mbia")
    if not site:
        return frozenset()
    member = await service.find_membership(
        session, user_id=user.id, organisation_id=site.organisation_id
    )
    if not member:
        return frozenset()
    held = await grants.effective_keys(session, membership=member.membership)
    return held & role_bundles.ROLE_BUNDLES["gaanews-publisher"]


async def has_grant(session: AsyncSession, user: User) -> bool:
    """Whether the account may sign in to the CMS, for any publication."""
    if user.cms_access in GRANTED:
        return True
    if user.cms_signal_access in GRANTED and await is_signal_open(session):
        return True
    return bool(await _gaa_keys(session, user))


async def permission_keys(session: AsyncSession, user: User) -> list[str]:
    if user.is_superuser:
        keys = frozenset(p.key for p in PERMISSIONS if p.key.startswith("cms."))
    else:
        keys = _WEATHER.get(user.cms_access, frozenset()) | _SIGNAL.get(
            user.cms_signal_access, frozenset()
        )
    if keys & SIGNAL_PUBLISHER_KEYS and not await is_signal_open(session):
        keys = keys - SIGNAL_PUBLISHER_KEYS
    return sorted(keys | await _gaa_keys(session, user))
