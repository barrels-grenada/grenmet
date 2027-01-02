"""Release switches: unfinished work that is already in the code, switched off.

How to use one: ``docs/agents/landing-switched-off.md``. A release switch is a
feature flag that needs no database row to be on where the work is tried out. It is
on in ``local`` unless ``local=False``, and on staging once ``staging`` is true.
In production only a row that the owner creates in admin can switch it on.
A row takes precedence wherever it exists, including on staging.

For a switch that stays (a paid feature, a pilot), use ``keys.py``. Who may use a
finished product is an entitlement (``src/organisations/entitlements.py``).
"""

from dataclasses import dataclass
from datetime import date

from .schemas import Environment


@dataclass(frozen=True)
class ReleaseSwitch:
    #: Kebab-case, like every flag key. A finished switch's key is never used again:
    #: its old row in production could switch the new work on.
    key: str
    #: The GitHub issue that holds the whole feature and is closed by the removal.
    issue: int
    #: The day by which the switch and the code of the old way are gone.
    remove_by: date
    #: True once the parts that are in work together on staging.
    staging: bool = False
    #: True when all of it happens in the browser, so no route or job has to ask.
    screen_only: bool = False
    local: bool = True

    @property
    def environments(self) -> list[Environment]:
        environments: list[Environment] = ["local"] if self.local else []
        if self.staging:
            environments.append("staging")
        return environments


#: The eRegister keeps what an observer typed in the browser until it is saved.
#: Before it is on in production: two tabs may hold the same hour. Removing it in one
#: must wait for what is typed in the other (`dropSame` in `eregister-typed.ts`).
EREGISTER_KEEPS_TYPED = ReleaseSwitch(
    key="eregister-keeps-typed",
    issue=3041,
    remove_by=date(2027, 3, 12),
    staging=True,
    screen_only=True,
)

#: Lessons, paths and levels in the HR app.
TRAINING_COURSE = ReleaseSwitch(
    key="hr-training-course",
    issue=1890,
    remove_by=date(2027, 3, 19),
    staging=True,
)

#: The Met Office's shift page, its handover and the record of what was sent (GMS Admin).
MET_SHIFT_PAGE = ReleaseSwitch(
    key="met-shift-page",
    issue=4977,
    remove_by=date(2027, 3, 19),
    staging=True,
)

#: The TAF desk stops a TAF with a coding error, or one before its time, instead of only
#: saying so.
MET_TAF_CODE_RULES = ReleaseSwitch(
    key="met-taf-code-rules",
    issue=4980,
    remove_by=date(2027, 3, 19),
    staging=True,
)

#: A job suggests roles and a superuser confirms them (ADR-0055). On at staging, so that
#: the owner can check the list of roles for each job there. Off in production until the
#: owner has agreed to the lists.
JOB_ROLES = ReleaseSwitch(
    key="job-roles",
    issue=5143,
    remove_by=date(2027, 3, 26),
    staging=True,
)

#: "Delete my account" closes the account and keeps it for 30 days, in which the person
#: can restore it, instead of wiping it at once. It decides only what a new deletion does:
#: restoring, the reminder and the wipe go on for accounts that are already closed.
#: Before it is on in production: the Privacy Notice must say so, and every API server and
#: worker must run the release that has it: an older server wipes at once, and can switch a
#: closed account on without ending its closure.
ACCOUNT_RESTORE = ReleaseSwitch(
    key="account-restore",
    issue=5140,
    remove_by=date(2027, 3, 26),
)

#: Bus, Janitor and SalesBus are in Operations: GMS Admin sends their addresses there and
#: takes Janitor out of its menu. Not on live in the first days of the eRegister trial.
OPS_AIRPORT_SERVICES = ReleaseSwitch(
    key="ops-airport-services",
    issue=5225,
    remove_by=date(2027, 3, 26),
    staging=True,
    screen_only=True,
)

#: Tickets: staff report what is broken and follow it in Operations. Not at staging yet:
#: Cleaning and Building and equipment are missing.
STAFF_TICKETS = ReleaseSwitch(
    key="ops-tickets",
    issue=5245,
    remove_by=date(2027, 3, 26),
)

PURCHASE_ORDERS = ReleaseSwitch(
    key="purchase-orders", issue=1894, remove_by=date(2027, 3, 26), local=False
)

OPS_BUDGET = ReleaseSwitch(
    key="ops-budget",
    issue=1873,
    remove_by=date(2027, 3, 26),
    staging=True,
)

#: Signal's content in the CMS: the grant that opens it and the keys it gives. Off on
#: live until the CMS holds each publication's content apart.
CMS_SIGNAL = ReleaseSwitch(
    key="cms-signal",
    issue=2929,
    remove_by=date(2027, 3, 26),
    staging=True,
)

#: Every switch of this file, one a line. Remove its constant with its line.
RELEASE_SWITCHES: tuple[ReleaseSwitch, ...] = (
    EREGISTER_KEEPS_TYPED,
    TRAINING_COURSE,
    MET_SHIFT_PAGE,
    MET_TAF_CODE_RULES,
    JOB_ROLES,
    ACCOUNT_RESTORE,
    OPS_AIRPORT_SERVICES,
    STAFF_TICKETS,
    PURCHASE_ORDERS,
    OPS_BUDGET,
    CMS_SIGNAL,
)


def find(key: str) -> ReleaseSwitch | None:
    return next((switch for switch in RELEASE_SWITCHES if switch.key == key), None)
