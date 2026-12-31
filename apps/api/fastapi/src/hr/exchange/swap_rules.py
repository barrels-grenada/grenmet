"""Roster rule check for a shift exchange (#380).

Applies the exchange to the two employees' published rosters in memory and reports
only the breaches it would introduce, so a pre-existing breach is not blamed on the
swap. An exchange both employees agreed to is exempt from the 7-day notice rule
(owner, 2026-10-31). Reversing an approved exchange is a supervisor's change, so it
is checked including notice. Final approval and reversal enforce these checks: the
approver must give a reason when a rule breaks.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.auth.policy import require_permission
from src.hr.constants import ERROR_SHIFT_SWAP_ACTION_NOT_ALLOWED
from src.hr.exceptions import HRPermissionDeniedError
from src.hr.models import EDITABLE_STATUSES
from src.hr.organisations import working_in_department
from src.hr.roster import rule_service
from src.hr.roster.rules import (
    RosterRules,
    RosterShift,
    RuleViolation,
    check_notice,
)
from src.hr.roster.service import require_roster_read_scope
from src.utils.timezones import local_today

from .models import ShiftSwapRequest


async def swap_violations(
    session: AsyncSession, swap: ShiftSwapRequest, *, notice: bool = False
) -> tuple[RosterRules, list[RuleViolation]]:
    """Breaches from exchanging the two employees' cells on the swap dates. The
    same exchange applied to the swapped roster reverses it, so reversal uses this
    with ``notice=True``."""
    parties = {swap.requesting_user_id, swap.counterpart_user_id}
    dates = {swap.source_date, swap.target_date}
    changed: list[rule_service.Cell] = []

    def mutate(cells: rule_service.Cells) -> rule_service.Cells:
        for day in dates:
            mine = (swap.requesting_user_id, day)
            theirs = (swap.counterpart_user_id, day)
            if mine in cells and theirs in cells:
                if cells[mine].shift.code != cells[theirs].shift.code:
                    changed.extend([mine, theirs])
                mine_shift, their_shift = cells[mine].shift, cells[theirs].shift
                cells[mine] = RosterShift(
                    user_id=swap.requesting_user_id,
                    assignment_date=day,
                    shift=their_shift,
                )
                cells[theirs] = RosterShift(
                    user_id=swap.counterpart_user_id,
                    assignment_date=day,
                    shift=mine_shift,
                )
        return cells

    rules, found = await rule_service.change_violations(
        session,
        department_id=swap.department_id,
        user_ids=parties,
        dates=dates,
        mutate=mutate,
    )
    if notice:
        profiles = await rule_service.profiles_for(session, parties)
        found += check_notice(
            changed, today=local_today(), rules=rules, profiles=profiles
        )
    return rules, found


async def check_swap_rules(
    *, session: AsyncSession, current_user: User, swap: ShiftSwapRequest
) -> tuple[RosterRules, list[RuleViolation]]:
    parties = {swap.requesting_user_id, swap.counterpart_user_id}
    being_written = swap.status in EDITABLE_STATUSES
    if being_written:
        # Its author's alone, as in the list of requests.
        parties = {swap.requesting_user_id}
    # The check reads both people's present shifts, so a name on the exchange counts
    # only while that person works there.
    parties = await working_in_department(session, parties, swap.department_id)
    if current_user.id not in parties:
        if being_written and not current_user.is_superuser:
            raise HRPermissionDeniedError(ERROR_SHIFT_SWAP_ACTION_NOT_ALLOWED)
        require_permission(current_user=current_user, permission_key="roster.view")
        await require_roster_read_scope(session, current_user, swap.department_id)
    return await swap_violations(session, swap)
