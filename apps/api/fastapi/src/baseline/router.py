import uuid
from collections.abc import Sequence
from typing import Annotated

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import step_up
from src.auth.models import User
from src.auth.routers.governance import SETUP_RESPONSES
from src.baseline import add_staff, catalogue, product_access, service, staff_record
from src.baseline.console_guard import ConsoleGuard
from src.baseline.dependencies import (
    HrCatalogueApplier,
    HrOffboarder,
    HrRegistrationApprover,
    HrSetupUser,
    HrStaffReader,
)
from src.baseline.models import ApprovalPolicy
from src.baseline.schemas import (
    CatalogueApply,
    CataloguePreview,
    DepartmentSetup,
    GradeInput,
    GradeSetup,
    OrganisationStaffRow,
    PolicyInput,
    PolicyPublic,
    ProductAccessCurrent,
    ProductAccessInput,
    ProductAccessPublic,
    StaffAddInput,
    StaffAddResult,
    StaffCard,
    StaffInput,
    StaffRecord,
    StaffSetup,
)
from src.dependencies import (
    CurrentUser,
    SessionDep,
    TokenDep,
    require_global_permission,
)
from src.models import ApiError, Message
from src.staff.models import Department, Grade

# One definition of the HR Setup screen's error responses, in auth, which
# also serves the role permission routes (#2873).
RESPONSES = SETUP_RESPONSES

# Two routers with the same prefix and tag: HR's leave balance routes
# (``hr.staff_balances``, src/hr/leave/opening_balances_router.py) mount between
# them, so the OpenAPI document keeps its path order (#2873).
router = APIRouter(prefix="/hr", tags=["staff-setup"], responses=RESPONSES)


@router.get(
    "/staff-card/me",
    response_model=StaffCard,
    summary="View your GAA staff credential",
    status_code=200,
    description="View your GAA staff credential.",
)
async def read_staff_card(
    *, session: SessionDep, current_user: CurrentUser
) -> StaffCard:
    return await service.card_for(session, current_user)


@router.get(
    "/setup/staff",
    response_model=list[StaffSetup],
    summary="Review staff onboarding",
    status_code=200,
    description="Review staff onboarding for a selected organisation or eligible unassigned accounts. Omitted organisation context retains the superuser-only legacy list. Needs hr.setup.manage for the organisation; superusers may act for any organisation.",
    responses={
        400: {
            "model": ApiError,
            "description": "Unassigned accounts cannot be combined with organisation context",
        }
    },
)
async def read_staff_setup(
    *,
    session: SessionDep,
    current_user: HrSetupUser,
    organisation_id: str | None = None,
    unassigned: bool = False,
    limit: Annotated[int, Query(ge=1, le=2000)] = 1000,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> Sequence[StaffSetup]:
    await service.require_setup_organisation(session, current_user, organisation_id)
    rows = await service.list_staff(
        session, organisation_id, unassigned=unassigned, limit=limit, offset=offset
    )
    if organisation_id is not None:
        # The same staff list the audited org-zone read serves, so it is audited too
        # (#3899); the unassigned and legacy no-organisation lists have no organisation.
        await staff_record.audit_list_read(
            session,
            current_user,
            organisation_id,
            count=len(rows),
            key=service.HR_SETUP_KEY,
        )
    return rows


@router.put(
    "/setup/staff/{user_id}",
    response_model=Message,
    summary="Complete or update staff onboarding",
    status_code=200,
    description="Complete or update staff onboarding, including separately verified continuous service and probation facts with their HR source. Does not infer eligibility. A move to another department ends the person's role assignments in the organisation except their own staff access and the member account; an older console role that is linked to the account itself stays. Nothing else here changes a role. Needs hr.setup.manage for the organisation; superusers may act for any organisation.",
    responses={
        400: {
            "model": ApiError,
            "description": "Invalid grade, supervisor or recorded service facts",
        },
        status.HTTP_409_CONFLICT: {
            "model": ApiError,
            "description": "The person changed after the page was read (expected_version is not the stored one; nothing is written), or the credential was offboarded",
        },
    },
)
async def update_staff_setup(
    *,
    session: SessionDep,
    current_user: HrSetupUser,
    user_id: uuid.UUID,
    body: StaffInput,
    token: TokenDep,
) -> Message:
    await service.save_staff(
        session,
        current_user,
        user_id,
        body,
        console_guard=_console_guard(session, current_user, token),
    )
    return Message(message="Staff setup saved")


def _console_guard(session: AsyncSession, user: User, token: str) -> ConsoleGuard:
    """Step-up check for the roles a change ends, with no GMS portal exception: a
    console role among them needs a fresh step-up (#3307, #3344)."""

    async def guard(role_ids: Sequence[uuid.UUID]) -> None:
        await step_up.require_step_up_for_console_roles(
            session, user, token, role_ids=role_ids
        )

    return guard


@router.post(
    "/setup/staff/{user_id}/offboard",
    response_model=Message,
    summary="Invalidate staff credential and revoke access",
    status_code=200,
    description="Invalidate staff credential and revoke access. Needs hr.staff.offboard for the organisation; superusers may act for any organisation. Offboarding a superuser needs a superuser whose session passed two-step sign-in (403 otherwise). The last active superuser cannot be offboarded (409, generic text). Offboarding someone who holds a console role needs a fresh console step-up (403).",
    responses={
        status.HTTP_409_CONFLICT: {
            "model": ApiError,
            "description": "Setup conflict, or the account cannot be offboarded in its current state",
        },
    },
)
async def offboard_staff(
    *,
    session: SessionDep,
    current_user: HrOffboarder,
    user_id: uuid.UUID,
    token: TokenDep,
) -> Message:
    await service.offboard(
        session,
        current_user,
        user_id,
        token=token,
        console_guard=_console_guard(session, current_user, token),
    )
    return Message(
        message="Staff access revoked. Verify linked SURFACE and wis2box accounts are disabled."
    )


setup_router = APIRouter(prefix="/hr", tags=["staff-setup"], responses=RESPONSES)


@setup_router.get(
    "/setup/departments",
    response_model=list[DepartmentSetup],
    summary="List department names for HR setup",
    status_code=200,
    description="List departments, with their organisation, for HR setup. Needs hr.setup.manage for the organisation; superusers may act for any organisation.",
)
async def read_setup_departments(
    *,
    session: SessionDep,
    current_user: HrSetupUser,
    organisation_id: str | None = None,
) -> list[Department]:
    return await service.read_setup_departments(
        session=session, current_user=current_user, organisation_id=organisation_id
    )


@setup_router.get(
    "/setup/grades",
    response_model=list[GradeSetup],
    summary="List editable grade definitions",
    status_code=200,
    description="List editable grade definitions, optionally filtered by the employer organisation owning their departments. Needs hr.setup.manage for the organisation; superusers may act for any organisation.",
)
async def read_setup_grades(
    *,
    session: SessionDep,
    current_user: HrSetupUser,
    organisation_id: str | None = None,
) -> list[Grade]:
    return await service.read_setup_grades(
        session=session, current_user=current_user, organisation_id=organisation_id
    )


@setup_router.put(
    "/setup/grades/{grade_id}",
    response_model=GradeSetup,
    summary="Create or update a grade",
    status_code=200,
    description="Create or update a grade. Grade codes are unique within a department. Needs hr.setup.manage for the organisation; superusers may act for any organisation.",
    responses={
        409: {
            "model": ApiError,
            "description": "Grade conflicts with the current department configuration",
        }
    },
)
async def update_setup_grade(
    *, session: SessionDep, current_user: HrSetupUser, grade_id: str, body: GradeInput
) -> Grade:
    return await service.save_grade(session, current_user, grade_id, body)


@setup_router.get(
    "/setup/policies",
    response_model=list[PolicyPublic],
    summary="List approval policies",
    status_code=200,
    description="List approval policies, optionally restricted to HR departments in a selected employer organisation. Needs hr.setup.manage for the organisation; superusers may act for any organisation.",
)
async def read_setup_policies(
    *,
    session: SessionDep,
    current_user: HrSetupUser,
    organisation_id: str | None = None,
) -> list[ApprovalPolicy]:
    return await service.read_setup_policies(
        session=session, current_user=current_user, organisation_id=organisation_id
    )


@setup_router.put(
    "/setup/policies/{key}",
    response_model=PolicyPublic,
    summary="Configure approval policy for future submissions",
    status_code=200,
    description="Configure approval policy for future submissions. Needs hr.setup.manage for the organisation; superusers may act for any organisation. Turning self-approval on, or turning distinct approvers off, also needs hr.approval_policy.weaken for the organisation and a fresh step-up (403 step_up_required); the safe direction needs neither. Every change is audited with the old and new values.",
)
async def update_setup_policy(
    *,
    session: SessionDep,
    current_user: HrSetupUser,
    token: TokenDep,
    key: str,
    body: PolicyInput,
) -> ApprovalPolicy:
    return await service.update_setup_policy(
        session=session, current_user=current_user, key=key, body=body, token=token
    )


# HR's setup screens continue here after auth's role permission routes
# (``auth.role_configuration``, src/auth/routers/governance.py), so the OpenAPI
# document keeps its path order (#2873).
registration_router = APIRouter(prefix="/hr", tags=["staff-setup"], responses=RESPONSES)


@registration_router.post(
    "/setup/staff/{user_id}/approve-registration",
    response_model=Message,
    summary="Approve a verified staff registration",
    status_code=200,
    description="Administrator approves a registration after email verification or completed administrator-mediated activation and staff membership linkage. Grants only the staff role; elevated roles remain separately managed. Needs hr.staff.approve_registration for the organisation; superusers may act for any organisation.",
)
async def approve_staff_registration(
    *, session: SessionDep, current_user: HrRegistrationApprover, user_id: uuid.UUID
) -> Message:
    await service.approve_registration(session, current_user, user_id)
    return Message(message="Staff registration approved")


@registration_router.post(
    "/org/staff",
    response_model=StaffAddResult,
    summary="Add a staff member in one step",
    status_code=200,
    description="Find or create the account for an email, save the department and grade, approve the registration, grant the roles and email the person once, in one transaction. Idempotent: running it again updates the department and adds missing roles. The caller needs hr.employment.manage, user.accounts.create, user.roles.assign and hr.setup.manage for the department's organisation, and must be allowed to grant each role (403 otherwise; nothing is saved). Granting a role other than the staff role needs the person's email verified (403 email_verification_required). A superuser who sends role_ids needs a fresh step-up on the console or GMS portal session (403 `step_up_required`; nothing is saved), as on `POST /auth/role-assignments`; a request with no roles does not. Superusers may act for any organisation. The older three-step routes still work.",
    responses={
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Department, grade or role not found",
        },
        status.HTTP_409_CONFLICT: {
            "model": ApiError,
            "description": "The account cannot be added as staff, was added concurrently, or changed after the page was read (expected_version is not the stored one; nothing is written)",
        },
    },
)
async def add_staff_member(
    *,
    session: SessionDep,
    current_user: HrSetupUser,
    token: TokenDep,
    body: StaffAddInput,
) -> StaffAddResult:
    if body.role_ids:
        # The same grant as POST /auth/role-assignments, so the same step-up. An empty
        # list gives no role and asks for nothing.
        await step_up.require_step_up_on_console(session, current_user, token)
        await step_up.require_step_up_for_console_roles(
            session, current_user, token, role_ids=body.role_ids
        )
    # A department transfer ends the person's live roles; add_staff checks the ones
    # it ends, under the row lock, with the same guard (#3307, #3344).
    return await add_staff.add_staff(
        session,
        current_user,
        body,
        console_guard=_console_guard(session, current_user, token),
    )


@registration_router.get(
    "/org/staff",
    response_model=list[OrganisationStaffRow],
    summary="List the staff of an organisation",
    status_code=200,
    description="List the staff of the named organisation for HR staff. Needs hr.staff.read held organisation-wide in that organisation; another organisation is a 404, the same as an unknown one. Superusers may read any organisation. Paged with limit (default 1000, max 2000) and offset, ordered by user id.",
)
async def list_org_staff(
    *,
    session: SessionDep,
    current_user: HrStaffReader,
    organisation_id: Annotated[str, Query(min_length=1, max_length=100)],
    limit: Annotated[int, Query(ge=1, le=2000)] = 1000,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[OrganisationStaffRow]:
    return await staff_record.list_for_organisation(
        session, current_user, organisation_id, limit=limit, offset=offset
    )


@registration_router.get(
    "/org/staff/{user_id}",
    response_model=StaffRecord,
    summary="Read one staff record",
    status_code=200,
    description="One staff member's record in the named organisation, with the department, grade and supervisor names resolved. Needs hr.staff.read held organisation-wide in that organisation. A person who is not on that organisation's staff, or an unknown id, is a 404 with the same message.",
    responses={
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Organisation or staff record not found",
        }
    },
)
async def read_org_staff_record(
    *,
    session: SessionDep,
    current_user: HrStaffReader,
    user_id: uuid.UUID,
    organisation_id: Annotated[str, Query(min_length=1, max_length=100)],
) -> StaffRecord:
    return await staff_record.record_for_organisation(
        session, current_user, organisation_id, user_id
    )


@registration_router.get(
    "/product-access/me",
    response_model=ProductAccessCurrent,
    status_code=200,
    summary="Read current authored product access",
    description="Evaluate current GMS employment grade and per-product policies. CAP permissions are independent.",
)
async def read_product_access(
    *, session: SessionDep, current_user: CurrentUser
) -> ProductAccessCurrent:
    return ProductAccessCurrent(
        allowed_kinds=await product_access.allowed_kinds(session, current_user)
    )


@registration_router.get(
    "/setup/product-access",
    response_model=list[ProductAccessPublic],
    status_code=200,
    summary="Review authored product grade policies",
    description="List the allowed GMS grades for each authored product. Needs `wxproducts.access.manage` (a superuser holds it).",
)
async def read_product_policies(
    *,
    session: SessionDep,
    _current_user: Annotated[
        User, Depends(require_global_permission("wxproducts.access.manage"))
    ],
) -> list[ProductAccessPublic]:
    return await product_access.policies(session)


@registration_router.put(
    "/setup/product-access/{kind}",
    response_model=ProductAccessPublic,
    status_code=200,
    responses={
        400: {
            "model": ApiError,
            "description": "Unknown product kind or inactive/non-GMS grade",
        },
        401: {"model": ApiError, "description": "Authentication required"},
        403: {
            "model": ApiError,
            "description": "`wxproducts.access.manage` required, or `step_up_required`",
        },
    },
    summary="Configure authored product grade access",
    description="Replace one product's allowed GMS grades and record an audit event. Needs `wxproducts.access.manage` (a superuser holds it). An empty list permits only superusers. CAP is unchanged. Needs a recent step-up, for a key holder as for a superuser (403 `step_up_required`; only a console or GMS portal session counts, a session of another app is refused).",
)
async def update_product_policy(
    *,
    session: SessionDep,
    current_user: Annotated[
        User, Depends(require_global_permission("wxproducts.access.manage"))
    ],
    token: TokenDep,
    kind: str,
    body: ProductAccessInput,
) -> ProductAccessPublic:
    # Who may open a product is access configuration (ADR-0070 section 3).
    await step_up.require_step_up_on_console(
        session,
        current_user,
        token=token,
        include_holders=True,
    )
    return await product_access.save_policy(session, current_user, kind, body)


@registration_router.get(
    "/setup/catalogue",
    response_model=CataloguePreview,
    summary="Preview missing GMS reference data",
    description="Preview missing ingested grades, approval policies and workflow templates without changing records. Needs hr.setup.manage for the organisation; superusers may act for any organisation.",
    status_code=200,
)
async def preview_catalogue(
    *, session: SessionDep, current_user: HrSetupUser, department_id: str
) -> CataloguePreview:
    return await catalogue.preview(session, current_user, department_id)


@registration_router.post(
    "/setup/catalogue",
    response_model=CataloguePreview,
    summary="Import missing GMS reference data",
    description="Add only missing GMS reference data atomically; preserve existing records and reject conflicts. Needs hr.catalogue.apply for the organisation; superusers may act for any organisation.",
    status_code=200,
)
async def import_catalogue(
    *, session: SessionDep, current_user: HrCatalogueApplier, body: CatalogueApply
) -> CataloguePreview:
    return await catalogue.apply(session, current_user, body.department_id)
