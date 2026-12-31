"""TAF lifecycle logic (#4101). Routers commit; these functions flush.

Draft, second-person check, issue, then AMD (an amendment draft that supersedes
the issued TAF once it is issued) or CNL (withdraws an issued TAF). Every status
write is in ``transitions.py``; the row lock taken here settles concurrent moves.
"""

import logging
import traceback
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fastapi.concurrency import run_in_threadpool
from pydantic import ValidationError
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.exceptions import AppValidationError
from src.feature_flags.releases import MET_TAF_CODE_RULES
from src.feature_flags.service import is_enabled
from src.iwxxm import document as iwxxm_document
from src.iwxxm import taf as iwxxm_taf
from src.iwxxm.aviation_rules import AviationIssue, validate_aviation
from src.pagination import PaginationParams
from src.utils.datetime import utc_now

from . import rendering_taf, taf_in_force, taf_remaining, transitions
from .config import aviationmet_settings
from .exceptions import SecondPersonError, TafNotFoundError, WarningConflictError
from .models import Taf, TafMessageType, TafStatus
from .schemas import MAX_LEAD, PAST_TOLERANCE
from .schemas_taf import (
    MIN_VALIDITY,
    ChangeIndicator,
    TafCreate,
    TafForecast,
    TafUpdate,
)
from .service import naive_utc, second_person_required, taf_issue_time
from .taf_schedule import (
    TafIssueTime,
    issue_from,
    require_amendment_validity,
    require_issue_time,
    require_routine_validity,
)

#: Not issued yet, and not set aside.
_OPEN = (TafStatus.DRAFT.value, TafStatus.CHECKED.value)


def _require_window(taf: Taf) -> None:
    now = utc_now()
    if taf.valid_to <= now:
        raise AppValidationError("The validity period has already ended")
    if taf.valid_from < now - PAST_TOLERANCE:
        raise AppValidationError(
            "Validity cannot have started more than 10 minutes ago"
        )
    if taf.valid_from > now + MAX_LEAD:
        raise AppValidationError("Validity cannot start more than 24 hours ahead")


async def _require_schedule(
    session: AsyncSession, organisation_id: str, taf: Taf
) -> None:
    """Check step: a TAF is routine (24 h from 00/06/12/18Z); an AMD keeps the end."""
    if taf.supersedes_id is None:
        require_routine_validity(taf.valid_from, taf.valid_to)
        return
    original = await get_taf(
        session, organisation_id=organisation_id, taf_id=taf.supersedes_id
    )
    require_amendment_validity(
        taf.valid_from,
        taf.valid_to,
        original_from=original.valid_from,
        original_to=original.valid_to,
    )


def _require_not_ended(taf: Taf) -> None:
    if taf.valid_to <= utc_now():
        raise WarningConflictError("The validity period has ended")


async def _one_at_a_time(session: AsyncSession, organisation_id: str) -> None:
    """Issue, amend and cancel follow each other within an organisation, so that each
    sees what stands after the one before. Taken before any row: a new TAF for the same
    period is another row, and no row lock would hold it."""
    await session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"aviationmet:taf:{organisation_id}"},
    )


async def _require_standing(session: AsyncSession, taf: Taf) -> None:
    """Else the message made now, as the newest, would replace a TAF issued since."""
    if not await taf_in_force.stands(session, taf):
        raise WarningConflictError(
            "A newer TAF was issued for this period. Amend or cancel that one."
        )


def _apply(taf: Taf, payload: TafCreate | TafUpdate) -> None:
    taf.aerodrome = payload.aerodrome
    taf.valid_from = naive_utc(payload.valid_from)
    taf.valid_to = naive_utc(payload.valid_to)
    taf.forecast = payload.forecast.model_dump(mode="json")


def _as_read(forecast: dict[str, Any]) -> dict[str, Any]:
    """A stored forecast with every field in it, so that one stored before a field
    existed compares as equal. One that today's form would refuse stays as it is."""
    try:
        return TafForecast.model_validate(forecast).model_dump(mode="json")
    except ValidationError:
        return forecast


def delta_against(old: Taf, new: Taf) -> dict[str, list[str]]:
    """What an AMD changes against the TAF it amends."""
    changed: list[str] = []
    if new.valid_from != old.valid_from:
        changed.append("valid_from")
    if new.valid_to != old.valid_to:
        changed.append("valid_to")
    before, after = _as_read(old.forecast), _as_read(new.forecast)
    for part in ("base", "changes"):
        if after.get(part) != before.get(part):
            changed.append(part)
    return {"changed": changed}


logger = logging.getLogger(__name__)

CODING_CHECK_FAILED = AviationIssue(
    severity="warning",
    code="check_failed",
    message="The coding check could not run. Read the text yourself before you issue.",
    rule="Barrels: coding check",
)
IWXXM_ENCODER_FAILED = "The IWXXM encoder failed (see the API log)"


def text_of(taf: Taf, *, legacy_calm: bool = False) -> str:
    return taf.issued_text or rendering_taf.render_taf(
        taf, now=utc_now(), legacy_calm=legacy_calm
    )


def fault_place(exc: Exception) -> str:
    """Where in the code it was raised, without the values an error text can hold."""
    last = traceback.extract_tb(exc.__traceback__)[-1]
    return f"{Path(last.filename).name}:{last.lineno}"


def _wind_findings(forecast: TafForecast) -> list[AviationIssue]:
    issues = []
    for index, group in enumerate((forecast.base, *forecast.changes)):
        if group.gust_kt is not None and group.wind_speed_kt is None:
            message = "A gust needs a wind speed."
        elif group.wind_speed_kt == 0 and (
            group.wind_direction_deg or group.gust_kt is not None
        ):
            message = "A calm wind (0 kt) has no direction and no gust."
        else:
            continue
        issues.append(
            AviationIssue(
                severity="error",
                code="wind_fields",
                group="Base forecast" if index == 0 else f"Change group {index}",
                message=message,
                rule="WMO-No. 306 FM 51; ICAO Annex 3 App. 5",
            )
        )
    return issues


def findings_of(
    taf: Taf, text: str, *, code_rules: bool = True
) -> list[AviationIssue] | None:
    """What the coding rules say about the text (#4102). A warning is advice. An error
    stops the check and the issue (``errors_of``). A fault in the rules themselves is a
    warning, so it never holds back a TAF or fails a request.

    ``None`` once the TAF is no longer a draft or checked: its text cannot change."""
    if taf.status not in _OPEN:
        return None
    try:
        findings = (
            _wind_findings(TafForecast.model_validate(taf.forecast))
            if code_rules
            else []
        )
        return findings + validate_aviation(
            "TAF",
            taf.aerodrome,
            text,
            issued_at=taf.issued_at,
            valid_from=taf.valid_from,
            valid_to=taf.valid_to,
        )
    except Exception as exc:
        # The TAF id and the place are enough to find it; the text stays out of the log.
        logger.error(
            "aviationmet TAF %s coding check failed at %s",
            taf.id,
            fault_place(exc),
            extra={"area": "aviationmet", "error_type": type(exc).__name__},
        )
        return [CODING_CHECK_FAILED]


async def code_rules_on(session: AsyncSession) -> bool:
    return await is_enabled(session, MET_TAF_CODE_RULES.key)


async def _require_writable_forecast(
    session: AsyncSession, forecast: TafForecast
) -> None:
    """Values an API from before these rules cannot read wait for the switch. An
    amendment copies what is stored already, so it is never held back by this."""
    probability_tempo = any(
        change.indicator in (ChangeIndicator.PROB30_TEMPO, ChangeIndicator.PROB40_TEMPO)
        for change in forecast.changes
    )
    vertical_visibility = any(
        group.vertical_visibility_ft is not None
        for group in (forecast.base, *forecast.changes)
    )
    if (probability_tempo or vertical_visibility) and not await code_rules_on(session):
        raise AppValidationError(
            "TAF coding rules are off. PROB TEMPO and vertical visibility cannot be saved."
        )


async def issue_time_in_use(
    session: AsyncSession, organisation_id: str
) -> TafIssueTime:
    """The setting counts once the rules are on; until then a TAF goes out at two hours.
    One answer for the TAF desk and for the shift, which would else call another TAF late."""
    if not await code_rules_on(session):
        return TafIssueTime.TWO_HOURS
    return await taf_issue_time(session, organisation_id)


def errors_of(findings: list[AviationIssue] | None) -> list[AviationIssue]:
    """What a computer that receives the TAF cannot read, or reads as something else."""
    return [issue for issue in findings or [] if issue.severity == "error"]


#: More would not be read, and the page lists them all.
_NAMED_ERRORS = 3


def _require_coding(taf: Taf) -> None:
    """Refuse a TAF with a coding error, in one sentence each: where, what and the rule."""
    errors = errors_of(findings_of(taf, text_of(taf)))
    if not errors:
        return
    named = [
        f"{f'{issue.group}: ' if issue.group else ''}{issue.message} ({issue.rule})"
        for issue in errors[:_NAMED_ERRORS]
    ]
    if more := len(errors) - len(named):
        named.append(f"And {more} more.")
    raise AppValidationError(" ".join(["Correct the TAF first.", *named]))


def opens_at(taf: Taf, issue_time: TafIssueTime) -> datetime | None:
    """When a routine TAF that is not out yet may be issued."""
    routine = taf.message_type == TafMessageType.ORIGINAL.value
    if not routine or taf.status not in _OPEN:
        return None
    return issue_from(taf.valid_from, issue_time)


async def get_taf(
    session: AsyncSession, *, organisation_id: str, taf_id: str, lock: bool = False
) -> Taf:
    query = select(Taf).where(Taf.id == taf_id, Taf.organisation_id == organisation_id)
    if lock:
        query = query.with_for_update()
    taf = await session.scalar(query)
    if taf is None:
        raise TafNotFoundError()
    return taf


async def list_tafs(
    session: AsyncSession,
    *,
    organisation_id: str,
    status: TafStatus | None,
    message_type: TafMessageType | None,
    aerodrome: str | None,
    current: bool = False,
    pagination: PaginationParams,
) -> tuple[Sequence[Taf], int]:
    query = select(Taf).where(Taf.organisation_id == organisation_id)
    if current:
        ids = await taf_in_force.current_ids(session, organisation_id=organisation_id)
        query = query.where(Taf.id.in_(ids))
    if status is not None:
        query = query.where(Taf.status == status.value)
    if message_type is not None:
        query = query.where(Taf.message_type == message_type.value)
    if aerodrome:
        query = query.where(Taf.aerodrome == aerodrome.upper())
    count = await session.scalar(select(func.count()).select_from(query.subquery()))
    rows = await session.scalars(
        query.order_by(Taf.created_at.desc(), Taf.id.desc())
        .offset(pagination.skip)
        .limit(pagination.limit)
    )
    return rows.all(), int(count or 0)


async def create_taf(
    session: AsyncSession, *, organisation_id: str, author: User, payload: TafCreate
) -> Taf:
    taf = Taf(
        organisation_id=organisation_id,
        message_type=TafMessageType.ORIGINAL.value,
        status=TafStatus.DRAFT.value,
        drafted_by=author.id,
    )
    await _require_writable_forecast(session, payload.forecast)
    _apply(taf, payload)
    _require_window(taf)
    session.add(taf)
    await session.flush()
    return taf


async def update_taf(
    session: AsyncSession,
    *,
    organisation_id: str,
    taf_id: str,
    actor: User,
    payload: TafUpdate,
) -> Taf:
    taf = await get_taf(
        session, organisation_id=organisation_id, taf_id=taf_id, lock=True
    )
    if taf.status != TafStatus.DRAFT.value:
        raise WarningConflictError("Only a draft TAF can be edited")
    if actor.id != taf.drafted_by:
        # The check must be independent of whoever wrote the content.
        raise SecondPersonError("Only the person who drafted a TAF can edit it")
    if taf.supersedes_id and payload.aerodrome != taf.aerodrome:
        raise AppValidationError(
            "An amendment keeps the aerodrome of the TAF it amends"
        )
    if taf.supersedes_id:
        original = await get_taf(
            session, organisation_id=organisation_id, taf_id=taf.supersedes_id
        )
        if naive_utc(payload.valid_to) > original.valid_to:
            raise AppValidationError(
                "An amendment cannot extend past the end of the TAF it amends"
            )
    await _require_writable_forecast(session, payload.forecast)
    _apply(taf, payload)
    if (
        taf.message_type == TafMessageType.ORIGINAL.value
        and taf.valid_to - taf.valid_from < MIN_VALIDITY
    ):
        raise AppValidationError("A TAF is valid for 6 to 30 hours")
    _require_window(taf)
    taf.revision += 1
    await session.flush()
    return taf


async def discard_taf(
    session: AsyncSession, *, organisation_id: str, taf_id: str, actor: User
) -> Taf:
    """A checked TAF is there to be issued. Only one that no longer can be (an overtaken
    amendment, or a coding error found since) is set aside after its check, or it would
    wait on the desk until its period ends."""
    await _one_at_a_time(session, organisation_id)
    taf = await get_taf(
        session, organisation_id=organisation_id, taf_id=taf_id, lock=True
    )
    if (
        taf.status == TafStatus.CHECKED.value
        and not await overtaken(session, taf)
        and not await stopped(session, taf)
    ):
        raise WarningConflictError(
            "A checked TAF can only be discarded when it can no longer be issued"
        )
    transitions.discard_taf(taf, actor_id=actor.id)
    await session.flush()
    return taf


async def check_taf(
    session: AsyncSession,
    *,
    organisation_id: str,
    taf_id: str,
    actor: User,
    revision: int,
) -> Taf:
    taf = await get_taf(
        session, organisation_id=organisation_id, taf_id=taf_id, lock=True
    )
    if taf.status == TafStatus.DRAFT.value:
        _require_not_ended(taf)
        if revision != taf.revision:
            raise WarningConflictError("The draft changed since you read it")
        await _require_schedule(session, organisation_id, taf)
        if await code_rules_on(session):
            _require_coding(taf)
    transitions.check_taf(
        taf,
        actor_id=actor.id,
        require_second_person=await second_person_required(session, organisation_id),
    )
    await session.flush()
    return taf


async def issue_taf(
    session: AsyncSession, *, organisation_id: str, taf_id: str, actor: User
) -> Taf:
    await _one_at_a_time(session, organisation_id)
    taf = await get_taf(
        session, organisation_id=organisation_id, taf_id=taf_id, lock=True
    )
    superseded: Taf | None = None
    rules = await code_rules_on(session)
    if taf.status == TafStatus.CHECKED.value:
        _require_not_ended(taf)
        if taf.supersedes_id:
            # Lock order: the amendment first (above), then the TAF it replaces.
            superseded = await get_taf(
                session,
                organisation_id=organisation_id,
                taf_id=taf.supersedes_id,
                lock=True,
            )
            if superseded.status != TafStatus.ISSUED.value:
                raise WarningConflictError("The TAF this amends is no longer issued")
            _require_not_ended(superseded)
            await _require_standing(session, superseded)
        if rules:
            # Again: it can have been checked before the rules stopped anything.
            _require_coding(taf)
            if taf.supersedes_id is None:
                issue_time = await taf_issue_time(session, organisation_id)
                require_issue_time(taf.valid_from, utc_now(), issue_time)
    transitions.issue_taf(
        taf,
        actor_id=actor.id,
        require_second_person=await second_person_required(session, organisation_id),
    )
    if superseded is not None:
        transitions.supersede_taf(superseded)
        # A cancellation has no forecast to compare with.
        if superseded.message_type != TafMessageType.CANCELLATION.value:
            taf.delta = delta_against(superseded, taf)
    taf.issued_text = rendering_taf.render_taf(
        taf, now=utc_now(), legacy_calm=not rules
    )
    await session.flush()
    return taf


async def amend_taf(
    session: AsyncSession,
    *,
    organisation_id: str,
    taf_id: str,
    actor: User,
    reason: str,
    amends_cancelled: bool = False,
) -> Taf:
    """Draft an AMD of an issued TAF: a copy, for the hours that are left, that
    supersedes it once issued. The copy goes through the check and issue like any draft
    (two-person rule).

    A cancelled TAF too, or its aerodrome would have none until the next routine one:
    the copy then supersedes the cancellation. Only when the caller knows of it
    (``amends_cancelled``): a colleague may have cancelled the TAF a moment ago."""
    await _one_at_a_time(session, organisation_id)
    old = await get_taf(
        session, organisation_id=organisation_id, taf_id=taf_id, lock=True
    )
    forecast = old.forecast
    if old.status == TafStatus.CANCELLED.value:
        if not amends_cancelled:
            raise WarningConflictError("This TAF was cancelled.")
        old = await _cancellation_of(session, old)
    elif old.message_type == TafMessageType.CANCELLATION.value:
        raise WarningConflictError("Amend the TAF that was cancelled")
    if old.status != TafStatus.ISSUED.value:
        raise WarningConflictError("Only an issued TAF can be amended")
    _require_not_ended(old)
    await _require_standing(session, old)
    open_one = await session.scalar(
        select(Taf.id).where(
            Taf.supersedes_id == old.id,
            Taf.message_type == TafMessageType.AMENDMENT.value,
            Taf.status.in_(_OPEN),
        )
    )
    if open_one is not None:
        raise WarningConflictError("This TAF already has an amendment in progress")
    now = utc_now()
    start: datetime = max(old.valid_from, now)
    taf = Taf(
        organisation_id=organisation_id,
        message_type=TafMessageType.AMENDMENT.value,
        status=TafStatus.DRAFT.value,
        drafted_by=actor.id,
        supersedes_id=old.id,
        reason=reason,
        aerodrome=old.aerodrome,
        valid_from=start,
        valid_to=old.valid_to,
        forecast=taf_remaining.remaining(forecast, start),
        created_at=now,
    )
    _require_window(taf)
    session.add(taf)
    await session.flush()
    return taf


async def stopped(session: AsyncSession, taf: Taf) -> bool:
    """Whether a coding error keeps an open TAF from its check and its issue."""
    if taf.status not in _OPEN or not await code_rules_on(session):
        return False
    return bool(errors_of(findings_of(taf, text_of(taf))))


async def overtaken(session: AsyncSession, taf: Taf) -> bool:
    """Whether an open amendment can no longer be issued (``issue_taf`` refuses it)."""
    if taf.message_type != TafMessageType.AMENDMENT.value or taf.status not in _OPEN:
        return False
    old = await session.get(Taf, taf.supersedes_id)
    return old is None or not await taf_in_force.stands(session, old)


async def changes_taken_in_at(session: AsyncSession, taf: Taf) -> datetime | None:
    """When an open amendment was copied, if a change that was complete by then is part
    of its base forecast now, or a group that an FM ended was left out. Read again from
    the TAF and not stored."""
    if taf.message_type != TafMessageType.AMENDMENT.value or taf.status not in _OPEN:
        return None
    old = await session.get(Taf, taf.supersedes_id)
    if old is not None and old.message_type == TafMessageType.CANCELLATION.value:
        old = await session.get(Taf, old.supersedes_id)
    if old is None:
        return None
    start: datetime = max(old.valid_from, taf.created_at)
    # A draft from before this rule still holds the changes as groups.
    copied = taf_remaining.remaining(taf.forecast, start) is taf.forecast
    changed = copied and taf_remaining.reads_differently(old.forecast, start)
    return start if changed else None


async def _cancellation_of(session: AsyncSession, taf: Taf) -> Taf:
    cnl = await session.scalar(
        select(Taf)
        .where(
            Taf.organisation_id == taf.organisation_id,
            Taf.supersedes_id == taf.id,
            Taf.message_type == TafMessageType.CANCELLATION.value,
        )
        .with_for_update()
    )
    if cnl is None:
        raise TafNotFoundError()
    return cnl


async def cancel_taf(
    session: AsyncSession,
    *,
    organisation_id: str,
    taf_id: str,
    actor: User,
    reason: str,
) -> Taf:
    """Withdraw an issued TAF. Returns the CNL message (issued, archived)."""
    await _one_at_a_time(session, organisation_id)
    old = await get_taf(
        session, organisation_id=organisation_id, taf_id=taf_id, lock=True
    )
    if old.message_type == TafMessageType.CANCELLATION.value:
        raise WarningConflictError("A cancellation cannot be cancelled")
    if old.status == TafStatus.ISSUED.value:
        _require_not_ended(old)
        await _require_standing(session, old)
    cnl = transitions.cancel_taf(old, actor_id=actor.id, reason=reason)
    session.add(cnl)
    await session.flush()
    cnl.issued_text = rendering_taf.render_taf(cnl, now=utc_now())
    await session.flush()
    return cnl


def forecast_of(taf: Taf) -> TafForecast | None:
    return TafForecast.model_validate(taf.forecast) if taf.forecast else None


async def in_force_for_gmspro(
    session: AsyncSession, *, aerodrome: str | None = None
) -> Sequence[Taf]:
    """The TAF or AMD in force at each aerodrome of the issuing organisation
    (``taf_in_force``): never a draft, a TAF that has not begun or has ended, or
    anything a later message replaced or cancelled. Only the organisation named by
    ``AVIATIONMET_ISSUER_ORGANISATION_ID``: another tenant's TAFs are never
    shown as GMS's, and with the setting empty nothing is returned. ``aerodrome``
    narrows the query to one ICAO indicator (the public summary route reads TGPY)."""
    issuer = aviationmet_settings.AVIATIONMET_ISSUER_ORGANISATION_ID.strip()
    if not issuer:
        return []
    return await taf_in_force.in_force(
        session, organisation_id=issuer, aerodrome=aerodrome
    )


def iwxxm_source_text(taf: Taf) -> str:
    """The issued text as the IWXXM encoder reads it.

    Until December 2026 the desk wrote a cancellation as ``TAF CNL <icao> ...``. Annex 3
    Appendix 5 and the encoder read ``TAF AMD <icao> ... CNL``, so that header word is
    mapped for the messages issued before.
    """
    text = taf.issued_text or ""
    if taf.message_type == TafMessageType.CANCELLATION.value:
        return text.replace("TAF CNL ", "TAF AMD ", 1)
    return text


async def iwxxm_record(
    session: AsyncSession, *, organisation_id: str, taf_id: str
) -> tuple[Taf, dict[str, Any]]:
    """The IWXXM 2025-2 document of an issued TAF, AMD or CNL, built from the text as issued.

    A draft or checked message has no issued text and no document (409). The result is
    the platform module's stored record (``valid`` is null when the schema bundle is not
    installed); an encoder failure is logged and returned as an invalid record, never a 500.
    Nothing is stored or sent.
    """
    taf = await get_taf(session, organisation_id=organisation_id, taf_id=taf_id)
    if taf.issued_text is None or taf.issued_at is None:
        raise WarningConflictError("Only an issued TAF has an IWXXM document")
    try:
        record = await run_in_threadpool(
            iwxxm_taf.record_for_taf,
            text=iwxxm_source_text(taf),
            issued_at=taf.issued_at.replace(tzinfo=UTC),
        )
    except Exception:
        logger.exception("aviationmet TAF %s IWXXM encoder failed", taf.id)
        record = iwxxm_document.failed_record(IWXXM_ENCODER_FAILED)
    return taf, record
