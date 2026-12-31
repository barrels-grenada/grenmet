"""Templates, plans and the due lists (#1881). Service functions flush; routers commit."""

import uuid
from collections import defaultdict
from collections.abc import Sequence
from datetime import date, datetime, time, timedelta
from typing import Any

from sqlalchemy import ColumnElement, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names
from src.exceptions import AppValidationError
from src.idempotency import hash_request
from src.organisations import grants
from src.organisations.models import Membership, MembershipStatus
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA, local_to_utc, utc_to_local

from .exceptions import InspectionConflictError, InspectionNotFoundError
from .models import (
    Inspection,
    InspectionStatus,
    Plan,
    PlanFrequency,
    PlanPeriod,
    SubjectKind,
    Template,
    TemplateVersion,
    VersionStatus,
)
from .readers import shows_person
from .schedule import EARLY_START, MAX_CLOSE_MINUTES, occurrences, state_at
from .schemas import (
    AdHocInspection,
    Occurrence,
    OccurrenceState,
    PlanAssignee,
    PlanAssigneeRole,
    PlanCreate,
    PlanPublic,
    PlanUpdate,
    Section,
    TemplateCreate,
    TemplateDetail,
    TemplateDraftUpdate,
    TemplatePublic,
    TemplatePublish,
    Today,
    VersionContent,
)
from .transitions import move_version

MAX_PLANS = 200
MAX_RANGE_DAYS = 62
MAX_STARTED = 500
MAX_PLACES = 100
_INSPECT_KEY = "inspections.inspections.write"
_PLAN_KEY = "inspections.plans.write"


# Templates


async def get_template(
    session: AsyncSession, organisation_id: str, template_id: str, *, lock: bool = False
) -> Template:
    statement = select(Template).where(
        Template.id == template_id, Template.organisation_id == organisation_id
    )
    if lock:
        statement = statement.with_for_update()
    template = await session.scalar(statement)
    if template is None:
        raise InspectionNotFoundError("Template")
    return template


async def version_of(
    session: AsyncSession, template_id: str, status: VersionStatus
) -> TemplateVersion | None:
    version: TemplateVersion | None = await session.scalar(
        select(TemplateVersion).where(
            TemplateVersion.template_id == template_id,
            TemplateVersion.status == status.value,
        )
    )
    return version


def _content(version: TemplateVersion | None) -> VersionContent | None:
    if version is None:
        return None
    return VersionContent(
        version=version.number,
        revision=version.revision,
        sections=[Section.model_validate(s) for s in version.sections],
        published_at=version.published_at,
    )


async def template_detail(
    session: AsyncSession, organisation_id: str, template_id: str
) -> TemplateDetail:
    template = await get_template(session, organisation_id, template_id)
    published = await version_of(session, template.id, VersionStatus.PUBLISHED)
    draft = await version_of(session, template.id, VersionStatus.DRAFT)
    return TemplateDetail(
        id=template.id,
        name=template.name,
        description=template.description,
        published_version=published.number if published else None,
        has_draft=draft is not None,
        published=_content(published),
        draft=_content(draft),
    )


async def list_templates(
    session: AsyncSession, organisation_id: str, *, skip: int, limit: int
) -> tuple[list[TemplatePublic], int]:
    where = Template.organisation_id == organisation_id
    count = await session.scalar(
        select(func.count()).select_from(Template).where(where)
    )
    templates = (
        await session.scalars(
            select(Template)
            .where(where)
            .order_by(Template.name, Template.id)
            .offset(skip)
            .limit(limit)
        )
    ).all()
    rows = await session.execute(
        select(
            TemplateVersion.template_id,
            TemplateVersion.status,
            TemplateVersion.number,
        ).where(
            TemplateVersion.template_id.in_([t.id for t in templates]),
            TemplateVersion.status != VersionStatus.RETIRED.value,
        )
    )
    versions = {(row.template_id, row.status): row.number for row in rows}
    return [
        TemplatePublic(
            id=t.id,
            name=t.name,
            description=t.description,
            published_version=versions.get((t.id, VersionStatus.PUBLISHED.value)),
            has_draft=(t.id, VersionStatus.DRAFT.value) in versions,
        )
        for t in templates
    ], count or 0


async def create_template(
    session: AsyncSession,
    organisation_id: str,
    user_id: uuid.UUID,
    body: TemplateCreate,
) -> str:
    template = Template(
        organisation_id=organisation_id,
        name=body.name,
        description=body.description,
        created_by=user_id,
    )
    session.add(template)
    await session.flush()
    session.add(
        TemplateVersion(
            organisation_id=organisation_id,
            template_id=template.id,
            number=1,
            status=VersionStatus.DRAFT.value,
            sections=[s.model_dump(mode="json") for s in body.sections],
        )
    )
    await session.flush()
    return template.id


def _is_saved(
    template: Template,
    draft: TemplateVersion,
    body: TemplateDraftUpdate,
    sections: list[dict[str, Any]],
) -> bool:
    return (
        draft.sections == sections
        and body.name in (None, template.name)
        and body.description in (None, template.description)
    )


async def save_draft(
    session: AsyncSession,
    organisation_id: str,
    template_id: str,
    body: TemplateDraftUpdate,
) -> None:
    template = await get_template(session, organisation_id, template_id, lock=True)
    sections = [s.model_dump(mode="json") for s in body.sections]
    draft = await version_of(session, template.id, VersionStatus.DRAFT)
    if body.based_on is not None:
        there = draft or await version_of(session, template.id, VersionStatus.PUBLISHED)
        assert there is not None  # a template has a draft or a published version
        if (there.number, there.revision) != (
            body.based_on.version,
            body.based_on.revision,
        ):
            if draft is not None and _is_saved(template, draft, body, sections):
                return  # the same save again, its answer was lost
            raise InspectionConflictError(
                "Somebody else saved this checklist since you opened it",
                "draft_changed",
                version=there.number,
                revision=there.revision,
            )
    if body.name is not None:
        template.name = body.name
    if body.description is not None:
        template.description = body.description
    if draft is None:
        newest = await session.scalar(
            select(func.max(TemplateVersion.number)).where(
                TemplateVersion.template_id == template.id
            )
        )
        session.add(
            TemplateVersion(
                organisation_id=organisation_id,
                template_id=template.id,
                number=(newest or 0) + 1,
                status=VersionStatus.DRAFT.value,
                sections=sections,
            )
        )
    else:
        draft.sections = sections
        draft.revision += 1
    await session.flush()


async def publish(
    session: AsyncSession,
    organisation_id: str,
    template_id: str,
    user_id: uuid.UUID,
    reviewed: TemplatePublish,
) -> None:
    template = await get_template(session, organisation_id, template_id, lock=True)
    draft = await version_of(session, template.id, VersionStatus.DRAFT)
    if draft is None:
        raise InspectionConflictError("There is no draft to publish")
    if (draft.number, draft.revision) != (reviewed.version, reviewed.revision):
        raise InspectionConflictError("The draft has changed since it was reviewed")
    lacking = [
        c.key
        for s in draft.sections
        for c in Section.model_validate(s).criteria
        if c.can_fail and (c.severity is None or c.fault_label is None)
    ]
    if lacking:
        raise AppValidationError(
            f"Give severity and fault_label to: {', '.join(lacking)}"
        )
    old = await version_of(session, template.id, VersionStatus.PUBLISHED)
    if old is not None:
        move_version(old, VersionStatus.RETIRED)
        await session.flush()
    move_version(draft, VersionStatus.PUBLISHED)
    draft.published_by = user_id
    draft.published_at = utc_now()
    await session.flush()


# Plans


async def plan_assignees(
    session: AsyncSession, organisation_id: str
) -> list[PlanAssignee]:
    """The members who may do an inspection, by name."""
    held = await grants.holders(
        session,
        organisation_id=organisation_id,
        permission_keys=[_INSPECT_KEY, _PLAN_KEY],
    )
    people = {user_id: keys for user_id, keys in held.items() if _INSPECT_KEY in keys}
    names = await shown_names.names_of(session, people)
    found = [
        PlanAssignee(
            user_id=user_id,
            name=names.get(user_id),
            role=PlanAssigneeRole.SUPERVISOR
            if _PLAN_KEY in keys
            else PlanAssigneeRole.INSPECTOR,
        )
        for user_id, keys in people.items()
    ]
    return sorted(
        found, key=lambda p: (p.name is None, (p.name or "").casefold(), str(p.user_id))
    )


def plan_public(plan: Plan) -> PlanPublic:
    fields = {
        name: getattr(plan, name)
        for name in PlanPublic.model_fields
        if name != "state_key"
    }
    return PlanPublic.model_validate({**fields, "state_key": hash_request(fields)})


def _schedule(plan: Plan) -> dict[str, object]:
    return {
        "frequency": plan.frequency,
        "times": plan.times,
        "weekdays": plan.weekdays,
        "month_day": plan.month_day,
        "grace_minutes": plan.grace_minutes,
        "close_minutes": plan.close_minutes,
    }


def _check_plan(plan: Plan) -> None:
    if plan.frequency == PlanFrequency.WEEKLY.value and not plan.weekdays:
        raise AppValidationError("A weekly plan needs weekdays")
    if plan.frequency == PlanFrequency.MONTHLY.value and plan.month_day is None:
        raise AppValidationError("A monthly plan needs month_day")
    if plan.close_minutes < plan.grace_minutes:
        raise AppValidationError("close_minutes cannot be less than grace_minutes")


async def _check_assignee(session: AsyncSession, plan: Plan) -> None:
    if plan.assignee_user_id is None:
        return
    member = await session.scalar(
        select(Membership.id).where(
            Membership.organisation_id == plan.organisation_id,
            Membership.user_id == plan.assignee_user_id,
            Membership.status == MembershipStatus.ACTIVE.value,
        )
    )
    if member is None:
        raise AppValidationError("The assignee is not a member of this organisation")


async def create_plan(
    session: AsyncSession, organisation_id: str, body: PlanCreate
) -> Plan:
    template = await get_template(session, organisation_id, body.template_id)
    if await version_of(session, template.id, VersionStatus.PUBLISHED) is None:
        raise InspectionConflictError("This template has not been published")
    # There may be no plans to lock yet. All creators for this organisation take
    # the same transaction lock before counting, including callers without a key.
    await session.execute(
        select(
            func.pg_advisory_xact_lock(
                func.hashtextextended(f"inspections:plan-count:{organisation_id}", 0)
            )
        )
    )
    count = await session.scalar(
        select(func.count())
        .select_from(Plan)
        .where(Plan.organisation_id == organisation_id)
    )
    if (count or 0) >= MAX_PLANS:
        raise InspectionConflictError(f"At most {MAX_PLANS} plans")
    name = (
        body.name
        or ", ".join(filter(None, (template.name, body.location)))[:120].strip()
    )
    now = utc_now()
    plan = Plan(
        organisation_id=organisation_id,
        **body.model_dump(exclude={"frequency", "name"}),
        name=name,
        frequency=body.frequency.value,
        active=True,
        created_at=now,
    )
    _check_plan(plan)
    await _check_assignee(session, plan)
    session.add(plan)
    await session.flush()
    session.add(
        PlanPeriod(
            organisation_id=organisation_id,
            plan_id=plan.id,
            starts_at=now,
            schedule=_schedule(plan),
        )
    )
    await session.flush()
    return plan


async def get_plan(
    session: AsyncSession, organisation_id: str, plan_id: str, *, lock: bool = False
) -> Plan:
    statement = select(Plan).where(
        Plan.id == plan_id, Plan.organisation_id == organisation_id
    )
    if lock:
        statement = statement.with_for_update().execution_options(
            populate_existing=True
        )
    plan = await session.scalar(statement)
    if plan is None:
        raise InspectionNotFoundError("Plan")
    return plan


async def update_plan(
    session: AsyncSession, organisation_id: str, plan_id: str, body: PlanUpdate
) -> Plan:
    plan = await get_plan(session, organisation_id, plan_id, lock=True)
    if body.state_key is not None and body.state_key != plan_public(plan).state_key:
        raise InspectionConflictError("Somebody changed this plan since you opened it")
    before = (_schedule(plan), plan.active)
    assignee = plan.assignee_user_id
    nullable = {"location", "assignee_user_id", "month_day"}
    for field, value in body.model_dump(
        exclude_unset=True, exclude={"state_key"}
    ).items():
        if value is None and field not in nullable:
            continue
        setattr(plan, field, value.value if isinstance(value, PlanFrequency) else value)
    _check_plan(plan)
    # Whoever was named may have left since: that stops no other change, a pause least.
    if plan.assignee_user_id != assignee:
        await _check_assignee(session, plan)
    if (_schedule(plan), plan.active) != before:
        now = utc_now()
        period = await session.scalar(
            select(PlanPeriod).where(
                PlanPeriod.plan_id == plan.id, PlanPeriod.ends_at.is_(None)
            )
        )
        if period is not None:
            period.ends_at = now
        if plan.active:
            session.add(
                PlanPeriod(
                    organisation_id=organisation_id,
                    plan_id=plan.id,
                    starts_at=now,
                    schedule=_schedule(plan),
                )
            )
    await session.flush()
    return plan


async def list_plans(
    session: AsyncSession, organisation_id: str, *, skip: int, limit: int
) -> tuple[list[Plan], int]:
    where = Plan.organisation_id == organisation_id
    count = await session.scalar(select(func.count()).select_from(Plan).where(where))
    rows = await session.scalars(
        select(Plan).where(where).order_by(Plan.name, Plan.id).offset(skip).limit(limit)
    )
    return list(rows), count or 0


# Due, late, missed


def _occurrence(
    plan: Plan,
    template_name: str,
    due: datetime,
    late_after: datetime,
    missed_after: datetime,
    inspection: Inspection | None,
    now: datetime,
) -> Occurrence:
    overdue = missed = unfinished = received_late = False
    if inspection is None:
        state = OccurrenceState(state_at(now, due, late_after, missed_after))
        missed = state is OccurrenceState.MISSED
    else:
        # A phone that started in time and synced late is late, not missed.
        missed = inspection.began_at > missed_after
        if inspection.status == InspectionStatus.FINISHED.value:
            state = OccurrenceState.DONE
            overdue = bool(inspection.ended_at and inspection.ended_at > late_after)
            received_late = bool(
                not overdue
                and inspection.finished_at
                and inspection.finished_at > late_after
            )
        else:
            state = OccurrenceState.UNDER_WAY
            overdue = now > late_after
            unfinished = now > missed_after
    return Occurrence(
        plan_id=plan.id,
        name=plan.name,
        template_id=plan.template_id,
        template_name=template_name,
        location=plan.location,
        assignee_user_id=plan.assignee_user_id,
        due_at=due,
        earliest_start_at=due - EARLY_START,
        late_after=late_after,
        missed_after=missed_after,
        state=state,
        overdue=overdue,
        missed=missed,
        unfinished=unfinished,
        received_late=received_late,
        inspection_id=inspection.id if inspection else None,
    )


async def _started_occurrences(
    session: AsyncSession,
    organisation_id: str,
    *where: ColumnElement[bool],
) -> list[Occurrence]:
    """Occurrences as their inspections keep them, whatever the plan says now."""
    rows = await session.execute(
        select(Inspection, Plan, Template.name)
        .join(Plan, Plan.id == Inspection.plan_id)
        .join(Template, Template.id == Plan.template_id)
        .where(Inspection.organisation_id == organisation_id, *where)
        .order_by(Inspection.due_at.desc())
        .limit(MAX_STARTED)
    )
    now = utc_now()
    found = []
    for inspection, plan, template_name in rows.tuples():
        assert inspection.due_at
        assert inspection.late_after
        assert inspection.missed_after
        found.append(
            _occurrence(
                plan,
                template_name,
                inspection.due_at,
                inspection.late_after,
                inspection.missed_after,
                inspection,
                now,
            )
        )
    return found


def _with_started(
    found: list[Occurrence], started: list[Occurrence]
) -> list[Occurrence]:
    known = {o.inspection_id for o in found if o.inspection_id}
    found = found + [o for o in started if o.inspection_id not in known]
    return sorted(found, key=lambda o: (o.due_at, o.plan_id))


async def _occurrences(
    session: AsyncSession, organisation_id: str, start: datetime, end: datetime
) -> list[Occurrence]:
    """Every occurrence with its due time in ``[start, end)``, oldest first."""
    periods: defaultdict[str, list[PlanPeriod]] = defaultdict(list)
    plans: dict[str, tuple[Plan, str]] = {}
    rows = await session.execute(
        select(Plan, Template.name, PlanPeriod)
        .join(PlanPeriod, PlanPeriod.plan_id == Plan.id)
        .join(Template, Template.id == Plan.template_id)
        .where(
            Plan.organisation_id == organisation_id,
            PlanPeriod.starts_at < end,
            or_(PlanPeriod.ends_at.is_(None), PlanPeriod.ends_at > start),
        )
    )
    for plan, template_name, period in rows.tuples():
        plans[plan.id] = (plan, template_name)
        periods[plan.id].append(period)
    started: dict[tuple[str | None, datetime | None], Inspection] = {
        (i.plan_id, i.due_at): i
        for i in await session.scalars(
            select(Inspection).where(
                Inspection.organisation_id == organisation_id,
                Inspection.due_at >= start,
                Inspection.due_at < end,
            )
        )
    }
    now = utc_now()
    found = [
        _occurrence(
            plan, template_name, due, late, missed, started.get((plan_id, due)), now
        )
        for plan_id, (plan, template_name) in plans.items()
        for due, late, missed in occurrences(periods[plan_id], start, end)
    ]
    # Started ones that no longer match a due time: the plan was paused or moved.
    return _with_started(
        found,
        await _started_occurrences(
            session,
            organisation_id,
            Inspection.due_at >= start,
            Inspection.due_at < end,
        ),
    )


def _midnight(day: date) -> datetime:
    return local_to_utc(day, time(0), GRENADA)


async def today(
    session: AsyncSession,
    organisation_id: str,
    *,
    viewer_id: uuid.UUID,
    sees_persons: bool,
) -> Today:
    """Today's due times, earlier ones still open or missed today, and ad hoc work."""
    day = utc_to_local(utc_now(), GRENADA).date()
    start, end = _midnight(day), _midnight(day + timedelta(days=1))
    found = await _occurrences(
        session, organisation_id, start - timedelta(minutes=MAX_CLOSE_MINUTES), end
    )
    # Whatever its due time, work left open or finished today is on the list.
    worked = await _started_occurrences(
        session,
        organisation_id,
        or_(
            Inspection.status != InspectionStatus.FINISHED.value,
            Inspection.finished_at >= start,
        ),
    )
    ad_hoc = await session.execute(
        select(Inspection, Template.name)
        .join(Template, Template.id == Inspection.template_id)
        .where(
            Inspection.organisation_id == organisation_id,
            Inspection.plan_id.is_(None),
            or_(
                Inspection.status != InspectionStatus.FINISHED.value,
                Inspection.finished_at >= start,
            ),
        )
        .order_by(Inspection.started_at.desc())
        .limit(200)
    )
    return Today(
        day=day,
        occurrences=_with_started(
            [
                o
                for o in found
                if o.due_at >= start
                or o.missed_after >= start
                or o.state is OccurrenceState.UNDER_WAY
            ],
            worked,
        ),
        ad_hoc=[
            AdHocInspection(
                inspection_id=i.id,
                template_id=i.template_id,
                template_name=template_name,
                location=i.location
                if shows_person(i, viewer_id=viewer_id, sees_persons=sees_persons)
                else None,
                state=OccurrenceState.DONE
                if i.status == InspectionStatus.FINISHED.value
                else OccurrenceState.UNDER_WAY,
                started_by=i.started_by,
                started_at=i.started_at,
            )
            for i, template_name in ad_hoc.tuples()
        ],
    )


async def places(session: AsyncSession, organisation_id: str) -> list[str]:
    """Places to suggest: those of the plans, then the ones inspected most often."""
    planned = await session.scalars(
        select(Plan.location)
        .where(Plan.organisation_id == organisation_id, Plan.location.is_not(None))
        .distinct()
        .order_by(Plan.location)
        .limit(MAX_PLACES)
    )
    used = await session.scalars(
        select(Inspection.location)
        .where(
            Inspection.organisation_id == organisation_id,
            Inspection.location.is_not(None),
            # Where one person works is not a place of the organisation.
            Inspection.subject_kind.is_distinct_from(SubjectKind.PERSON_WORK.value),
        )
        .group_by(Inspection.location)
        .order_by(func.count().desc(), Inspection.location)
        .limit(MAX_PLACES)
    )
    names: dict[str, str] = {}
    for name in (*planned, *used):
        if name:
            names.setdefault(name.lower(), name)
    return list(names.values())[:MAX_PLACES]


async def occurrence_list(
    session: AsyncSession,
    organisation_id: str,
    date_from: date,
    date_to: date,
    state: OccurrenceState | None,
    unfinished: bool | None = None,
) -> Sequence[Occurrence]:
    """``state=missed`` also lists what was missed and done later."""
    if not 0 <= (date_to - date_from).days < MAX_RANGE_DAYS:
        raise AppValidationError(f"Ask for 1 to {MAX_RANGE_DAYS} days")
    found = await _occurrences(
        session,
        organisation_id,
        _midnight(date_from),
        _midnight(date_to + timedelta(days=1)),
    )
    return [
        o
        for o in found
        if (
            state is None
            or (o.missed if state is OccurrenceState.MISSED else o.state is state)
        )
        and (unfinished is None or o.unfinished is unfinished)
    ]
