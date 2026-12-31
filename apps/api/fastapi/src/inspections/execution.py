"""An inspection from start to signature, its corrections and history (#1881).

Answers and the finish lock the inspection row, so nothing changes a finished one.
Service functions flush; routers commit.
"""

import uuid
from collections.abc import Sequence
from datetime import date, datetime, time, timedelta

from sqlalchemy import (
    ColumnElement,
    Date,
    Select,
    and_,
    cast,
    false,
    func,
    or_,
    select,
    true,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppValidationError
from src.idempotency import hash_request
from src.organisations import grants
from src.utils.datetime import utc_now
from src.utils.timezones import DEFAULT_TIMEZONE, GRENADA, local_to_utc

from . import findings, service
from .exceptions import InspectionConflictError, InspectionNotFoundError
from .messages import MAX_PHOTOS
from .models import (
    ANSWERED,
    CLOCK_SLACK,
    STANDS,
    UNANSWERED_FAULT,
    Answer,
    Correction,
    Finding,
    FindingStatus,
    Inspection,
    InspectionStatus,
    Plan,
    PlanPeriod,
    Severity,
    SubjectKind,
    Template,
    TemplateVersion,
    VersionStatus,
)
from .readers import readable, shows_person
from .schedule import EARLY_START, occurrences
from .schemas import (
    AnswerKind,
    AnswerPublic,
    AnswerResult,
    AnswerSend,
    CorrectionCreate,
    CorrectionPublic,
    Criterion,
    CriterionResult,
    Evidence,
    InspectionDetail,
    InspectionPublic,
    InspectionStart,
    OpenFinding,
    Section,
    Subject,
)
from .transitions import move_inspection

#: How far ahead of its due time a planned inspection may be started.
#: A due time sent this much before the plan's own is that due time.
_SAME_DUE = timedelta(seconds=1)
#: Answers that judge nothing: no evidence is owed and results leave them out.
_NOT_JUDGED = (AnswerResult.NOT_APPLICABLE.value, AnswerResult.NOT_CHECKED.value)


async def get_inspection(
    session: AsyncSession,
    organisation_id: str,
    inspection_id: str,
    *,
    lock: bool = False,
) -> Inspection:
    statement = select(Inspection).where(
        Inspection.id == inspection_id,
        Inspection.organisation_id == organisation_id,
    )
    if lock:
        statement = statement.with_for_update()
    inspection = await session.scalar(statement)
    if inspection is None:
        raise InspectionNotFoundError()
    return inspection


async def _sections(session: AsyncSession, inspection: Inspection) -> list[Section]:
    version = await session.get(TemplateVersion, inspection.template_version_id)
    assert version is not None  # composite foreign key
    return [Section.model_validate(s) for s in version.sections]


async def _criteria(
    session: AsyncSession, inspection: Inspection
) -> dict[str, Criterion]:
    return {c.key: c for s in await _sections(session, inspection) for c in s.criteria}


async def _plan_due(
    session: AsyncSession, organisation_id: str, body: InspectionStart
) -> tuple[Plan, tuple[datetime, datetime, datetime]]:
    """Refuse unless ``due_at`` is a due time of this plan; give the plan's own.

    The plan may have changed while the phone had no signal: a due time the plan had
    when the phone started counts too."""
    assert body.due_at is not None
    plan = await session.scalar(
        select(Plan).where(
            Plan.id == body.plan_id, Plan.organisation_id == organisation_id
        )
    )
    if plan is None:
        raise InspectionNotFoundError("Plan")
    periods = (
        await session.scalars(select(PlanPeriod).where(PlanPeriod.plan_id == plan.id))
    ).all()
    began = _plausible(body.client_started_at, body.due_at - EARLY_START, utc_now())
    if began is not None:
        periods = [*periods, *_as_seen(periods, began)]
    found = next(occurrences(periods, body.due_at, body.due_at + _SAME_DUE), None)
    if (
        found is None
        or plan.template_id != body.template_id
        or body.due_at > utc_now() + EARLY_START
    ):
        raise AppValidationError("That plan has no inspection to start at that time")
    return plan, found


def _as_seen(periods: Sequence[PlanPeriod], began: datetime) -> list[PlanPeriod]:
    """The schedule that ran at ``began``, as if nothing had ended it since."""
    return [
        PlanPeriod(starts_at=p.starts_at, ends_at=None, schedule=p.schedule)
        for p in periods
        if p.ends_at is not None
        and p.starts_at <= began
        and began - CLOCK_SLACK < p.ends_at
    ]


async def _shown_version(
    session: AsyncSession,
    template_id: str,
    body: InspectionStart,
    earliest: datetime | None,
) -> TemplateVersion:
    """The version the phone showed, if it was published when the phone started. A
    planned round starts at ``earliest`` or after, whatever its phone says."""
    version = await session.scalar(
        select(TemplateVersion).where(
            TemplateVersion.template_id == template_id,
            TemplateVersion.number == body.template_version,
        )
    )
    if version is None or version.published_at is None:
        raise InspectionConflictError("This template version has not been published")
    retired_at = await session.scalar(
        select(func.min(TemplateVersion.published_at)).where(
            TemplateVersion.template_id == template_id,
            TemplateVersion.published_at > version.published_at,
        )
    )
    now = utc_now()
    began, slack = now, timedelta(0)
    claimed = body.client_started_at
    # A time in the future is no evidence of when the phone started.
    if claimed is not None and claimed <= now + CLOCK_SLACK:
        began, slack = min(claimed, now), CLOCK_SLACK
        if earliest is not None:
            began = max(began, earliest)
    # Whoever shows the current version saw it after it was published, whatever the
    # phone's clock says.
    if retired_at is not None and not (
        version.published_at - slack <= began < retired_at + slack
    ):
        raise await _version_changed(session, template_id, version)
    return version


async def _version_changed(
    session: AsyncSession, template_id: str, shown: TemplateVersion
) -> InspectionConflictError:
    current = await service.version_of(session, template_id, VersionStatus.PUBLISHED)
    assert current is not None  # a retired version has a successor

    def points(version: TemplateVersion) -> set[str]:
        return {c["key"] for s in version.sections for c in s["criteria"]}

    return InspectionConflictError(
        "This version was not published at that time",
        "version_changed",
        version=current.number,
        points_added=len(points(current) - points(shown)),
        points_removed=len(points(shown) - points(current)),
    )


async def started_with(
    session: AsyncSession, organisation_id: str, client_key: str
) -> Inspection | None:
    found: Inspection | None = await session.scalar(
        select(Inspection).where(
            Inspection.organisation_id == organisation_id,
            Inspection.client_key == client_key,
        )
    )
    return found


async def _same_start(
    session: AsyncSession, existing: Inspection, body: InspectionStart
) -> Inspection:
    """The inspection this key made, unless the key now asks for something else."""
    number = await session.scalar(
        select(TemplateVersion.number).where(
            TemplateVersion.id == existing.template_version_id
        )
    )
    same_due = existing.due_at == body.due_at or (
        existing.due_at is not None
        and body.due_at is not None
        and timedelta(0) <= existing.due_at - body.due_at < _SAME_DUE
    )
    asked = (body.template_id, body.template_version, body.plan_id)
    if (existing.template_id, number, existing.plan_id) != asked or not same_due:
        raise InspectionConflictError("This client_key started another inspection")
    return existing


async def start(
    session: AsyncSession,
    organisation_id: str,
    user_id: uuid.UUID,
    body: InspectionStart,
) -> Inspection:
    """The same ``client_key`` again returns the inspection it made."""
    if existing := await started_with(session, organisation_id, body.client_key):
        return await _same_start(session, existing, body)
    template = await service.get_template(session, organisation_id, body.template_id)
    subject = body.subject
    values = body.model_dump(exclude={"subject", "template_version"})
    now = utc_now()
    earliest = None
    if body.plan_id:
        plan, (due, late_after, missed_after) = await _plan_due(
            session, organisation_id, body
        )
        earliest = due - EARLY_START
        values.update(
            due_at=due,
            late_after=late_after,
            missed_after=missed_after,
            location=plan.location or body.location,
        )
    version = await _shown_version(session, template.id, body, earliest)
    inspection = Inspection(
        organisation_id=organisation_id,
        template_version_id=version.id,
        started_by=user_id,
        started_at=now,
        began_at=_plausible(body.client_started_at, earliest, now) or now,
        status=InspectionStatus.IN_PROGRESS.value,
        subject_kind=subject.kind.value if subject else None,
        subject_reference=subject.reference if subject else None,
        subject_name=subject.name if subject else None,
        **values,
    )
    try:
        async with session.begin_nested():
            session.add(inspection)
            await session.flush()
    except IntegrityError as exc:
        # The same key arrived twice at once, or another start took the due time.
        if existing := await started_with(session, organisation_id, body.client_key):
            return await _same_start(session, existing, body)
        taken = await session.scalar(
            select(Inspection).where(
                Inspection.organisation_id == organisation_id,
                Inspection.plan_id == inspection.plan_id,
                Inspection.due_at == inspection.due_at,
            )
        )
        raise InspectionConflictError(
            "That inspection has already been started",
            "already_started",
            inspection_id=taken.id if taken else None,
            started_by=str(taken.started_by) if taken else None,
        ) from exc
    return inspection


def _plausible(
    claimed: datetime | None, earliest: datetime | None, now: datetime
) -> datetime | None:
    """The phone's time, unless it is in the future or before ``earliest``."""
    if claimed is None or claimed > now + CLOCK_SLACK:
        return None
    if earliest is not None and claimed < earliest:
        return None
    return min(claimed, now)


def _evaluate(criterion: Criterion, body: AnswerSend) -> AnswerResult:
    values = (body.number, body.text, body.choice)
    if body.result is AnswerResult.NOT_APPLICABLE:
        if not criterion.allow_not_applicable:
            raise AppValidationError(f"{criterion.key} cannot be not applicable")
        if any(value is not None for value in values) or not body.note:
            raise AppValidationError("Not applicable takes a note saying why, no value")
        return AnswerResult.NOT_APPLICABLE
    if body.result is AnswerResult.NOT_CHECKED:
        if any(value is not None for value in values) or not body.note:
            raise AppValidationError("Not checked takes a note saying why, no value")
        return AnswerResult.NOT_CHECKED
    wanted = {
        AnswerKind.PASS_FAIL: body.result,
        AnswerKind.NUMBER: body.number,
        AnswerKind.TEXT: body.text or None,
        AnswerKind.CHOICE: body.choice,
    }[criterion.kind]
    given = sum(value is not None for value in (*values, body.result))
    if wanted is None or given != 1:
        raise AppValidationError(
            f"{criterion.key} takes a {criterion.kind.value} answer"
        )
    failed = False
    if criterion.kind is AnswerKind.PASS_FAIL:
        failed = body.result is AnswerResult.FAIL
    elif criterion.kind is AnswerKind.NUMBER:
        assert body.number is not None
        failed = (
            criterion.min_value is not None and body.number < criterion.min_value
        ) or (criterion.max_value is not None and body.number > criterion.max_value)
    elif criterion.kind is AnswerKind.CHOICE:
        choice = next((c for c in criterion.choices if c.value == body.choice), None)
        if choice is None:
            raise AppValidationError(f"{criterion.key} has no such choice")
        failed = choice.fails
    return AnswerResult.FAIL if failed else AnswerResult.PASS


#: What an inspector writes or takes a picture of, not what the checklist asks.
_WORDS: dict[str, object] = {
    "text": None,
    "note": None,
    "photo_ids": [],
    "severity_reason": None,
    "immediate_action": None,
    "location": None,
    "latitude": None,
    "longitude": None,
}
#: And of an answer in a small team: who gave it, and how serious they called it.
_WHOSE: dict[str, object] = {"answered_by": None, "severity": None}


def answer_public(
    row: Answer,
    *,
    replaced: bool = False,
    needs_decision: bool = False,
    words: bool = True,
) -> AnswerPublic:
    """``words=False`` leaves out what follows the rule of the subject: for somebody
    else's answer only."""
    return AnswerPublic.model_validate(
        {
            **{
                name: getattr(row, name)
                for name in AnswerPublic.model_fields
                if name not in ("replaced", "needs_decision", "answered_by_name")
            },
            **({} if words else _WORDS | _WHOSE),
            "replaced": replaced,
            "needs_decision": needs_decision,
        }
    )


async def answer(
    session: AsyncSession,
    organisation_id: str,
    inspection_id: str,
    user_id: uuid.UUID,
    body: AnswerSend,
    *,
    sees_persons: bool,
) -> Answer:
    await findings.check_photos(organisation_id, user_id, body.photo_ids)
    inspection = await get_inspection(
        session, organisation_id, inspection_id, lock=True
    )
    said = {"inspection_id": inspection_id, **body.model_dump(mode="json")}
    if not body.seen_faults:
        # As it was hashed before this field came.
        del said["seen_faults"]
    hashes = [hash_request(said)]
    if body.seen_key is None:
        # The same for this one, but its null was hashed for a while: an answer that waited on a phone
        # during the update can have been stored under either.
        del said["seen_key"]
        hashes.insert(0, hash_request(said))
    sent = await session.scalar(
        select(Answer).where(
            Answer.organisation_id == organisation_id,
            Answer.client_key == body.client_key,
        )
    )
    if sent is not None:
        if sent.request_hash not in hashes:
            raise InspectionConflictError("This client_key sent a different answer")
        return sent
    if inspection.status == InspectionStatus.FINISHED.value:
        raise InspectionConflictError("This inspection is finished", "finished")
    criterion = (await _criteria(session, inspection)).get(body.criterion_key)
    if criterion is None:
        raise AppValidationError("The checklist has no such criterion")
    await _check_seen(session, inspection, user_id, body, sees_persons=sees_persons)
    result = _evaluate(criterion, body)
    await _check_fault(session, organisation_id, criterion, result, body)
    row = Answer(
        organisation_id=organisation_id,
        inspection_id=inspection.id,
        request_hash=hashes[0],
        result=result.value,
        photo_ids=await findings.keep_photos(session, organisation_id, body.photo_ids),
        answered_by=user_id,
        received_at=await _arrival(session, inspection.id),
        severity=body.severity.value if body.severity else None,
        **body.model_dump(exclude={"result", "photo_ids", "severity"}),
    )
    session.add(row)
    try:
        await session.flush()
    except IntegrityError as exc:
        # The same key raced to another inspection.
        raise InspectionConflictError("This client_key is already in use") from exc
    if result is AnswerResult.FAIL and not await _is_known(
        session, inspection, criterion, row
    ):
        await _raise_at_once(session, inspection, criterion, row)
    return row


async def _arrival(session: AsyncSession, inspection_id: str) -> datetime:
    """Now, but always after the answers that are there, also when the clock of the
    server was set back: what an answer replaces goes by the order of arrival."""
    last = await session.scalar(
        select(func.max(Answer.received_at)).where(
            Answer.inspection_id == inspection_id
        )
    )
    now = utc_now()
    return now if last is None else max(now, last + timedelta(microseconds=1))


async def _check_seen(
    session: AsyncSession,
    inspection: Inspection,
    user_id: uuid.UUID,
    body: AnswerSend,
    *,
    sees_persons: bool,
) -> None:
    """An old page must not put its answer over one that it never showed, and nobody
    decides about a fault of which they may not read what was said."""
    named: list[Answer] = []
    if body.seen_faults:
        named += await session.scalars(
            select(Answer).where(
                Answer.inspection_id == inspection.id,
                Answer.criterion_key == body.criterion_key,
                Answer.client_key.in_(body.seen_faults),
            )
        )
        if set(body.seen_faults) - {a.client_key for a in named}:
            raise AppValidationError("seen_faults names an answer of another point")
    if body.seen_key is not None:
        current = await current_answers(session, inspection.id)
        there = [a for a in current if a.criterion_key == body.criterion_key]
        if body.seen_key != (there[0].client_key if there else ""):
            raise InspectionConflictError(
                "This point has another answer by now", "newer_answer"
            )
        named += there
    if shows_person(inspection, viewer_id=user_id, sees_persons=sees_persons):
        return
    if any(
        a.result == AnswerResult.FAIL.value and a.answered_by != user_id for a in named
    ):
        raise InspectionConflictError(
            "Somebody who may read this fault has to decide about it", "fault_withheld"
        )


async def _check_fault(
    session: AsyncSession,
    organisation_id: str,
    criterion: Criterion,
    result: AnswerResult,
    body: AnswerSend,
) -> None:
    extras = (body.severity, body.immediate_action, body.location, body.latitude)
    if result is not AnswerResult.FAIL:
        if (
            body.raise_now
            or body.known_finding_id
            or any(v is not None for v in extras)
        ):
            raise AppValidationError("Only a failing answer describes a fault")
        return
    if (
        body.severity is not None
        and criterion.severity is not None
        and _below(body.severity, criterion.severity)
        and body.severity_reason is None
    ):
        raise AppValidationError(
            f"A level below {criterion.severity.value} needs severity_reason"
        )
    if body.known_finding_id is not None:
        await findings.get_finding(session, organisation_id, body.known_finding_id)


def _below(one: Severity, other: Severity) -> bool:
    order = list(Severity)
    return order.index(one) < order.index(other)


def _level(criterion: Criterion, row: Answer) -> Severity:
    if row.severity is not None:
        return Severity(row.severity)
    return criterion.severity or Severity.MEDIUM


async def _finding_of(
    session: AsyncSession, inspection_id: str, criterion: Criterion, row: Answer
) -> Finding | None:
    """The finding of this point in this round that speaks for the answer, locked:
    a photo or level that somebody else adds meanwhile stays."""
    found: Finding | None = await session.scalar(
        select(Finding)
        .where(
            Finding.inspection_id == inspection_id,
            Finding.criterion_key == row.criterion_key,
            # Closed after the answer arrived: this very fault was looked at.
            or_(
                _speaks_for(_level(criterion, row)),
                Finding.closed_at >= row.received_at,
            ),
        )
        # An unsolved one first; there is at most one.
        .order_by(Finding.closed_at.desc().nulls_first(), Finding.id)
        .limit(1)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return found


def _speaks_for(level: Severity) -> ColumnElement[bool]:
    """A solved finding speaks for no fault, an accepted one only for a fault that is
    no worse."""
    return or_(
        Finding.status.in_(findings.UNSOLVED),
        and_(
            Finding.status == FindingStatus.ACCEPTED.value,
            Finding.severity.in_([s.value for s in Severity if not _below(s, level)]),
        ),
    )


def _same_round(inspection: Inspection) -> tuple[ColumnElement[bool], ...]:
    """Another inspection with the same checklist of the same thing in the same place.

    A place is known by its location. Any other subject without a reference could be
    any one of its kind, so no earlier round is about the same one."""
    if (
        inspection.subject_kind not in (None, SubjectKind.PLACE.value)
        and not inspection.subject_reference
    ):
        return (false(),)
    return (
        Inspection.template_id == inspection.template_id,
        Inspection.id != inspection.id,
        Inspection.location.is_not_distinct_from(inspection.location),
        Inspection.subject_kind.is_not_distinct_from(inspection.subject_kind),
        Inspection.subject_reference.is_not_distinct_from(inspection.subject_reference),
    )


async def _is_known(
    session: AsyncSession, inspection: Inspection, criterion: Criterion, row: Answer
) -> bool:
    """Whether the finding the answer names still speaks for this fault: one of the
    same point in an earlier round. A phone without signal can name one that was
    closed meanwhile."""
    if row.known_finding_id is None:
        return False
    found = await session.scalar(
        select(Finding.id)
        .join(Inspection, Inspection.id == Finding.inspection_id)
        .where(
            Finding.id == row.known_finding_id,
            Finding.organisation_id == inspection.organisation_id,
            Finding.criterion_key == row.criterion_key,
            _speaks_for(_level(criterion, row)),
            *_same_round(inspection),
        )
    )
    return found is not None


def _add_finding(
    session: AsyncSession,
    inspection: Inspection,
    criterion: Criterion,
    row: Answer,
) -> None:
    level = _level(criterion, row)
    finding = Finding(
        organisation_id=inspection.organisation_id,
        inspection_id=inspection.id,
        criterion_key=criterion.key,
        title=criterion.fault_label or criterion.label,
        description=row.note or "",
        severity=level.value,
        location=row.location or inspection.location,
        latitude=row.latitude if row.latitude is not None else inspection.latitude,
        longitude=row.longitude if row.longitude is not None else inspection.longitude,
        immediate_action=row.immediate_action,
        photo_ids=row.photo_ids,
        status=FindingStatus.OPEN.value,
        raised_by=row.answered_by,
    )
    if criterion.severity is not None and _below(level, criterion.severity):
        finding.severity_lowered_from = criterion.severity.value
        finding.severity_lowered_by = row.answered_by
        finding.severity_lowered_at = utc_now()
        finding.severity_lower_reason = row.severity_reason
    session.add(finding)


def _add_photos(finding: Finding, photo_ids: list[str]) -> None:
    # Every answer keeps its own photos; the finding shows the first ones.
    merged = dict.fromkeys([*finding.photo_ids, *photo_ids])
    finding.photo_ids = list(merged)[:MAX_PHOTOS]


async def _raise_at_once(
    session: AsyncSession,
    inspection: Inspection,
    criterion: Criterion,
    row: Answer,
) -> None:
    """An urgent fault does not wait for the signature. One unsolved finding a point."""
    existing = await _finding_of(session, inspection.id, criterion, row)
    if existing is not None:
        if existing.status not in findings.UNSOLVED:
            return
        before = findings.ordered(existing)
        _add_photos(existing, row.photo_ids)
        level = _level(criterion, row)
        if _below(Severity(existing.severity), level):
            existing.severity = level.value
        await findings.changed(session, existing, before, row.answered_by)
    elif row.raise_now or _level(criterion, row) is Severity.CRITICAL:
        _add_finding(session, inspection, criterion, row)
    await session.flush()


async def current_answers(
    session: AsyncSession, inspection_id: str
) -> Sequence[Answer]:
    return (
        await session.scalars(
            select(Answer)
            .where(Answer.inspection_id == inspection_id, STANDS)
            .distinct(Answer.criterion_key)
            .order_by(
                Answer.criterion_key,
                ANSWERED.desc(),
                Answer.received_at.desc(),
            )
        )
    ).all()


async def undecided(
    session: AsyncSession, inspection_id: str, current: Sequence[Answer]
) -> list[Answer]:
    """The faults behind the ``current`` answers that nobody who saw them answered."""
    counted = {a.id for a in current}
    faults = await session.scalars(
        select(Answer)
        .where(Answer.inspection_id == inspection_id, UNANSWERED_FAULT)
        .order_by(Answer.received_at)
    )
    return [fault for fault in faults if fault.id not in counted]


async def sent_public(session: AsyncSession, row: Answer) -> AnswerPublic:
    """An answer just sent, with what became of it."""
    current = await current_answers(session, row.inspection_id)
    open_faults = await undecided(session, row.inspection_id, current)
    return answer_public(
        row,
        replaced=row.id not in {a.id for a in current},
        needs_decision=row.id in {a.id for a in open_faults},
    )


async def set_paused(
    session: AsyncSession, organisation_id: str, inspection_id: str, paused: bool
) -> None:
    inspection = await get_inspection(
        session, organisation_id, inspection_id, lock=True
    )
    target = InspectionStatus.PAUSED if paused else InspectionStatus.IN_PROGRESS
    if inspection.status != target.value:
        move_inspection(inspection, target)
        await session.flush()


def _missing(
    criteria: dict[str, Criterion], given: dict[str, Answer]
) -> list[tuple[str, str]]:
    missing = []
    for key, criterion in criteria.items():
        row = given.get(key)
        if row is None:
            if criterion.required:
                missing.append((key, "answer"))
            continue
        if row.result in _NOT_JUDGED:
            continue
        for evidence, present, what in (
            (criterion.require_photo, bool(row.photo_ids), "photo"),
            (criterion.require_note, bool(row.note), "note"),
        ):
            needed = evidence is Evidence.ALWAYS or (
                evidence is Evidence.ON_FAIL and row.result == AnswerResult.FAIL.value
            )
            if needed and not present:
                missing.append((key, what))
    return missing


async def finish(
    session: AsyncSession,
    organisation_id: str,
    inspection_id: str,
    user_id: uuid.UUID,
    signature_name: str,
    answer_keys: Sequence[str],
    client_finished_at: datetime | None = None,
) -> None:
    """Sign and lock; each failed criterion becomes a finding. Again is a no-op.

    With no failure but a point not checked, the inspection has no result."""
    # The signature is a name: the account comes before the row, as in its deletion.
    await grants.refuse_deleted_account(session, user_id)
    inspection = await get_inspection(
        session, organisation_id, inspection_id, lock=True
    )
    if inspection.status == InspectionStatus.FINISHED.value:
        return
    criteria = await _criteria(session, inspection)
    current = await current_answers(session, inspection.id)
    given = {a.criterion_key: a for a in current}
    if {a.client_key for a in given.values()} != set(answer_keys):
        raise InspectionConflictError(
            "The answers are not the ones that were seen", "answers_changed"
        )
    missing = _missing(criteria, given)
    faults = await undecided(session, inspection.id, current)
    hidden = {fault.criterion_key for fault in faults}
    missing += [(key, "decision") for key in criteria if key in hidden]
    if missing:
        raise InspectionConflictError(
            f"Still needed: {', '.join(f'{k} ({w})' for k, w in missing)}",
            "still_needed",
            needed=[{"criterion_key": k, "needs": w} for k, w in missing],
        )
    failed = [
        key
        for key in criteria
        if key in given and given[key].result == AnswerResult.FAIL.value
    ]
    move_inspection(inspection, InspectionStatus.FINISHED)
    inspection.finished_by = user_id
    now = utc_now()
    inspection.finished_at = now
    inspection.client_finished_at = client_finished_at
    inspection.ended_at = (
        _plausible(client_finished_at, inspection.began_at, now) or now
    )
    inspection.signature_name = signature_name
    results = [row.result for row in given.values()]
    inspection.not_answered = len(criteria) - len(results)
    inspection.not_applicable = results.count(AnswerResult.NOT_APPLICABLE.value)
    inspection.not_checked = results.count(AnswerResult.NOT_CHECKED.value)
    inspection.failed_count = len(failed)
    judged = any(result not in _NOT_JUDGED for result in results)
    if failed:
        inspection.passed = False
    else:
        inspection.passed = True if judged and not inspection.not_checked else None
    for key in failed:
        row = given[key]
        existing = await _finding_of(session, inspection.id, criteria[key], row)
        if existing is not None:
            if existing.status in findings.UNSOLVED:
                before = findings.ordered(existing)
                _add_photos(existing, row.photo_ids)
                await findings.changed(session, existing, before, row.answered_by)
        elif not await _is_known(session, inspection, criteria[key], row):
            _add_finding(session, inspection, criteria[key], row)
    await session.flush()


async def add_correction(
    session: AsyncSession,
    organisation_id: str,
    inspection_id: str,
    user_id: uuid.UUID,
    body: CorrectionCreate,
) -> Correction:
    inspection = await get_inspection(
        session, organisation_id, inspection_id, lock=True
    )
    sent: Correction | None = await session.scalar(
        select(Correction).where(
            Correction.organisation_id == organisation_id,
            Correction.client_key == body.client_key,
        )
    )
    if sent is not None:
        same = (sent.inspection_id, sent.criterion_key, sent.text)
        if same != (inspection.id, body.criterion_key, body.text):
            raise InspectionConflictError("This client_key sent another correction")
        return sent
    if inspection.status != InspectionStatus.FINISHED.value:
        raise InspectionConflictError("Only a finished inspection takes a correction")
    if body.criterion_key is not None and body.criterion_key not in (
        await _criteria(session, inspection)
    ):
        raise AppValidationError("The checklist has no such criterion")
    row = Correction(
        organisation_id=organisation_id,
        inspection_id=inspection.id,
        criterion_key=body.criterion_key,
        client_key=body.client_key,
        text=body.text,
        created_by=user_id,
    )
    session.add(row)
    await session.flush()
    return row


def correction_public(row: Correction, *, words: bool = True) -> CorrectionPublic:
    values = {
        name: getattr(row, name)
        for name in CorrectionPublic.model_fields
        if name != "created_by_name"
    }
    return CorrectionPublic.model_validate(values if words else {**values, "text": ""})


def public(
    inspection: Inspection,
    template_name: str,
    version: int,
    *,
    viewer_id: uuid.UUID,
    sees_persons: bool,
) -> InspectionPublic:
    subject = None
    shown = shows_person(inspection, viewer_id=viewer_id, sees_persons=sees_persons)
    if inspection.subject_kind is not None:
        subject = Subject(
            kind=SubjectKind(inspection.subject_kind),
            reference=inspection.subject_reference if shown else None,
            name=inspection.subject_name if shown else None,
        )
    result = None
    if inspection.passed is not None:
        result = AnswerResult.PASS if inspection.passed else AnswerResult.FAIL
    computed = {
        "subject",
        "result",
        "template_name",
        "version",
        "received_late",
        "started_by_name",
        "finished_by_name",
    }
    return InspectionPublic.model_validate(
        {
            **{
                name: getattr(inspection, name)
                for name in InspectionPublic.model_fields
                if name not in computed
            },
            # Where one person works can say who it is.
            **({} if shown else dict.fromkeys(("location", "latitude", "longitude"))),
            "subject": subject,
            "result": result,
            "template_name": template_name,
            "version": version,
            "received_late": _received_late(inspection),
        }
    )


def _received_late(inspection: Inspection) -> bool:
    late = inspection.late_after
    return bool(
        late
        and inspection.finished_at
        and inspection.ended_at
        and inspection.ended_at <= late < inspection.finished_at
    )


def _listing() -> Select[tuple[Inspection, str, int]]:
    return (
        select(Inspection, Template.name, TemplateVersion.number)
        .join(Template, Template.id == Inspection.template_id)
        .join(TemplateVersion, TemplateVersion.id == Inspection.template_version_id)
    )


async def detail(
    session: AsyncSession,
    organisation_id: str,
    inspection_id: str,
    *,
    viewer_id: uuid.UUID,
    sees_persons: bool,
    sees_orders: bool,
    may_check: bool = False,
) -> InspectionDetail:
    inspection = await get_inspection(session, organisation_id, inspection_id)
    _, name, version = (
        await session.execute(_listing().where(Inspection.id == inspection.id))
    ).one()
    raised = (
        await session.scalars(
            select(Finding)
            .where(
                Finding.inspection_id == inspection.id,
                readable(viewer_id=viewer_id, sees_persons=sees_persons),
            )
            .order_by(Finding.raised_at, Finding.id)
        )
    ).all()
    corrections = await session.scalars(
        select(Correction)
        .where(Correction.inspection_id == inspection.id)
        .order_by(Correction.created_at, Correction.id)
    )
    answers = await current_answers(session, inspection.id)
    replaced = await session.scalars(
        select(Answer)
        .where(
            Answer.inspection_id == inspection.id,
            Answer.id.not_in([a.id for a in answers]),
        )
        .order_by(Answer.criterion_key, ANSWERED, Answer.received_at)
    )
    faults = {a.id for a in await undecided(session, inspection.id, answers)}
    shown = shows_person(inspection, viewer_id=viewer_id, sees_persons=sees_persons)

    def reads(row: Answer) -> bool:
        return shown or row.answered_by == viewer_id

    return InspectionDetail(
        **public(
            inspection, name, version, viewer_id=viewer_id, sees_persons=sees_persons
        ).model_dump(),
        sections=await _sections(session, inspection),
        answers=[answer_public(a, words=reads(a)) for a in answers],
        replaced_answers=[
            answer_public(
                a, replaced=True, needs_decision=a.id in faults, words=reads(a)
            )
            for a in replaced
        ],
        findings=await findings.shown(
            session,
            raised,
            viewer_id=viewer_id,
            sees_persons=sees_persons,
            sees_orders=sees_orders,
            may_check=may_check,
        ),
        corrections=[correction_public(c, words=shown) for c in corrections],
        open_findings=await _open_findings(
            session, inspection, viewer_id=viewer_id, sees_persons=sees_persons
        ),
    )


async def _open_findings(
    session: AsyncSession,
    inspection: Inspection,
    *,
    viewer_id: uuid.UUID,
    sees_persons: bool,
) -> list[OpenFinding]:
    # Whose work was inspected: the faults of earlier rounds are of that person too,
    # so they follow the same rule as the subject.
    if not shows_person(inspection, viewer_id=viewer_id, sees_persons=sees_persons):
        return []
    whose: ColumnElement[bool] = true()
    if not sees_persons:
        whose = or_(
            Inspection.subject_kind.is_distinct_from(SubjectKind.PERSON_WORK.value),
            Inspection.started_by == viewer_id,
        )
    rows = await session.scalars(
        select(Finding)
        .join(Inspection, Inspection.id == Finding.inspection_id)
        .where(
            Finding.organisation_id == inspection.organisation_id,
            whose,
            Finding.status.in_(findings.UNSOLVED),
            Finding.criterion_key.is_not(None),
            *_same_round(inspection),
        )
        .order_by(Finding.raised_at, Finding.id)
        .limit(200)
    )
    return [
        OpenFinding(
            criterion_key=f.criterion_key or "",
            finding_id=f.id,
            title=f.title,
            raised_at=f.raised_at,
            work_order_number=f.work_order_number,
        )
        for f in rows
    ]


async def history(
    session: AsyncSession,
    organisation_id: str,
    *,
    template_id: str | None,
    location: str | None,
    status: InspectionStatus | None,
    subject_kind: SubjectKind | None,
    subject_reference: str | None,
    date_from: date | None,
    date_to: date | None,
    started_by: uuid.UUID | None,
    viewer_id: uuid.UUID,
    sees_persons: bool,
    skip: int,
    limit: int,
) -> tuple[list[InspectionPublic], int]:
    where = [Inspection.organisation_id == organisation_id]
    if template_id is not None:
        where.append(Inspection.template_id == template_id)
    if location is not None:
        where.append(func.lower(Inspection.location) == location.strip().lower())
    if status is not None:
        where.append(Inspection.status == status.value)
    if date_from is not None:
        where.append(Inspection.began_at >= local_to_utc(date_from, time(0), GRENADA))
    if date_to is not None:
        end = local_to_utc(date_to + timedelta(days=1), time(0), GRENADA)
        where.append(Inspection.began_at < end)
    if started_by is not None:
        where.append(Inspection.started_by == started_by)
    if subject_kind is not None:
        where.append(Inspection.subject_kind == subject_kind.value)
    if subject_reference is not None:
        where.append(Inspection.subject_reference == subject_reference.strip())
    if not sees_persons and (
        subject_kind or subject_reference is not None or location is not None
    ):
        # A filter must not tell who another person's inspection was about.
        where.append(
            or_(
                Inspection.subject_kind.is_distinct_from(SubjectKind.PERSON_WORK.value),
                Inspection.started_by == viewer_id,
            )
        )
    count = await session.scalar(
        select(func.count()).select_from(Inspection).where(*where)
    )
    rows = await session.execute(
        _listing()
        .where(*where)
        .order_by(Inspection.started_at.desc(), Inspection.id)
        .offset(skip)
        .limit(limit)
    )
    return [
        public(i, name, version, viewer_id=viewer_id, sees_persons=sees_persons)
        for i, name, version in rows.tuples()
    ], count or 0


async def results_by_criterion(
    session: AsyncSession,
    organisation_id: str,
    template_id: str,
    date_from: date,
    date_to: date,
) -> list[CriterionResult]:
    """Failed of answered per Grenada month; not applicable and not checked are
    left out."""
    await service.get_template(session, organisation_id, template_id)
    if not 0 <= (date_to - date_from).days <= 731:
        raise AppValidationError("Ask for at most two years")
    start_at = local_to_utc(date_from, time(0), GRENADA)
    end_at = local_to_utc(date_to + timedelta(days=1), time(0), GRENADA)
    current = (
        select(
            Answer.inspection_id,
            Answer.criterion_key,
            Answer.result,
            Inspection.finished_at,
        )
        .join(Inspection, Inspection.id == Answer.inspection_id)
        .where(
            Inspection.organisation_id == organisation_id,
            Inspection.template_id == template_id,
            Inspection.status == InspectionStatus.FINISHED.value,
            Inspection.finished_at >= start_at,
            Inspection.finished_at < end_at,
            STANDS,
        )
        .distinct(Answer.inspection_id, Answer.criterion_key)
        .order_by(
            Answer.inspection_id,
            Answer.criterion_key,
            ANSWERED.desc(),
            Answer.received_at.desc(),
        )
        .subquery()
    )
    month = cast(
        func.date_trunc(
            "month",
            func.timezone(
                DEFAULT_TIMEZONE, func.timezone("UTC", current.c.finished_at)
            ),
        ),
        Date,
    ).label("month")
    rows = await session.execute(
        select(
            month,
            current.c.criterion_key,
            func.count().label("answered"),
            func.count()
            .filter(current.c.result == AnswerResult.FAIL.value)
            .label("failed"),
        )
        .where(current.c.result.not_in(_NOT_JUDGED))
        .group_by(month, current.c.criterion_key)
        .order_by(month, current.c.criterion_key)
    )
    return [CriterionResult.model_validate(dict(row)) for row in rows.mappings()]
