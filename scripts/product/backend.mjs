// The backend part of a new product: the files of `src/<name>/`, its tests and
// its first migration. Placeholders are filled by `fill`.

const PLACEHOLDER = /__[A-Z_]+__/gu;

/** `parking` to `Parking`: the prefix of the product's Python classes. */
export function classPrefix(name) {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function fill(template, plan) {
  const values = {
    __NAME__: plan.name,
    __TITLE__: plan.title,
    __CLASS__: classPrefix(plan.name),
    __REVISION__: plan.revision,
    __DOWN_REVISION__: plan.downRevision,
    __PORT__: String(plan.port),
    __SITE__: plan.site,
  };
  return template.replace(PLACEHOLDER, (key) => values[key] ?? key);
}

const INIT = `"""__TITLE__ (product module, ADR-0077). Read AGENTS.md first."""
`;

const AGENTS = `# __NAME__ module — agent context

**Owner:** Barrels platform. Product module (ADR-0077, \`src/module_layers.py\`): the backend of __TITLE__. Made by \`scripts/product/new-product.mjs\`; the phone app is \`apps/pwa/__NAME__\`.

## What it owns
- Routes \`/api/v1/__NAME__/...\`: \`me/organisations\` (the app's business picker) and \`org/overview\` (the first screen).
- The database schema \`__NAME__\` in the main database. It has no table yet: the first one comes with \`models.py\`, named in \`register.py\`. Every row carries \`organisation_id\`, and services filter on it in SQL.
- The entitlement \`__NAME__\` (the organisation has the product), the key \`__NAME__.records.read\` and the sign-in key \`app.__NAME__.access\`, held through the role \`__NAME__-member\`.
- \`product.json\`: what the command was given, so \`scripts/product/remove-product.mjs\` can undo it. Delete it once the product is real.

## Invariants
- Imports the kernel and the platform, never another product (\`tests/test_module_boundaries.py\`).
- Every \`org\` route uses \`require_org_permission(key, session_app="__NAME__")\`: an account session or this app's session, an active member, the entitlement and the key. Another organisation is 404.
- No organisation API key reaches it (\`NO_API_KEY_PRODUCTS\`). Allowing one is a decision, not a default.
- Services flush; routers commit (ADR-0090).
- A table with personal data needs an account deletion step in \`register.py\` and an entry in \`tests/personal_data/map.py\`.

## Tests
\`tests/__NAME__/\`.
`;

const REGISTER = `"""What the __NAME__ module adds to the app (ADR-0031 manifest).

Import paths only: \`\`src.database\`\` reads this file (see \`\`src/domain_manifest.py\`\`).
"""

from src.domain_manifest import Domain, Mount, PermissionDef

DOMAIN = Domain(
    name="__NAME__",
    mounts=(
        Mount("__NAME__.me", "src.__NAME__.router:me_router"),
        Mount("__NAME__.org", "src.__NAME__.router:org_router"),
    ),
    schemas=("__NAME__",),
    # The first table comes with models.py: model_modules=("src.__NAME__.models",).
    permissions=(
        # Sign-in to apps/pwa/__NAME__; held through __NAME__-member.
        PermissionDef("app.__NAME__.access", "Sign in to the __TITLE__ app"),
        PermissionDef(
            "__NAME__.records.read",
            "__TITLE__: read the organisation's records",
            binding="organisation",
            entitlement="__NAME__",
        ),
    ),
)
`;

const SCHEMAS = `"""API shapes of __TITLE__ (never the ORM models; ADR-0025)."""

from src.models import BaseModel
from src.organisations.models import MembershipRole


class __CLASS__MyOrganisation(BaseModel):
    """An organisation the caller belongs to that has __TITLE__ (the picker)."""

    id: str
    name: str
    role: MembershipRole


class __CLASS__Overview(BaseModel):
    """The first screen."""

    organisation_id: str
    organisation_name: str
`;

const ROUTER = `"""__TITLE__ routes: \`\`/api/v1/__NAME__/me/...\`\` and \`\`/org/...\`\` (ADR-0025).

Both accept an account session or a __TITLE__ app session; any other app's token is
401. The \`\`org\`\` routes act for the organisation in \`\`X-Barrels-Organisation\`\`.
"""

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends
from fastapi.security import HTTPAuthorizationCredentials

from src.dependencies import SessionDep, TokenDep
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, NOT_FOUND
from src.organisations import service as organisations_service
from src.organisations.dependencies import (
    OrgContext,
    require_org_permission,
    resolve_org_caller,
)
from src.organisations.models import MembershipRole

from . import schemas

APP_KEY = "__NAME__"

me_router = APIRouter(prefix="/__NAME__/me", tags=["__NAME__"])
org_router = APIRouter(prefix="/__NAME__/org", tags=["__NAME__"])


async def _caller_id(session: SessionDep, token: TokenDep) -> uuid.UUID:
    credentials = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)
    user, _ = await resolve_org_caller(session, credentials, APP_KEY)
    return user.id


CallerId = Annotated[uuid.UUID, Depends(_caller_id)]
Reader = Annotated[
    OrgContext,
    Depends(require_org_permission("__NAME__.records.read", session_app=APP_KEY)),
]


@me_router.get(
    "/organisations",
    response_model=list[schemas.__CLASS__MyOrganisation],
    status_code=200,
    summary="List my organisations with __TITLE__",
    description=(
        "The caller's own active memberships in active organisations that have "
        "__TITLE__, with the caller's role, by name."
    ),
    operation_id="__NAME__ListMyOrganisations",
    responses=AUTHENTICATED,
)
async def list_my_organisations(*, session: SessionDep, user_id: CallerId) -> Any:
    rows = await organisations_service.list_entitled_organisations(
        session, user_id, app_key=APP_KEY
    )
    return [
        schemas.__CLASS__MyOrganisation(
            id=organisation.id, name=organisation.name, role=MembershipRole(role)
        )
        for organisation, role in rows
    ]


@org_router.get(
    "/overview",
    response_model=schemas.__CLASS__Overview,
    status_code=200,
    summary="Read the __TITLE__ overview",
    description="The first screen for the organisation the request acts for.",
    operation_id="__NAME__GetOverview",
    responses={**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND},
)
async def get_overview(*, org: Reader) -> Any:
    return schemas.__CLASS__Overview(
        organisation_id=org.organisation_id, organisation_name=org.organisation.name
    )
`;

const TESTS = `"""__TITLE__: who may open it, and who may not."""

from datetime import timedelta

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import apps
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.utils import create_access_token
from src.organisations.models import MembershipRole
from tests.events.roles import user_with_role
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

ORGANISATIONS = "/api/v1/__NAME__/me/organisations"
OVERVIEW = "/api/v1/__NAME__/org/overview"


def app_headers(user: User, app: str, organisation_id: str | None = None):
    token = create_access_token(
        user.id, timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES), app=app
    )
    headers = {"Authorization": f"Bearer {token}"}
    if organisation_id is not None:
        headers["X-Barrels-Organisation"] = organisation_id
    return headers


def test_the_app_is_a_public_client_nobody_can_join_alone() -> None:
    app = apps.get_app("__NAME__")
    assert app.public_client is True
    assert app.self_signup is False
    assert app.methods == frozenset()
    assert app.default_role == "__NAME__-member"


async def test_an_app_session_lists_only_organisations_with_the_product(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await user_with_role(db_async, "__NAME__-member")
    owner = ((user, MembershipRole.OWNER),)
    ours = await make_org(db_async, "With it", members=owner, apps=("__NAME__",))
    await make_org(db_async, "Without it", members=owner)
    await make_org(db_async, "Somebody else", apps=("__NAME__",))

    response = await async_client.get(
        ORGANISATIONS, headers=app_headers(user, "__NAME__")
    )

    assert response.status_code == 200, response.text
    assert response.json() == [{"id": ours.id, "name": "With it", "role": "owner"}]


async def test_an_owner_reads_the_overview_from_the_app_and_the_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await user_with_role(db_async, "__NAME__-member")
    org = await make_org(
        db_async,
        "With it",
        members=((user, MembershipRole.OWNER),),
        apps=("__NAME__",),
    )
    for headers in (app_headers(user, "__NAME__", org.id), headers_for(user, org.id)):
        response = await async_client.get(OVERVIEW, headers=headers)
        assert response.status_code == 200, response.text
        assert response.json() == {
            "organisation_id": org.id,
            "organisation_name": "With it",
        }


async def test_everybody_else_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    owner = await user_with_role(db_async, "__NAME__-member")
    member = await make_user(db_async)
    outsider = await make_user(db_async)
    with_it = await make_org(
        db_async,
        "With it",
        members=((owner, MembershipRole.OWNER), (member, MembershipRole.MEMBER)),
        apps=("__NAME__",),
    )
    without = await make_org(
        db_async, "Without it", members=((owner, MembershipRole.OWNER),)
    )

    async def status(headers: dict[str, str]) -> int:
        return (await async_client.get(OVERVIEW, headers=headers)).status_code

    assert await status({}) == 401
    for headers in ({}, app_headers(owner, "salesbus")):
        response = await async_client.get(ORGANISATIONS, headers=headers)
        assert response.status_code == 401
    # Another app's session, even for the owner.
    assert await status(app_headers(owner, "salesbus", with_it.id)) == 401
    # An outsider does not learn that the organisation exists.
    assert await status(headers_for(outsider, with_it.id)) == 404
    # A member with no role for the product, and an organisation without it.
    assert await status(headers_for(member, with_it.id)) == 403
    assert await status(headers_for(owner, without.id)) == 403
`;

const MIGRATION = `"""__TITLE__: the empty \`\`__NAME__\`\` schema.

Additive: no existing row or column changes. The first table comes in its own
migration.

Revision ID: __REVISION__
Revises: __DOWN_REVISION__
"""

from alembic import op

revision = "__REVISION__"
down_revision = "__DOWN_REVISION__"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE SCHEMA IF NOT EXISTS __NAME__")


def downgrade() -> None:
    # Refuses while a table is left in it: this never deletes records.
    op.execute("DROP SCHEMA IF EXISTS __NAME__")
`;

const API = "apps/api/fastapi";

/** The two folders that belong to the product alone. */
export function backendFolders({ name }) {
  return [`${API}/src/${name}`, `${API}/tests/${name}`];
}

export function migrationPath({ migrationDate, name }) {
  return `${API}/alembic/versions/${migrationDate}_${name}_schema.py`;
}

/** Every new backend file, as [path from the repository root, contents]. */
export function backendFiles(plan) {
  const [source, tests] = backendFolders(plan);
  return [
    [`${source}/__init__.py`, fill(INIT, plan)],
    [`${source}/AGENTS.md`, fill(AGENTS, plan)],
    [`${source}/register.py`, fill(REGISTER, plan)],
    [`${source}/schemas.py`, fill(SCHEMAS, plan)],
    [`${source}/router.py`, fill(ROUTER, plan)],
    [`${tests}/__init__.py`, ""],
    [`${tests}/test_${plan.name}.py`, fill(TESTS, plan)],
    [migrationPath(plan), fill(MIGRATION, plan)],
  ];
}
