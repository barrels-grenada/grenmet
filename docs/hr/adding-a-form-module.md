# Adding a New HR Form Module

**Status:** Active reference  
**Owner:** GAA (institutional content); maintained by Barrels Grenada  
**Last updated:** 2026-12-11

A repeatable recipe for turning a paper HR form into a FastAPI module, generalized
from `src/hr/parking/` and `src/hr/absentee/`. Follow it whenever a new GAA/HR form
needs to be captured. For the field-mapping of existing forms see
[`forms-inventory.md`](forms-inventory.md).

> Conventions referenced here come from `apps/api/fastapi/AGENTS.md` (two-layer
> models, module-import style, route metadata). Read it first.

Replace `<form>` with the snake_case module name (e.g. `parking`) and `<Form>` with
the PascalCase entity (e.g. `ParkingPermit`) throughout.

## 1. Create the module folder

`src/hr/<form>/` with:

| File | Contents |
|---|---|
| `__init__.py` | empty |
| `models.py` | SQLAlchemy ORM DB model(s) + domain enums |
| `schemas.py` | `<Form>Create` / `<Form>Public` / `<Form>ListPublic` (extend `src.models.BaseModel`) |
| `service.py` | async business logic |
| `router.py` | `APIRouter(prefix="/hr", tags=["hr-<form>"])` |

## 2. Model (`models.py`)

- `__tablename__ = "<table>"`, `__table_args__ = {"schema": "hr"}`.
- Standard request columns so it plugs into the approval engine:
  - `status: RequestStatus` (import from `src.hr.models`)
  - `workflow_instance_id: uuid.UUID | None` → FK `hr.workflow_instance.id`
  - `submitted_by_user_id: uuid.UUID` → FK `user.id`
  - `created_at` / `updated_at` defaulting to `utc_now` (`src.utils.datetime`).
- Use `str, Enum` enums (not `StrEnum`) — kept for consistency because `StrEnum` has different `str()` semantics.

## 3. Schemas (`schemas.py`)

Three classes extending `src.models.BaseModel`: `<Form>Create` (request body),
`<Form>Public` (response — mirrors the DB fields you expose), `<Form>ListPublic`
(`data: list[<Form>Public]` + `count: int`). Never expose the ORM model directly.

## 4. Service (`service.py`)

```python
from src.auth.policy import require_permission
from src.hr.workflow.models import WorkflowType
from src.hr.workflow.service import start_workflow_for_entity

async def create_<form>(*, session, current_user, payload) -> <Form>:
    require_permission(current_user=current_user, permission_key="<form>.<entity>.create")
    obj = <Form>(..., submitted_by_user_id=current_user.id)
    session.add(obj); await session.commit(); await session.refresh(obj)
    obj.workflow_instance_id = await start_workflow_for_entity(
        session=session, current_user=current_user,
        department_id=payload.department_id,
        workflow_type=WorkflowType.<FORM>,
        entity_type="<table>", entity_id=obj.id,
    )
    session.add(obj); await session.commit(); await session.refresh(obj)
    return obj
```

- List endpoints: own-only by default; gate department-wide reads behind
  `"<form>.<entity>.read.department"`.
- Raise typed exceptions from `src/hr/exceptions.py` (add a `<Form>NotFoundError`);
  business-rule failures use `HRValidationError`.

**Returned forms.** An approver can return a submitted form with a required
reason. `workflow/finalize.py` then sets the form's status to
`RequestStatus.RETURNED`. Allow edit and submit in both `DRAFT` and `RETURNED`
with `src.hr.models.EDITABLE_STATUSES` (deleting stays `DRAFT` only, so approval
history is kept). Start each edit, submit and delete with
`src.hr.dependencies.lock_form`, before you look at the status. Before that, and
before a new form is written, call `grants.refuse_deleted_account` for the sender (and
for the person the form is for, when it keeps something about them): a deletion of the
account and a form take turns. Add the form to the `finalize_entity` map and the
`finalize_entity` call condition in `workflow/service.py`, and make its public
schema extend `SubmittedFormPublic` so `returned_reason` reaches the author. The
portal side is `components/hr/request-status.tsx` (`isEditableStatus`,
`RequestStatusBadge`, `ReturnedReason`).

## 5. Router (`router.py`)

`APIRouter(prefix="/hr", tags=["hr-<form>"])`. Every route sets `response_model`,
`status_code`, `summary`, `description`, `responses`, and uses `*` for keyword-only
params. Delegate to `service`; never put business logic in the route.

## 6. Wire it up

- `src/hr/register.py`: add `Mount("hr.<form>", "src.hr.<form>.router:router")` to `mounts`; add the same key to `MOUNT_ORDER` in `src/domains.py` where the route should appear in `openapi.json` (ADR-0031).
- `src/hr/workflow/models.py`: add `WorkflowType.<FORM>`.
- Approval gates are permission keys and named approvers (`workflow/`). Do not add a `can_approve_<form>` flag: the `ApprovalAuthority` flags were read by nothing and are removed (#3244, #3257).
- `src/hr/constants.py`: add `ERROR_<FORM>_NOT_FOUND` (+ any rule messages).
- `src/model_registry.py`: add `"src.hr.<form>.models"` to `LEGACY_MODEL_MODULES`; `alembic/env.py` and the schema-drift test both read that list, so autogenerate sees the new tables.

## 7. Migration

```bash
docker compose exec api uv run --frozen --package fast-back alembic revision --autogenerate -m "hr <form>"
```

Then **review the generated file**: keep only your form's operations (strip anything
unrelated it picked up). Hand-edit for the
PostgreSQL enum gotchas below, then:

```bash
docker compose exec api uv run --frozen --package fast-back alembic upgrade head
```

### PostgreSQL enum gotchas (important)

- **Enums are native PG types** (`sa.Enum(..., name=...)`). Autogenerate **does not**
  detect a *new value* added to an existing enum — hand-add it:
  ```python
  op.execute("ALTER TYPE workflowtype ADD VALUE IF NOT EXISTS '<FORM>'")
  ```
- **`op.add_column` does not auto-create a new enum type** (unlike `create_table`).
  Create it explicitly first, then reference it with `create_type=False`:
  ```python
  from sqlalchemy.dialects import postgresql
  myenum = postgresql.ENUM("A", "B", name="myenum")
  myenum.create(op.get_bind(), checkfirst=True)
  op.add_column("t", sa.Column("c", postgresql.ENUM("A", "B", name="myenum", create_type=False), ...), schema="hr")
  ```
- **Reusing an existing enum** (e.g. `requeststatus`) in a new table: use
  `postgresql.ENUM(..., name="requeststatus", create_type=False)` so it isn't recreated.
- **NOT NULL columns on a populated table** need `server_default=...` on add, then
  `op.alter_column(..., server_default=None, ...)` to match the model.

## 8. Register the permission keys

Every `permission_key="..."` used in `src/` MUST be declared in a module
manifest, or `tests/test_permission_manifests.py` fails. Add a `PermissionDef` per
key to `src/hr/register.py` (`src/auth/permissions.py` collects it into
`PERMISSIONS`), then add the key to whichever `DEFAULT_ROLES` bundles should hold
it and refresh the snapshot with `PERMISSION_CATALOGUE_UPDATE=1`. Grant to real roles via the roles API, and in tests via
`make_role_with_permission(db_async, "<form>.<entity>.create")`.
(`tests/factories.py`). Superusers bypass all checks.

## 9. Approval template is data, too

`start_workflow_for_entity` returns `None` (no approval) unless an **active
`WorkflowTemplate`** exists for that department + `WorkflowType`. Seed a template +
ordered `WorkflowStepTemplate`s (the signature chain) per department via the
`workflow.template.manage` endpoints.

## 10. Tests

Add `tests/hr/test_<form>_service.py` (async, use `db_async` + the factories). Cover:
permission-required, happy path, list scoping, and any business rules. Run:

```bash
docker compose exec api uv run --frozen --package fast-back pytest tests/hr/test_<form>_service.py -q
```

## 11. Contract sync (Ask-First)

New public routes change the OpenAPI contract. Regenerate `openapi.json` and the
TypeScript client (`pnpm generate:api-client`), run `pnpm generate:api-routes`, and update `docs/api/contracts.md` for public routes —
CI fails on drift. Confirm with the user before committing contract changes.
