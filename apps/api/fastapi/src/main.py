import asyncio
import json
import logging
import re
import time
from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import asynccontextmanager
from importlib import import_module
from types import ModuleType
from typing import Any, cast

import sentry_sdk
from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.openapi.utils import get_openapi
from fastapi.responses import JSONResponse, Response
from fastapi.routing import APIRoute
from pydantic import BaseModel
from scalar_fastapi import get_scalar_api_reference
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from sqlalchemy.exc import DBAPIError, IntegrityError
from starlette.datastructures import Headers, MutableHeaders
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from src import database as main_database
from src import idempotency, operational_metrics, rls, turnstile
from src.auth import app_service, devices, modern_service
from src.auth.config import auth_settings
from src.auth.constants import SCANNER_APP_NAME
from src.auth.lockout import rate_limit_store_warning
from src.auth.startup_secrets import check_api_secrets
from src.cases.report_schemas import PublicReportForm
from src.config import settings
from src.domain_manifest import resolve_router
from src.domains import installed, ordered_mounts
from src.exceptions import (
    AppException,
    app_exception_handler,
    integrity_error_handler,
    query_timeout_handler,
    request_validation_exception_handler,
)
from src.iwxxm.document import preload_schema_in_background
from src.logging_config import configure_logging
from src.models import ValidationErrorResponse
from src.monitoring.schemas import ClientErrorReport
from src.openapi_responses import declare_shared_errors
from src.organisations.dependencies import ORGANISATION_HEADER
from src.rate_limit import DefaultRateLimitMiddleware, limiter, report_missing_store
from src.request_context import (
    REQUEST_ID_HEADER,
    bind_request_id,
    reset_request_id,
    resolve_request_id,
)
from src.telemetry import sentry_options
from src.utils.datetime import utc_now

configure_logging()
# Outside local, refuse to start with a missing or weak secret (#2369).
check_api_secrets(settings, auth_settings)


def _database_of(product: str) -> ModuleType | None:
    """A product's own database module, or None when it was taken out (#2873)."""
    return import_module(f"src.{product}.database") if installed(product) else None


eregister_database = _database_of("eregister")
janitorial_database = _database_of("janitorial")
transport_database = _database_of("transport")
wxproducts_database = _database_of("wxproducts")
wxwatch_database = _database_of("wxwatch")


def _camel_case(value: str) -> str:
    parts = [part for part in re.split(r"[^a-zA-Z0-9]+", value) if part]
    if not parts:
        return "operation"
    return parts[0].lower() + "".join(part.capitalize() for part in parts[1:])


def _operation_domain(route: APIRoute) -> str:
    path = route.path
    if path.startswith("/api/cap") or "/cap/" in path:
        return "cap"
    if "/auth/" in path:
        return "auth"
    for domain in (
        # Before "events": ticketing admin paths name an event, and must not read as Barrels Events.
        "ticketing",
        "hr",
        "wxwatch",
        "wxproducts",
        "eregister",
        "billing",
        "rewards",
        "bookings",
        "utils",
        "janitorial",
        "transport",
        "events",
        "stores",
    ):
        if f"/{domain}" in path:
            return domain
    tag = str((route.tags or ["api"])[0])
    if tag in {
        "login",
        "users",
        "roles",
        "permissions",
        "role-assignments",
        "admin-roles",
        "2fa",
        "browser-auth",
        "modern-auth",
    }:
        return "auth"
    return _camel_case(tag.split("-")[0])


def custom_generate_unique_id(route: APIRoute) -> str:
    """Generate stable, readable operation IDs for generated clients."""
    name = route.name.removesuffix("_endpoint").removesuffix("_route")
    words = name.split("_")
    if words and words[0] == "read":
        words[0] = "get"
    operation = _camel_case("_".join(words))
    return f"{_operation_domain(route)}{operation[0].upper()}{operation[1:]}"


# Show docs only in selected envs (best practice: hide in production)
SHOW_DOCS_ENVIRONMENTS = ("local", "staging")

OPENAPI_TAGS = [
    {
        "name": "carpark",
        "description": "Barrels Parking: an organisation's car parks and how full they are (carpark entitlement, organisation-bound keys), and what its public site shows.",
    },
    {
        "name": "fleet",
        "description": "Organisation keys, vehicle checks and repairs.",
    },
    {
        "name": "cases",
        "description": "Case engine (safety management first): cases, the ICAO Doc 9859 risk grid, risk assessments and corrective actions for an organisation, one programme per path and product (ADR-0069).",
    },
    {
        "name": "workorders",
        "description": "Organisation work orders, assets and preventive maintenance.",
    },
    {
        "name": "inspections",
        "description": "Inspections: checklist templates, plans, inspections made offline on a phone and findings for an organisation (inspections entitlement, organisation-bound keys).",
    },
    {
        "name": "tenancies",
        "description": "Airport units, tenants, tenancy agreements and handovers for explicitly assigned members.",
    },
    {
        "name": "requests",
        "description": "Public requests: typed forms on an organisation's site, a state lookup, and the staff inbox with found items (requests entitlement, organisation-bound keys).",
    },
    {
        "name": "incidents",
        "description": "Incidents: draft, open and closed incidents with a shared response timeline, notes and category checklists for an organisation (incidents entitlement, organisation-bound keys).",
    },
    {
        "name": "analytics",
        "description": "Analytics: an organisation's own daily totals and CSV export, counts only (analytics entitlement, organisation-bound key, ADR-0075).",
    },
    {
        "name": "forecast-verification",
        "description": "Forecast verification: published forecasts scored against approved MBIA observations, daily rows and a summary (gaa-admin entitlement, organisation-bound key).",
    },
    {
        "name": "passes",
        "description": "Organisation access passes, visitor returns and security desk checks.",
    },
    {
        "name": "guarding",
        "description": "Security shifts: posts, patrol rounds, handovers and confidential security reports (guarding entitlement, grant-only organisation-bound keys).",
    },
    {
        "name": "opslog",
        "description": "Operations log: named logbooks, categories, time-stamped entries and comments for an organisation (opslog entitlement, organisation-bound keys).",
    },
    {
        "name": "ticketing-me",
        "description": f"{SCANNER_APP_NAME} self service: the organisations the signed-in organiser may run {SCANNER_APP_NAME} for (printix app session).",
    },
    {
        "name": "ticketing-org",
        "description": f"{SCANNER_APP_NAME} organiser access: read-only event list and summary for an organisation's members (printix app, authenticator session).",
    },
    {
        "name": "ticketing-admin",
        "description": f"{SCANNER_APP_NAME} ticket registry: events, ticket import, tickets and gate pairings (superuser with two-step sign-in).",
    },
    {
        "name": "ticketing-scanner",
        "description": f"{SCANNER_APP_NAME} at the gate: admit a scanned ticket and read the live count, authenticated by a gate pairing secret.",
    },
    {"name": "audit", "description": "Record change history."},
    {
        "name": "feature-flags",
        "description": "Feature flags with success metrics and audience rules.",
    },
    {"name": "auth", "description": "Authentication, identity, and account security."},
    {"name": "billing", "description": "Billing and subscription operations."},
    {
        "name": "bookings",
        "description": "Barrels Bookings: services, availability and appointments.",
    },
    {
        "name": "rewards",
        "description": "Barrels ID rewards: stamp cards, trust badges, redemption.",
    },
    {
        "name": "payments",
        "description": "Barrels Payments: intents, callbacks, refunds and the ledger.",
    },
    {
        "name": "browser-auth",
        "description": "Browser session authentication operations.",
    },
    {"name": "cap", "description": "CAP authoring and hazard alert operations."},
    {"name": "cap-public", "description": "Public CAP alert feeds and formats."},
    {
        "name": "environment",
        "description": "Public marine, UV and dust forecasts (Copernicus; not a GMS product).",
    },
    {
        "name": "models-guidance",
        "description": (
            "Raw ECMWF and NOAA model point guidance for GMS Pro "
            "(not an official GMS forecast)."
        ),
    },
    {
        "name": "flights",
        "description": "Public recent flight movements (OpenSky, research use).",
    },
    {
        "name": "contact",
        "description": "Public website contact forms (no sign-in).",
    },
    {
        "name": "feedback",
        "description": "Anonymous 'Was this page helpful?' answers (no sign-in).",
    },
    {
        "name": "subscriptions",
        "description": "Public mailing-list sign-up with double opt-in (no sign-in).",
    },
    {
        "name": "content-distribution",
        "description": "Social posts saved by the CMS (shared-secret hook) and their per-platform status for staff. Dry run only.",
    },
    {
        "name": "push",
        "description": "Browser push subscriptions for public alerts (no sign-in).",
    },
    {
        "name": "eregister",
        "description": "Electronic weather observation registration.",
    },
    {"name": "governance", "description": "Access governance and policy operations."},
    {"name": "hr", "description": "Human resources profile operations."},
    {"name": "hr-absentee", "description": "HR absentee reporting operations."},
    {
        "name": "hr-attendance",
        "description": "Actual shift arrival, departure and supervisor review.",
    },
    {"name": "hr-calendar", "description": "HR calendar operations."},
    {"name": "hr-dailystatus", "description": "HR daily status reporting operations."},
    {"name": "hr-dashboard", "description": "HR dashboard operations."},
    {"name": "hr-documents", "description": "HR document operations."},
    {"name": "hr-exchange", "description": "HR shift exchange operations."},
    {"name": "hr-leave", "description": "HR leave request operations."},
    {"name": "hr-parking", "description": "HR parking permit operations."},
    {"name": "hr-rosters", "description": "HR roster and scheduling operations."},
    {
        "name": "hr-signatures",
        "description": "HR signature and signed document operations.",
    },
    {"name": "hr-timesheets", "description": "HR timesheet operations."},
    {"name": "hr-training", "description": "HR training record operations."},
    {"name": "hr-workflows", "description": "HR workflow and approval operations."},
    {"name": "janitorial", "description": "Janitorial catalogue operations."},
    {
        "name": "stores",
        "description": "Internal stores catalogue, stock and requisitions.",
    },
    {"name": "login", "description": "Login, token, and password recovery operations."},
    {
        "name": "modern-auth",
        "description": "Modern authentication and recovery operations.",
    },
    {
        "name": "notifications",
        "description": "In-app notifications, email preferences and settings.",
    },
    {
        "name": "contacts",
        "description": "An organisation's contact book: people, consent and erasure.",
    },
    {
        "name": "organisations",
        "description": "Platform organisations and the caller's memberships.",
    },
    {
        "name": "webhooks-out",
        "description": "Signed outbound webhooks for organisations.",
    },
    {
        "name": "profile-images",
        "description": "Profile photos: your own, and those of people in your organisations.",
    },
    {"name": "permissions", "description": "Permission administration operations."},
    {
        "name": "role-assignments",
        "description": "Role assignment administration operations.",
    },
    {"name": "roles", "description": "Role administration operations."},
    {
        "name": "admin-roles",
        "description": "Admin console roles, role grants and people (ADR-0070).",
    },
    {"name": "staff-setup", "description": "Staff setup and configuration operations."},
    {"name": "transport", "description": "Transport timetable operations."},
    {
        "name": "events",
        "description": "Barrels Events: listings, groups, members and messaging.",
    },
    {"name": "users", "description": "User administration operations."},
    {"name": "utils", "description": "Health, readiness, and utility operations."},
    {"name": "weather-images", "description": "Weather image retrieval operations."},
    {
        "name": "storage",
        "description": "Organisation-scoped uploads and file reads.",
    },
    {"name": "wxproducts", "description": "Weather product authoring and publication."},
    {
        "name": "wxwatch",
        "description": "Weather archive, ingestion, and derivation operations.",
    },
]

# Sync SDKs: If you add a sync-only I/O library (e.g. sync HTTP/SMTP client), run its
# calls in a threadpool via fastapi.concurrency.run_in_threadpool to avoid blocking the event loop.


# Fire-and-forget mail still sending at shutdown (sign-in codes, password setup,
# security alerts) gets this long. Budget: uvicorn's 15 s graceful shutdown, then
# this drain, then closing the engines, all inside the deploy stop_grace_period of
# 25 s (Dockerfile.prod, docker-compose.deploy.yml; tests/test_mail_drain.py).
MAIL_DRAIN_SECONDS = 7.0


async def drain_background_mail(wait_seconds: float = MAIL_DRAIN_SECONDS) -> int:
    """Wait up to ``wait_seconds`` for scheduled mail; return how many are left.

    Nothing is cancelled: a send that runs over is cut off by the process exit.
    Mail sent through BackgroundTasks needs no drain, because the server finishes
    a response, background tasks included, before it shuts down."""
    pending = [
        task
        for task in (
            *app_service._pending_code_emails,
            *modern_service._pending_setup_emails,
            *devices._pending_alerts,
        )
        if not task.done()
    ]
    if not pending:
        return 0
    _done, left = await asyncio.wait(pending, timeout=wait_seconds)
    if left:
        logging.getLogger(__name__).warning(
            "%d background emails still sending at shutdown", len(left)
        )
    return len(left)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncGenerator[None]:
    """Lifespan context manager for startup and shutdown (preferred over on_event)."""
    # Startup
    # No store outside local work: every limit fails open. Error log and Sentry (#2342).
    report_missing_store(rate_limit_store_warning())
    # Production may run without the bot check only by this switch (#2665). Error log
    # and Sentry, production only; the alert itself can never stop start-up.
    turnstile.report_emergency_off(settings.ENVIRONMENT)
    # The IWXXM schema loads in the background (about 8 s), so the first accept does not wait.
    preload_schema_in_background()
    if settings.DB_RLS_TENANT_CONTEXT_ENABLED:
        async with main_database.async_session_factory() as rls_session:
            await rls.verify_connecting_role(rls_session)
    try:
        yield
    finally:
        await drain_background_mail()
        # Return every pooled connection to Postgres on shutdown or redeploy;
        # one engine failing to close is logged and never stops the others.
        closers: list[tuple[str, Callable[[], Awaitable[None]]]] = [
            (name, database.close_engine)
            for name, database in (
                ("wxproducts", wxproducts_database),
                ("eregister", eregister_database),
                ("wxwatch", wxwatch_database),
                ("janitorial", janitorial_database),
                ("transport", transport_database),
            )
            if database
        ]
        closers.append(("main", main_database.async_engine.dispose))
        for name, close in closers:
            try:
                await close()
            except Exception:
                logging.getLogger(__name__).exception(
                    "database engine %s failed to close", name
                )


if settings.SENTRY_DSN and settings.ENVIRONMENT != "local":
    sentry_sdk.init(
        dsn=str(settings.SENTRY_DSN),
        environment=settings.ENVIRONMENT,
        **sentry_options(),
    )

# Configure app settings based on environment
app_configs: dict[str, Any] = {
    "title": settings.PROJECT_NAME,
    "version": "1.0.0",
    "generate_unique_id_function": custom_generate_unique_id,
    "description": (
        "The Barrels Grenada API for authenticated administration, human resources, "
        "weather products, CAP alerts, and observation registration."
    ),
    "contact": {"name": "Barrels Grenada maintainers"},
    "license_info": {"name": "Proprietary"},
    "openapi_tags": OPENAPI_TAGS,
}
if settings.ENVIRONMENT in SHOW_DOCS_ENVIRONMENTS:
    app_configs["openapi_url"] = f"{settings.API_V1_STR}/openapi.json"
    app_configs["docs_url"] = "/swagger"
    app_configs["redoc_url"] = "/redoc"
else:
    app_configs["openapi_url"] = None
    app_configs["docs_url"] = None
    app_configs["redoc_url"] = None

openapi_url: str | None = cast(str | None, app_configs.get("openapi_url"))
docs_url: str | None = cast(str | None, app_configs.get("docs_url"))
redoc_url: str | None = cast(str | None, app_configs.get("redoc_url"))
server_url = str(
    settings.API_BASE_URL
    or {
        "local": "http://localhost:8000",
        "staging": "https://api.staging.barrels.gd",
        "production": "https://api.barrels.gd",
    }[settings.ENVIRONMENT]
)

app = FastAPI(
    title=str(app_configs.get("title", "")),
    description=str(app_configs.get("description", "")),
    version=str(app_configs.get("version", "")),
    contact=cast(dict[str, Any], app_configs["contact"]),
    license_info=cast(dict[str, Any], app_configs["license_info"]),
    servers=[{"url": server_url}],
    openapi_tags=cast(list[dict[str, str]], app_configs["openapi_tags"]),
    generate_unique_id_function=custom_generate_unique_id,
    responses={422: {"model": ValidationErrorResponse}},
    openapi_url=openapi_url,
    docs_url=docs_url,
    redoc_url=redoc_url,
    lifespan=lifespan,
)
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, cast(Any, _rate_limit_exceeded_handler))

# Request logging wraps the CORS middleware, so rejected preflights are visible.
logger = logging.getLogger("src.request")
_HTTP_METHODS = frozenset({"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"})


class RequestLoggingMiddleware:
    """Pure ASGI request logging: request ID, one log line and request metrics.

    Plain ASGI instead of ``BaseHTTPMiddleware`` keeps streamed responses
    unbuffered and runs the endpoint in the same context as the bound ID.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        start = time.perf_counter()
        received_at = utc_now()
        status = 500
        request_id = resolve_request_id(Headers(scope=scope).get(REQUEST_ID_HEADER))
        # Request.state reads scope["state"]; the 500 handler looks the ID up there.
        state = scope.setdefault("state", {})
        state["request_id"] = request_id
        # For a route that must know which of two requests came first, whatever held it up.
        state["received_at"] = received_at
        token = bind_request_id(request_id)
        sentry_sdk.set_tag("request_id", request_id)

        async def send_with_request_id(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
                # ASGI makes "headers" optional on the start message.
                message.setdefault("headers", [])
                MutableHeaders(scope=message)[REQUEST_ID_HEADER] = request_id
            await send(message)

        try:
            await self.app(scope, receive, send_with_request_id)
        finally:
            try:
                duration_s = time.perf_counter() - start
                route = getattr(scope.get("route"), "path", "unmatched")
                method = scope["method"]
                logger.info(
                    "request route=%s status=%s duration=%.3fs request_id=%s",
                    route,
                    status,
                    duration_s,
                    request_id,
                    extra={
                        # The method is client text: only known ones are logged.
                        "method": method if method in _HTTP_METHODS else "OTHER",
                        "route_template": route,
                        "status": status,
                        "duration_ms": round(duration_s * 1000, 1),
                    },
                )
                await operational_metrics.record_request(route, status, duration_s)
            finally:
                reset_request_id(token)


async def unhandled_exception_handler(request: Request, _exc: Exception) -> Response:
    # Runs in ServerErrorMiddleware, outside the logging middleware, so the
    # header is added here; Starlette re-raises afterwards so Sentry still sees it.
    request_id = getattr(request.state, "request_id", None)
    headers = {REQUEST_ID_HEADER: request_id} if request_id else {}
    return JSONResponse(
        {"detail": "Internal Server Error"}, status_code=500, headers=headers
    )


app.add_exception_handler(Exception, unhandled_exception_handler)

# Innermost, so a 429 still gets CORS headers and is logged.
app.add_middleware(DefaultRateLimitMiddleware, limiter=limiter)


def cors_options(origins: list[str]) -> dict[str, Any]:
    """The CORS settings for these origins: exact origins only, never a pattern.

    One place, so ``tests/test_browser_app_cors.py`` checks what is mounted."""
    return {
        "allow_origins": origins,
        "allow_credentials": True,
        "allow_methods": ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        # Every header a browser caller sends beyond the safelisted ones. A
        # browser drops the whole request when its preflight names another: the
        # Shop Keeper till and Salesbus send Idempotency-Key from the browser.
        "allow_headers": [
            "Authorization",
            "Content-Type",
            ORGANISATION_HEADER,
            idempotency.HEADER_NAME,
            # Scan volunteers have no account (#4003): the invite secret and device id.
            "X-Scan-Invite",
            "X-Scan-Device",
        ],
        # Response headers a browser caller may read: the request ID, and the
        # back-off on a 429 so the phone apps wait as long as the API asks.
        "expose_headers": [REQUEST_ID_HEADER, "Retry-After"],
    }


# Set all CORS enabled origins
if settings.all_cors_origins:
    app.add_middleware(CORSMiddleware, **cors_options(settings.all_cors_origins))
app.add_middleware(RequestLoggingMiddleware)


def _mount_routers() -> None:
    """Every module's routers, from its manifest, in ``MOUNT_ORDER`` (ADR-0031)."""
    for mount in ordered_mounts():
        router = resolve_router(mount.router)
        if mount.versioned:
            app.include_router(router, prefix=settings.API_V1_STR)
        else:
            app.include_router(router)


_mount_routers()


# Register exception handlers
app.add_exception_handler(AppException, app_exception_handler)  # type: ignore[arg-type]
app.add_exception_handler(RequestValidationError, request_validation_exception_handler)
app.add_exception_handler(IntegrityError, integrity_error_handler)  # type: ignore[arg-type]
app.add_exception_handler(DBAPIError, query_timeout_handler)

# Include private router for local development. It mounts after every
# MOUNT_ORDER router, so a path it shares with one of them loses (ADR-0031).
if settings.ENVIRONMENT == "local":
    try:
        from src.private.router import (  # type: ignore[import-untyped]
            router as private_router,
        )

        app.include_router(private_router, prefix=settings.API_V1_STR)
    except ImportError:
        # Private module is optional
        pass


if settings.ENVIRONMENT in SHOW_DOCS_ENVIRONMENTS:
    # Scalar renders the OpenAPI schema, which is only served in these
    # environments; registering it elsewhere serves a page that cannot load.
    @app.get("/scalar", include_in_schema=False)
    def get_scalar_docs() -> Any:
        return get_scalar_api_reference(
            openapi_url=openapi_url,
            title=settings.PROJECT_NAME,
        )


def _lift_inline_enums(schema: dict[str, Any]) -> None:
    """Promote inline enum properties to reusable OpenAPI components."""
    components = schema.setdefault("components", {}).setdefault("schemas", {})
    known: dict[str, str] = {}

    def pascal(value: str) -> str:
        separated = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", value)
        return "".join(
            part.capitalize() for part in re.split(r"[^a-zA-Z0-9]+", separated) if part
        )

    def walk(node: Any, context: str, check_self: bool = True) -> Any:
        if isinstance(node, list):
            return [walk(value, context, True) for value in node]
        if not isinstance(node, dict):
            return node
        if check_self and "enum" in node and "$ref" not in node:
            signature = json.dumps(
                {"type": node.get("type", "string"), "enum": node["enum"]},
                sort_keys=True,
            )
            name = known.get(signature)
            if name is None:
                name = f"{pascal(context)}Enum"
                base = name
                suffix = 2
                while name in components and components[name] != node:
                    name = f"{base}{suffix}"
                    suffix += 1
                known[signature] = name
                components[name] = {
                    key: value for key, value in node.items() if key != "title"
                }
            return {"$ref": f"#/components/schemas/{name}"}
        return {
            key: walk(value, f"{context}{pascal(key)}", True)
            for key, value in node.items()
        }

    for name, model in list(components.items()):
        components[name] = walk(model, name, False)
    for path, path_item in schema.get("paths", {}).items():
        for method, operation in path_item.items():
            if not isinstance(operation, dict) or method == "parameters":
                continue
            context = operation.get("operationId") or f"{method}{path}"
            path_item[method] = walk(operation, pascal(context), True)


BINARY_FILE = {"title": "BinaryFile", "type": "string", "format": "binary"}


def _name_binary_bodies(schema: dict[str, Any]) -> None:
    """Point inline binary request bodies (raw uploads) at one named component,
    so the generated client gets a named type instead of an anonymous one."""
    found = False
    for item in schema.get("paths", {}).values():
        for operation in item.values():
            if not isinstance(operation, dict):
                continue
            content = (operation.get("requestBody") or {}).get("content", {})
            for media in content.values():
                if media.get("schema") == {"type": "string", "format": "binary"}:
                    media["schema"] = {"$ref": "#/components/schemas/BinaryFile"}
                    found = True
    if found:
        schema.setdefault("components", {}).setdefault("schemas", {})["BinaryFile"] = (
            BINARY_FILE
        )


def _custom_openapi() -> dict[str, Any]:
    if app.openapi_schema:
        return app.openapi_schema
    schema = get_openapi(
        title=app.title,
        version=app.version,
        openapi_version=app.openapi_version,
        description=app.description,
        routes=app.routes,
        tags=OPENAPI_TAGS,
        servers=app.servers,
        terms_of_service=app.terms_of_service,
        contact=app.contact,
        license_info=app.license_info,
    )
    _lift_inline_enums(schema)
    _name_binary_bodies(schema)
    declare_shared_errors(schema)
    # Streamed bodies have no FastAPI body parameter. Register their schemas and
    # nested models so the client generator can resolve every reference.
    components = schema.setdefault("components", {}).setdefault("schemas", {})
    # The second one is the report form without sign-in (cases' public router).
    streamed: list[type[BaseModel]] = [ClientErrorReport, PublicReportForm]
    if installed("eregister"):
        streamed.append(import_module("src.eregister.schemas").StationReadingBatch)
    for model in streamed:
        body = model.model_json_schema(
            mode="validation", ref_template="#/components/schemas/{model}"
        )
        components.update(body.pop("$defs", {}))
        components[model.__name__] = body
    app.openapi_schema = schema
    return schema


app.openapi = _custom_openapi  # type: ignore[method-assign]
