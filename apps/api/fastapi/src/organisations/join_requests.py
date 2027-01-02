"""Requests to join an organisation: a person names it, an administrator answers.

What this module promises:

- **No list and no hint.** The person types a name or a code. The answer is the same
  whether an organisation was found or not, and so is their own list. A "no" repeats their words
  and never the organisation's name, because a name that matched nothing can get a
  "no" too.
- **No flood.** Limits per account do not stop many accounts, so the people of one
  organisation get at most ``MAX_MAILS_A_DAY`` of these emails a day. Later requests
  wait in the list without an email.
- **Asking gives nothing.** Only accepting makes a membership, always as a plain
  member. App access and roles are still given one by one afterwards.
- **The address is real.** Only an account with a verified email may ask, because the
  administrator decides by the name and address they read.

Functions flush but never commit; the router owns the transaction. Lock order as
everywhere (#1523): the account, then the roster, then the rows.
"""

import logging
import re
import uuid
from datetime import timedelta
from typing import NamedTuple

from sqlalchemy import Select, delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src import email_layout
from src.audit import service as audit_service
from src.auth import apps
from src.auth.config import auth_settings
from src.auth.email_verification import require_verified_or_admin_activated
from src.auth.models import User
from src.notifications import service as notification_service
from src.organisations import (
    admin_members,
    grants,
    join_emails,
    members,
    product_hooks,
    service,
    transitions,
)
from src.organisations.dependencies import OrgContext
from src.organisations.exceptions import (
    AlreadyMemberError,
    JoinRequestNotFoundError,
    JoinRequestUnmatchedError,
    OrganisationSuspendedError,
    TooManyJoinRequestsError,
)
from src.organisations.models import (
    JoinRequest,
    JoinRequestStatus,
    Membership,
    MembershipRole,
    MembershipStatus,
    OrganisationStatus,
    PlatformOrganisation,
    new_join_request_id,
)
from src.recipients import EmailKind
from src.utils.datetime import utc_now

logger = logging.getLogger(__name__)

RECORD_TYPE = "organisation_join_request"
MAX_OPEN = 5
#: Asking the same organisation again within this time sends its people no second email.
QUIET_FOR = timedelta(days=7)
#: Emails about new requests to one organisation in 24 hours, whoever asks.
MAX_MAILS_A_DAY = 10
#: Answered and forgotten requests are deleted after this time.
KEEP_FOR = timedelta(days=90)
MAX_RECIPIENTS = 20
MAX_LISTED = 200
ACCEPT_REASON = "Accepted the person's own request to join"

_PENDING = JoinRequestStatus.PENDING.value


class Asked(NamedTuple):
    """One open request with the person and, when one was found, the organisation."""

    request: JoinRequest
    user: User
    organisation: PlatformOrganisation | None
    already_member: bool


def app_label(app_key: str | None) -> str | None:
    app = apps.find_app(app_key)
    return app.label if app else None


#: What a staff app needs on top of being set up as staff.
_STAFF_EXTRA = {
    "cap": "The warning desk also needs a warning role.",
    "ops": "The picture, log and incidents also need a role in the organisation.",
}


def _staff_app(app_key: str | None) -> apps.AppDefinition | None:
    """A staff app that a yes does not open: access comes from the staff record or a
    role, never from membership. A superuser-only app has nothing to give."""
    app = apps.find_app(app_key)
    return app if app and app.scope == "staff" and not app.superuser_only else None


def staff_setup_url(app_key: str | None) -> str | None:
    """Where an administrator gives that access (GMS Admin, Users), or None. Not for
    Operations: its screens need a role in the organisation, which that page cannot
    give."""
    app = _staff_app(app_key)
    if app is None or app.key == "ops":
        return None
    return f"{auth_settings.GAA_ADMIN_APP_URL.rstrip('/')}/users"


def staff_setup_note(app_key: str | None) -> str | None:
    """What an administrator still has to do for a staff app, as one text for the
    email and both screens, or None."""
    app = _staff_app(app_key)
    if app is None:
        return None
    if app.key == "ops":
        return (
            "If this person should use it, they must be set up as staff. "
            f"{_STAFF_EXTRA['ops']}"
        )
    words = (
        "If this person should use it, a GMS administrator must give them a "
        "department record or a role, under Users in GMS Admin."
    )
    return " ".join(filter(None, (words, _STAFF_EXTRA.get(app.key))))


def _plain(value: str) -> str:
    """Letters and digits only, so spacing, case and punctuation do not matter."""
    return re.sub(r"[\W_]+", "", value).casefold()


async def _match(session: AsyncSession, typed_name: str) -> PlatformOrganisation | None:
    """The one organisation with this name or code, or none.

    Only an active one that Barrels has verified: anybody can make an organisation and
    choose its name and code, and it would then get the requests, names and addresses
    meant for another. Code and name count alike, and when they lead to more than one
    organisation nobody is matched. Barrels' administrators see what matched nothing."""
    plain = _plain(typed_name)
    if not plain:
        return None
    name = func.lower(
        func.regexp_replace(PlatformOrganisation.name, r"[\W_]+", "", "g")
    )
    code = func.replace(PlatformOrganisation.slug, "-", "")
    found = await session.scalars(
        select(PlatformOrganisation)
        .where(
            PlatformOrganisation.status == OrganisationStatus.ACTIVE.value,
            PlatformOrganisation.verified_at.is_not(None),
            or_(code == plain, name == plain),
        )
        .limit(2)
    )
    matches = found.all()
    return matches[0] if len(matches) == 1 else None


async def _is_member(
    session: AsyncSession, organisation_id: str, user_id: uuid.UUID
) -> bool:
    found = await session.scalar(
        select(Membership.id).where(
            Membership.organisation_id == organisation_id,
            Membership.user_id == user_id,
            Membership.status == MembershipStatus.ACTIVE.value,
        )
    )
    return found is not None


async def _managers(session: AsyncSession, organisation_id: str) -> list[User]:
    managers = await session.scalars(
        select(User)
        .join(Membership, Membership.user_id == User.id)
        .where(
            Membership.organisation_id == organisation_id,
            Membership.status == MembershipStatus.ACTIVE.value,
            Membership.role.in_(
                (MembershipRole.OWNER.value, MembershipRole.ADMIN.value)
            ),
            User.is_active.is_(True),
        )
        .order_by(Membership.created_at, Membership.id)
        .limit(MAX_RECIPIENTS)
    )
    return list(managers.all())


async def _superusers(session: AsyncSession) -> list[User]:
    superusers = await session.scalars(
        select(User)
        .where(User.is_superuser.is_(True), User.is_active.is_(True))
        .order_by(User.id)
        .limit(MAX_RECIPIENTS)
    )
    return list(superusers.all())


def _account_url(path: str) -> str:
    return f"{auth_settings.ACCOUNT_APP_URL.rstrip('/')}{path}"


def _send(
    session: AsyncSession,
    to: User,
    card: email_layout.EmailCard,
    organisation_id: str | None,
    kind: EmailKind,
) -> None:
    notification_service.enqueue_email(
        session=session,
        to_email=to.email,
        kind=kind,
        subject=card.subject,
        transactional=True,
        organisation_id=organisation_id,
        template=email_layout.CARD_TEMPLATE,
        props=email_layout.to_props(card),
    )


async def _tell_the_people_who_answer(
    session: AsyncSession,
    user: User,
    organisation: PlatformOrganisation,
    app: str | None,
) -> None:
    """The active owners and admins; without any, Barrels' own administrators. Those
    are not members, so they answer in Barrels Admin and not in the account app."""
    people = await _managers(session, organisation.id)
    by_barrels = not people
    if by_barrels:
        people = await _superusers(session)
        admin_url = auth_settings.BARRELS_ADMIN_APP_URL.rstrip("/")
        url = f"{admin_url}/organisations"
    else:
        url = _account_url("/organisations")
    card = join_emails.asked(
        person=user.full_name or user.email,
        email=user.email,
        organisation=organisation.name,
        app_label=app_label(app),
        url=url,
        by_barrels=by_barrels,
        staff_setup_url=staff_setup_url(app),
        staff_setup_note=staff_setup_note(app),
    )
    for person in people:
        # They did not ask for it, so outside production it follows the test list.
        _send(session, person, card, organisation.id, kind="broadcast")


async def _may_send(
    session: AsyncSession, user: User, organisation: PlatformOrganisation
) -> bool:
    """Whether a new request may send an email: not when this person asked lately, and
    not when enough of these emails went out today. Counted before the new request is
    added. Only emails count, not requests: one that sent nothing must not use up what
    is left for others.

    Requests to one organisation wait here for each other until the transaction ends,
    so two at the same moment cannot both take the last email of the day. The caller
    holds the account lock, and nobody takes one after this."""
    now = utc_now()
    lately = await session.scalar(
        select(func.count()).where(
            JoinRequest.organisation_id == organisation.id,
            JoinRequest.user_id == user.id,
            JoinRequest.created_at > now - QUIET_FOR,
        )
    )
    if lately:
        return False
    await session.execute(
        select(
            func.pg_advisory_xact_lock(
                func.hashtextextended(f"org-join-emails:{organisation.id}", 0)
            )
        )
    )
    today = await notification_service.emails_queued(
        session=session,
        organisation_id=organisation.id,
        subject=join_emails.asked_subject(organisation.name),
        since=now - timedelta(days=1),
    )
    return today < MAX_MAILS_A_DAY


async def ask(
    session: AsyncSession, user: User, *, organisation: str, app: str | None
) -> JoinRequest:
    user = await grants.lock_user(session, user.id)
    await require_verified_or_admin_activated(session, user, "ask to join")
    # The nightly purge does this too (``src/worker/retention.py``).
    await session.execute(
        delete(JoinRequest).where(JoinRequest.updated_at < utc_now() - KEEP_FOR)
    )
    found_app = apps.find_app(app)
    app_key = found_app.key if found_app else None
    open_requests = (
        await session.scalars(
            select(JoinRequest).where(
                JoinRequest.user_id == user.id, JoinRequest.status == _PENDING
            )
        )
    ).all()
    for existing in open_requests:
        # The same words again are the same request, whoever they matched.
        if (
            _plain(existing.typed_name) == _plain(organisation)
            and existing.app_key == app_key
        ):
            return existing
    if len(open_requests) >= MAX_OPEN:
        raise TooManyJoinRequestsError()

    match = await _match(session, organisation)
    # A member may still ask for an app they cannot open.
    if match and app_key is None and await _is_member(session, match.id, user.id):
        raise AlreadyMemberError()
    send = match is not None and await _may_send(session, user, match)
    request = JoinRequest(
        id=new_join_request_id(),
        user_id=user.id,
        organisation_id=match.id if match else None,
        typed_name=organisation,
        app_key=app_key,
        status=_PENDING,
    )
    session.add(request)
    if match and send:
        await _tell_the_people_who_answer(session, user, match, app_key)
    await session.flush()
    logger.info("organisation join requested", extra={"user_id": str(user.id)})
    return request


async def list_mine(session: AsyncSession, user_id: uuid.UUID) -> list[JoinRequest]:
    """Open and declined requests; a withdrawn or accepted one needs no line."""
    rows = await session.scalars(
        select(JoinRequest)
        .where(
            JoinRequest.user_id == user_id,
            JoinRequest.status.in_((_PENDING, JoinRequestStatus.DECLINED.value)),
            JoinRequest.updated_at >= utc_now() - KEEP_FOR,
        )
        .order_by(JoinRequest.created_at.desc(), JoinRequest.id)
        .limit(MAX_LISTED)
    )
    return list(rows.all())


async def withdraw(session: AsyncSession, user_id: uuid.UUID, request_id: str) -> None:
    request = await session.scalar(
        select(JoinRequest)
        .where(JoinRequest.id == request_id, JoinRequest.user_id == user_id)
        .with_for_update()
    )
    if request is None:
        raise JoinRequestNotFoundError()
    transitions.move_join_request(request, "withdraw")
    await session.flush()


def _open_requests() -> Select[tuple[JoinRequest, User, PlatformOrganisation, bool]]:
    member = (
        select(Membership.id)
        .where(
            Membership.organisation_id == JoinRequest.organisation_id,
            Membership.user_id == JoinRequest.user_id,
            Membership.status == MembershipStatus.ACTIVE.value,
        )
        .exists()
    )
    return (
        select(JoinRequest, User, PlatformOrganisation, member)
        .join(User, User.id == JoinRequest.user_id)
        .outerjoin(
            PlatformOrganisation, PlatformOrganisation.id == JoinRequest.organisation_id
        )
        .where(
            JoinRequest.status == _PENDING,
            JoinRequest.updated_at >= utc_now() - KEEP_FOR,
            User.is_active.is_(True),
        )
        .order_by(JoinRequest.created_at, JoinRequest.id)
        .limit(MAX_LISTED)
    )


async def list_for_organisation(
    session: AsyncSession, organisation_id: str
) -> list[Asked]:
    rows = await session.execute(
        _open_requests().where(JoinRequest.organisation_id == organisation_id)
    )
    return [Asked(*row) for row in rows.all()]


async def list_all(session: AsyncSession) -> list[Asked]:
    return [Asked(*row) for row in (await session.execute(_open_requests())).all()]


async def _asker_id(
    session: AsyncSession, request_id: str, organisation_id: str | None
) -> tuple[uuid.UUID, str | None]:
    """Who asked and whom, read before any lock. ``organisation_id`` limits it to one
    organisation: a request to another one is not found."""
    query = select(JoinRequest.user_id, JoinRequest.organisation_id).where(
        JoinRequest.id == request_id
    )
    if organisation_id is not None:
        query = query.where(JoinRequest.organisation_id == organisation_id)
    row = (await session.execute(query)).one_or_none()
    if row is None:
        raise JoinRequestNotFoundError()
    return row.user_id, row.organisation_id


async def _close(
    session: AsyncSession,
    request_id: str,
    actor: User,
    move: transitions.JoinRequestMove,
) -> JoinRequest:
    """Lock the request and answer it. Accepting also closes the person's other open
    requests to the same organisation for the same app, asked in other words. A "no"
    closes one only: two closing together would show that both names are real."""
    request = await session.scalar(
        select(JoinRequest)
        .where(JoinRequest.id == request_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if request is None:
        raise JoinRequestNotFoundError()
    answered = [request]
    if move == "accept" and request.organisation_id is not None:
        same = await session.scalars(
            select(JoinRequest)
            .where(
                JoinRequest.id != request.id,
                JoinRequest.user_id == request.user_id,
                JoinRequest.organisation_id == request.organisation_id,
                JoinRequest.app_key.is_not_distinct_from(request.app_key),
                JoinRequest.status == _PENDING,
            )
            .order_by(JoinRequest.id)
            .with_for_update()
        )
        answered.extend(same.all())
    now = utc_now()
    for row in answered:
        transitions.move_join_request(row, move)
        row.decided_by_user_id = actor.id
        row.decided_at = now
    audit_service.set_actor(session, actor.id)
    # Ids only: the words the person typed never enter the history. A request that
    # matched nothing is its own subject, which only the audit trail of Barrels shows.
    matched = request.organisation_id is not None
    await audit_service.record_change(
        session,
        entity_type="platform_organisation" if matched else RECORD_TYPE,
        entity_id=request.organisation_id or request.id,
        record_type=RECORD_TYPE,
        record_id=request.id,
        action=move,
        changes={
            "status": (_PENDING, request.status),
            "target_user_id": (None, str(request.user_id)),
            "app": (None, request.app_key),
        },
        organisation_id=request.organisation_id,
    )
    await session.flush()
    return request


def _say_yes(
    session: AsyncSession,
    user: User,
    organisation: PlatformOrganisation,
    app_key: str | None,
) -> None:
    staff_app = _staff_app(app_key)
    card = join_emails.accepted(
        organisation=organisation.name,
        url=_account_url("/organisations"),
        staff_app_label=staff_app.label if staff_app else None,
        staff_extra=_STAFF_EXTRA.get(staff_app.key) if staff_app else None,
    )
    _send(session, user, card, organisation.id, kind="requested")


def _say_no(session: AsyncSession, user: User, request: JoinRequest) -> None:
    """The same email whether the words matched an organisation or not."""
    card = join_emails.declined(typed_name=request.typed_name)
    _send(session, user, card, request.organisation_id, kind="requested")


async def _add_member(session: AsyncSession, context: OrgContext, user: User) -> None:
    membership = await session.scalar(
        select(Membership)
        .where(
            Membership.organisation_id == context.organisation_id,
            Membership.user_id == user.id,
        )
        .with_for_update()
    )
    if membership and membership.status == MembershipStatus.ACTIVE.value:
        return
    role = MembershipRole.MEMBER
    # A business that pays per login may have none left (#3460).
    await product_hooks.check_invitation(session, context.organisation_id, role.value)
    if membership is None:
        await service.add_member(
            session,
            organisation_id=context.organisation_id,
            user_id=user.id,
            role=role,
            invited_by_user_id=context.user.id,
        )
        return
    transitions.move_membership(membership, "reactivate")
    membership.role = role.value
    membership.invited_by_user_id = context.user.id
    await session.flush()
    await grants.ensure_default_grants(
        session,
        organisation_id=context.organisation_id,
        membership_id=membership.id,
    )


async def decide(
    session: AsyncSession, context: OrgContext, request_id: str, *, accept: bool
) -> None:
    """An owner or admin answers a request to their own organisation."""
    user_id, _ = await _asker_id(session, request_id, context.organisation_id)
    user = await grants.lock_user(session, user_id)
    await grants.lock_roster(session, context.organisation_id)
    await members.reread_actor(session, context.organisation_id, context.membership.id)
    request = await _close(
        session, request_id, context.user, "accept" if accept else "decline"
    )
    if accept:
        await _add_member(session, context, user)
        _say_yes(session, user, context.organisation, request.app_key)
    else:
        _say_no(session, user, request)


async def admin_decide(
    session: AsyncSession, actor: User, request_id: str, *, accept: bool
) -> None:
    """Barrels answers, for an organisation without an administrator or a name that
    matched nothing (which can only be declined)."""
    user_id, organisation_id = await _asker_id(session, request_id, None)
    if organisation_id is None:
        if accept:
            raise JoinRequestUnmatchedError()
        asker = await grants.lock_user(session, user_id)
        _say_no(session, asker, await _close(session, request_id, actor, "decline"))
        return
    organisation = await session.get(PlatformOrganisation, organisation_id)
    if organisation is None:  # pragma: no cover - the foreign key guarantees it
        raise JoinRequestNotFoundError()
    user = await grants.lock_user(session, user_id)
    if accept:
        if organisation.status != OrganisationStatus.ACTIVE.value:
            raise OrganisationSuspendedError()
        if not await _is_member(session, organisation_id, user_id):
            await admin_members.add(
                session,
                actor,
                organisation_id,
                user_id=user_id,
                email=None,
                role=MembershipRole.MEMBER,
                reason=ACCEPT_REASON,
            )
    request = await _close(
        session, request_id, actor, "accept" if accept else "decline"
    )
    if accept:
        _say_yes(session, user, organisation, request.app_key)
    else:
        _say_no(session, user, request)


async def erase_for(session: AsyncSession, *, user_id: uuid.UUID) -> None:
    """A deleted account's requests, in every state. The caller holds the account lock,
    which ``ask`` takes too, so none can appear afterwards."""
    await session.execute(delete(JoinRequest).where(JoinRequest.user_id == user_id))
