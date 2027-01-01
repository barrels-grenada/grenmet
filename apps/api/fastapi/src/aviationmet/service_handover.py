"""Met Office shift handover. Routers commit; these flush.

An organisation's handovers form one line: each new one follows the newest, or
corrects it. Nothing is edited, except that an administrator can take words about a
person out, on record. Two rules keep a fault or an action from getting
lost: the writer names the newest handover they saw, and says of every item open
there whether it is still open. The next person signs by accepting it.
"""

import logging
import re
import secrets
import unicodedata
import uuid
from collections import Counter, defaultdict
from collections.abc import Callable, Sequence
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import and_, func, or_, select, text, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names
from src.auth.models import User
from src.exceptions import AppValidationError
from src.pagination import PaginationParams
from src.utils.datetime import utc_now

from .exceptions import (
    HandoverAuthorError,
    RecordNotFoundError,
    WarningConflictError,
)
from .models import (
    ShiftHandover,
    ShiftHandoverAcceptance,
    ShiftHandoverCorrection,
    ShiftHandoverRemoval,
)
from .schemas_handover import (
    MAX_ITEMS,
    REMOVED,
    HandoverCorrection,
    HandoverCorrectionPublic,
    HandoverCreate,
    HandoverItem,
    HandoverItemState,
    HandoverLine,
    HandoverNote,
    HandoverPlace,
    HandoverPublic,
    HandoverRemoval,
    HandoverRemovalPublic,
    HandoverRemovalResult,
    RemovalReason,
)
from .service import naive_utc

logger = logging.getLogger(__name__)

#: The names under a handover go after two years, like the briefing record's own rule.
#: The facts stay: operations are analysed over many years.
KEEP_NAMES = timedelta(days=731)
#: The most handovers a removal names where the words still stand.
MAX_PLACES = 50
MAX_CORRECTIONS = 50
#: Clock difference tolerated between the desk and the server.
FUTURE_TOLERANCE = timedelta(minutes=5)
MAX_BACKDATE = timedelta(days=7)
MAX_SHIFT = timedelta(hours=16)
#: Two periods of one shift code with more than this in common are the same shift.
SAME_SHIFT = timedelta(hours=1)


async def _one_at_a_time(session: AsyncSession, organisation_id: str) -> None:
    """Writing and accepting follow each other within an organisation, so each sees
    the newest handover. Taken before any row is read."""
    await session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"aviationmet:handover:{organisation_id}"},
    )


def _period(payload: HandoverCreate, now: datetime) -> tuple[datetime, datetime]:
    start = naive_utc(payload.period_from).replace(second=0, microsecond=0)
    end = naive_utc(payload.period_to).replace(second=0, microsecond=0)
    if start > now + FUTURE_TOLERANCE:
        raise AppValidationError("The shift has not started yet")
    if start < now - MAX_BACKDATE:
        raise AppValidationError("The shift cannot be more than 7 days in the past")
    if end <= start:
        raise AppValidationError("The shift must end after it starts")
    if end - start > MAX_SHIFT:
        raise AppValidationError("A shift is at most 16 hours")
    return start, end


async def _newest(session: AsyncSession, organisation_id: str) -> ShiftHandover | None:
    found: ShiftHandover | None = await session.scalar(
        select(ShiftHandover)
        .where(ShiftHandover.organisation_id == organisation_id)
        .order_by(ShiftHandover.created_at.desc(), ShiftHandover.id.desc())
        .limit(1)
    )
    return found


def _items(
    payload: HandoverCreate, previous: ShiftHandover | None, now: datetime
) -> list[HandoverItem]:
    """The items to answer for, with the answers, and the new ones after them."""
    before = (
        [HandoverItem.model_validate(i) for i in previous.items] if previous else []
    )
    if not payload.correction:
        before = [i for i in before if i.state is HandoverItemState.OPEN]
    answers = {answer.key: answer for answer in payload.carried}
    if answers.keys() != {item.key for item in before}:
        raise AppValidationError(
            "Say of every open fault and action of the last handover whether it is "
            "still open"
        )
    items: list[HandoverItem] = []
    for item in before:
        answer = answers[item.key]
        changed = answer.update is not None and answer.update != item.update
        items.append(
            item.model_copy(
                update={
                    "state": answer.state,
                    "update": answer.update if changed else item.update,
                    "updated_at": now
                    if changed or answer.state is not item.state
                    else item.updated_at,
                }
            )
        )
    items += [
        HandoverItem(
            key=f"avi_{secrets.token_hex(8)}",
            kind=new.kind,
            text=new.text,
            told=new.told,
            opened_at=now,
            state=HandoverItemState.OPEN,
            update=None,
            updated_at=None,
        )
        for new in payload.new_items
    ]
    if len(items) > MAX_ITEMS:
        raise AppValidationError(f"A handover holds at most {MAX_ITEMS} items")
    return items


async def create_handover(
    session: AsyncSession,
    *,
    organisation_id: str,
    author: User,
    payload: HandoverCreate,
) -> HandoverPublic:
    await _one_at_a_time(session, organisation_id)
    now = utc_now()
    start, end = _period(payload, now)
    previous = await _newest(session, organisation_id)
    if payload.previous_id != (previous.id if previous else None):
        raise WarningConflictError(
            "A newer handover was written meanwhile. Read it, then write yours."
        )
    if payload.correction and previous and previous.created_by != author.id:
        raise HandoverAuthorError()
    if payload.correction and await session.scalar(
        select(ShiftHandoverCorrection.id)
        .where(ShiftHandoverCorrection.handover_id == payload.previous_id)
        .limit(1)
    ):
        raise WarningConflictError(
            "This handover already has corrections. Add another correction instead."
        )
    if payload.correction and payload.previous_removals != await session.scalar(
        select(func.count())
        .select_from(ShiftHandoverRemoval)
        .where(ShiftHandoverRemoval.handover_id == payload.previous_id)
    ):
        raise WarningConflictError(
            "A person's details were removed from this handover meanwhile."
        )
    corrects_id = payload.previous_id if payload.correction else None
    corrected = select(ShiftHandover.corrects_id).where(
        ShiftHandover.organisation_id == organisation_id,
        ShiftHandover.corrects_id.is_not(None),
    )
    same_shift = select(ShiftHandover.id).where(
        ShiftHandover.organisation_id == organisation_id,
        or_(
            ShiftHandover.period_from == start,
            # The roster can move the start of a shift that is handed over already.
            and_(
                ShiftHandover.shift_code == payload.shift_code,
                ShiftHandover.period_from < end - SAME_SHIFT,
                ShiftHandover.period_to > start + SAME_SHIFT,
            ),
        ),
        ShiftHandover.id.not_in(corrected),
    )
    if corrects_id is not None:
        same_shift = same_shift.where(ShiftHandover.id != corrects_id)
    if await session.scalar(same_shift.limit(1)):
        raise WarningConflictError("This shift already has a handover")
    row = ShiftHandover(
        organisation_id=organisation_id,
        corrects_id=corrects_id,
        shift_code=payload.shift_code,
        shift_title=payload.shift_title,
        period_from=start,
        period_to=end,
        lines=[line.model_dump(mode="json") for line in payload.lines],
        notes=[note.model_dump(mode="json") for note in payload.notes],
        items=[i.model_dump(mode="json") for i in _items(payload, previous, now)],
        created_by=author.id,
        created_at=now,
        names_until=now + KEEP_NAMES,
    )
    session.add(row)
    await session.flush()
    logger.info("Shift handover written", extra={"organisation_id": organisation_id})
    return (await _public(session, [row], reader_id=author.id))[0]


async def accept_handover(
    session: AsyncSession,
    *,
    organisation_id: str,
    handover_id: str,
    user: User,
    remark: str | None,
    seen_removals: int,
) -> HandoverPublic:
    await _one_at_a_time(session, organisation_id)
    row = await _get(session, organisation_id=organisation_id, handover_id=handover_id)
    [shown] = await _public(session, [row], reader_id=user.id)
    if shown.accepted_at is not None:
        raise WarningConflictError("This handover is already accepted")
    if shown.corrected_by_id is not None:
        raise WarningConflictError("This handover was corrected. Accept the new one.")
    if row.created_by == user.id:
        raise WarningConflictError("Someone else has to accept your handover")
    if seen_removals != len(shown.removals):
        raise WarningConflictError(
            "Words were removed. Read the handover again before signing."
        )
    now = utc_now()
    session.add(
        ShiftHandoverAcceptance(
            handover_id=row.id,
            remark=remark,
            accepted_by=user.id,
            accepted_at=now,
            names_until=now + KEEP_NAMES,
        )
    )
    await session.flush()
    logger.info("Shift handover accepted", extra={"organisation_id": organisation_id})
    return (await _public(session, [row], reader_id=user.id))[0]


async def add_correction(
    session: AsyncSession,
    *,
    organisation_id: str,
    handover_id: str,
    user: User,
    payload: HandoverCorrection,
) -> HandoverPublic:
    await _one_at_a_time(session, organisation_id)
    row = await _get(session, organisation_id=organisation_id, handover_id=handover_id)
    [shown] = await _public(session, [row], reader_id=user.id)
    if shown.corrected_by_id is not None:
        raise WarningConflictError(
            "This handover was replaced. Add the correction to the new one."
        )
    if shown.accepted_at is None:
        raise WarningConflictError(
            "Both people must sign before you can add a correction."
        )
    if payload.seen_removals != len(shown.removals):
        raise WarningConflictError(
            "Words were removed. Read the handover again before adding a correction."
        )
    if payload.seen_corrections != len(shown.corrections):
        raise WarningConflictError(
            "The corrections have changed. Read them again before adding another."
        )
    if len(shown.corrections) >= MAX_CORRECTIONS:
        raise WarningConflictError(
            f"This handover already has {MAX_CORRECTIONS} corrections."
        )
    now = utc_now()
    session.add(
        ShiftHandoverCorrection(
            handover_id=row.id,
            text=payload.text,
            created_by=user.id,
            created_at=now,
            names_until=now + KEEP_NAMES,
        )
    )
    await session.flush()
    logger.info("Handover correction added", extra={"organisation_id": organisation_id})
    return (await _public(session, [row], reader_id=user.id))[0]


#: Apostrophes and hyphens that people and keyboards use for each other.
ALIKE = ("'\u2019\u2018\u02bc", "-\u2010\u2011\u2013")


def _remover(words: str) -> Callable[[str], str]:
    """Takes the words out of a text: whole words, however they are typed."""
    pattern = "".join(
        r"\s+"
        if sign == " "
        else next((f"[{alike}]" for alike in ALIKE if sign in alike), re.escape(sign))
        for sign in words
    )
    found = re.compile(rf"(?<!\w){pattern}(?!\w)", re.IGNORECASE)

    def clean(value: str) -> str:
        cleaned, places = found.subn(REMOVED, unicodedata.normalize("NFC", value))
        return cleaned if places else value

    return clean


def _clean(
    entries: list[dict[str, Any]], fields: set[str], clean: Callable[[str], str]
) -> list[dict[str, Any]]:
    return [
        {
            name: clean(value) if name in fields and value is not None else value
            for name, value in entry.items()
        }
        for entry in entries
    ]


def _clean_items(
    row: ShiftHandover, keys: set[str], clean: Callable[[str], str]
) -> list[dict[str, Any]]:
    return [
        _clean([item], {"text", "told", "update"}, clean)[0]
        if item["key"] in keys
        else item
        for item in row.items
    ]


def _marks(value: Any) -> int:
    return str(value).count(REMOVED)


async def _versions(session: AsyncSession, row: ShiftHandover) -> list[ShiftHandover]:
    """The handover with what it corrects and what corrects it."""
    versions = [row]
    while versions[0].corrects_id is not None:
        versions.insert(
            0, await session.get_one(ShiftHandover, versions[0].corrects_id)
        )
    while after := await session.scalar(
        select(ShiftHandover).where(ShiftHandover.corrects_id == versions[-1].id)
    ):
        versions.append(after)
    return versions


async def remove_words(
    session: AsyncSession,
    *,
    organisation_id: str,
    handover_id: str,
    user: User,
    payload: HandoverRemoval,
) -> HandoverRemovalResult:
    """Take words about a person out of a handover and of what was copied from it.

    That is every version of it with its remark and corrections, and its faults and
    actions in other handovers. Other texts stay as they are: words typed by mistake
    must not reach texts that the administrator does not have in front of them. The
    answer says where else they stand.
    """
    await _one_at_a_time(session, organisation_id)
    row = await _get(session, organisation_id=organisation_id, handover_id=handover_id)
    clean = _remover(payload.words)
    versions = await _versions(session, row)
    ids = [version.id for version in versions]
    keys = {item["key"] for version in versions for item in version.items}
    changes: list[
        tuple[
            ShiftHandover | ShiftHandoverAcceptance | ShiftHandoverCorrection, str, Any
        ]
    ] = []
    for version in versions:
        changes += [
            (version, "shift_code", clean(version.shift_code)),
            (version, "shift_title", clean(version.shift_title)),
            (version, "lines", _clean(version.lines, {"text", "source"}, clean)),
            (version, "notes", _clean(version.notes, {"text"}, clean)),
            (version, "items", _clean_items(version, keys, clean)),
        ]
    for acceptance in await session.scalars(
        select(ShiftHandoverAcceptance).where(
            ShiftHandoverAcceptance.handover_id.in_(ids),
            ShiftHandoverAcceptance.remark.is_not(None),
        )
    ):
        changes.append((acceptance, "remark", clean(acceptance.remark or "")))
    for correction in await session.scalars(
        select(ShiftHandoverCorrection).where(
            ShiftHandoverCorrection.handover_id.in_(ids)
        )
    ):
        changes.append((correction, "text", clean(correction.text)))
    if keys:
        copies = await session.scalars(
            select(ShiftHandover).where(
                ShiftHandover.organisation_id == organisation_id,
                ShiftHandover.id.not_in(ids),
                or_(*(ShiftHandover.items.contains([{"key": key}]) for key in keys)),
            )
        )
        changes += [(copy, "items", _clean_items(copy, keys, clean)) for copy in copies]
    changes = [
        (record, column, value)
        for record, column, value in changes
        if getattr(record, column) != value
    ]
    if not changes:
        raise AppValidationError("These words are not in this handover")
    places: Counter[str] = Counter()
    for record, column, value in changes:
        handover = (
            record.id if isinstance(record, ShiftHandover) else record.handover_id
        )
        places[handover] += _marks(value) - _marks(getattr(record, column))
    # The database lets a text change only after the removal is on record.
    session.add_all(
        ShiftHandoverRemoval(
            handover_id=changed_id,
            reason=payload.reason.value,
            places=count,
            removed_by=user.id,
            names_until=utc_now() + KEEP_NAMES,
        )
        for changed_id, count in places.items()
    )
    await session.flush()
    for record, column, value in changes:
        setattr(record, column, value)
    await session.flush()
    logger.info(
        "Words removed from shift handovers",
        extra={"organisation_id": organisation_id},
    )
    return HandoverRemovalResult(
        handover=(await _public(session, [row], reader_id=user.id))[0],
        also_in=await _places_with(session, organisation_id, clean),
    )


async def _places_with(
    session: AsyncSession, organisation_id: str, clean: Callable[[str], str]
) -> list[HandoverPlace]:
    """The newest handovers where the words still stand. Reads every one of them, a
    few at a time: a removal is rare, and a database search would miss other spellings."""
    rows = await session.stream(
        select(
            ShiftHandover.id,
            ShiftHandover.shift_title,
            ShiftHandover.period_from,
            ShiftHandover.shift_code,
            ShiftHandover.lines,
            ShiftHandover.notes,
            ShiftHandover.items,
            ShiftHandoverAcceptance.remark,
            select(func.array_agg(ShiftHandoverCorrection.text))
            .where(ShiftHandoverCorrection.handover_id == ShiftHandover.id)
            .scalar_subquery()
            .label("corrections"),
        )
        .outerjoin(
            ShiftHandoverAcceptance,
            ShiftHandoverAcceptance.handover_id == ShiftHandover.id,
        )
        .where(ShiftHandover.organisation_id == organisation_id)
        .order_by(ShiftHandover.created_at.desc(), ShiftHandover.id.desc())
        .execution_options(yield_per=200)
    )
    found: list[HandoverPlace] = []
    position = 0
    async for row in rows:
        texts = [row.shift_title, row.shift_code, row.remark, *(row.corrections or [])]
        for entry in (*row.lines, *row.notes, *row.items):
            texts += [entry.get(name) for name in ("text", "source", "told", "update")]
        if any(value and clean(value) != value for value in texts):
            found.append(
                HandoverPlace(
                    id=row.id,
                    shift_title=row.shift_title,
                    period_from=row.period_from,
                    position=position,
                )
            )
            if len(found) == MAX_PLACES:
                break
        position += 1
    await rows.close()
    return found


async def _get(
    session: AsyncSession, *, organisation_id: str, handover_id: str
) -> ShiftHandover:
    row = await session.scalar(
        select(ShiftHandover).where(
            ShiftHandover.id == handover_id,
            ShiftHandover.organisation_id == organisation_id,
        )
    )
    if row is None:
        raise RecordNotFoundError("Handover")
    return row


async def get_handover(
    session: AsyncSession,
    *,
    organisation_id: str,
    handover_id: str,
    reader_id: uuid.UUID,
) -> HandoverPublic:
    row = await _get(session, organisation_id=organisation_id, handover_id=handover_id)
    return (await _public(session, [row], reader_id=reader_id))[0]


async def list_handovers(
    session: AsyncSession,
    *,
    organisation_id: str,
    reader_id: uuid.UUID,
    pagination: PaginationParams,
) -> tuple[list[HandoverPublic], int]:
    mine = ShiftHandover.organisation_id == organisation_id
    count = await session.scalar(
        select(func.count()).select_from(ShiftHandover).where(mine)
    )
    rows = await session.scalars(
        select(ShiftHandover)
        .where(mine)
        .order_by(ShiftHandover.created_at.desc(), ShiftHandover.id.desc())
        .offset(pagination.skip)
        .limit(pagination.limit)
    )
    return await _public(session, rows.all(), reader_id=reader_id), int(count or 0)


async def _public(
    session: AsyncSession, rows: Sequence[ShiftHandover], *, reader_id: uuid.UUID
) -> list[HandoverPublic]:
    ids = [row.id for row in rows]
    accepted = {
        a.handover_id: a
        for a in await session.scalars(
            select(ShiftHandoverAcceptance).where(
                ShiftHandoverAcceptance.handover_id.in_(ids)
            )
        )
    }
    replacements = dict(
        (
            await session.execute(
                select(ShiftHandover.corrects_id, ShiftHandover.id).where(
                    ShiftHandover.corrects_id.in_(ids)
                )
            )
        )
        .tuples()
        .all()
    )
    removals: defaultdict[str, list[ShiftHandoverRemoval]] = defaultdict(list)
    for removal in await session.scalars(
        select(ShiftHandoverRemoval)
        .where(ShiftHandoverRemoval.handover_id.in_(ids))
        .order_by(ShiftHandoverRemoval.removed_at)
    ):
        removals[removal.handover_id].append(removal)
    corrections: defaultdict[str, list[ShiftHandoverCorrection]] = defaultdict(list)
    for correction in await session.scalars(
        select(ShiftHandoverCorrection)
        .where(ShiftHandoverCorrection.handover_id.in_(ids))
        .order_by(ShiftHandoverCorrection.created_at, ShiftHandoverCorrection.id)
    ):
        corrections[correction.handover_id].append(correction)
    signers = (
        {row.created_by for row in rows}
        | {c.created_by for group in corrections.values() for c in group}
        | {a.accepted_by for a in accepted.values()}
        | {r.removed_by for removed in removals.values() for r in removed}
    )
    names = await shown_names.names_of(session, {s for s in signers if s is not None})
    shown: list[HandoverPublic] = []
    for row in rows:
        acceptance = accepted.get(row.id)
        accepted_by = acceptance.accepted_by if acceptance else None
        shown.append(
            HandoverPublic(
                id=row.id,
                shift_code=row.shift_code,
                shift_title=row.shift_title,
                period_from=row.period_from,
                period_to=row.period_to,
                lines=[HandoverLine.model_validate(line) for line in row.lines],
                notes=[HandoverNote.model_validate(note) for note in row.notes],
                items=[HandoverItem.model_validate(item) for item in row.items],
                created_at=row.created_at,
                created_by_name=names.get(row.created_by) if row.created_by else None,
                created_by_me=row.created_by == reader_id,
                accepted_at=acceptance.accepted_at if acceptance else None,
                accepted_by_name=names.get(accepted_by) if accepted_by else None,
                remark=acceptance.remark if acceptance else None,
                removals=[
                    HandoverRemovalPublic(
                        reason=RemovalReason(removal.reason),
                        places=removal.places,
                        removed_at=removal.removed_at,
                        removed_by_name=names.get(removal.removed_by)
                        if removal.removed_by
                        else None,
                    )
                    for removal in removals[row.id]
                ],
                corrects_id=row.corrects_id,
                corrected_by_id=replacements.get(row.id),
                corrections=[
                    HandoverCorrectionPublic(
                        text=c.text,
                        created_at=c.created_at,
                        created_by_name=names.get(c.created_by)
                        if c.created_by
                        else None,
                    )
                    for c in corrections[row.id]
                ],
            )
        )
    return shown


async def remove_old_names(session: AsyncSession) -> int:
    """Remove who signed, or removed words, once ``names_until`` has passed; everything else stays."""
    now = utc_now()
    removed = 0
    for statement in (
        update(ShiftHandover)
        .where(ShiftHandover.names_until <= now, ShiftHandover.created_by.is_not(None))
        .values(created_by=None),
        update(ShiftHandoverAcceptance)
        .where(
            ShiftHandoverAcceptance.names_until <= now,
            ShiftHandoverAcceptance.accepted_by.is_not(None),
        )
        .values(accepted_by=None),
        update(ShiftHandoverCorrection)
        .where(
            ShiftHandoverCorrection.names_until <= now,
            ShiftHandoverCorrection.created_by.is_not(None),
        )
        .values(created_by=None),
        update(ShiftHandoverRemoval)
        .where(
            ShiftHandoverRemoval.names_until <= now,
            ShiftHandoverRemoval.removed_by.is_not(None),
        )
        .values(removed_by=None),
    ):
        result = await session.execute(statement)
        assert isinstance(result, CursorResult)
        removed += result.rowcount
    return removed
