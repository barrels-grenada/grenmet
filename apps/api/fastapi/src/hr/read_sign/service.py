"""Read and sign: put a document out, see who confirmed it, confirm it (#1890).

Four keys, one action each, all bounded by the caller's scope: ``.publish`` puts out a
document or a new version, ``.withdraw`` takes it back, ``.read`` shows who confirmed,
``.remind`` tells the people who have not. Staff need no key for their own list: being
employed in the audience is what lets them open and confirm.

Who must read a version is worked out on every read from live employment: a newcomer
is asked too, and somebody who left drops out while the confirmation stays. A document
outside the caller's reach answers 404 like one that never existed. The router commits.
"""

import hashlib
import logging
import uuid
from datetime import timedelta

import sqlalchemy as sa
from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.service import stage_entry
from src.auth import access as auth_access
from src.auth import placeholders, shown_names
from src.auth import service as auth_service
from src.auth.constants import ERROR_INACTIVE_USER
from src.auth.models import User
from src.auth.organisation_scope import holds_organisation_wide
from src.auth.policy import require_permission
from src.exceptions import AppException, AuthorizationError, NotFoundError
from src.hr import notifications as hr_notifications
from src.hr.documents import service as documents_service
from src.hr.documents.models import EmployeeDocument
from src.hr.documents.schemas import DocumentUpload
from src.hr.models import Department, EmploymentRecord
from src.hr.organisations import permitted_departments, resolve_organisation
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

from .audience import in_audience, is_current, works_here_now
from .models import (
    ReadSignAudience,
    ReadSignDocument,
    ReadSignReceipt,
    ReadSignVersion,
)
from .schemas import (
    MyReadSignList,
    MyReadSignPublic,
    ReadSignConfirmationList,
    ReadSignConfirmationPublic,
    ReadSignDepartment,
    ReadSignDocumentList,
    ReadSignDocumentPublic,
    ReadSignPublish,
    ReadSignReaderList,
    ReadSignReaderPublic,
    ReadSignRemindersPublic,
    ReadSignVersionPublic,
)

logger = logging.getLogger(__name__)

READ_SIGN_PUBLISH_KEY = "hr.read_sign.publish"
READ_SIGN_WITHDRAW_KEY = "hr.read_sign.withdraw"
READ_SIGN_READ_KEY = "hr.read_sign.read"
READ_SIGN_REMIND_KEY = "hr.read_sign.remind"

ENTITY = "read_sign_document"
FILE_ENTITY = "read_sign_version"
#: A second click on Remind within a day tells nobody twice about one version.
REMIND_QUIET = timedelta(hours=20)


def _not_found() -> NotFoundError:
    return NotFoundError("Document not found")


def _account_name(user: User) -> str | None:
    """The whole name on the account, as the person wrote it. A signature keeps a name
    without capitals ("alex Smith"), which a byline (``shown_names``) would shorten."""
    if placeholders.is_placeholder_email(user.email):
        return shown_names.FORMER_STAFF
    if auth_service.name_is_placeholder(user):
        return None
    return " ".join(f"{user.first_name or ''} {user.last_name or ''}".split())[:255]


async def _reload_permissions(session: AsyncSession, actor: User) -> None:
    """What the actor may do now, not when the request began: storing a file takes a
    while, and the account, a role or one of its keys can be taken away meanwhile."""
    await session.refresh(actor, ["is_active", "is_superuser"])
    if not actor.is_active:
        raise AuthorizationError(ERROR_INACTIVE_USER)
    for role in actor.roles:
        session.expire(role, ["permissions"])
    await auth_access.load_effective_roles(session, actor)


def _reaches(departments: set[str]) -> sa.ColumnElement[bool]:
    """The version is meant for at least one of ``departments``."""
    if not departments:
        return sa.false()
    return or_(
        ReadSignVersion.everyone.is_(True),
        select(ReadSignAudience.version_id)
        .where(
            ReadSignAudience.version_id == ReadSignVersion.id,
            ReadSignAudience.department_id.in_(departments),
        )
        .correlate(ReadSignVersion)
        .exists(),
    )


async def _audience(
    session: AsyncSession, version_ids: list[uuid.UUID]
) -> dict[uuid.UUID, list[ReadSignDepartment]]:
    found: dict[uuid.UUID, list[ReadSignDepartment]] = {}
    rows = await session.execute(
        select(ReadSignAudience.version_id, Department.id, Department.name)
        .join(Department, Department.id == ReadSignAudience.department_id)
        .where(ReadSignAudience.version_id.in_(version_ids))
        .order_by(Department.name)
    )
    for version_id, department_id, name in rows:
        found.setdefault(version_id, []).append(
            ReadSignDepartment(id=department_id, name=name)
        )
    return found


async def _counts(
    session: AsyncSession, version_ids: list[uuid.UUID], departments: set[str]
) -> dict[uuid.UUID, tuple[int, int]]:
    """(must read, confirmed) per version, among people now in ``departments``.
    Always called with ``_Reach.read``, like the readers and the confirmations."""
    rows = await session.execute(
        select(
            ReadSignVersion.id,
            func.count(EmploymentRecord.id),
            func.count(ReadSignReceipt.id),
        )
        .join(ReadSignDocument, ReadSignDocument.id == ReadSignVersion.document_id)
        .join(
            EmploymentRecord,
            sa.and_(
                EmploymentRecord.organisation_id == ReadSignDocument.organisation_id,
                EmploymentRecord.department_id.in_(departments),
                works_here_now(local_today()),
                in_audience(EmploymentRecord.department_id),
            ),
        )
        .outerjoin(
            ReadSignReceipt,
            sa.and_(
                ReadSignReceipt.version_id == ReadSignVersion.id,
                ReadSignReceipt.user_id == EmploymentRecord.user_id,
                ReadSignReceipt.confirmed_at.is_not(None),
            ),
        )
        .where(ReadSignVersion.id.in_(version_ids))
        .group_by(ReadSignVersion.id)
    )
    return {version_id: (needed, confirmed) for version_id, needed, confirmed in rows}


class _Reach:
    """Where the caller may use each key, in one organisation.

    ``read`` alone decides whose confirmations are shown or counted, everywhere:
    counts, readers, the list of confirmations and the change history. The other keys
    only make the document itself visible (``sees``).
    """

    def __init__(
        self,
        *,
        read: set[str],
        read_all: bool,
        remind: set[str],
        publish: set[str],
        publish_all: bool,
        withdraw: set[str],
        withdraw_all: bool,
    ) -> None:
        self.read = read
        self.read_all = read_all
        self.remind = remind
        self.publish = publish
        self.publish_all = publish_all
        self.withdraw = withdraw
        self.withdraw_all = withdraw_all

    @property
    def sees(self) -> set[str]:
        return self.read | self.remind | self.publish | self.withdraw


async def _reach(session: AsyncSession, actor: User, organisation_id: str) -> _Reach:
    return _Reach(
        read=await permitted_departments(
            session, actor, organisation_id, READ_SIGN_READ_KEY
        ),
        read_all=await holds_organisation_wide(
            session, actor, organisation_id, READ_SIGN_READ_KEY
        ),
        remind=await permitted_departments(
            session, actor, organisation_id, READ_SIGN_REMIND_KEY
        ),
        publish=await permitted_departments(
            session, actor, organisation_id, READ_SIGN_PUBLISH_KEY
        ),
        publish_all=await holds_organisation_wide(
            session, actor, organisation_id, READ_SIGN_PUBLISH_KEY
        ),
        withdraw=await permitted_departments(
            session, actor, organisation_id, READ_SIGN_WITHDRAW_KEY
        ),
        withdraw_all=await holds_organisation_wide(
            session, actor, organisation_id, READ_SIGN_WITHDRAW_KEY
        ),
    )


def _meets(
    version: ReadSignVersion,
    audience: list[ReadSignDepartment],
    departments: set[str],
) -> bool:
    """The version is meant for at least one of ``departments``."""
    if version.everyone:
        return bool(departments)
    return any(item.id in departments for item in audience)


def _covers(
    version: ReadSignVersion,
    audience: list[ReadSignDepartment],
    departments: set[str],
    organisation_wide: bool,
) -> bool:
    """The caller's scope holds the whole audience, not only a part of it."""
    if version.everyone:
        return organisation_wide
    return organisation_wide or {item.id for item in audience} <= departments


async def _public_documents(
    session: AsyncSession,
    rows: list[tuple[ReadSignDocument, ReadSignVersion]],
    reach: _Reach,
) -> list[ReadSignDocumentPublic]:
    version_ids = [version.id for _document, version in rows]
    audiences = await _audience(session, version_ids)
    counts = await _counts(session, version_ids, reach.read)
    result = []
    for document, version in rows:
        audience = audiences.get(version.id, [])
        needed, confirmed = (
            counts.get(version.id, (0, 0))
            if _meets(version, audience, reach.read)
            else (None, None)
        )
        # Without the counts nobody can say that all have confirmed.
        done = needed == confirmed and reach.remind <= reach.read
        live = document.withdrawn_at is None
        result.append(
            ReadSignDocumentPublic(
                id=document.id,
                organisation_id=document.organisation_id,
                title=document.title,
                version_id=version.id,
                version_number=version.number,
                change_note=version.change_note,
                due_on=version.due_on,
                everyone=version.everyone,
                # Other departments' names are not the business of a manager of one.
                departments=[item for item in audience if item.id in reach.sees],
                published_at=version.published_at,
                withdrawn_at=document.withdrawn_at,
                needed=needed,
                confirmed=confirmed,
                can_publish=live
                and _covers(version, audience, reach.publish, reach.publish_all),
                can_withdraw=live
                and _covers(version, audience, reach.withdraw, reach.withdraw_all),
                can_remind=live
                and not done
                and _meets(version, audience, reach.remind),
            )
        )
    return result


async def _seen_document(
    session: AsyncSession, actor: User, document_id: uuid.UUID, *, lock: bool = False
) -> tuple[ReadSignDocument, ReadSignVersion, _Reach]:
    """The document and its newest version when it reaches the caller's scope, or 404."""
    query = select(ReadSignDocument).where(ReadSignDocument.id == document_id)
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    document = await session.scalar(query)
    if document is None:
        raise _not_found()
    reach = await _reach(session, actor, document.organisation_id)
    version = await session.scalar(
        select(ReadSignVersion).where(
            ReadSignVersion.document_id == document.id,
            is_current(),
            _reaches(reach.sees),
        )
    )
    if version is None:
        raise _not_found()
    return document, version, reach


# ── Putting a document out ───────────────────────────────────────────────────


async def _checked_audience(
    session: AsyncSession, actor: User, organisation_id: str, payload: ReadSignPublish
) -> list[str]:
    """The departments to ask, or none for everyone. 403 outside the caller's scope."""
    if payload.due_on < local_today():
        raise AppException("The date to confirm by cannot be in the past", 400)
    if payload.everyone and payload.department_ids:
        raise AppException("Choose everybody or departments, not both", 400)
    if payload.everyone:
        if not await holds_organisation_wide(
            session, actor, organisation_id, READ_SIGN_PUBLISH_KEY
        ):
            raise AppException("You cannot ask the whole organisation", 403)
        return []
    if not payload.department_ids:
        raise AppException("Choose who must read it", 400)
    wanted = set(payload.department_ids)
    # The same answer for a department of another organisation and for none at all.
    if not wanted <= await permitted_departments(
        session, actor, organisation_id, READ_SIGN_PUBLISH_KEY
    ):
        raise AppException("You cannot ask this department", 403)
    return sorted(wanted)


async def _store_version(
    session: AsyncSession,
    *,
    actor: User,
    document: ReadSignDocument,
    version_id: uuid.UUID,
    number: int,
    file: EmployeeDocument,
    file_data: bytes,
    payload: ReadSignPublish,
    departments: list[str],
) -> ReadSignVersion:
    # No ORM relationship orders the inserts, so each parent is flushed first.
    session.add(file)
    await session.flush()
    version = ReadSignVersion(
        id=version_id,
        document_id=document.id,
        number=number,
        employee_document_id=file.id,
        file_sha256=hashlib.sha256(file_data).hexdigest(),
        change_note=(payload.change_note or "").strip() or None,
        due_on=payload.due_on,
        everyone=payload.everyone,
        published_by=actor.id,
    )
    session.add(version)
    await session.flush()
    session.add_all(
        ReadSignAudience(version_id=version.id, department_id=department_id)
        for department_id in departments
    )
    await session.flush()
    await hr_notifications.read_sign_requested(
        session,
        organisation_id=document.organisation_id,
        version_id=version.id,
        title=document.title,
        due_on=version.due_on,
        recipients=set(await _waiting_ids(session, document, version, None)),
    )
    logger.info(
        "Read and sign version published",
        extra={"actor_id": str(actor.id), "target_id": str(version.id)},
    )
    return version


async def create_document(
    *,
    session: AsyncSession,
    actor: User,
    organisation_id: str,
    title: str,
    payload: ReadSignPublish,
    upload: DocumentUpload,
    files: list[EmployeeDocument],
) -> ReadSignDocumentPublic:
    require_permission(current_user=actor, permission_key=READ_SIGN_PUBLISH_KEY)
    organisation_id = await resolve_organisation(session, actor, organisation_id)
    title = " ".join(title.split())
    if not title:
        raise AppException("Give the document a title", 400)
    await _checked_audience(session, actor, organisation_id, payload)
    version_id = uuid.uuid4()
    file = await documents_service.store_organisation_file(
        session=session,
        files=files,
        organisation_id=organisation_id,
        title=title,
        upload=upload,
        entity_type=FILE_ENTITY,
        entity_id=version_id,
        uploaded_by=actor.id,
    )
    await _reload_permissions(session, actor)
    require_permission(current_user=actor, permission_key=READ_SIGN_PUBLISH_KEY)
    departments = await _checked_audience(session, actor, organisation_id, payload)
    document = ReadSignDocument(
        organisation_id=organisation_id, title=title, created_by=actor.id
    )
    session.add(document)
    await session.flush()
    version = await _store_version(
        session,
        actor=actor,
        document=document,
        version_id=version_id,
        number=1,
        file=file,
        file_data=upload.data,
        payload=payload,
        departments=departments,
    )
    reach = await _reach(session, actor, organisation_id)
    return (await _public_documents(session, [(document, version)], reach))[0]


async def create_version(
    *,
    session: AsyncSession,
    actor: User,
    document_id: uuid.UUID,
    payload: ReadSignPublish,
    upload: DocumentUpload,
    files: list[EmployeeDocument],
) -> ReadSignDocumentPublic:
    require_permission(current_user=actor, permission_key=READ_SIGN_PUBLISH_KEY)
    document, current, reach = await _seen_document(session, actor, document_id)
    await _require_whole_audience(
        session, current, reach.publish, organisation_wide=reach.publish_all
    )
    _require_live(document)
    await _checked_audience(session, actor, document.organisation_id, payload)
    version_id = uuid.uuid4()
    file = await documents_service.store_organisation_file(
        session=session,
        files=files,
        organisation_id=document.organisation_id,
        title=document.title,
        upload=upload,
        entity_type=FILE_ENTITY,
        entity_id=version_id,
        uploaded_by=actor.id,
    )
    # Storing the file ended the transaction: read again under a lock, so two new
    # versions at once get two numbers and a document withdrawn meanwhile stays so.
    await _reload_permissions(session, actor)
    require_permission(current_user=actor, permission_key=READ_SIGN_PUBLISH_KEY)
    document, current, reach = await _seen_document(
        session, actor, document_id, lock=True
    )
    await _require_whole_audience(
        session, current, reach.publish, organisation_wide=reach.publish_all
    )
    _require_live(document)
    departments = await _checked_audience(
        session, actor, document.organisation_id, payload
    )
    version = await _store_version(
        session,
        actor=actor,
        document=document,
        version_id=version_id,
        number=current.number + 1,
        file=file,
        file_data=upload.data,
        payload=payload,
        departments=departments,
    )
    return (await _public_documents(session, [(document, version)], reach))[0]


def _require_live(document: ReadSignDocument) -> None:
    if document.withdrawn_at is not None:
        raise AppException("This document was withdrawn", 409)


async def _require_whole_audience(
    session: AsyncSession,
    version: ReadSignVersion,
    departments: set[str],
    *,
    organisation_wide: bool,
) -> None:
    audience = (await _audience(session, [version.id])).get(version.id, [])
    if not _covers(version, audience, departments, organisation_wide):
        raise AppException("This document also goes to other departments", 403)


async def withdraw_document(
    *, session: AsyncSession, actor: User, document_id: uuid.UUID
) -> ReadSignDocumentPublic:
    require_permission(current_user=actor, permission_key=READ_SIGN_WITHDRAW_KEY)
    document, version, reach = await _seen_document(
        session, actor, document_id, lock=True
    )
    await _require_whole_audience(
        session, version, reach.withdraw, organisation_wide=reach.withdraw_all
    )
    if document.withdrawn_at is None:
        document.withdrawn_at = utc_now()
        document.withdrawn_by = actor.id
        await session.flush()
        logger.info(
            "Read and sign document withdrawn",
            extra={"actor_id": str(actor.id), "target_id": str(document.id)},
        )
    return (await _public_documents(session, [(document, version)], reach))[0]


# ── Who has confirmed ────────────────────────────────────────────────────────


async def list_documents(
    *,
    session: AsyncSession,
    actor: User,
    organisation_id: str,
    include_withdrawn: bool,
    page: int,
    size: int,
) -> ReadSignDocumentList:
    organisation_id = await resolve_organisation(session, actor, organisation_id)
    reach = await _reach(session, actor, organisation_id)
    if not reach.sees:
        raise AppException("Read and sign access denied", 403)
    query = (
        select(ReadSignDocument, ReadSignVersion)
        .join(ReadSignVersion, ReadSignVersion.document_id == ReadSignDocument.id)
        .where(
            ReadSignDocument.organisation_id == organisation_id,
            is_current(),
            _reaches(reach.sees),
        )
    )
    if not include_withdrawn:
        query = query.where(ReadSignDocument.withdrawn_at.is_(None))
    count = await session.scalar(
        select(func.count()).select_from(
            query.with_only_columns(ReadSignDocument.id).subquery()
        )
    )
    rows = await session.execute(
        query.order_by(ReadSignVersion.published_at.desc(), ReadSignDocument.id)
        .offset((page - 1) * size)
        .limit(size)
    )
    departments = await session.execute(
        select(Department.id, Department.name)
        .where(Department.id.in_(reach.publish))
        .order_by(Department.name)
    )
    return ReadSignDocumentList(
        data=await _public_documents(
            session, [(document, version) for document, version in rows], reach
        ),
        count=count or 0,
        page=page,
        size=size,
        can_publish=bool(reach.publish),
        can_publish_to_everyone=reach.publish_all,
        departments=[
            ReadSignDepartment(id=key, name=name) for key, name in departments
        ],
    )


async def read_document(
    *, session: AsyncSession, actor: User, document_id: uuid.UUID
) -> ReadSignDocumentPublic:
    """One document as the list shows it, for a holder of any of the four keys."""
    document, version, reach = await _seen_document(session, actor, document_id)
    return (await _public_documents(session, [(document, version)], reach))[0]


async def list_readers(
    *,
    session: AsyncSession,
    actor: User,
    document_id: uuid.UUID,
    waiting_only: bool,
    page: int,
    size: int,
) -> ReadSignReaderList:
    require_permission(current_user=actor, permission_key=READ_SIGN_READ_KEY)
    document, version, reach = await _seen_document(session, actor, document_id)
    query = (
        select(
            User.id,
            User.first_name,
            User.last_name,
            Department.name,
            ReadSignReceipt.opened_at,
            ReadSignReceipt.confirmed_at,
            ReadSignReceipt.signer_name,
        )
        .join(EmploymentRecord, EmploymentRecord.user_id == User.id)
        .join(Department, Department.id == EmploymentRecord.department_id)
        .join(ReadSignVersion, ReadSignVersion.id == version.id)
        .outerjoin(
            ReadSignReceipt,
            sa.and_(
                ReadSignReceipt.version_id == version.id,
                ReadSignReceipt.user_id == User.id,
            ),
        )
        .where(
            EmploymentRecord.organisation_id == document.organisation_id,
            EmploymentRecord.department_id.in_(reach.read),
            works_here_now(local_today()),
            in_audience(EmploymentRecord.department_id),
        )
    )
    if waiting_only:
        query = query.where(ReadSignReceipt.confirmed_at.is_(None))
    count = await session.scalar(
        select(func.count()).select_from(query.with_only_columns(User.id).subquery())
    )
    rows = await session.execute(
        query.order_by(
            ReadSignReceipt.confirmed_at.is_not(None),
            User.last_name,
            User.first_name,
            User.id,
        )
        .offset((page - 1) * size)
        .limit(size)
    )
    return ReadSignReaderList(
        document=(await _public_documents(session, [(document, version)], reach))[0],
        data=[
            ReadSignReaderPublic(
                user_id=user_id,
                name=f"{first or ''} {last or ''}".strip() or "Unnamed employee",
                department_name=department_name,
                opened_at=opened_at,
                confirmed_at=confirmed_at,
                signer_name=signer_name,
            )
            for (
                user_id,
                first,
                last,
                department_name,
                opened_at,
                confirmed_at,
                signer_name,
            ) in rows
        ],
        count=count or 0,
        page=page,
        size=size,
    )


async def list_confirmations(
    *,
    session: AsyncSession,
    actor: User,
    document_id: uuid.UUID,
    version_number: int | None,
    page: int,
    size: int,
) -> ReadSignConfirmationList:
    """The proof: who confirmed one version, by name, time and the department then.
    The account stands beside the signed name, because a person can change their name.

    Unlike the readers, this holds earlier versions, people who moved and people who
    left. The caller sees the confirmations given in the departments of ``read``.
    """
    require_permission(current_user=actor, permission_key=READ_SIGN_READ_KEY)
    document = await session.get(ReadSignDocument, document_id)
    if document is None:
        raise _not_found()
    reach = await _reach(session, actor, document.organisation_id)
    confirmed_here = sa.and_(
        ReadSignReceipt.version_id == ReadSignVersion.id,
        ReadSignReceipt.department_id.in_(reach.read),
    )
    versions = (
        await session.execute(
            select(ReadSignVersion, func.count(ReadSignReceipt.id))
            .outerjoin(ReadSignReceipt, confirmed_here)
            .where(
                ReadSignVersion.document_id == document.id,
                _reaches(reach.read),
            )
            .group_by(ReadSignVersion.id)
            .order_by(ReadSignVersion.number.desc())
        )
    ).all()
    chosen = next(
        (
            (version, count)
            for version, count in versions
            if version_number in (None, version.number)
        ),
        None,
    )
    if chosen is None:
        raise _not_found()
    version, count = chosen
    rows = (
        await session.execute(
            select(ReadSignReceipt, Department.name)
            .join(Department, Department.id == ReadSignReceipt.department_id)
            .where(
                ReadSignReceipt.version_id == version.id,
                ReadSignReceipt.department_id.in_(reach.read),
            )
            .order_by(ReadSignReceipt.confirmed_at.desc(), ReadSignReceipt.id)
            .offset((page - 1) * size)
            .limit(size)
        )
    ).all()
    accounts = await session.scalars(
        select(User).where(User.id.in_({receipt.user_id for receipt, _name in rows}))
    )
    account_names = {account.id: _account_name(account) for account in accounts}
    return ReadSignConfirmationList(
        document_id=document.id,
        organisation_id=document.organisation_id,
        title=document.title,
        versions=[
            ReadSignVersionPublic(
                number=item.number,
                published_at=item.published_at,
                file_sha256=item.file_sha256,
                confirmed=confirmed,
            )
            for item, confirmed in versions
        ],
        version_number=version.number,
        data=[
            ReadSignConfirmationPublic(
                id=receipt.id,
                user_id=receipt.user_id,
                signer_name=receipt.signer_name or "",
                account_name=account_names.get(receipt.user_id),
                department_name=department_name,
                confirmed_at=receipt.confirmed_at or receipt.opened_at,
            )
            for receipt, department_name in rows
        ],
        count=count,
        page=page,
        size=size,
    )


async def _waiting_ids(
    session: AsyncSession,
    document: ReadSignDocument,
    version: ReadSignVersion,
    departments: set[str] | None,
) -> list[uuid.UUID]:
    """People who must read ``version`` and have not confirmed it."""
    query = (
        select(EmploymentRecord.user_id)
        .join(ReadSignVersion, ReadSignVersion.id == version.id)
        .where(
            EmploymentRecord.organisation_id == document.organisation_id,
            works_here_now(local_today()),
            in_audience(EmploymentRecord.department_id),
            ~select(ReadSignReceipt.id)
            .where(
                ReadSignReceipt.version_id == version.id,
                ReadSignReceipt.user_id == EmploymentRecord.user_id,
                ReadSignReceipt.confirmed_at.is_not(None),
            )
            .correlate(EmploymentRecord)
            .exists(),
        )
    )
    if departments is not None:
        query = query.where(EmploymentRecord.department_id.in_(departments))
    return list((await session.scalars(query)).all())


async def create_reminders(
    *, session: AsyncSession, actor: User, document_id: uuid.UUID
) -> ReadSignRemindersPublic:
    require_permission(current_user=actor, permission_key=READ_SIGN_REMIND_KEY)
    # The lock makes a double click wait, then find the first click's reminders.
    document, version, reach = await _seen_document(
        session, actor, document_id, lock=True
    )
    if not reach.remind:
        raise _not_found()
    _require_live(document)
    waiting = await _waiting_ids(session, document, version, reach.remind)
    reminded = await hr_notifications.read_sign_reminder(
        session,
        organisation_id=document.organisation_id,
        version_id=version.id,
        title=document.title,
        due_on=version.due_on,
        recipients=set(waiting),
        quiet=REMIND_QUIET,
    )
    return ReadSignRemindersPublic(waiting=len(waiting), reminded=reminded)


async def read_file_url(
    *, session: AsyncSession, actor: User, document_id: uuid.UUID
) -> str:
    """The newest file for somebody who follows up on it; opens nothing for them."""
    document, version, _scope = await _seen_document(session, actor, document_id)
    return await _file_url(session, document, version, actor)


async def _file_url(
    session: AsyncSession,
    document: ReadSignDocument,
    version: ReadSignVersion,
    actor: User,
) -> str:
    file = await session.get(EmployeeDocument, version.employee_document_id)
    # Never a person's own document, nor another organisation's.
    if (
        file is None
        or file.user_id is not None
        or file.organisation_id != document.organisation_id
    ):
        raise _not_found()
    return documents_service.issue_download(session, file, actor.id)


# ── The person's own list ────────────────────────────────────────────────────


def _mine(actor: User) -> sa.Select[tuple[ReadSignDocument, ReadSignVersion]]:
    """Live documents whose audience holds the actor's current employment."""
    return (
        select(ReadSignDocument, ReadSignVersion)
        .join(ReadSignVersion, ReadSignVersion.document_id == ReadSignDocument.id)
        .join(
            EmploymentRecord,
            sa.and_(
                EmploymentRecord.organisation_id == ReadSignDocument.organisation_id,
                EmploymentRecord.user_id == actor.id,
                works_here_now(local_today()),
            ),
        )
        .where(
            ReadSignDocument.withdrawn_at.is_(None),
            in_audience(EmploymentRecord.department_id),
        )
    )


async def list_my_documents(
    *, session: AsyncSession, actor: User, organisation_id: str, page: int, size: int
) -> MyReadSignList:
    organisation_id = await resolve_organisation(session, actor, organisation_id)
    query = (
        _mine(actor)
        .add_columns(ReadSignReceipt)
        .outerjoin(
            ReadSignReceipt,
            sa.and_(
                ReadSignReceipt.version_id == ReadSignVersion.id,
                ReadSignReceipt.user_id == actor.id,
            ),
        )
        .where(ReadSignDocument.organisation_id == organisation_id, is_current())
    )
    counted = query.with_only_columns(
        ReadSignVersion.id, ReadSignReceipt.confirmed_at.label("confirmed_at")
    ).subquery()
    count, confirmed = (
        await session.execute(
            select(func.count(), func.count(counted.c.confirmed_at)).select_from(
                counted
            )
        )
    ).one()
    rows = await session.execute(
        query.order_by(
            ReadSignReceipt.confirmed_at.is_not(None),
            ReadSignVersion.due_on,
            ReadSignVersion.id,
        )
        .offset((page - 1) * size)
        .limit(size)
    )
    return MyReadSignList(
        data=[
            MyReadSignPublic(
                version_id=version.id,
                title=document.title,
                version_number=version.number,
                change_note=version.change_note,
                due_on=version.due_on,
                opened_at=receipt.opened_at if receipt else None,
                confirmed_at=receipt.confirmed_at if receipt else None,
                signer_name=receipt.signer_name if receipt else None,
            )
            for document, version, receipt in rows
        ],
        count=count,
        page=page,
        size=size,
        waiting=count - confirmed,
    )


async def _my_version(
    session: AsyncSession, actor: User, version_id: uuid.UUID
) -> tuple[ReadSignDocument, ReadSignVersion, str]:
    """The document, its version and the department the actor works in now."""
    row = (
        await session.execute(
            _mine(actor)
            .add_columns(EmploymentRecord.department_id)
            .where(ReadSignVersion.id == version_id)
        )
    ).one_or_none()
    if row is None:
        raise _not_found()
    document, version, department_id = row
    newest = await session.scalar(
        select(func.max(ReadSignVersion.number)).where(
            ReadSignVersion.document_id == document.id
        )
    )
    if version.number != newest:
        raise AppException(
            "There is a newer version of this document. Read that one.", 409
        )
    return document, version, department_id


async def open_my_file(
    *, session: AsyncSession, actor: User, version_id: uuid.UUID
) -> str:
    """The download link; the first time also records that the person opened it."""
    document, version, _department = await _my_version(session, actor, version_id)
    await session.execute(
        insert(ReadSignReceipt)
        .values(
            id=uuid.uuid4(),
            version_id=version.id,
            user_id=actor.id,
            opened_at=utc_now(),
        )
        .on_conflict_do_nothing(index_elements=["version_id", "user_id"])
    )
    return await _file_url(session, document, version, actor)


async def confirm_my_document(
    *, session: AsyncSession, actor: User, version_id: uuid.UUID
) -> MyReadSignPublic:
    """Record "I have read and understood it". The name comes from the account, never
    from the form; a second confirmation keeps the first name and time."""
    # A new version and a withdrawal lock the document too: whichever comes first is
    # what the check below sees. Shared, so people can confirm at the same time.
    await session.execute(
        select(ReadSignDocument.id)
        .where(
            ReadSignDocument.id
            == select(ReadSignVersion.document_id)
            .where(ReadSignVersion.id == version_id)
            .scalar_subquery()
        )
        .with_for_update(read=True)
    )
    document, version, department_id = await _my_version(session, actor, version_id)
    receipt = await session.scalar(
        select(ReadSignReceipt)
        .where(
            ReadSignReceipt.version_id == version.id,
            ReadSignReceipt.user_id == actor.id,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if receipt is None:
        raise AppException("Open the document before you confirm it", 409)
    if receipt.confirmed_at is None:
        name = _account_name(actor)
        if name is None:
            raise AppException(
                "Add your name to your account first, then confirm the document", 409
            )
        receipt.confirmed_at = utc_now()
        receipt.signer_name = name
        receipt.department_id = department_id
        # Ids only: the name stands on the receipt, not in the change history.
        stage_entry(
            session,
            entity_type=ENTITY,
            entity_id=str(document.id),
            record_type="read_sign_receipt",
            record_id=str(receipt.id),
            organisation_id=document.organisation_id,
            action="confirm",
            actor_user_id=actor.id,
            changes=[],
        )
        await session.flush()
        logger.info(
            "Read and sign document confirmed",
            extra={"actor_id": str(actor.id), "target_id": str(version.id)},
        )
    return MyReadSignPublic(
        version_id=version.id,
        title=document.title,
        version_number=version.number,
        change_note=version.change_note,
        due_on=version.due_on,
        opened_at=receipt.opened_at,
        confirmed_at=receipt.confirmed_at,
        signer_name=receipt.signer_name,
    )


# ── Change history ───────────────────────────────────────────────────────────


async def may_read_history(session: AsyncSession, actor: User, entity_id: str) -> bool:
    """The history names everybody who confirmed any version, so it is only for
    somebody who may see that for the audience of every version."""
    try:
        document_id = uuid.UUID(entity_id)
    except ValueError:
        return False
    document = await session.get(ReadSignDocument, document_id)
    if document is None:
        return False
    reach = await _reach(session, actor, document.organisation_id)
    versions = (
        await session.scalars(
            select(ReadSignVersion).where(ReadSignVersion.document_id == document.id)
        )
    ).all()
    audiences = await _audience(session, [version.id for version in versions])
    return bool(versions) and all(
        _covers(version, audiences.get(version.id, []), reach.read, reach.read_all)
        for version in versions
    )
