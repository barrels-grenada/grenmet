"""Findings: raise, send to work orders, check, accept (#1881). Flush only."""

import uuid
from collections.abc import Sequence
from datetime import date, timedelta
from typing import Any

from sqlalchemy import case, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events, outbox
from src.exceptions import AppValidationError
from src.idempotency import hash_request
from src.organisations import product_hooks
from src.organisations import service as organisations
from src.storage import uploads
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA, utc_to_local

from .exceptions import (
    InspectionConflictError,
    InspectionNotFoundError,
    InspectionRaiserError,
    InspectionRepairerError,
)
from .messages import (
    DONE_STATUSES,
    FINDING_ACCEPTED_EVENT,
    FINDING_CHANGED_EVENT,
    FINDING_KIND,
    FINDING_SOLVED_EVENT,
    MAX_PHOTOS,
    PRIORITIES,
    REFUSED_STATUS,
    WORK_ORDER_OPEN_TOPIC,
    WORK_ORDERS_APP,
    FindingAccepted,
    FindingChanged,
    FindingSolved,
    WorkOrderOpen,
)
from .models import (
    Finding,
    FindingStatus,
    Inspection,
    Photo,
    Severity,
    SubjectKind,
    TemplateVersion,
    new_id,
)
from .readers import readable
from .schemas import (
    FindingCreate,
    FindingPage,
    FindingPublic,
    FindingUpdate,
    PlaceCount,
    SeverityCounts,
    SolveBefore,
)
from .transitions import move_finding

#: What a work order says instead of the text of a finding of a person's work.
SEE_FINDING = "The details are in the finding, in Inspections."
PHOTO_PURPOSE = "inspection-photo"
NOT_SOLVED_STATUS = "not_solved"
UNSOLVED = (FindingStatus.OPEN.value, FindingStatus.WORK_ORDERED.value)
#: ``Severity`` is declared mildest first; the list shows the worst first.
_RANK = case(
    {s.value: rank for rank, s in enumerate(reversed(Severity))},
    value=Finding.severity,
)
#: Days to solve by severity until the authority decides otherwise.
SOLVE_DAYS = {
    Severity.CRITICAL.value: 1,
    Severity.HIGH.value: 1,
    Severity.MEDIUM.value: 7,
    Severity.LOW.value: 30,
}


def _raised_on(finding: Finding) -> date:
    return utc_to_local(finding.raised_at, GRENADA).date()


def due_date(finding: Finding) -> date:
    return finding.solve_before or _raised_on(finding) + timedelta(
        days=SOLVE_DAYS[finding.severity]
    )


def _choose_due_date(finding: Finding, body: SolveBefore, raised_on: date) -> None:
    if body.solve_within_days is not None:
        finding.solve_before = raised_on + timedelta(days=body.solve_within_days)
    elif body.solve_before is not None:
        if body.solve_before < raised_on:
            raise AppValidationError("solve_before is before the finding was raised")
        finding.solve_before = body.solve_before


def nobody_has_the_order(finding: Finding) -> None:
    finding.work_order_assigned_to = None
    finding.work_order_team = None


async def check_photos(
    organisation_id: str, user_id: uuid.UUID, photo_ids: Sequence[uuid.UUID]
) -> None:
    """Call before taking a row lock: it opens its own connection."""
    if not await uploads.files_are_usable(
        photo_ids,
        organisation_id=organisation_id,
        purpose=PHOTO_PURPOSE,
        uploader_id=user_id,
    ):
        raise AppValidationError("A photo is not your finished inspection upload")


async def keep_photos(
    session: AsyncSession, organisation_id: str, photo_ids: Sequence[uuid.UUID]
) -> list[str]:
    for file_id in photo_ids:
        await session.execute(
            pg_insert(Photo)
            .values(organisation_id=organisation_id, file_id=file_id)
            .on_conflict_do_nothing()
        )
    return [str(file_id) for file_id in photo_ids]


#: What a person who checks looks at. Who has the order is left out: not everybody may
#: read that, and its version rises with it.
_CHECKED = (
    "status",
    "severity",
    "title",
    "description",
    "location",
    "immediate_action",
    "photo_ids",
    "work_order_request_id",
    "work_order_requests",
    "work_order_unheard_id",
    "work_order_status",
    "work_order_reason",
    "work_order_version",
    "work_order_repaired_by",
)


def state_key(finding: Finding) -> str:
    """One word for how the finding stands, to tell whether a person saw it so."""
    shown = {name: getattr(finding, name) for name in _CHECKED}
    if finding.previous_order_version is not None:
        shown["previous_order_version"] = finding.previous_order_version
    return hash_request(shown)


def _as_seen(finding: Finding, seen: str | None) -> None:
    """Call with the row locked. Two people can check from pages of different age."""
    if seen is not None and seen != state_key(finding):
        raise InspectionConflictError(
            "The finding changed since you looked at it", "finding_changed"
        )


def public(finding: Finding) -> FindingPublic:
    until = finding.closed_at or utc_now()
    computed = (
        "age_days",
        "awaiting_check",
        "can_solve",
        "can_mark_not_solved",
        "solve_before",
        "raised_by_name",
        "closed_by_name",
        "work_order_repaired_by_name",
        "work_order_assigned_to_name",
        "work_order_taken",
        "closed_by_repairer",
        "state_key",
    )
    solved = finding.status == FindingStatus.SOLVED.value
    return FindingPublic.model_validate(
        {
            **{
                name: getattr(finding, name)
                for name in FindingPublic.model_fields
                if name not in computed
            },
            "age_days": max((until - finding.raised_at).days, 0),
            "solve_before": due_date(finding),
            "state_key": state_key(finding),
            "awaiting_check": finding.status == FindingStatus.WORK_ORDERED.value
            and finding.work_order_status in DONE_STATUSES,
            "work_order_taken": finding.work_order_assigned_to is not None
            or finding.work_order_team is not None,
            "closed_by_repairer": solved
            and finding.closed_by is not None
            and finding.closed_by == finding.work_order_repaired_by,
        }
    )


async def shown(
    session: AsyncSession,
    rows: Sequence[Finding],
    *,
    viewer_id: uuid.UUID,
    sees_persons: bool,
    sees_orders: bool,
    may_check: bool = False,
) -> list[FindingPublic]:
    """Findings the viewer may read, each with the photos that open for them
    (``holds.py``): of a person's work, whoever only raised it sees their own. Who has
    the order is for whoever may read work orders; others see that somebody has it."""
    found = [public(row) for row in rows]
    if may_check and rows:
        orders_on = await organisations.is_app_enabled(
            session, organisation_id=rows[0].organisation_id, app_key=WORK_ORDERS_APP
        )
        worked = await product_hooks.did_unnamed_work(
            session,
            rows[0].organisation_id,
            FINDING_KIND,
            [r.id for r in rows if r.work_order_requests and r.status in UNSOLVED],
            viewer_id,
        )
        for row, shown_row in zip(rows, found, strict=True):
            not_done = _order_not_done(row)
            waiting = not_done or row.work_order_unheard_id is not None
            shown_row.can_solve = (
                row.status in UNSOLVED
                and not (waiting and orders_on)
                and viewer_id != row.work_order_repaired_by
                and row.id not in worked
                and not (not_done and viewer_id == row.work_order_assigned_to)
            )
            shown_row.can_mark_not_solved = (
                row.status == FindingStatus.WORK_ORDERED.value
                and (row.work_order_id is None or not not_done)
            )
    if not sees_orders:
        for shown_row in found:
            shown_row.work_order_assigned_to = None
            shown_row.work_order_team = None
    if sees_persons or not found:
        return found
    others = set(
        await session.scalars(
            select(Finding.id)
            .join(Inspection, Inspection.id == Finding.inspection_id)
            .where(
                Finding.id.in_([row.id for row in rows]),
                Inspection.subject_kind == SubjectKind.PERSON_WORK.value,
                Inspection.started_by != viewer_id,
            )
        )
    )
    held = [row for row in found if row.id in others and row.photo_ids]
    if held:
        photos = {uuid.UUID(photo) for row in held for photo in row.photo_ids}
        own = await uploads.uploaded_by(session, viewer_id, photos)
        for hidden in held:
            hidden.photo_ids = [p for p in hidden.photo_ids if uuid.UUID(p) in own]
    return found


async def get_readable(
    session: AsyncSession,
    organisation_id: str,
    finding_id: str,
    *,
    viewer_id: uuid.UUID,
    sees_persons: bool,
) -> Finding:
    finding = await session.scalar(
        select(Finding).where(
            Finding.id == finding_id,
            Finding.organisation_id == organisation_id,
            readable(viewer_id=viewer_id, sees_persons=sees_persons),
        )
    )
    if finding is None:
        raise InspectionNotFoundError("Finding")
    return finding


async def get_finding(
    session: AsyncSession, organisation_id: str, finding_id: str, *, lock: bool = False
) -> Finding:
    statement = select(Finding).where(
        Finding.id == finding_id, Finding.organisation_id == organisation_id
    )
    if lock:
        # A row this session read before the lock must be read again: what somebody
        # saved meanwhile would stay unseen.
        statement = statement.with_for_update().execution_options(
            populate_existing=True
        )
    finding = await session.scalar(statement)
    if finding is None:
        raise InspectionNotFoundError("Finding")
    return finding


async def _raised_with(
    session: AsyncSession, organisation_id: str, client_key: str, request_hash: str
) -> Finding | None:
    finding: Finding | None = await session.scalar(
        select(Finding).where(
            Finding.organisation_id == organisation_id,
            Finding.client_key == client_key,
        )
    )
    if finding is not None and finding.request_hash != request_hash:
        raise InspectionConflictError("This client_key raised another finding")
    return finding


async def create(
    session: AsyncSession,
    organisation_id: str,
    user_id: uuid.UUID,
    body: FindingCreate,
) -> Finding:
    """The same ``client_key`` again returns the finding it raised."""
    request_hash = hash_request(body.model_dump(mode="json"))
    sent = (session, organisation_id, body.client_key, request_hash)
    if existing := await _raised_with(*sent):
        return existing
    await check_photos(organisation_id, user_id, body.photo_ids)
    if body.inspection_id is not None:
        found = await session.scalar(
            select(Inspection.id).where(
                Inspection.id == body.inspection_id,
                Inspection.organisation_id == organisation_id,
            )
        )
        if found is None:
            raise InspectionNotFoundError()
    finding = Finding(
        organisation_id=organisation_id,
        raised_by=user_id,
        photo_ids=await keep_photos(session, organisation_id, body.photo_ids),
        severity=body.severity.value,
        status=FindingStatus.OPEN.value,
        raised_at=utc_now(),
        request_hash=request_hash,
        **body.model_dump(
            exclude={"photo_ids", "severity", "solve_before", "solve_within_days"}
        ),
    )
    _choose_due_date(finding, body, _raised_on(finding))
    try:
        async with session.begin_nested():
            session.add(finding)
            await session.flush()
    except IntegrityError as exc:
        if existing := await _raised_with(*sent):
            return existing
        raise InspectionConflictError("This client_key is already in use") from exc
    return finding


def _lower(
    finding: Finding, severity: Severity, user_id: uuid.UUID, reason: str | None
) -> None:
    """A severity is lowered only with a reason, and who did it is kept."""
    order = list(Severity)
    if order.index(severity) >= order.index(Severity(finding.severity)):
        return
    if reason is None:
        raise AppValidationError("Lowering the severity needs severity_reason")
    finding.severity_lowered_from = finding.severity
    finding.severity_lowered_by = user_id
    finding.severity_lowered_at = utc_now()
    finding.severity_lower_reason = reason


async def update(
    session: AsyncSession,
    organisation_id: str,
    finding_id: str,
    user_id: uuid.UUID,
    body: FindingUpdate,
) -> Finding:
    if body.photo_ids:
        await check_photos(organisation_id, user_id, body.photo_ids)
    finding = await get_finding(session, organisation_id, finding_id, lock=True)
    if finding.status not in UNSOLVED:
        raise InspectionConflictError(f"A {finding.status} finding cannot change")
    before = ordered(finding)
    if body.photo_ids:
        added = await keep_photos(session, organisation_id, body.photo_ids)
        merged = list(dict.fromkeys([*finding.photo_ids, *added]))
        if len(merged) > MAX_PHOTOS:
            raise AppValidationError(f"A finding holds at most {MAX_PHOTOS} photos")
        finding.photo_ids = merged
    if body.severity is not None:
        _lower(finding, body.severity, user_id, body.severity_reason)
    changes = body.model_dump(
        exclude_unset=True,
        exclude={"solve_before", "solve_within_days", "severity_reason", "photo_ids"},
        mode="json",
    )
    _choose_due_date(finding, body, _raised_on(finding))
    for field, value in changes.items():
        if value is not None:
            setattr(finding, field, value)
    await changed(session, finding, before, user_id)
    return finding


def ordered(finding: Finding) -> tuple[str, date, list[str]]:
    """What the order of a finding follows. Take it before a change, with the finding
    locked, and give it to ``changed`` after."""
    return finding.severity, due_date(finding), finding.photo_ids


async def changed(
    session: AsyncSession,
    finding: Finding,
    before: tuple[str, date, list[str]],
    user_id: uuid.UUID,
) -> None:
    """Save a change and tell the order, if there is one and it follows what changed."""
    tell = finding.work_order_requests > 0 and ordered(finding) != before
    if tell:
        finding.work_order_changes += 1
    await session.flush()
    if tell:
        await tell_the_order(session, finding, changed_by=user_id)


async def tell_the_order(
    session: AsyncSession,
    finding: Finding,
    *,
    changed_by: uuid.UUID | None = None,
    again: str | None = None,
) -> None:
    """Say how the finding stands. ``again`` names the news of the order that asks for
    it once more: it was not there, or closed, when the finding changed."""
    of_a_person = await _person_work_label(session, finding) is not None
    key = f"{finding.id}:{finding.work_order_changes}"
    await integration_events.publish(
        session,
        publisher="inspections",
        event=FINDING_CHANGED_EVENT,
        organisation_id=finding.organisation_id,
        key=f"{key}:{again}" if again else key,
        data=FindingChanged(
            organisation_id=finding.organisation_id,
            finding_id=finding.id,
            number=finding.work_order_changes,
            priority=PRIORITIES[finding.severity],
            solve_before=due_date(finding).isoformat(),
            photo_ids=[] if of_a_person else finding.photo_ids,
            changed_by=None if of_a_person else changed_by,
        ),
    )


async def tell_accepted(
    session: AsyncSession, finding: Finding, *, again: str | None = None
) -> None:
    """Tell whoever has the order that the fault was accepted. ``again`` is as in
    ``tell_the_order``."""
    assert finding.closed_by is not None  # an accepted finding
    await integration_events.publish(
        session,
        publisher="inspections",
        event=FINDING_ACCEPTED_EVENT,
        organisation_id=finding.organisation_id,
        key=f"{finding.id}:{again}" if again else finding.id,
        data=FindingAccepted(
            organisation_id=finding.organisation_id,
            finding_id=finding.id,
            accepted_by=finding.closed_by,
        ),
    )


async def tell_solved(
    session: AsyncSession, finding: Finding, *, again: str | None = None
) -> None:
    """Tell the order that the fault was checked and is solved. ``again`` is as in
    ``tell_the_order``."""
    assert finding.closed_by is not None  # a solved finding
    await integration_events.publish(
        session,
        publisher="inspections",
        event=FINDING_SOLVED_EVENT,
        organisation_id=finding.organisation_id,
        key=f"{finding.id}:{again}" if again else finding.id,
        data=FindingSolved(
            organisation_id=finding.organisation_id,
            finding_id=finding.id,
            order_id=finding.work_order_id,
            request_id=finding.work_order_request_id,
            # A replay records the check. Only the original can close the exact
            # version the checker saw.
            order_version=finding.work_order_version if again is None else None,
            solved_by=finding.closed_by,
        ),
    )


async def _person_work_label(session: AsyncSession, finding: Finding) -> str | None:
    """For a finding of a person's work, the checklist's own name of the fault."""
    sections: list[dict[str, Any]] | None = await session.scalar(
        select(TemplateVersion.sections)
        .join(Inspection, Inspection.template_version_id == TemplateVersion.id)
        .where(
            Inspection.id == finding.inspection_id,
            Inspection.subject_kind == SubjectKind.PERSON_WORK.value,
        )
    )
    if sections is None:
        return None
    for criterion in (c for s in sections for c in s["criteria"]):
        if criterion["key"] == finding.criterion_key:
            return str(criterion.get("fault_label") or criterion["label"])
    return "Finding of an inspection"


async def order_work(
    session: AsyncSession, organisation_id: str, finding_id: str
) -> Finding:
    """Ask for a work order. Asking again changes and sends nothing."""
    finding = await get_finding(session, organisation_id, finding_id, lock=True)
    if finding.status == FindingStatus.WORK_ORDERED.value:
        return finding
    if not await organisations.is_app_enabled(
        session, organisation_id=organisation_id, app_key=WORK_ORDERS_APP
    ):
        finding.work_order_status = REFUSED_STATUS
        finding.work_order_reason = "Work orders are not on for this organisation"
        await session.flush()
        return finding
    not_solved_note = (
        finding.work_order_reason
        if finding.work_order_status == NOT_SOLVED_STATUS
        else None
    )
    move_finding(finding, FindingStatus.WORK_ORDERED)
    # A new request: nothing said about an earlier one counts any more.
    request_id = new_id("wor")
    finding.work_order_request_id = request_id
    finding.work_order_requests += 1
    finding.work_order_unheard_id = None
    finding.work_order_id = None
    finding.work_order_number = None
    finding.work_order_status = None
    finding.work_order_reason = None
    finding.work_order_version = None
    nobody_has_the_order(finding)
    title, description, photo_ids = (
        finding.title,
        finding.description,
        finding.photo_ids,
    )
    if finding.immediate_action:
        description = "\n\n".join(
            part for part in (description, finding.immediate_action) if part
        )
    place, latitude, longitude = (
        finding.location,
        finding.latitude,
        finding.longitude,
    )
    if (label := await _person_work_label(session, finding)) is not None:
        # Everybody who reads work orders reads these. No place, not even that of the
        # round: where somebody works can say who it is.
        title, description, photo_ids = label, SEE_FINDING, []
        place = latitude = longitude = None
        not_solved_note = not_solved_note and SEE_FINDING
    await outbox.enqueue(
        session,
        topic=WORK_ORDER_OPEN_TOPIC,
        organisation_id=organisation_id,
        dedupe_key=f"{FINDING_KIND}:{finding.id}:{request_id}",
        payload=WorkOrderOpen(
            organisation_id=organisation_id,
            source_kind=FINDING_KIND,
            source_id=finding.id,
            request_id=request_id,
            request_number=finding.work_order_requests,
            change_number=finding.work_order_changes,
            title=title,
            description=description,
            place=place,
            priority=PRIORITIES[finding.severity],
            solve_before=due_date(finding).isoformat(),
            photo_ids=photo_ids,
            latitude=latitude,
            longitude=longitude,
            reason=not_solved_note,
        ).model_dump(),
    )
    await session.flush()
    return finding


def _order_not_done(finding: Finding) -> bool:
    return (
        finding.status == FindingStatus.WORK_ORDERED.value
        and finding.work_order_status not in DONE_STATUSES
    )


async def _wait_for_the_work(
    session: AsyncSession, finding: Finding, user_id: uuid.UUID
) -> None:
    """Before the work is reported done nobody knows who did it, so the person who
    repairs could check their own repair in that gap. While work orders is off no news
    can come, so nothing waits for it; then whoever has the order counts as the one who
    repairs, and the finding says that nobody knows who did."""
    not_done = _order_not_done(finding)
    unheard = finding.work_order_unheard_id is not None
    linked = finding.work_order_requests > 0
    if not (not_done or unheard or linked):
        return
    if not await organisations.is_app_enabled(
        session, organisation_id=finding.organisation_id, app_key=WORK_ORDERS_APP
    ):
        if not_done and user_id == finding.work_order_assigned_to:
            raise InspectionRepairerError()
        if not_done or unheard:
            finding.repairer_unknown = True
        return
    if not_done:
        raise InspectionConflictError(
            "The work order is not reported done yet. Check it after that"
        )
    if unheard:
        raise InspectionConflictError(
            "Work orders has not said yet what became of the request. Wait for that, or "
            "ask for a work order again"
        )
    if user_id == finding.work_order_repaired_by:
        return
    current = finding.work_order_version is not None
    if not await product_hooks.order_is_settled(
        session,
        finding.organisation_id,
        FINDING_KIND,
        finding.id,
        finding.work_order_id,
        finding.work_order_version if current else finding.previous_order_version,
        lock=True,
        request_id=(
            finding.work_order_request_id
            if current
            else finding.previous_order_request_id
        ),
    ):
        raise InspectionConflictError(
            "Another work order for this finding is not closed yet, or the latest news of "
            "its work order is still on its way. Look at its work orders, then reload the "
            "finding before checking it"
        )


async def close(
    session: AsyncSession,
    organisation_id: str,
    finding_id: str,
    user_id: uuid.UUID,
    target: FindingStatus,
    note: str,
    seen: str | None = None,
) -> Finding:
    finding = await get_finding(session, organisation_id, finding_id, lock=True)
    _as_seen(finding, seen)
    if target is FindingStatus.SOLVED:
        await _wait_for_the_work(session, finding, user_id)
        if user_id == finding.work_order_repaired_by or (
            await product_hooks.did_unnamed_work(
                session, organisation_id, FINDING_KIND, [finding.id], user_id
            )
        ):
            raise InspectionRepairerError()
    if target is FindingStatus.ACCEPTED and user_id == finding.raised_by:
        raise InspectionRaiserError()
    move_finding(finding, target)
    finding.closed_by = user_id
    finding.closed_at = utc_now()
    finding.closing_note = note
    await session.flush()
    if target is FindingStatus.ACCEPTED and finding.work_order_requests > 0:
        await tell_accepted(session, finding)
    if target is FindingStatus.SOLVED:
        await tell_solved(session, finding)
    return finding


async def not_solved(
    session: AsyncSession,
    organisation_id: str,
    finding_id: str,
    note: str,
    seen: str | None = None,
) -> Finding:
    """The job is reported done and the fault is still there: open it again."""
    finding = await get_finding(session, organisation_id, finding_id, lock=True)
    _as_seen(finding, seen)
    if finding.status != FindingStatus.WORK_ORDERED.value:
        raise InspectionConflictError("Only an ordered finding can be not solved")
    # With no order heard of this is the way to ask again.
    if finding.work_order_id is not None and _order_not_done(finding):
        raise InspectionConflictError("The work order is not reported done yet")
    move_finding(finding, FindingStatus.OPEN)
    if finding.work_order_id is None:
        finding.work_order_unheard_id = finding.work_order_request_id
    # A request without an answer names no repairer, so it does not replace the one
    # that did: late news of that work still says who did it last.
    if finding.work_order_version is not None or not finding.previous_order_request_id:
        finding.previous_order_request_id = finding.work_order_request_id
        finding.previous_order_version = finding.work_order_version
    # Late news of this request can name the repairer but cannot order work again.
    finding.work_order_request_id = None
    finding.work_order_id = None
    finding.work_order_number = None
    finding.work_order_version = None
    finding.work_order_status = NOT_SOLVED_STATUS
    finding.work_order_reason = note
    nobody_has_the_order(finding)
    await session.flush()
    return finding


#: An empty text is no place either.
_place = func.nullif(Finding.location, "")


async def page(
    session: AsyncSession,
    organisation_id: str,
    *,
    status: FindingStatus | None,
    severity: Severity | None,
    open_only: bool,
    awaiting_check: bool,
    location: str | None,
    no_location: bool,
    viewer_id: uuid.UUID,
    sees_persons: bool,
    sees_orders: bool,
    may_check: bool = False,
    skip: int,
    limit: int,
) -> FindingPage:
    """Worst first, then oldest first."""
    mine = (
        Finding.organisation_id == organisation_id,
        readable(viewer_id=viewer_id, sees_persons=sees_persons),
    )
    where = [*mine]
    if status is not None:
        where.append(Finding.status == status.value)
    if severity is not None:
        where.append(Finding.severity == severity.value)
    if open_only:
        where.append(Finding.status.in_(UNSOLVED))
    if awaiting_check:
        where += [
            Finding.status == FindingStatus.WORK_ORDERED.value,
            Finding.work_order_status.in_(DONE_STATUSES),
        ]
    if location is not None:
        where.append(_place == location)
    if no_location:
        where.append(_place.is_(None))
    count = await session.scalar(
        select(func.count()).select_from(Finding).where(*where)
    )
    rows = (
        await session.scalars(
            select(Finding)
            .where(*where)
            .order_by(_RANK, Finding.raised_at, Finding.id)
            .offset(skip)
            .limit(limit)
        )
    ).all()
    counts = await session.execute(
        select(Finding.severity, func.count())
        .where(*mine, Finding.status.in_(UNSOLVED))
        .group_by(Finding.severity)
    )
    places = await session.execute(
        select(_place, func.count())
        .where(*mine, Finding.status.in_(UNSOLVED))
        .group_by(_place)
        .order_by(func.count().desc(), _place)
    )
    return FindingPage(
        data=await shown(
            session,
            rows,
            viewer_id=viewer_id,
            sees_persons=sees_persons,
            sees_orders=sees_orders,
            may_check=may_check,
        ),
        count=count or 0,
        by_severity=SeverityCounts(**dict(counts.tuples().all())),
        by_place=[
            PlaceCount(location=place, count=number)
            for place, number in places.tuples()
        ],
    )
