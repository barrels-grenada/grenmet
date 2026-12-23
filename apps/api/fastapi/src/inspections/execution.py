"""An inspection from start to signature, its corrections and history (#1881).

Answers and the finish lock the inspection row, so nothing changes a finished one.
Service functions flush; routers commit.
"""

import uuid
from collections.abc import Sequence
from datetime import date, datetime, time, timedelta

from sqlalchemy import Date, Select, cast, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppValidationError
from src.idempotency import hash_request
from src.utils.datetime import utc_now
from src.utils.timezones import DEFAULT_TIMEZONE, GRENADA, local_to_utc

from . import findings, service
from .exceptions import InspectionConflictError, InspectionNotFoundError
from .models import (
    Answer,
    Correction,
    Finding,
    FindingStatus,
    Inspection,
    InspectionStatus,
    Plan,
    PlanPeriod,
    SubjectKind,
    Template,
    TemplateVersion,
    VersionStatus,
)
from .schedule import occurrences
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
    Section,
    Subject,
)
from .transitions import move_inspection

#: How far ahead of its due time a planned inspection may be started.
EARLY_START = timedelta(hours=12)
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


async def _late_after(
    session: AsyncSession, organisation_id: str, body: InspectionStart
) -> datetime:
    """Refuse unless ``due_at`` is a due time of this plan."""
    assert body.due_at is not None
    plan = await session.scalar(
        select(Plan).where(
            Plan.id == body.plan_id, Plan.organisation_id == organisation_id
        )
    )
    if plan is None:
        raise InspectionNotFoundError("Plan")
    periods = await session.scalars(
        select(PlanPeriod).where(PlanPeriod.plan_id == plan.id)
    )
    found = next(
        occurrences(periods, body.due_at, body.due_at + timedelta(seconds=1)), None
    )
    if (
        found is None
        or plan.template_id != body.template_id
        or body.due_at > utc_now() + EARLY_START
    ):
        raise AppValidationError("That plan has no inspection to start at that time")
    return found[1]


async def start(
    session: AsyncSession,
    organisation_id: str,
    user_id: uuid.UUID,
    body: InspectionStart,
) -> Inspection:
    """The same ``client_key`` again returns the inspection it made."""
    existing = await session.scalar(
        select(Inspection).where(
            Inspection.organisation_id == organisation_id,
            Inspection.client_key == body.client_key,
        )
    )
    if existing is not None:
        if (existing.template_id, existing.plan_id, existing.due_at) != (
            body.template_id,
            body.plan_id,
            body.due_at,
        ):
            raise InspectionConflictError("This client_key started another inspection")
        return existing
    template = await service.get_template(session, organisation_id, body.template_id)
    version = await service.version_of(session, template.id, VersionStatus.PUBLISHED)
    if version is None:
        raise InspectionConflictError("This template has not been published")
    late_after = (
        await _late_after(session, organisation_id, body) if body.plan_id else None
    )
    subject = body.subject
    inspection = Inspection(
        organisation_id=organisation_id,
        template_version_id=version.id,
        started_by=user_id,
        status=InspectionStatus.IN_PROGRESS.value,
        late_after=late_after,
        subject_kind=subject.kind.value if subject else None,
        subject_reference=subject.reference if subject else None,
        subject_name=subject.name if subject else None,
        **body.model_dump(exclude={"subject"}),
    )
    session.add(inspection)
    try:
        await session.flush()
    except IntegrityError as exc:
        raise InspectionConflictError(
            "That inspection has already been started"
        ) from exc
    return inspection


def _evaluate(criterion: Criterion, body: AnswerSend) -> AnswerResult:
    values = (body.number, body.text, body.choice)
    if body.result is AnswerResult.NOT_APPLICABLE:
        if any(value is not None for value in values):
            raise AppValidationError("Not applicable takes no value")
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


def answer_public(row: Answer) -> AnswerPublic:
    return AnswerPublic.model_validate(
        {name: getattr(row, name) for name in AnswerPublic.model_fields}
    )


async def answer(
    session: AsyncSession,
    organisation_id: str,
    inspection_id: str,
    user_id: uuid.UUID,
    body: AnswerSend,
) -> Answer:
    await findings.check_photos(organisation_id, user_id, body.photo_ids)
    inspection = await get_inspection(
        session, organisation_id, inspection_id, lock=True
    )
    request_hash = hash_request(
        {"inspection_id": inspection_id, **body.model_dump(mode="json")}
    )
    sent = await session.scalar(
        select(Answer).where(
            Answer.organisation_id == organisation_id,
            Answer.client_key == body.client_key,
        )
    )
    if sent is not None:
        if sent.request_hash != request_hash:
            raise InspectionConflictError("This client_key sent a different answer")
        return sent
    if inspection.status == InspectionStatus.FINISHED.value:
        raise InspectionConflictError("This inspection is finished")
    criterion = (await _criteria(session, inspection)).get(body.criterion_key)
    if criterion is None:
        raise AppValidationError("The checklist has no such criterion")
    result = _evaluate(criterion, body)
    now = utc_now()
    row = Answer(
        organisation_id=organisation_id,
        inspection_id=inspection.id,
        request_hash=request_hash,
        result=result.value,
        photo_ids=await findings.keep_photos(session, organisation_id, body.photo_ids),
        answered_by=user_id,
        effective_at=min(body.client_time, now),
        received_at=now,
        **body.model_dump(exclude={"result", "photo_ids"}),
    )
    session.add(row)
    try:
        await session.flush()
    except IntegrityError as exc:
        # The same key raced to another inspection.
        raise InspectionConflictError("This client_key is already in use") from exc
    return row


async def current_answers(
    session: AsyncSession, inspection_id: str
) -> Sequence[Answer]:
    return (
        await session.scalars(
            select(Answer)
            .where(Answer.inspection_id == inspection_id)
            .distinct(Answer.criterion_key)
            .order_by(
                Answer.criterion_key,
                Answer.effective_at.desc(),
                Answer.received_at.desc(),
            )
        )
    ).all()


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


def _missing(criteria: dict[str, Criterion], given: dict[str, Answer]) -> list[str]:
    missing = []
    for key, criterion in criteria.items():
        row = given.get(key)
        if row is None:
            if criterion.required:
                missing.append(f"{key} (answer)")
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
                missing.append(f"{key} ({what})")
    return missing


async def finish(
    session: AsyncSession,
    organisation_id: str,
    inspection_id: str,
    user_id: uuid.UUID,
    signature_name: str,
) -> None:
    """Sign and lock; each failed criterion becomes a finding. Again is a no-op.

    With no failure but a point not checked, the inspection has no result."""
    inspection = await get_inspection(
        session, organisation_id, inspection_id, lock=True
    )
    if inspection.status == InspectionStatus.FINISHED.value:
        return
    criteria = await _criteria(session, inspection)
    given = {a.criterion_key: a for a in await current_answers(session, inspection.id)}
    if missing := _missing(criteria, given):
        raise InspectionConflictError(f"Still needed: {', '.join(missing)}")
    failed = [
        key
        for key in criteria
        if key in given and given[key].result == AnswerResult.FAIL.value
    ]
    move_inspection(inspection, InspectionStatus.FINISHED)
    inspection.finished_by = user_id
    inspection.finished_at = utc_now()
    inspection.signature_name = signature_name
    unchecked = any(
        row.result == AnswerResult.NOT_CHECKED.value for row in given.values()
    )
    inspection.passed = False if failed else None if unchecked else True
    for key in failed:
        session.add(
            Finding(
                organisation_id=organisation_id,
                inspection_id=inspection.id,
                criterion_key=key,
                title=criteria[key].label,
                description=given[key].note or "",
                severity=criteria[key].severity.value,
                location=inspection.location,
                latitude=inspection.latitude,
                longitude=inspection.longitude,
                photo_ids=given[key].photo_ids,
                status=FindingStatus.OPEN.value,
                raised_by=user_id,
            )
        )
    await session.flush()


async def add_correction(
    session: AsyncSession,
    organisation_id: str,
    inspection_id: str,
    user_id: uuid.UUID,
    body: CorrectionCreate,
) -> Correction:
    inspection = await get_inspection(session, organisation_id, inspection_id)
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
        text=body.text,
        created_by=user_id,
    )
    session.add(row)
    await session.flush()
    return row


def correction_public(row: Correction) -> CorrectionPublic:
    return CorrectionPublic.model_validate(
        {name: getattr(row, name) for name in CorrectionPublic.model_fields}
    )


def public(
    inspection: Inspection,
    template_name: str,
    version: int,
    *,
    viewer_id: uuid.UUID,
    sees_persons: bool,
) -> InspectionPublic:
    subject = None
    if inspection.subject_kind is not None:
        kind = SubjectKind(inspection.subject_kind)
        shown = (
            kind is not SubjectKind.PERSON_WORK
            or sees_persons
            or inspection.started_by == viewer_id
        )
        subject = Subject(
            kind=kind,
            reference=inspection.subject_reference if shown else None,
            name=inspection.subject_name if shown else None,
        )
    result = None
    if inspection.passed is not None:
        result = AnswerResult.PASS if inspection.passed else AnswerResult.FAIL
    computed = {"subject", "result", "template_name", "version"}
    return InspectionPublic.model_validate(
        {
            **{
                name: getattr(inspection, name)
                for name in InspectionPublic.model_fields
                if name not in computed
            },
            "subject": subject,
            "result": result,
            "template_name": template_name,
            "version": version,
        }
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
) -> InspectionDetail:
    inspection = await get_inspection(session, organisation_id, inspection_id)
    _, name, version = (
        await session.execute(_listing().where(Inspection.id == inspection.id))
    ).one()
    raised = await session.scalars(
        select(Finding)
        .where(Finding.inspection_id == inspection.id)
        .order_by(Finding.raised_at, Finding.id)
    )
    corrections = await session.scalars(
        select(Correction)
        .where(Correction.inspection_id == inspection.id)
        .order_by(Correction.created_at, Correction.id)
    )
    answers = await current_answers(session, inspection.id)
    return InspectionDetail(
        **public(
            inspection, name, version, viewer_id=viewer_id, sees_persons=sees_persons
        ).model_dump(),
        sections=await _sections(session, inspection),
        answers=[answer_public(a) for a in answers],
        findings=[findings.public(f) for f in raised],
        corrections=[correction_public(c) for c in corrections],
    )


async def history(
    session: AsyncSession,
    organisation_id: str,
    *,
    template_id: str | None,
    location: str | None,
    status: InspectionStatus | None,
    subject_kind: SubjectKind | None,
    subject_reference: str | None,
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
    if subject_kind is not None:
        where.append(Inspection.subject_kind == subject_kind.value)
    if subject_reference is not None:
        where.append(Inspection.subject_reference == subject_reference.strip())
    if not sees_persons and (subject_kind or subject_reference is not None):
        # A filter must not tell who another person's inspection was about.
        where.append(
            or_(
                Inspection.subject_kind != SubjectKind.PERSON_WORK.value,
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
        )
        .distinct(Answer.inspection_id, Answer.criterion_key)
        .order_by(
            Answer.inspection_id,
            Answer.criterion_key,
            Answer.effective_at.desc(),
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
