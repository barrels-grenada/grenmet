"""Cross-user and cross-organisation access matrix (issues #2344, #2381).

Every ``me`` and ``org`` zone route (ADR-0025) with a path parameter, in every
domain the application mounts, is either a generated case or listed in ``ALLOWED``
with a reason. The domains are read from the routes, not from a list, so a new
domain is walked from its first route. A generated case creates a record that
belongs to user or organisation A, then:

- calls the route as B (another person, or the owner of organisation B acting for
  B): the answer must be 403 or 404, never a success;
- for ``org`` routes, calls it as B naming A's organisation in the header (B is not
  a member): again 403 or 404;
- for the domains in ``STATE_TABLES``, reads the domain's tables before and after
  B's calls: a refused request must leave every row as it was;
- calls it as A (the control): the answer must not be 401, 403 or 404, so the
  record exists and the request is well formed, and B's refusal is meaningful.

B is called first, so a write that A's control makes cannot hide a leak. A new
route fails ``test_every_route_is_covered`` until it has a case or an allowlist
entry. Never allowlist a route to make the matrix pass.
"""

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal

import httpx
import pytest
from cryptography.fernet import Fernet
from fastapi.routing import APIRoute, iter_route_contexts
from pydantic import SecretStr
from sqlalchemy import Table, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service as auth_service
from src.auth.config import auth_settings
from src.auth.models import RoleAssignmentScope, User, UserImage
from src.auth.models import Session as LoginSession
from src.auth.utils import create_access_token
from src.aviationmet import taf_schedule
from src.bookings import external_calendar
from src.bookings.models import (
    AvailabilityException,
    BookingExceptionKind,
    BusinessClosure,
    ExternalCalendarFeed,
    GalleryPhoto,
    WaitlistEntry,
)
from src.cases.hazard_models import PublicReport, ReportPlace
from src.commerce.constants import APP_KEY as COMMERCE_APP
from src.config import settings
from src.contacts import service as contacts_service
from src.database import async_session_factory
from src.events import dependencies as events_deps
from src.events.config import events_settings
from src.events.models import ScanJob
from src.events.service import scan_jobs, scan_volunteers
from src.feature_flags import service as flags
from src.feature_flags.models import FeatureFlag
from src.feature_flags.releases import PURCHASE_ORDERS
from src.hr.documents import service as hr_documents_service
from src.hr.documents.models import DocumentCategory, EmployeeDocument
from src.hr.models import Organisation
from src.hr.read_sign.models import (
    ReadSignDocument,
    ReadSignReceipt,
    ReadSignVersion,
)
from src.inspections.models import Finding
from src.main import app
from src.organisations import service as org_service
from src.organisations.config import organisations_settings
from src.organisations.models import (
    MembershipGrant,
    MembershipRole,
    OrganisationApp,
    PlatformOrganisation,
    new_grant_id,
)
from src.orm import Base
from src.profile_images import service as photo_service
from src.rate_limit import limiter
from src.requests.models import SenderRequest
from src.rewards import service as rewards_service
from src.rewards.config import rewards_settings
from src.rewards.schemas import ProgramCreate
from src.rewards_gamification import service as gamification
from src.rewards_gamification.models import CheckIn, Trail
from src.rewards_social import service as social
from src.rewards_social.models import Challenge, ChallengeMetric, Gift
from src.storage import service as storage
from src.storage.models import OrgUpload, UploadStatus
from src.stores import models as stores
from src.ticketing.models import TicketingScanExport
from src.utils.datetime import utc_now
from src.webhooks_out import delivery, ssrf
from src.workorders.models import WorkOrderAsset
from tests.aviationmet.test_warning_routes import _grant as grant_role
from tests.bookings.test_bookings_api import _booking, _configure
from tests.events import conftest as events_conftest
from tests.events.support import OVERRIDDEN, SessionFactory
from tests.events.test_paid_orders import _order, _shop, _tickets, make_user
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
)
from tests.factories import make_user as make_db_user
from tests.hr import payroll_setup
from tests.organisations.support import headers_for, make_org
from tests.profile_images.test_profile_images import FakeStore, _jpeg
from tests.stores import test_purchase_orders as purchasing
from tests.tenancies import support as property_support
from tests.ticketing import org_support as ticketing_support
from tests.ticketing.support import make_event, make_pairing, make_ticket
from tests.ticketing.test_scan_exports import FakeStore as ExportStore

events_db = events_conftest.events_db

API = settings.API_V1_STR
ZONES = ("me", "org")
REFUSED = {403, 404}
#: Entitlements both organisations hold, so B is refused for the record, not the app.
APPS = (
    "bookings",
    "payments",
    "contacts",
    "rewards",
    "events",
    "webhooks",
    "ticketing",
    "opslog",
    "fleet",
    "incidents",
    "workorders",
    "inspections",
    "tenancies",
    "passes",
    "guarding",
    "requests",
    "safety",
    "carpark",
    "aviationmet",
)
#: Domains with ``me``/``org`` routes the matrix does not walk, and why. Empty since
#: #2381: every domain is walked, so a new domain fails ``test_every_route_is_covered``
#: until it has cases. An entry here needs an issue number and an edit to the pinned
#: set in ``test_no_domain_is_exempt``. Never add one to make the matrix pass.
PENDING_DOMAINS: dict[str, str] = {}


def _tables(schema: str) -> tuple[Table, ...]:
    return tuple(t for t in Base.metadata.tables.values() if t.schema == schema)


#: Tables a refused request must leave exactly as they were, by domain (the first
#: path segment). Every row is read before and after B's calls.
STATE_TABLES: dict[str, tuple[Table, ...]] = {
    "auth": (Base.metadata.tables[LoginSession.__tablename__],),
    "cases": _tables("cases"),
    "fleet": _tables("fleet"),
    "incidents": _tables("incidents"),
    "workorders": _tables("workorders"),
    "stores": _tables("stores"),
    "inspections": _tables("inspections"),
    "tenancies": _tables("tenancies"),
    "passes": _tables("passes"),
    "guarding": _tables("guarding"),
    "requests": _tables("requests"),
    "carpark": _tables("carpark"),
    "aviationmet": _tables("aviationmet"),
    "opslog": _tables("opslog"),
    "ticketing": _tables("printix"),
    "profile-images": (Base.metadata.tables[UserImage.__tablename__],),
}

Params = dict[str, str]
Auth = Literal["org", "account", "events", "hr", "app-org"]


@dataclass
class Tenant:
    """One side of the matrix: an organisation, its owner and a plain person."""

    org_id: str
    owner: User
    person: User
    #: The person's app session (Events, HR self-service), set by the factory.
    app_headers: dict[str, str] = field(default_factory=dict)


@dataclass
class World:
    db: AsyncSession
    client: httpx.AsyncClient
    events: SessionFactory
    monkeypatch: pytest.MonkeyPatch
    a: Tenant
    b: Tenant


Factory = Callable[[World], Awaitable[Params]]


@dataclass(frozen=True)
class Case:
    method: str
    path: str  # relative to the API prefix
    make: Factory
    body: dict[str, Any] | Callable[[Params], dict[str, Any]] | None = None
    auth: Auth = "org"
    #: False where A's own call is refused for a business reason (a state
    #: conflict or rule), not for access: the control then only rules out
    #: 401, 403, 404 and 5xx instead of requiring a 2xx.
    control_ok: bool = True
    #: What B sends acting for its own organisation, where the body must name a
    #: record B may use (its own upload, its own member) to reach the ownership
    #: check on A's record instead of failing validation first.
    other_body: Callable[[Params], dict[str, Any]] | None = None
    #: A multipart upload sent instead of a JSON body.
    files: dict[str, tuple[str, bytes, str]] | None = None
    #: The exact status A's control answers, where success is not a 2xx (a
    #: redirect to the stored image).
    control_status: int | None = None
    #: Query parameters sent on every call, where the organisation is named in the
    #: query and not the header (the HR organisation zone, ``organisation_id``).
    query: Callable[[Params], dict[str, str]] | None = None


PROGRAMME = (
    "the parameter is the programme (a product name such as safety), not a record; "
    "the route reads or writes only the header organisation's own "
)

#: (method, path) of in-scope routes the matrix does not generate, and why.
ALLOWED: dict[tuple[str, str], str] = {
    **dict.fromkeys(
        (
            ("GET", "/transport/me/stops/{stop_id}/next-bus"),
            ("GET", "/transport/me/stops/{stop_id}/timetable"),
        ),
        "the item is a stop of the published timetable, shared by every rider; the "
        "staff bus has no organisation and the answer holds no person's record",
    ),
    (
        "GET",
        "/auth/apps/{app}/me",
    ): "the parameter is an app name, not a record; the answer is the caller's own "
    "identity in that app",
    (
        "GET",
        "/auth/apps/{app}/me/apps",
    ): "the parameter is an app name, not a record; the answer is the caller's own "
    "app keys, and tests/auth/test_app_shelf.py proves a second person's token never "
    "lists the first person's apps",
    (
        "PUT",
        "/eregister/org/qc-limits/{element}",
    ): "the eRegister is one GMS register in a separate database with no "
    "organisations (the key is global, no OrgContext); the parameter is an element "
    "name, not a record, and the write is gated by eregister.qc_limits.set alone "
    "(tests/test_eregister_qc_limits.py::test_each_action_needs_its_own_key)",
    **dict.fromkeys(
        (
            ("POST", "/eregister/org/old-hours/{old_hour_id}/refuse"),
            ("POST", "/eregister/org/old-hours/{old_hour_id}/take-back"),
        ),
        "the eRegister is one GMS register in a separate database with no "
        "organisations (the keys are global, no OrgContext); refusing needs "
        "eregister.observations.reject, and a person takes back only their own "
        "(tests/test_eregister_old_hours.py::"
        "test_an_hour_is_taken_back_by_its_person_or_refused_with_the_key)",
    ),
    (
        "POST",
        "/janitorial/me/visits/{visit_id}/complete",
    ): "janitorial is a separate database with no organisations; the visit is "
    "matched to the caller's own staff record in the query, and another cleaner's "
    "visit answers 404 (tests/janitorial/test_cleaner_api.py)",
    (
        "POST",
        "/janitorial/me/visits/{visit_id}/photos",
    ): "janitorial is a separate database with no organisations; the visit is "
    "matched to the caller's own staff record in the query (another cleaner's visit "
    "answers 404) and the photo's organisation is the contractor's, never the "
    "client's (tests/janitorial/test_problems_api.py)",
    (
        "POST",
        "/janitorial/me/shift-assignments/{assignment_id}/clock-in",
    ): "janitorial is a separate database with no organisations; the assignment "
    "is matched to the caller's own staff record in the query, and another "
    "cleaner's shift answers 404 with nothing written "
    "(tests/janitorial/test_cleaner_api.py)",
    (
        "POST",
        "/janitorial/me/problems/{problem_id}/photos",
    ): "same as the visit photo: the report is matched to the caller's own staff "
    "record in the query and another cleaner's report answers 404 "
    "(tests/janitorial/test_problems_api.py)",
    ("GET", "/cases/org/{programme}/me"): PROGRAMME + "caller permissions",
    ("GET", "/cases/org/{programme}/members"): PROGRAMME + "active members",
    ("GET", "/cases/org/{programme}/work"): PROGRAMME + "cases",
    ("GET", "/cases/org/{programme}/cases"): PROGRAMME + "cases",
    ("POST", "/cases/org/{programme}/cases"): PROGRAMME + "cases",
    ("GET", "/cases/org/{programme}/contributing-factors"): PROGRAMME + "factors",
    ("POST", "/cases/org/{programme}/contributing-factors"): PROGRAMME + "factors",
    ("GET", "/cases/org/{programme}/risk-grid"): PROGRAMME + "risk grid",
    ("PUT", "/cases/org/{programme}/risk-grid"): PROGRAMME + "risk grid",
    ("GET", "/cases/org/{programme}/hazards"): PROGRAMME + "hazards",
    ("POST", "/cases/org/{programme}/hazards"): PROGRAMME + "hazards",
    ("GET", "/cases/org/{programme}/hazards/overdue"): PROGRAMME + "hazards",
    ("GET", "/cases/org/{programme}/hazard-classes"): PROGRAMME + "hazard classes",
    ("POST", "/cases/org/{programme}/hazard-classes"): PROGRAMME + "hazard classes",
    ("GET", "/cases/org/{programme}/report-places"): PROGRAMME + "report places",
    ("POST", "/cases/org/{programme}/report-places"): PROGRAMME + "report places",
    ("GET", "/cases/org/{programme}/report-settings"): PROGRAMME + "report settings",
    ("PUT", "/cases/org/{programme}/report-settings"): PROGRAMME + "report settings",
    ("GET", "/cases/org/{programme}/reports"): PROGRAMME + "reports",
    (
        "GET",
        "/cases/org/{programme}/reports/{report_id}/contact",
    ): "the owner does not hold this key (it is grant-only, from an owner with a "
    "two-step session), so no matrix call can reach it; another organisation's "
    "holder gets 404 and nothing is recorded "
    "(tests/cases/test_report_contact_grant.py)",
    (
        "GET",
        "/bookings/me/businesses/{slug}/choices",
    ): "the slug names a public business page; the answer is the caller's own "
    "choices there, never another person's",
    (
        "PUT",
        "/payments/org/merchant-accounts/{provider}",
    ): "the parameter is a provider name (stripe, wipay), not a record; the route "
    "only writes the header organisation's own account",
    (
        "GET",
        "/rewards/me/leaderboards/{scope_kind}/{scope_id}",
    ): "a board scope (an organisation or trail) is open to anyone; it lists only "
    "people who opted in, under aliases (tests/rewards_social/test_social.py)",
    (
        "PUT",
        "/rewards/me/leaderboard-opt-ins/{scope_kind}/{scope_id}",
    ): "joins a public board scope; it writes only the caller's own opt-in",
    (
        "DELETE",
        "/rewards/me/leaderboard-opt-ins/{scope_kind}/{scope_id}",
    ): "withdraws only the caller's own opt-in from a public board scope",
}


# --- tenants and headers -------------------------------------------------------------


async def _tenant(db: AsyncSession, label: str) -> Tenant:
    owner = await make_user(db)
    person = await make_user(db)
    org = await make_org(
        db,
        f"{label} {uuid.uuid4().hex[:6]}",
        members=((owner, MembershipRole.OWNER),),
        apps=APPS,
    )
    return Tenant(org_id=org.id, owner=owner, person=person)


async def _events_sessions(w: World) -> None:
    """Live Events app sessions for both people (``app.events.access`` plus a
    session row, as the Events app's own sign-in creates)."""
    role, _ = await make_role_with_permission(w.db, "app.events.access")
    for tenant in (w.a, w.b):
        user = await w.db.get(User, tenant.person.id)
        assert user is not None
        await assign_role(w.db, user=user, role=role)
        row, _ = await auth_service.create_session(
            session=w.db, user=user, app_name="events", enforce_approval=False
        )
        token = create_access_token(
            user.id,
            timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES),
            app="events",
            session_id=str(row.id),
        )
        tenant.app_headers = {"Authorization": f"Bearer {token}"}
    await w.db.commit()


def _headers(tenant: Tenant, auth: Auth, org_id: str | None = None) -> dict[str, str]:
    key = {"Idempotency-Key": f"matrix-{uuid.uuid4().hex}"}
    if auth == "org":
        return headers_for(tenant.owner, org_id or tenant.org_id) | key
    if auth in {"events", "hr"}:
        return tenant.app_headers | key
    if auth == "app-org":
        organisation = {"X-Barrels-Organisation": org_id or tenant.org_id}
        return tenant.app_headers | organisation | key
    return headers_for(tenant.person) | key


# --- factories: each makes A's record and returns the path parameters ---------------


async def _bookings_setup(w: World) -> tuple[str, str]:
    return await _configure(
        w.client, w.a.owner, w.a.org_id, f"matrix-{uuid.uuid4().hex[:8]}"
    )


async def bookings_service(w: World) -> Params:
    service_id, _ = await _bookings_setup(w)
    return {"service_id": service_id}


async def bookings_provider(w: World) -> Params:
    _, provider_id = await _bookings_setup(w)
    return {"provider_id": provider_id}


async def bookings_offer(w: World) -> Params:
    service_id, provider_id = await _bookings_setup(w)
    return {"provider_id": provider_id, "service_id": service_id}


async def bookings_booking(w: World) -> Params:
    service_id, provider_id = await _bookings_setup(w)
    booking = await _booking(
        w.db,
        org_id=w.a.org_id,
        service_id=service_id,
        provider_id=provider_id,
        starts_at=utc_now().replace(microsecond=0) + timedelta(days=7),
    )
    return {"booking_id": str(booking.id), "customer_id": str(booking.customer_id)}


async def bookings_exception(w: World) -> Params:
    _, provider_id = await _bookings_setup(w)
    start = utc_now().replace(microsecond=0) + timedelta(days=3)
    row = AvailabilityException(
        provider_id=uuid.UUID(provider_id),
        kind=BookingExceptionKind.TIME_OFF.value,
        starts_at=start,
        ends_at=start + timedelta(hours=2),
    )
    w.db.add(row)
    await w.db.commit()
    return {"exception_id": str(row.id)}


async def bookings_closure(w: World) -> Params:
    today = datetime.now(UTC).date()
    row = BusinessClosure(
        organisation_id=w.a.org_id,
        starts_on=today + timedelta(days=10),
        ends_on=today + timedelta(days=11),
    )
    w.db.add(row)
    await w.db.commit()
    return {"closure_id": str(row.id)}


async def bookings_feed(w: World) -> Params:
    _, provider_id = await _bookings_setup(w)
    row = ExternalCalendarFeed(
        organisation_id=w.a.org_id,
        provider_id=uuid.UUID(provider_id),
        url="https://calendar.example.com/matrix.ics",
    )
    w.db.add(row)
    await w.db.commit()
    return {"feed_id": str(row.id)}


EMPTY_CALENDAR = (
    b"BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//matrix//EN\r\nEND:VCALENDAR\r\n"
)


async def bookings_feed_offline(w: World) -> Params:
    """A feed whose refresh is answered here: the host resolves to a public address
    and the read returns an empty calendar, so A's control never reaches the network."""

    async def resolve(_: str) -> list[str]:
        return ["93.184.216.34"]

    transport = httpx.MockTransport(
        lambda _: httpx.Response(200, content=EMPTY_CALENDAR)
    )
    w.monkeypatch.setattr(ssrf, "resolve_host", resolve)
    w.monkeypatch.setattr(
        external_calendar,
        "client",
        lambda: httpx.AsyncClient(transport=transport, trust_env=False),
    )
    return await bookings_feed(w)


async def bookings_photo(w: World) -> Params:
    row = GalleryPhoto(organisation_id=w.a.org_id, file_id=uuid.uuid4())
    w.db.add(row)
    await w.db.commit()
    return {"photo_id": str(row.id)}


async def bookings_waitlist(w: World) -> Params:
    service_id, _ = await _bookings_setup(w)
    contact = await contacts_service.create_without_email(
        w.db, w.a.org_id, name="Waiting client", source="test"
    )
    wanted = datetime.now(UTC).date() + timedelta(days=5)
    row = WaitlistEntry(
        organisation_id=w.a.org_id,
        service_id=uuid.UUID(service_id),
        contact_id=contact.id,
        wanted_on=wanted,
        window_from=0,
        window_to=1440,
        expires_at=utc_now() + timedelta(days=6),
    )
    w.db.add(row)
    await w.db.commit()
    return {"entry_id": str(row.id)}


async def _contact(w: World) -> str:
    contact = await contacts_service.upsert_contact(
        w.db,
        w.a.org_id,
        email=f"matrix-{uuid.uuid4().hex[:8]}@example.com",
        name="Matrix person",
        source="test",
    )
    await w.db.commit()
    return contact.id


async def contacts_contact(w: World) -> Params:
    return {"contact_id": await _contact(w), "drop_contact_id": await _contact(w)}


async def events_listing(w: World) -> Params:
    shop = await _shop(w.db, w.events, apps=APPS)
    _use_tenant_org(w, shop)
    return {"listing_id": str(shop.listing_id)}


async def events_scan_invite(w: World) -> Params:
    shop = await _shop(w.db, w.events, apps=APPS)
    _use_tenant_org(w, shop)
    async with w.events() as events:
        job = await scan_jobs.create_job(
            events,
            organisation_id=shop.organisation_id,
            listing_id=shop.listing_id,
            actor_id=shop.owner.id,
        )
    async with w.events() as events:
        invite = await scan_volunteers.create_invite(
            events,
            organisation_id=shop.organisation_id,
            listing_id=shop.listing_id,
            job_id=job.job_id,
            actor_id=shop.owner.id,
        )
    return {
        "listing_id": str(shop.listing_id),
        "job_id": str(job.job_id),
        "invite_id": str(invite.invite_id),
    }


async def events_scan_job(w: World) -> Params:
    shop = await _shop(w.db, w.events, apps=APPS)
    _use_tenant_org(w, shop)
    async with w.events() as events:
        job = ScanJob(
            listing_id=shop.listing_id,
            organisation_id=shop.organisation_id,
            created_by=shop.owner.id,
        )
        events.add(job)
        await events.commit()
        job_id = job.id
    return {"listing_id": str(shop.listing_id), "job_id": str(job_id)}


async def events_order(w: World) -> Params:
    shop = await _shop(w.db, w.events, apps=APPS)
    _use_tenant_org(w, shop)
    response = await _order(w.a.person, shop, 1)
    assert response.status_code == 201, response.text
    _clear_events_overrides()
    await _events_sessions(w)
    return {"order_id": response.json()["id"], "listing_id": str(shop.listing_id)}


async def events_ticket(w: World) -> Params:
    params = await events_order(w)
    order_id = params["order_id"]
    paid = await w.client.post(
        f"{API}/events/org/orders/{order_id}/manual-payments",
        headers=_headers(w.a, "org"),
        json={"method": "cash"},
    )
    assert paid.status_code == 201, paid.text
    tickets = await _tickets(w.events, order_id)
    assert tickets, "the paid order issued no ticket"
    return {**params, "ticket_id": str(tickets[0].id)}


def _use_tenant_org(w: World, shop: Any) -> None:
    """``_shop`` makes its own organisation and owner: A becomes that organisation."""
    w.a.org_id = shop.organisation_id
    w.a.owner = shop.owner


def _clear_events_overrides() -> None:
    """``_order`` acts as the buyer through dependency overrides; drop them so the
    matrix calls use real tokens. ``events_db`` keeps its session override."""
    for dependency in OVERRIDDEN:
        if dependency is not events_deps.get_session:
            app.dependency_overrides.pop(dependency, None)


async def payments_intent(w: World) -> Params:
    response = await w.client.post(
        f"{API}/payments/org/intents",
        headers=_headers(w.a, "org"),
        json={
            "amount_minor": 5000,
            "source_type": "shop.sale",
            "source_id": f"matrix-{uuid.uuid4().hex[:8]}",
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert response.status_code == 201, response.text
    return {"intent_id": response.json()["intent"]["id"]}


async def _program(w: World) -> Any:
    program = await rewards_service.create_program(
        w.db,
        organisation_id=w.a.org_id,
        actor=w.a.owner,
        payload=ProgramCreate(
            name="Matrix card", stamps_required=1, reward_description="A treat"
        ),
    )
    await w.db.commit()
    return program


async def rewards_program(w: World) -> Params:
    return {"program_id": str((await _program(w)).id)}


async def rewards_redemption(w: World) -> Params:
    program = await _program(w)
    await rewards_service.earn_for_source(
        w.db,
        account_id=w.a.person.id,
        organisation_id=w.a.org_id,
        source_type=rewards_service.EVENTS_ADMISSION,
        source_id=f"matrix-{uuid.uuid4().hex[:8]}",
    )
    entry, _ = await rewards_service.request_redemption(
        w.db, account=w.a.person, program_id=program.id
    )
    await w.db.commit()
    return {"redemption_id": str(entry.id)}


async def rewards_trail(w: World) -> Params:
    trail = Trail(organisation_id=w.a.org_id, name="Matrix trail", status="draft")
    w.db.add(trail)
    await w.db.commit()
    return {"trail_id": str(trail.id)}


def _secret_keys(w: World) -> None:
    keys = [Fernet.generate_key().decode()]
    w.monkeypatch.setattr(organisations_settings, "ORG_SECRET_ENCRYPTION_KEYS", keys)


async def _venue(w: World) -> Any:
    _secret_keys(w)
    venue = await gamification.create_venue(
        w.db, organisation_id=w.a.org_id, name="Matrix venue"
    )
    await w.db.commit()
    return venue


async def rewards_venue(w: World) -> Params:
    return {"venue_id": str((await _venue(w)).id)}


async def _flags_on(w: World, *keys: str) -> None:
    for key in keys:
        w.db.add(FeatureFlag(key=key, enabled=True, audience={"everyone": True}))
    await w.db.commit()
    flags.clear_cache()


async def rewards_challenge(w: World) -> Params:
    await _flags_on(w, social.FLAG_CHALLENGES)
    now = utc_now().replace(tzinfo=None)
    challenge = Challenge(
        organisation_id=w.a.org_id,
        name="Matrix challenge",
        metric=ChallengeMetric.VENUE_CHECK_INS.value,
        target_total=3,
        starts_at=now - timedelta(days=1),
        ends_at=now + timedelta(days=7),
    )
    w.db.add(challenge)
    await w.db.commit()
    return {"challenge_id": str(challenge.id)}


async def rewards_gift(w: World) -> Params:
    """A's person gives B's person a stamp: even the recipient cannot take it back."""
    await _flags_on(w, social.FLAG_GIFTING)
    w.monkeypatch.setattr(rewards_settings, "GIFTING_ENABLED", True)
    venue = await _venue(w)
    visit = CheckIn(
        user_id=w.a.person.id,
        venue_id=venue.id,
        local_date=gamification.local_today(),
    )
    w.db.add(visit)
    await w.db.flush()
    gift = Gift(
        from_user_id=w.a.person.id,
        to_user_id=w.b.person.id,
        check_in_id=visit.id,
        venue_id=venue.id,
    )
    w.db.add(gift)
    await w.db.commit()
    return {"gift_id": str(gift.id)}


async def hr_staff_record(w: World) -> Params:
    """A's person is employed in one HR organisation; each tenant's reader holds
    ``hr.staff.read`` organisation-wide in its own HR organisation only."""
    suffix = uuid.uuid4().hex[:8]
    employed = None
    for tenant, label in ((w.a, "a"), (w.b, "b")):
        hr_org = Organisation(
            id=f"hr_matrix_{label}_{suffix}",
            code=f"hrm{label}{suffix}",
            name=f"HR matrix {label}",
        )
        w.db.add(hr_org)
        await w.db.flush()
        department = await make_department(
            w.db, f"dept_matrix_{label}_{suffix}", organisation_id=hr_org.id
        )
        if employed is None:
            employed = await make_db_user(w.db)
            await make_employee(w.db, user=employed, department_id=department.id)
        reader = await make_db_user(w.db)
        role, _ = await make_role_with_permission(w.db, "hr.staff.read")
        await assign_role(
            w.db,
            user=reader,
            role=role,
            scope=RoleAssignmentScope.ALL,
            organisation_id=hr_org.id,
        )
        tenant.app_headers = await payroll_setup.headers_for(w.db, reader)
        if label == "a":
            organisation_id = hr_org.id
    assert employed is not None
    return {"user_id": str(employed.id), "hr_organisation_id": organisation_id}


async def hr_read_sign(w: World) -> Params:
    """A's person must read a document of A's HR organisation and has opened it; B's
    person is employed in another HR organisation."""
    suffix = uuid.uuid4().hex[:8]
    version_id = ""
    for tenant, label in ((w.a, "a"), (w.b, "b")):
        hr_org = Organisation(
            id=f"hr_read_{label}_{suffix}",
            code=f"hrr{label}{suffix}",
            name=f"HR read {label}",
        )
        w.db.add(hr_org)
        await w.db.flush()
        department = await make_department(
            w.db, f"dept_read_{label}_{suffix}", organisation_id=hr_org.id
        )
        person = await make_db_user(w.db)
        await make_employee(w.db, user=person, department_id=department.id)
        tenant.app_headers = await payroll_setup.headers_for(w.db, person)
        if label == "b":
            continue
        file = EmployeeDocument(
            organisation_id=hr_org.id,
            user_id=None,
            category=DocumentCategory.OTHER,
            title="Matrix",
            object_key=f"hr/documents/organisations/{hr_org.id}/{suffix}.pdf",
            original_filename="matrix.pdf",
            content_type="application/pdf",
            size_bytes=8,
            entity_type="read_sign_version",
        )
        document = ReadSignDocument(
            organisation_id=hr_org.id, title="Matrix", created_by=person.id
        )
        w.db.add_all([file, document])
        await w.db.flush()
        version = ReadSignVersion(
            document_id=document.id,
            number=1,
            employee_document_id=file.id,
            file_sha256="0" * 64,
            due_on=datetime.now(UTC).date(),
            everyone=True,
            published_by=person.id,
        )
        w.db.add(version)
        await w.db.flush()
        w.db.add(ReadSignReceipt(version_id=version.id, user_id=person.id))
        await w.db.commit()
        version_id = str(version.id)
    w.monkeypatch.setattr(
        hr_documents_service.storage_service,
        "presigned_download_url",
        lambda *_args, **_kwargs: "https://storage.example.test/file",
    )
    return {"version_id": version_id}


async def hr_deduction(w: World) -> Params:
    """A's person is a GAA employee with a dues deduction to confirm; B's person
    holds the same self-service permission."""
    _totp_keys(w)
    ops, _, _accounts = await payroll_setup.departments(w.db)
    employee = await payroll_setup.employee_in(w.db, ops)
    preparer = await make_db_user(w.db, superuser=True)
    admin = await payroll_setup.headers_for(w.db, preparer, mfa=True)
    payroll = f"{API}/hr/payroll"
    tables = (
        await w.client.get(
            f"{payroll}/statutory-tables?organisation_id=gaa", headers=admin
        )
    ).json()
    dues = next(t for t in tables["deduction_types"] if t["code"] == "UNION_DUES")
    created = await w.client.post(
        f"{payroll}/employee-deductions",
        headers=admin,
        json={
            "organisation_id": "gaa",
            "user_id": str(employee.id),
            "deduction_type_id": dues["id"],
            "employee_amount_minor": 1_000,
            "effective_from": "2026-09-01",
            "authorisation_reference": "Signed dues form, synthetic",
        },
    )
    assert created.status_code == 201, created.text
    stranger = await make_db_user(w.db)
    for tenant, user in ((w.a, employee), (w.b, stranger)):
        role, _ = await make_role_with_permission(w.db, "hr.payroll.read.self")
        await assign_role(w.db, user=user, role=role)
        tenant.app_headers = await payroll_setup.headers_for(w.db, user)
    return {"deduction_id": created.json()["id"]}


def _totp_keys(w: World) -> None:
    w.monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )


async def _org_member(w: World) -> str:
    """A's person joins A's organisation as a member; returns the membership id."""
    membership = await org_service.add_member(
        w.db,
        organisation_id=w.a.org_id,
        user_id=w.a.person.id,
        role=MembershipRole.MEMBER,
    )
    await w.db.commit()
    return str(membership.id)


async def organisations_membership(w: World) -> Params:
    return {"membership_id": await _org_member(w)}


async def organisations_join_request(w: World) -> Params:
    response = await w.client.post(
        f"{API}/organisations/me/join-requests",
        headers=_headers(w.a, "account"),
        json={"organisation": "Matrix Club"},
    )
    assert response.status_code == 200, response.text
    return {"request_id": response.json()["id"]}


async def organisations_grant(w: World) -> Params:
    membership_id = await _org_member(w)
    response = await w.client.post(
        f"{API}/organisations/org/members/{membership_id}/grants",
        headers=_headers(w.a, "org"),
        json={"role_key": "events-door"},
    )
    assert response.status_code == 201, response.text
    return {"membership_id": membership_id, "grant_id": response.json()["id"]}


async def organisations_api_key(w: World) -> Params:
    response = await w.client.post(
        f"{API}/organisations/org/api-keys",
        headers=_headers(w.a, "org"),
        json={"name": "Matrix kiosk", "scopes": ["bookings.read"]},
    )
    assert response.status_code == 201, response.text
    return {"key_id": response.json()["id"]}


def _no_network(w: World) -> None:
    """Webhook hosts resolve to a public address and deliveries are answered here."""

    async def resolve(_: str) -> list[str]:
        return ["93.184.216.34"]

    w.monkeypatch.setattr(ssrf, "resolve_host", resolve)
    w.monkeypatch.setattr(
        delivery,
        "_client",
        lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(lambda _: httpx.Response(200)),
            follow_redirects=False,
        ),
    )


async def webhooks_endpoint(w: World) -> Params:
    _secret_keys(w)
    _no_network(w)
    response = await w.client.post(
        f"{API}/webhooks-out/org/endpoints",
        headers=_headers(w.a, "org"),
        json={
            "url": "https://hooks.example.com/matrix",
            "event_types": ["booking.created"],
        },
    )
    assert response.status_code == 201, response.text
    return {"endpoint_id": response.json()["id"]}


MATRIX_BARCODE = "5000112637922"


async def commerce_product(w: World) -> Params:
    """A product of A with one unit carrying ``MATRIX_BARCODE``; both tenants hold
    Commerce (written directly: it is not in the entitlement catalogue)."""
    for tenant in (w.a, w.b):
        w.db.add(
            OrganisationApp(
                organisation_id=tenant.org_id, app_key=COMMERCE_APP, enabled=True
            )
        )
    await w.db.commit()
    created = await w.client.post(
        f"{API}/commerce/org/products",
        headers=_headers(w.a, "org"),
        json={"name": "Matrix milk", "base_unit": "each"},
    )
    assert created.status_code == 201, created.text
    product_id = created.json()["id"]
    unit = await w.client.post(
        f"{API}/commerce/org/products/{product_id}/units",
        headers=_headers(w.a, "org"),
        json={
            "id": str(uuid.uuid4()),
            "name": "Matrix case",
            "units_per_unit": 12,
            "barcode": MATRIX_BARCODE,
        },
    )
    assert unit.status_code == 201, unit.text
    return {"product_id": product_id, "barcode": MATRIX_BARCODE}


async def salesbus_run(w: World) -> Params:
    """A route of A with two stops, today's run and a visit at the first stop;
    both tenants hold Commerce. ``stop_id`` is the second, unvisited stop."""
    for tenant in (w.a, w.b):
        w.db.add(
            OrganisationApp(
                organisation_id=tenant.org_id, app_key=COMMERCE_APP, enabled=True
            )
        )
    await w.db.commit()
    route = await w.client.post(
        f"{API}/commerce/org/salesbus/routes",
        headers=_headers(w.a, "org"),
        json={"name": "Matrix route", "stops": [{"label": "One"}, {"label": "Two"}]},
    )
    assert route.status_code == 201, route.text
    stops = [stop["id"] for stop in route.json()["stops"]]
    run = await w.client.post(
        f"{API}/commerce/org/salesbus/runs",
        headers=_headers(w.a, "org"),
        json={"route_id": route.json()["id"]},
    )
    assert run.status_code == 201, run.text
    run_id = run.json()["id"]
    visit = await w.client.post(
        f"{API}/commerce/org/salesbus/runs/{run_id}/visits",
        headers=_headers(w.a, "org"),
        json={
            "id": str(uuid.uuid4()),
            "stop_id": stops[0],
            "outcome": "visited",
            "arrived_at": utc_now().isoformat(),
            "cash_collected_minor": 100,
        },
    )
    assert visit.status_code == 201, visit.text
    return {"run_id": run_id, "stop_id": stops[1]}


async def commerce_sale(w: World) -> Params:
    """A cash sale of A (one custom line); both tenants hold Commerce."""
    for tenant in (w.a, w.b):
        w.db.add(
            OrganisationApp(
                organisation_id=tenant.org_id, app_key=COMMERCE_APP, enabled=True
            )
        )
    await w.db.commit()
    sale = await w.client.post(
        f"{API}/commerce/org/sales",
        headers=_headers(w.a, "org"),
        json={
            "id": str(uuid.uuid4()),
            "lines": [
                {
                    "description": "Matrix item",
                    "quantity": 1,
                    "unit_price_minor": 250,
                    "vat_rate_bp": 0,
                }
            ],
            "tendered_minor": 250,
        },
    )
    assert sale.status_code == 201, sale.text
    return {"sale_id": sale.json()["id"]}


# --- factories for the domains added in #2381 ------------------------------------------


async def _made(
    w: World, path: str, body: dict[str, Any] | None = None, *, by: User | None = None
) -> dict[str, Any]:
    """POST as A's owner (or ``by``, a member of A) and return the record made."""
    response = await w.client.post(
        f"{API}{path}",
        headers=headers_for(by or w.a.owner, w.a.org_id)
        | {"Idempotency-Key": f"made-{uuid.uuid4().hex}"},
        json=body,
    )
    assert response.status_code in {200, 201}, response.text
    made: dict[str, Any] = response.json()
    return made


async def _member_with(w: World, tenant: Tenant, role_key: str) -> User:
    """A new member of the tenant's organisation holding the bundle ``role_key``."""
    user = await make_user(w.db)
    membership = await org_service.add_member(
        w.db,
        organisation_id=tenant.org_id,
        user_id=user.id,
        role=MembershipRole.MEMBER,
    )
    w.db.add(
        MembershipGrant(
            id=new_grant_id(),
            membership_id=membership.id,
            organisation_id=tenant.org_id,
            role_key=role_key,
            granted_at=utc_now(),
        )
    )
    await w.db.commit()
    return user


async def _upload(w: World, tenant: Tenant, app_key: str, purpose: str) -> str:
    """A finished photo upload of the tenant's organisation."""
    upload_id = uuid.uuid4()
    now = utc_now()
    w.db.add(
        OrgUpload(
            id=upload_id,
            organisation_id=tenant.org_id,
            app=app_key,
            purpose=purpose,
            object_key=f"org/{tenant.org_id}/{app_key}/{purpose}/{upload_id}.jpg",
            content_type="image/jpeg",
            size_bytes=1000,
            status=UploadStatus.COMPLETE.value,
            created_by_user_id=tenant.owner.id,
            created_at=now,
            expires_at=now + timedelta(minutes=15),
        )
    )
    await w.db.commit()
    return str(upload_id)


async def _photos(w: World, app_key: str, purpose: str) -> Params:
    """One finished upload each: B sends its own, so it is refused for A's record."""
    return {
        "file_id": await _upload(w, w.a, app_key, purpose),
        "b_file_id": await _upload(w, w.b, app_key, purpose),
    }


async def printix_event(w: World) -> Params:
    """An open event of A with a valid ticket, a void ticket and a gate pairing. Each
    tenant's caller is an organiser of its own organisation, signed in to the Printix
    app with an authenticator, so B is refused for the record and nothing else."""
    _totp_keys(w)
    for tenant in (w.a, w.b):
        organisation = await w.db.get(PlatformOrganisation, tenant.org_id)
        assert organisation is not None
        organiser = await ticketing_support._organiser(
            w.db, organisation, "ticketing-organiser"
        )
        tenant.app_headers = await ticketing_support._sign_in(w.db, organiser)
    event = await make_event(w.db, name="Matrix gala")
    event.organisation_id = w.a.org_id
    await w.db.commit()
    ticket = await make_ticket(w.db, event, "001", "MATRIX-BARCODE-0001")
    void = await make_ticket(w.db, event, "002", "MATRIX-BARCODE-0002", status="void")
    pairing, _ = await make_pairing(w.db, event)
    # A finished background export of the event (#3061): the status route reads it.
    w.monkeypatch.setattr(storage, "storage_service", ExportStore())
    export = TicketingScanExport(
        id=uuid.uuid4(),
        event_id=event.id,
        organisation_id=w.a.org_id,
        requested_by=uuid.uuid4(),
        status="ready",
        object_key=f"ticketing/scan-exports/{w.a.org_id}/matrix.csv",
        row_count=0,
        expires_at=utc_now() + timedelta(hours=1),
    )
    w.db.add(export)
    await w.db.commit()
    return {
        "event_id": str(event.id),
        "ticket_id": str(ticket.id),
        "void_ticket_id": str(void.id),
        "pairing_id": str(pairing.id),
        "export_id": str(export.id),
    }


async def printix_void_ticket(w: World) -> Params:
    params = await printix_event(w)
    return {**params, "ticket_id": params["void_ticket_id"]}


async def profile_photo(w: World) -> Params:
    """A's person has a photo, belongs to A's organisation and works for an HR
    organisation where A's owner holds the HR key. B's owner holds the same key across
    another HR organisation, so B is refused for the organisation, not for a missing key
    or a narrower department."""
    w.monkeypatch.setattr(photo_service, "RECONCILE_DELAY_SECONDS", 0)
    w.monkeypatch.setattr(storage, "storage_service", FakeStore())
    uploaded = await w.client.put(
        f"{API}/profile-images/me",
        content=_jpeg(),
        headers={**headers_for(w.a.person), "content-type": "image/jpeg"},
    )
    assert uploaded.status_code == 200, uploaded.text
    await _org_member(w)
    role, _ = await make_role_with_permission(w.db, "hr.profile_photo.remove")
    suffix = uuid.uuid4().hex[:8]
    for tenant, label in ((w.a, "a"), (w.b, "b")):
        hr_org = Organisation(
            id=f"hr_photo_{label}_{suffix}",
            code=f"hrp{label}{suffix}",
            name=f"HR photo {label}",
        )
        w.db.add(hr_org)
        await w.db.flush()
        department = await make_department(
            w.db, f"dept_photo_{label}_{suffix}", organisation_id=hr_org.id
        )
        person = await w.db.get(User, tenant.person.id)
        owner = await w.db.get(User, tenant.owner.id)
        assert person is not None
        assert owner is not None
        await make_employee(w.db, user=person, department_id=department.id)
        await assign_role(
            w.db,
            user=owner,
            role=role,
            scope=RoleAssignmentScope.ALL,
            organisation_id=hr_org.id,
        )
    return {"user_id": str(w.a.person.id)}


async def auth_session(w: World) -> Params:
    """A live session of A's person."""
    person = await w.db.get(User, w.a.person.id)
    assert person is not None
    row, _ = await auth_service.create_session(
        session=w.db, user=person, app_name=None, enforce_approval=False
    )
    await w.db.commit()
    return {"session_id": str(row.id)}


async def opslog_entry(w: World) -> Params:
    """A log of A with a category and one entry in it."""
    log_id = (await _made(w, "/opslog/org/logs", {"name": "Matrix log"}))["id"]
    category = await _made(
        w, f"/opslog/org/logs/{log_id}/categories", {"name": "Airside"}
    )
    entry = await _made(
        w,
        f"/opslog/org/logs/{log_id}/entries",
        {"text": "Runway inspection complete", "category_id": category["id"]},
    )
    return {
        "log_id": log_id,
        "category_id": category["id"],
        "entry_id": entry["id"],
        **await _photos(w, "opslog", "opslog-photo"),
    }


async def opslog_action(w: World) -> Params:
    params = await opslog_entry(w)
    action = await _made(
        w, f"/opslog/org/logs/{params['log_id']}/actions", {"text": "Renew the light"}
    )
    return {"log_id": params["log_id"], "entry_id": action["id"]}


async def opslog_project(w: World) -> Params:
    made = await _made(w, "/opslog/org/projects", {"name": "Matrix project"})
    return {"project_id": made["id"]}


async def opslog_daily_report(w: World) -> Params:
    """A day's report of A, sent once, with the revision the next call needs."""
    await _made(w, "/opslog/org/logs", {"name": "Matrix report"})
    draft = await _made(w, "/opslog/org/daily-reports", {"day": "2026-11-25"})
    path = f"/opslog/org/daily-reports/{draft['id']}"
    await _made(w, f"{path}/submit", {"revision": draft["revision"]})
    return {"report_id": draft["id"], "revision": str(draft["revision"] + 1)}


async def opslog_handover(w: World) -> Params:
    log_id = (await _made(w, "/opslog/org/logs", {"name": "Matrix handover"}))["id"]
    made = await _made(
        w,
        f"/opslog/org/logs/{log_id}/handovers",
        {"period_from": "2026-11-25T00:00:00Z", "period_to": "2026-11-25T08:00:00Z"},
    )
    return {"log_id": log_id, "handover_id": made["id"]}


def _warning_body() -> dict[str, Any]:
    start = datetime.now(UTC) - timedelta(minutes=5)
    return {
        "kind": "aerodrome",
        "aerodrome": "TGPY",
        "phenomenon": "thunderstorm",
        "valid_from": start.isoformat(),
        "valid_to": (start + timedelta(hours=2)).isoformat(),
    }


async def aviationmet_draft(w: World) -> Params:
    """A draft warning of A, drafted by a forecaster (not the owner who acts on it)."""
    forecaster = await _member_with(w, w.a, "aviationmet-forecaster")
    warning = await _made(
        w, "/aviationmet/org/warnings", _warning_body(), by=forecaster
    )
    return {"warning_id": warning["id"]}


async def aviationmet_briefing(w: World) -> Params:
    """A briefing record of A."""
    made = await _made(
        w,
        "/aviationmet/org/briefings",
        {
            "recipient_type": "pilot",
            "recipient_name": "Captain Example",
            "channel": "phone",
            "briefed_at": (datetime.now(UTC) - timedelta(minutes=5)).isoformat(),
            "summary": "Thunderstorms after 1800Z.",
        },
    )
    return {"briefing_id": made["id"]}


async def aviationmet_coordination(w: World) -> Params:
    """A SIGMET coordination entry of A."""
    made = await _made(
        w,
        "/aviationmet/org/sigmet-coordination",
        {
            "fir": "TTZP",
            "sigmet_ref": "SIGMET 3",
            "counterpart": "Piarco ACC",
            "direction": "outbound",
            "channel": "phone",
            "coordinated_at": (datetime.now(UTC) - timedelta(minutes=5)).isoformat(),
            "note": "Coordinated area and validity.",
        },
    )
    return {"coordination_id": made["id"]}


async def aviationmet_handover(w: World) -> Params:
    """A shift handover of A, written by somebody else than the owner who acts on it."""
    # Accepting is a signature: an owner needs the shift role for it too.
    for tenant in (w.a, w.b):
        await grant_role(w.db, tenant.org_id, tenant.owner, "aviationmet-shift")
    writer = await _member_with(w, w.a, "aviationmet-shift")
    start = datetime.now(UTC) - timedelta(hours=8)
    made = await _made(
        w,
        "/aviationmet/org/handovers",
        {
            "previous_id": None,
            "shift_code": "M",
            "shift_title": "Morning shift",
            "period_from": start.isoformat(),
            "period_to": (start + timedelta(hours=8)).isoformat(),
            "notes": [{"heading": "other", "text": "Morning shift was quiet"}],
        },
        by=writer,
    )
    return {"handover_id": made["id"]}


async def aviationmet_signed_handover(w: World) -> Params:
    params = await aviationmet_handover(w)
    await _made(
        w,
        f"/aviationmet/org/handovers/{params['handover_id']}/accept",
        {"seen_removals": 0},
    )
    return params


async def aviationmet_owned_draft(w: World) -> Params:
    """A draft warning of A drafted by A's owner, who alone may edit it."""
    warning = await _made(w, "/aviationmet/org/warnings", _warning_body())
    return {"warning_id": warning["id"]}


async def aviationmet_issued(w: World) -> Params:
    """An issued warning of A: drafted by a forecaster, checked by a checker."""
    params = await aviationmet_draft(w)
    checker = await _member_with(w, w.a, "aviationmet-checker")
    base = f"/aviationmet/org/warnings/{params['warning_id']}"
    await _made(w, f"{base}/check", {"revision": 1}, by=checker)
    await _made(w, f"{base}/issue")
    return params


async def aviationmet_checked(w: World) -> Params:
    params = await aviationmet_draft(w)
    checker = await _member_with(w, w.a, "aviationmet-checker")
    await _made(
        w,
        f"/aviationmet/org/warnings/{params['warning_id']}/check",
        {"revision": 1},
        by=checker,
    )
    return params


def _taf_body() -> dict[str, Any]:
    # A routine TAF starts at 00, 06, 12 or 18Z (the check refuses any other hour).
    soon = datetime.now(UTC) + timedelta(minutes=1)
    start = soon.replace(hour=soon.hour // 6 * 6, minute=0, second=0, microsecond=0)
    if start < soon:
        start += timedelta(hours=6)
    return {
        "aerodrome": "TGPY",
        "valid_from": start.isoformat(),
        "valid_to": (start + timedelta(hours=24)).isoformat(),
        "forecast": {
            "base": {
                "wind_direction_deg": 90,
                "wind_speed_kt": 10,
                "visibility_m": 9999,
                "clouds": [{"amount": "FEW", "height_ft": 2000}],
            }
        },
    }


async def taf_draft(w: World) -> Params:
    """A draft TAF of A, drafted by a forecaster (not the owner who acts on it)."""
    # Whether it is refused must not depend on the hour at which the test runs.
    w.monkeypatch.setitem(
        taf_schedule._LEADS,
        taf_schedule.TafIssueTime.UNDECIDED,
        (timedelta(hours=24), timedelta(hours=1)),
    )
    forecaster = await _member_with(w, w.a, "aviationmet-forecaster")
    taf = await _made(w, "/aviationmet/org/tafs", _taf_body(), by=forecaster)
    return {"taf_id": taf["id"]}


async def taf_owned_draft(w: World) -> Params:
    """A draft TAF of A drafted by A's owner, who alone may edit or discard it."""
    taf = await _made(w, "/aviationmet/org/tafs", _taf_body())
    return {"taf_id": taf["id"]}


async def taf_checked(w: World) -> Params:
    params = await taf_draft(w)
    checker = await _member_with(w, w.a, "aviationmet-checker")
    await _made(
        w,
        f"/aviationmet/org/tafs/{params['taf_id']}/check",
        {"revision": 1},
        by=checker,
    )
    return params


async def taf_issued(w: World) -> Params:
    params = await taf_checked(w)
    await _made(w, f"/aviationmet/org/tafs/{params['taf_id']}/issue")
    return params


async def maintenance(w: World) -> Params:
    asset = await _made(
        w,
        "/workorders/org/assets",
        {"name": "Lamp", "code": "L1", "place": "Gate", "kind": "Light"},
    )
    template = await _made(
        w,
        "/workorders/org/templates",
        {"title": "Inspect", "checks": [{"label": "Safe"}]},
    )
    schedule = await _made(
        w,
        "/workorders/org/schedules",
        {
            "template_id": template["id"],
            "asset_id": asset["id"],
            "first_due": "2030-01-01",
            "unit": "days",
            "every": 1,
        },
    )
    order = await _made(
        w,
        "/workorders/org/orders",
        {"title": "Inspect light", "place": "Gate", "template_id": template["id"]},
    )
    noted = await _made(
        w, f"/workorders/org/orders/{order['id']}/comments", {"text": "Checked"}
    )
    return {
        "order_id": order["id"],
        "line_id": noted["lines"][0]["id"],
        "check_id": order["checks"][0]["id"],
        "code": asset["code"],
        "asset_id": asset["id"],
        "schedule_id": schedule["id"],
        **await _photos(w, "workorders", "workorder-photo"),
    }


def work_at(*actions: str) -> Factory:
    async def make(w: World) -> Params:
        params = await maintenance(w)
        path = f"/workorders/org/orders/{params['order_id']}"
        response = await w.client.patch(
            f"{API}{path}",
            headers=_headers(w.a, "org"),
            json={"version": 1, "team": "Maintenance"},
        )
        assert response.status_code == 200, response.text
        officer = await _member_with(w, w.a, "workorders-officer")
        for version, action in enumerate(actions, start=2):
            # Somebody else completes the work, so the owner may close it.
            by = None if action == "close" else officer
            await _made(w, f"{path}/{action}", {"version": version}, by=by)
        return params

    return make


PURCHASES = "/stores/org/purchase-orders"
PO = PURCHASES + "/{order_id}"
FIRST_VOTE = {"version": 2, "round": 1, "step": 1}


def purchase_terms(params: Params, prefix: str = "") -> dict[str, Any]:
    return {
        "asset_id": params[prefix + "asset_id"],
        "requisition_id": params[prefix + "requisition_id"],
        "supplier": "Example workshop",
        "budget_reference": "MOON",
        "budget_year": 2038,
        "currency": "XCD",
        "lines": [{"source_line_id": params[prefix + "line_id"], "amount_minor": 500}],
    }


async def _purchase(
    w: World, tenant: Tenant, state: stores.PurchaseStatus, *, signing: bool
) -> Params:
    """A real order at this desk, with an independent policy setter and signer."""
    org = tenant.org_id
    department = f"dept_{org}"
    w.db.add(Organisation(id=org, code=org, name="Example workshop"))
    await org_service.set_app_enabled(
        w.db, organisation_id=org, app_key="purchasing", enabled=True
    )
    await w.db.commit()
    maker = await purchasing.member(
        w.db,
        "purchasing-preparer",
        "workorders-auditor",
        department=department,
        org=org,
    )
    role, _ = await make_role_with_permission(w.db, "stores.view")
    await assign_role(
        w.db,
        user=maker.user,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id=org,
    )
    signer = await purchasing.member(
        w.db, "purchasing-signer", department=department, org=org
    )
    manager = await purchasing.member(
        w.db, "purchasing-policy", department=department, org=org
    )
    policy = await w.client.put(
        f"{API}{PURCHASES}/settings",
        headers=manager.headers,
        json={
            "version": 0,
            "currency": "XCD",
            "levels": [
                {"name": "First", "minimum_minor": 0, "signers": [str(signer.user.id)]}
            ],
        },
    )
    assert policy.status_code == 200, policy.text

    asset = WorkOrderAsset(
        organisation_id=org, code="L1", name="Lamp", kind="Light", place="Workshop"
    )
    item = stores.StoreItem(
        organisation_id=org, sku="S1", name="Switch", category="Parts", unit="piece"
    )
    w.db.add_all([asset, item])
    await w.db.flush()
    line = stores.RequisitionLine(
        item_id=item.id, requested_quantity=1, approved_quantity=1
    )
    source = stores.Requisition(
        organisation_id=org,
        department_id=department,
        requester_user_id=tenant.person.id,
        status=stores.RequisitionStatus.APPROVED,
        lines=[line],
    )
    w.db.add(source)
    await w.db.commit()
    params = {
        "asset_id": asset.id,
        "requisition_id": str(source.id),
        "line_id": str(line.id),
    }
    tenant.app_headers = maker.headers
    draft = await w.client.post(
        f"{API}{PURCHASES}",
        headers=_headers(tenant, "app-org"),
        json=purchase_terms(params),
    )
    assert draft.status_code == 200, draft.text
    assert draft.json()["can_submit"]
    params["order_id"] = draft.json()["id"]
    path = f"{API}{PURCHASES}/{params['order_id']}"
    if state != stores.PurchaseStatus.DRAFT:
        submitted = await w.client.post(
            f"{path}/submit", headers=_headers(tenant, "app-org"), json={"version": 1}
        )
        assert submitted.status_code == 200, submitted.text
        assert submitted.json()["status"] == "waiting"
    if signing or state == stores.PurchaseStatus.APPROVED:
        tenant.app_headers = signer.headers
    if state == stores.PurchaseStatus.APPROVED:
        approved = await w.client.post(
            f"{path}/approve", headers=_headers(tenant, "app-org"), json=FIRST_VOTE
        )
        assert approved.status_code == 200, approved.text
        assert approved.json()["can_print"]
    return params


def purchase_at(state: stores.PurchaseStatus, *, signing: bool = False) -> Factory:
    async def make(w: World) -> Params:
        await _flags_on(w, PURCHASE_ORDERS.key)
        w.monkeypatch.setattr(
            auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
        )
        a = await _purchase(w, w.a, state, signing=signing)
        b = await _purchase(w, w.b, state, signing=signing)
        return {**a, **{f"b_{key}": value for key, value in b.items()}}

    return make


purchase_draft = purchase_at(stores.PurchaseStatus.DRAFT)
purchase_waiting = purchase_at(stores.PurchaseStatus.WAITING)
purchase_vote = purchase_at(stores.PurchaseStatus.WAITING, signing=True)
purchase_approved = purchase_at(stores.PurchaseStatus.APPROVED)


CARPARK = "/carpark/org/car-parks"
CARPARK_INPUT = {"name": "Main", "place": "By the terminal"}


async def car_park(w: World) -> Params:
    return {"car_park_id": (await _made(w, CARPARK, CARPARK_INPUT))["id"]}


PROPERTY = "/tenancies/org"
LEASE = PROPERTY + "/leases/{tenancy_id}"
CHECK = PROPERTY + "/handovers/{check_id}"
READINGS = {
    "revision": 1,
    "lines": [{"area": "Hall", "item": "Door", "condition": "Good"}],
}


async def property_unit(w: World) -> Params:
    for tenant in (w.a, w.b):
        await property_support.grant(
            w.db, tenant.org_id, tenant.owner, *property_support.ROLES
        )
    unit = await _made(w, PROPERTY + "/units", property_support.UNIT)
    return {"unit_id": unit["id"]}


async def property_draft(w: World) -> Params:
    params = await property_unit(w)
    tenant = await _made(w, PROPERTY + "/tenants", property_support.TENANT)
    lease = await _made(
        w,
        PROPERTY + "/leases",
        {
            **params,
            "tenant_id": tenant["id"],
            "start_date": "2026-01-01",
            "end_date": "2036-01-01",
        },
    )
    return {**params, "tenant_id": tenant["id"], "tenancy_id": lease["id"]}


async def property_active(w: World) -> Params:
    params = await property_draft(w)
    await _made(w, LEASE.format(**params) + "/activate")
    return params


async def property_ending(w: World) -> Params:
    params = await property_active(w)
    await _made(w, LEASE.format(**params) + "/notice")
    return params


async def property_files(w: World) -> Params:
    return {
        **await property_draft(w),
        **await _photos(w, "tenancies", "tenancy-document"),
    }


async def property_document(w: World) -> Params:
    params = await property_files(w)
    document = await _made(
        w,
        LEASE.format(**params) + "/attachments",
        {"kind": "agreement", "file_id": params["file_id"]},
    )
    return {**params, "document_id": document["id"]}


async def property_item(w: World) -> Params:
    params = await property_active(w)
    item = await _made(
        w,
        PROPERTY + "/items",
        {
            **property_support.KEY,
            "tenancy_id": params["tenancy_id"],
        },
    )
    return {**params, "item_id": item["id"]}


async def property_check(w: World) -> Params:
    params = await property_active(w)
    template = await _made(
        w,
        PROPERTY + "/templates",
        {"name": "Office", "lines": [{"area": "Hall", "item": "Door"}]},
    )
    check = await _made(
        w,
        PROPERTY + "/handovers",
        {
            "tenancy_id": params["tenancy_id"],
            "kind": "move-in",
            "template_id": template["id"],
        },
    )
    # Another account records, so A's owner may confirm.
    recorder = await _member_with(w, w.a, "tenancies-handovers")
    saved = await w.client.put(
        API + CHECK.format(check_id=check["id"]),
        json={**READINGS, "revision": 0},
        headers=headers_for(recorder, w.a.org_id),
    )
    assert saved.status_code == 200, saved.text
    return {**params, "check_id": check["id"]}


PASS_FORM = {
    "applicant_name": "Matrix applicant",
    "company": "Matrix",
    "phone": "5550000",
    "action": "new",
    "level_code": "landside",
    "conditions_version": "1",
    "agreed": True,
}
PASS_BASE = "/passes/org/applications"
PASS_PATH = PASS_BASE + "/{pass_id}"


async def pass_submitted(w: World) -> Params:
    for tenant in (w.a, w.b):
        tenant.owner = await _member_with(w, tenant, "passes-security-manager")
    await _made(w, "/passes/org/conditions", {"text": "Conditions"})
    applicant = await _member_with(w, w.a, "passes-applicant")
    row = await _made(w, PASS_BASE, PASS_FORM, by=applicant)
    return {"pass_id": row["id"]}


async def pass_returned(w: World) -> Params:
    manager = await _member_with(w, w.a, "passes-security-manager")
    await _made(w, "/passes/org/conditions", {"text": "Conditions"}, by=manager)
    for tenant in (w.a, w.b):
        tenant.owner = await _member_with(w, tenant, "passes-applicant")
    row = await _made(w, PASS_BASE, PASS_FORM)
    await _made(w, f"{PASS_BASE}/{row['id']}/return", PASS_REVIEW, by=manager)
    return {"pass_id": row["id"]}


async def pass_approved(w: World) -> Params:
    params = await pass_submitted(w)
    await _made(w, PASS_PATH.format(**params) + "/approve", PASS_APPROVAL)
    for tenant in (w.a, w.b):
        tenant.owner = await _member_with(w, tenant, "passes-security-desk")
    return params


async def pass_issued(w: World) -> Params:
    params = await pass_approved(w)
    await _made(w, PASS_PATH.format(**params) + "/issue", PASS_ISSUE)
    return params


async def pass_revocable(w: World) -> Params:
    params = await pass_issued(w)
    for tenant in (w.a, w.b):
        tenant.owner = await _member_with(w, tenant, "passes-security-manager")
    return params


async def visitor_out(w: World) -> Params:
    for tenant in (w.a, w.b):
        tenant.owner = await _member_with(w, tenant, "passes-security-desk")
    row = await _made(
        w,
        "/passes/org/visitors",
        {
            "visitor": "Visitor",
            "company": "Company",
            "host": "Host",
            "escort": "Escort",
            "hours": 2,
        },
    )
    return {"visitor_id": row["id"]}


GUARDING = "/guarding/org"
GUARD_REPORT = {
    "airport": "TGPY",
    "kind": "other",
    "happened_at": "2026-12-01T12:00:00Z",
    "place": "Matrix place",
    "text": "Matrix text",
}
GUARD_ALONE = {"alone_reason": "Matrix reason"}


async def _guards(w: World) -> None:
    for tenant in (w.a, w.b):
        tenant.owner = await _member_with(w, tenant, "guarding-manager")


async def guard_person(w: World) -> Params:
    await _guards(w)
    return {"user_id": str(w.a.owner.id)}


async def guard_post(w: World) -> Params:
    await _guards(w)
    row = await _made(w, f"{GUARDING}/posts", {"airport": "TGPY", "name": "Post"})
    return {"post_id": row["id"]}


async def guard_duty(w: World) -> Params:
    params = await guard_post(w)
    return {"duty_id": (await _made(w, f"{GUARDING}/duties", dict(params)))["id"]}


async def guard_patrol(w: World) -> Params:
    await _guards(w)
    row = await _made(
        w,
        f"{GUARDING}/patrols",
        {"airport": "TGPY", "name": "Patrol", "points": ["Point"]},
    )
    return {"patrol_id": row["id"]}


async def guard_round(w: World) -> Params:
    row = await _made(w, f"{GUARDING}/rounds", dict(await guard_patrol(w)))
    return {"round_id": row["id"], "point_id": row["points"][0]["id"]}


async def guard_shift(w: World) -> Params:
    await _guards(w)
    row = await _made(w, f"{GUARDING}/shifts/start", {"airport": "TGPY"})
    return {"shift_id": row["id"]}


async def guard_handover(w: World) -> Params:
    params = await guard_shift(w)
    await _made(w, f"{GUARDING}/shifts/{params['shift_id']}/handover", {})
    return params


async def guard_report(w: World) -> Params:
    await _guards(w)
    return {"report_id": (await _made(w, f"{GUARDING}/reports", GUARD_REPORT))["id"]}


def fleet_phone(**values: object) -> dict[str, Any]:
    return {
        "client_key": str(uuid.uuid4()),
        "client_time": "2026-12-01T00:30:00Z",
        **values,
    }


async def fleet_key(w: World) -> Params:
    row = await _made(w, "/fleet/org/keys", {"number": "Key 12"})
    return {"key_id": row["id"]}


async def fleet_out(w: World) -> Params:
    params = await fleet_key(w)
    entry = await _made(
        w,
        f"/fleet/org/keys/{params['key_id']}/sign-out",
        fleet_phone(holder_user_id=str(w.a.owner.id)),
    )
    return params | {"loan_id": entry["loan_id"], "custody_id": entry["id"]}


def fleet_take_back(params: Params) -> dict[str, Any]:
    return fleet_phone(loan_id=params["loan_id"], custody_id=params["custody_id"])


async def fleet_offer(w: World, *, incoming: bool = True) -> Params:
    driver = await _member_with(w, w.a, "fleet-driver")
    holder, recipient = (driver, w.a.owner) if incoming else (w.a.owner, driver)
    params = await fleet_key(w)
    path = f"/fleet/org/keys/{params['key_id']}"
    entry = await _made(
        w, path + "/sign-out", fleet_phone(holder_user_id=str(holder.id))
    )
    offer = await _made(
        w, path + "/hand-over", fleet_phone(holder_user_id=str(recipient.id)), by=holder
    )
    return params | {"loan_id": entry["loan_id"], "offer_id": offer["id"]}


def fleet_loan(params: Params) -> dict[str, Any]:
    return fleet_phone(custody_id=params["custody_id"])


def fleet_answer(params: Params) -> dict[str, Any]:
    return fleet_phone(loan_id=params["loan_id"], offer_id=params["offer_id"])


async def fleet_outgoing(w: World) -> Params:
    return await fleet_offer(w, incoming=False)


async def fleet_lost(w: World) -> Params:
    params = await fleet_key(w)
    entry = await _made(
        w,
        f"/fleet/org/keys/{params['key_id']}/lost",
        fleet_phone(custody_id=None, reason="Missing."),
    )
    return params | {"custody_id": entry["id"]}


async def fleet_vehicle(w: World) -> Params:
    row = await _made(
        w,
        "/fleet/org/vehicles",
        {
            "number": "Vehicle 3",
            "name": "Vehicle 3",
            "home_place": "Depot",
            "kind": "car",
        },
    )
    return {"vehicle_id": row["id"]}


async def fleet_blocked(w: World) -> Params:
    params = await fleet_vehicle(w)
    entry = await _made(
        w,
        f"/fleet/org/vehicles/{params['vehicle_id']}/block",
        fleet_phone(reason="Hold"),
    )
    return params | {"block_id": entry["id"]}


async def fleet_defect(w: World) -> Params:
    params = await fleet_vehicle(w)
    row = await _made(
        w,
        f"/fleet/org/vehicles/{params['vehicle_id']}/defects",
        fleet_phone(note="Fault", safety=False),
    )
    return {"defect_id": row["id"]}


def fleet_check(_params: Params) -> dict[str, Any]:
    from src.fleet.check_lists import LISTS

    current = LISTS["car"][-1]
    return fleet_phone(
        list_version=current.version,
        release_id=None,
        answers=[{"key": point.key, "answer": "ok"} for point in current.points],
    )


async def incidents_draft(w: World) -> Params:
    """A category of A with one checklist item, and a draft incident in it."""
    category_id = (
        await _made(w, "/incidents/org/categories", {"name": "Matrix spill"})
    )["id"]
    item = await _made(
        w,
        f"/incidents/org/categories/{category_id}/checklist-items",
        {"label": "Fire service called", "required": False},
    )
    incident = await _made(
        w,
        "/incidents/org/incidents",
        {"title": "Fuel spill at stand 3", "category_id": category_id},
    )
    return {
        "category_id": category_id,
        "item_id": item["id"],
        "incident_id": incident["id"],
    }


async def incidents_open(w: World) -> Params:
    """An open incident of A with its checklist copied in and one person recorded."""
    params = await incidents_draft(w)
    base = f"/incidents/org/incidents/{params['incident_id']}"
    opened = await _made(w, f"{base}/open")
    party = await _made(
        w, f"{base}/parties", {"kind": "witness", "name": "Matrix witness"}
    )
    return {
        **params,
        "check_id": opened["checks"][0]["id"],
        "party_id": party["id"],
        **await _photos(w, "incidents", "incident-photo"),
    }


async def incidents_closed(w: World) -> Params:
    params = await incidents_open(w)
    await _made(w, f"/incidents/org/incidents/{params['incident_id']}/close")
    return params


SAFETY = "/cases/org/safety"


async def _safety_case(w: World, *statuses: str) -> tuple[str, User]:
    """A safety case of A, reported by a safety officer of A and moved through
    ``statuses``. The officer does the earlier steps, so A's owner (the control) is
    never refused by the rule that a second person decides."""
    officer = await _member_with(w, w.a, "safety-officer")
    case_id: str = (
        await _made(
            w, f"{SAFETY}/cases", {"title": "Loose pavement on taxiway B"}, by=officer
        )
    )["id"]
    for status in statuses:
        await _made(
            w, f"{SAFETY}/cases/{case_id}/status", {"status": status}, by=officer
        )
    return case_id, officer


async def cases_reported(w: World) -> Params:
    case_id, _ = await _safety_case(w)
    return {"programme": "safety", "case_id": case_id}


async def cases_assessed(w: World) -> Params:
    """A case under assessment with a tolerable residual risk (by the officer) and
    one corrective action owned by the officer."""
    case_id, officer = await _safety_case(w, "assessing")
    base = f"{SAFETY}/cases/{case_id}"
    assessment = await _made(
        w,
        f"{base}/risk-assessments",
        {"kind": "residual", "likelihood": 3, "severity": "C"},
        by=officer,
    )
    action = await _made(
        w,
        f"{base}/actions",
        {
            "title": "Repair pavement",
            "owner_user_id": str(officer.id),
            "due_date": DUE,
        },
    )
    return {
        "programme": "safety",
        "case_id": case_id,
        "assessment_id": assessment["id"],
        "action_id": action["id"],
        "member_id": str(officer.id),
        "b_member_id": str(w.b.owner.id),
    }


async def cases_handed_on(w: World) -> Params:
    """The action of ``cases_assessed`` after its first owner passed it on."""
    params = await cases_assessed(w)
    next_owner = await _member_with(w, w.a, "safety-officer")
    given = await w.client.patch(
        f"{API}{SAFETY}/cases/{params['case_id']}/actions/{params['action_id']}",
        headers=headers_for(w.a.owner, w.a.org_id),
        json={"owner_user_id": str(next_owner.id)},
    )
    assert given.status_code == 200, given.text
    return {**params, "earlier_owner_id": params["member_id"]}


async def cases_investigating(w: World) -> Params:
    """A case under investigation with nothing written yet."""
    case_id, _ = await _safety_case(w, "assessing", "investigating")
    return {"programme": "safety", "case_id": case_id}


async def _drafted(w: World) -> tuple[str, User]:
    case_id, officer = await _safety_case(w, "assessing", "investigating")
    written = await w.client.patch(
        f"{API}{SAFETY}/cases/{case_id}/investigation",
        headers=headers_for(officer, w.a.org_id),
        json={
            "what_happened": "Fuel spilled while refuelling",
            "why_steps": [
                {"question": "Why did fuel spill?", "answer": "The hose overflowed"}
            ],
            "root_cause": "No rule that a fueller stays with the hose",
        },
    )
    assert written.status_code == 200, written.text
    return case_id, officer


async def cases_drafted(w: World) -> Params:
    """A complete draft investigation, written by the officer."""
    case_id, _ = await _drafted(w)
    return {"programme": "safety", "case_id": case_id}


async def cases_submitted(w: World) -> Params:
    """An investigation the officer wrote and submitted, waiting for a decision."""
    case_id, officer = await _drafted(w)
    await _made(w, f"{SAFETY}/cases/{case_id}/investigation/submit", by=officer)
    return {"programme": "safety", "case_id": case_id}


async def cases_factor(w: World) -> Params:
    factor = await _made(
        w,
        f"{SAFETY}/contributing-factors",
        {"category": "training", "name": "Matrix factor"},
    )
    return {"programme": "safety", "factor_id": factor["id"]}


def _in_days(days: int) -> str:
    return (datetime.now(UTC).date() + timedelta(days=days)).isoformat()


async def hazards_open(w: World) -> Params:
    """An open hazard of A."""
    hazard = await _made(
        w,
        f"{SAFETY}/hazards",
        {
            "title": "Birds on the approach",
            "owner_user_id": str(w.a.owner.id),
            "review_date": _in_days(30),
        },
    )
    return {
        "programme": "safety",
        "hazard_id": hazard["id"],
        "owner_id": str(w.a.owner.id),
        "b_owner_id": str(w.b.owner.id),
    }


async def hazards_retired(w: World) -> Params:
    params = await hazards_open(w)
    await _made(w, f"{SAFETY}/hazards/{params['hazard_id']}/retire", REASON)
    return params


async def hazards_class(w: World) -> Params:
    made = await _made(w, f"{SAFETY}/hazard-classes", {"name": "Matrix class"})
    return {"programme": "safety", "class_id": made["id"]}


async def hazards_control(w: World) -> Params:
    params = await hazards_open(w)
    control = await _made(
        w,
        f"{SAFETY}/hazards/{params['hazard_id']}/controls",
        {
            "description": "Bird scaring patrol",
            "owner_user_id": str(w.a.owner.id),
            "next_check_date": _in_days(10),
        },
    )
    return {**params, "control_id": control["id"]}


async def hazards_with_case(w: World) -> Params:
    params = await hazards_open(w)
    case_id, _ = await _safety_case(w)
    return {**params, "case_id": case_id}


async def reports_waiting(w: World) -> Params:
    """A place of A with one report waiting to be sorted."""
    place = ReportPlace(
        organisation_id=w.a.org_id,
        programme="safety",
        name="Matrix gate",
        created_by=w.a.owner.id,
    )
    w.db.add(place)
    await w.db.flush()
    report = PublicReport(
        organisation_id=w.a.org_id,
        programme="safety",
        place_id=place.id,
        words="Loose cable across the walkway",
    )
    w.db.add(report)
    await w.db.flush()
    params = {"programme": "safety", "place_id": place.id, "report_id": report.id}
    await w.db.commit()
    return params


# --- the matrix ------------------------------------------------------------------------

LATER = (utc_now().replace(second=0, microsecond=0) + timedelta(days=9)).isoformat()
REASON = {"reason": "Matrix probe"}
IT = "/inspections/org/templates/{template_id}"
II = "/inspections/org/inspections/{inspection_id}"
IF = "/inspections/org/findings/{finding_id}"
INSPECTION_SECTIONS = [
    {
        "key": "s",
        "title": "S",
        "criteria": [
            {
                "key": "c",
                "label": "C",
                "kind": "pass_fail",
                "severity": "low",
                "fault_label": "Not C",
            }
        ],
    }
]
B = "/bookings/org/bookings/{booking_id}"
P = "/bookings/org/providers/{provider_id}"
C = "/contacts/org/contacts/{contact_id}"
EO = "/events/org"
PI = "/payments/org/intents/{intent_id}"
WE = "/webhooks-out/org/endpoints/{endpoint_id}"
CP = "/commerce/org/products/{product_id}"
SR = "/commerce/org/salesbus/runs/{run_id}"
CS = "/commerce/org/sales/{sale_id}"
PE = "/ticketing/org/events/{event_id}"
WO = "/workorders/org/orders/{order_id}"
IN = "/incidents/org/incidents/{incident_id}"
AW = "/aviationmet/org/warnings/{warning_id}"
AT = "/aviationmet/org/tafs/{taf_id}"
OE = "/opslog/org/entries/{entry_id}"
OL = "/opslog/org/logs/{log_id}"
OA = "/opslog/org/actions/{entry_id}"
OP = "/opslog/org/projects/{project_id}"
OR = "/opslog/org/daily-reports/{report_id}"
SC = "/cases/org/{programme}/cases/{case_id}"
HZ = "/cases/org/{programme}/hazards/{hazard_id}"
RP = "/cases/org/{programme}/reports/{report_id}"
DUE = (datetime.now(UTC).date() + timedelta(days=30)).isoformat()
PASS_REVIEW = REASON | {"version": 1}
PASS_APPROVAL = {"version": 1, "last_day": DUE}
PASS_ISSUE = {
    "number": "MATRIX",
    "valid_from": datetime.now(UTC).date().isoformat(),
}
PRINTER_LIST = b"number,barcode\n101,MATRIX-BARCODE-0101\n"


async def inspections_template(w: World) -> Params:
    """A published template of A with a further draft, and a plan."""
    body = {"name": "Matrix", "sections": INSPECTION_SECTIONS}
    made = await _made(w, "/inspections/org/templates", body)
    base = f"/inspections/org/templates/{made['id']}"
    await _made(w, f"{base}/publish", {"version": 1, "revision": 1})
    await w.client.put(
        f"{API}{base}/draft", headers=headers_for(w.a.owner, w.a.org_id), json=body
    )
    plan = await _made(
        w,
        "/inspections/org/plans",
        {
            "template_id": made["id"],
            "name": "Matrix",
            "frequency": "daily",
            "times": ["06:00"],
        },
    )
    return {"template_id": made["id"], "plan_id": plan["id"]}


async def inspections_running(w: World) -> Params:
    params = await inspections_template(w)
    made = await _made(
        w,
        "/inspections/org/inspections",
        {
            "client_key": "matrix",
            "template_id": params["template_id"],
            "template_version": 1,
        },
    )
    return {**params, "inspection_id": made["id"]}


async def inspections_finished(w: World) -> Params:
    params = await inspections_running(w)
    base = f"/inspections/org/inspections/{params['inspection_id']}"
    await _made(w, f"{base}/answers", INSPECTION_ANSWER)
    finish = {"signature_name": "Matrix", "answer_keys": ["matrix-answer"]}
    await _made(w, f"{base}/finish", finish)
    return params


async def inspections_finding(w: World) -> Params:
    body = {"client_key": "matrix-finding", "title": "Matrix", "severity": "low"}
    made = await _made(w, "/inspections/org/findings", body)
    return {"finding_id": made["id"]}


async def inspections_finding_of_another(w: World) -> Params:
    params = await inspections_finding(w)
    await w.db.execute(
        update(Finding)
        .where(Finding.id == params["finding_id"])
        .values(raised_by=uuid.uuid4())
    )
    await w.db.commit()
    return params


INSPECTION_ANSWER = {
    "client_key": "matrix-answer",
    "criterion_key": "c",
    "client_time": "2026-12-01T10:00:00Z",
    "result": "pass",
}


async def _request_of_a(w: World, kind: str, details: dict[str, Any]) -> str:
    """A request of A, stored as the public form stores it."""
    row = SenderRequest(
        organisation_id=w.a.org_id,
        site_key="matrix",
        request_key=uuid.uuid4(),
        promised_days=180,
        kind=kind,
        name="Matrix",
        email="matrix@example.com",
        details={"kind": kind, **details},
    )
    w.db.add(row)
    await w.db.commit()
    return row.id


async def requests_lost(w: World) -> Params:
    details = {
        "category": "bag",
        "description": "Matrix bag",
        "lost_on": "2026-12-01",
        "lost_where": "Hall",
    }
    return {"request_id": await _request_of_a(w, "lost_property", details)}


async def requests_filming(w: World) -> Params:
    details = {
        "project": "Matrix film",
        "places": "Hall",
        "start_date": "2026-12-01",
        "end_date": "2026-12-02",
        "people": 2,
    }
    return {"request_id": await _request_of_a(w, "filming", details)}


async def requests_closed(w: World) -> Params:
    params = await requests_lost(w)
    await _made(
        w, f"/requests/org/requests/{params['request_id']}/complete", {"answer": None}
    )
    return params


async def requests_item(w: World) -> Params:
    item = await _made(
        w,
        "/requests/org/found-items",
        {
            "category": "bag",
            "description": "Matrix bag",
            "found_on": "2026-12-01",
            "place_found": "Hall",
            "storage_place": "Shelf 1",
        },
    )
    return {**await requests_lost(w), "item_id": item["id"]}


async def requests_matched(w: World) -> Params:
    params = await requests_item(w)
    await _made(
        w,
        f"/requests/org/found-items/{params['item_id']}/match",
        {"request_id": params["request_id"]},
    )
    return params


RQ = "/requests/org/requests/{request_id}"
RF = "/requests/org/found-items/{item_id}"
ANSWER = {"answer": "Matrix probe"}


CASES: list[Case] = [
    # requests
    Case("GET", RQ, requests_lost),
    Case("POST", f"{RQ}/start", requests_lost),
    Case("POST", f"{RQ}/wait", requests_lost, ANSWER),
    Case("GET", f"{RQ}/assignees", requests_lost),
    Case("PUT", f"{RQ}/assignment", requests_lost, {}),
    Case("POST", f"{RQ}/notes", requests_lost, {"text": "Matrix probe"}),
    Case("POST", f"{RQ}/complete", requests_lost, ANSWER),
    Case("POST", f"{RQ}/decline", requests_lost, ANSWER),
    Case("POST", f"{RQ}/approve", requests_filming, ANSWER),
    Case("POST", f"{RQ}/reject", requests_filming, ANSWER),
    Case("POST", f"{RQ}/reopen", requests_closed, REASON),
    Case("GET", RF, requests_item),
    Case("PATCH", RF, requests_item, {"storage_place": "Taken over"}),
    Case(
        "POST",
        f"{RF}/match",
        requests_item,
        lambda params: {"request_id": params["request_id"]},
    ),
    Case("POST", f"{RF}/unmatch", requests_matched),
    Case(
        "POST",
        f"{RF}/hand-over",
        requests_item,
        {"handed_over_to": "Matrix", "identity_checked": True},
    ),
    Case("POST", f"{RF}/dispose", requests_item, {"note": "Matrix probe"}),
    # bookings
    Case("GET", B, bookings_booking),
    Case("POST", f"{B}/cancel", bookings_booking, REASON),
    Case("POST", f"{B}/complete", bookings_booking),
    Case("POST", f"{B}/confirm", bookings_booking, control_ok=False),
    Case("POST", f"{B}/decline", bookings_booking, REASON, control_ok=False),
    Case(
        "POST",
        f"{B}/deposit-received",
        bookings_booking,
        {"method": "cash"},
        control_ok=False,
    ),
    Case("DELETE", f"{B}/deposit-received", bookings_booking, control_ok=False),
    Case(
        "POST",
        f"{B}/manual-deposit",
        bookings_booking,
        {"method": "cash"},
        control_ok=False,
    ),
    Case("POST", f"{B}/no-show", bookings_booking),
    Case("POST", f"{B}/reschedule", bookings_booking, {"starts_at": LATER}),
    Case("DELETE", "/bookings/org/closures/{closure_id}", bookings_closure),
    Case("GET", "/bookings/org/customers/{customer_id}/notes", bookings_booking),
    Case(
        "PUT",
        "/bookings/org/customers/{customer_id}/notes",
        bookings_booking,
        {"staff_notes": "Matrix probe"},
    ),
    Case(
        "GET", "/bookings/org/customers/{customer_id}/notes/history", bookings_booking
    ),
    Case("DELETE", "/bookings/org/exceptions/{exception_id}", bookings_exception),
    Case("DELETE", "/bookings/org/external-calendars/{feed_id}", bookings_feed),
    Case(
        "PATCH",
        "/bookings/org/external-calendars/{feed_id}",
        bookings_feed,
        {"enabled": False},
    ),
    Case(
        "POST",
        "/bookings/org/external-calendars/{feed_id}/refresh",
        bookings_feed_offline,
    ),
    Case("DELETE", "/bookings/org/gallery/{photo_id}", bookings_photo),
    Case("PATCH", P, bookings_provider, {"name": "Taken over"}),
    Case("GET", f"{P}/exceptions", bookings_provider),
    Case(
        "POST",
        f"{P}/exceptions",
        bookings_provider,
        {
            "kind": "time_off",
            "starts_at": LATER,
            "ends_at": (
                utc_now().replace(microsecond=0) + timedelta(days=9, hours=1)
            ).isoformat(),
        },
    ),
    Case("GET", f"{P}/hours", bookings_provider),
    Case("PUT", f"{P}/hours", bookings_provider, {"periods": []}),
    Case("GET", f"{P}/offers", bookings_provider),
    Case("DELETE", f"{P}/services/{{service_id}}/offer", bookings_offer),
    Case(
        "PUT",
        f"{P}/services/{{service_id}}/offer",
        bookings_offer,
        {"price_minor": 100},
    ),
    Case(
        "PATCH",
        "/bookings/org/services/{service_id}",
        bookings_service,
        {"active": False},
    ),
    Case("DELETE", "/bookings/org/waitlist/{entry_id}", bookings_waitlist),
    # contacts
    Case("GET", C, contacts_contact),
    Case("PATCH", C, contacts_contact, {"name": "Taken over"}),
    Case("GET", f"{C}/consents", contacts_contact),
    Case(
        "POST",
        f"{C}/consents",
        contacts_contact,
        {"purpose": "marketing", "granted": True},
    ),
    Case("POST", f"{C}/erase", contacts_contact),
    Case(
        "POST",
        f"{C}/merge",
        contacts_contact,
        lambda p: {"drop_contact_id": p["drop_contact_id"]},
    ),
    # events
    Case("GET", "/events/me/orders/{order_id}", events_order, auth="events"),
    Case("GET", "/events/me/tickets/{ticket_id}", events_ticket, auth="events"),
    Case(
        "POST",
        "/events/me/tickets/{ticket_id}/cancel",
        events_ticket,
        auth="events",
        control_ok=False,
    ),
    Case("GET", f"{EO}/events/{{listing_id}}/attendees", events_listing),
    Case("GET", f"{EO}/events/{{listing_id}}/scan-log", events_listing),
    Case(
        "POST",
        f"{EO}/events/{{listing_id}}/cancel",
        events_listing,
        {"confirm": True},
    ),
    Case("POST", f"{EO}/events/{{listing_id}}/scan-jobs", events_listing),
    Case("GET", f"{EO}/events/{{listing_id}}/scan-volunteer-invites", events_listing),
    Case(
        "POST",
        f"{EO}/events/{{listing_id}}/scan-jobs/{{job_id}}/volunteer-invites",
        events_scan_invite,
    ),
    Case(
        "POST",
        f"{EO}/events/{{listing_id}}/scan-volunteer-invites/{{invite_id}}/revoke",
        events_scan_invite,
    ),
    Case(
        "POST",
        f"{EO}/events/{{listing_id}}/scan-jobs/{{job_id}}/end",
        events_scan_job,
    ),
    Case("POST", "/events/me/scan-jobs/{job_id}/ticket-list", events_scan_job),
    Case(
        "POST",
        "/events/me/scan-jobs/{job_id}/scans",
        events_scan_job,
        {"scans": []},
    ),
    Case("GET", f"{EO}/events/{{listing_id}}/orders", events_listing),
    Case("GET", f"{EO}/orders/{{order_id}}", events_order),
    Case("POST", f"{EO}/orders/{{order_id}}/cancel", events_order, {}),
    Case(
        "POST",
        f"{EO}/orders/{{order_id}}/manual-payments",
        events_order,
        {"method": "cash"},
    ),
    Case(
        "POST",
        f"{EO}/orders/{{order_id}}/refunds",
        events_order,
        {"reason": "Matrix probe"},
        control_ok=False,
    ),
    # hr
    Case(
        "POST",
        "/hr/payroll/me/deductions/{deduction_id}/confirmation",
        hr_deduction,
        auth="hr",
    ),
    Case(
        "GET",
        "/hr/me/read-sign/{version_id}/download",
        hr_read_sign,
        auth="hr",
        control_status=307,
    ),
    Case("POST", "/hr/me/read-sign/{version_id}/confirm", hr_read_sign, auth="hr"),
    Case(
        "GET",
        "/hr/org/staff/{user_id}",
        hr_staff_record,
        auth="hr",
        query=lambda p: {"organisation_id": p["hr_organisation_id"]},
    ),
    # payments
    Case("GET", PI, payments_intent),
    Case("POST", f"{PI}/manual-payments", payments_intent, {"method": "cash"}),
    Case(
        "POST",
        f"{PI}/refunds",
        payments_intent,
        {"amount_minor": 100, "reason": "Matrix probe"},
        control_ok=False,
    ),
    Case(
        "POST",
        f"{PI}/wipay-refunds",
        payments_intent,
        {
            "amount_minor": 100,
            "wipay_reference": "MATRIX-1",
            "refunded_on": datetime.now(UTC).date().isoformat(),
            "reason": "Matrix probe",
        },
        control_ok=False,
    ),
    # rewards
    Case(
        "POST",
        "/rewards/me/gifts/{gift_id}/reverse",
        rewards_gift,
        auth="account",
    ),
    Case(
        "POST",
        "/rewards/me/redemptions/{redemption_id}/cancel",
        rewards_redemption,
        auth="account",
    ),
    Case("POST", "/rewards/org/challenges/{challenge_id}/pause", rewards_challenge),
    Case("POST", "/rewards/org/challenges/{challenge_id}/resume", rewards_challenge),
    Case("POST", "/rewards/org/programs/{program_id}/pause", rewards_program),
    Case("POST", "/rewards/org/programs/{program_id}/resume", rewards_program),
    Case("PATCH", "/rewards/org/trails/{trail_id}", rewards_trail, {"name": "Mine"}),
    Case(
        "POST",
        "/rewards/org/trails/{trail_id}/stops",
        rewards_trail,
        {"label": "Stop", "required_check_in": False},
    ),
    Case("GET", "/rewards/org/venues/{venue_id}/qr-token", rewards_venue),
    # organisations
    Case("POST", "/organisations/org/api-keys/{key_id}/revoke", organisations_api_key),
    Case(
        "POST", "/organisations/org/api-keys/{key_id}/rotate", organisations_api_key, {}
    ),
    Case("POST", "/organisations/org/grants/{grant_id}/revoke", organisations_grant),
    Case(
        "GET", "/organisations/org/members/{membership_id}/grants", organisations_grant
    ),
    Case(
        "POST",
        "/organisations/org/members/{membership_id}/grants",
        organisations_membership,
        {"role_key": "events-door"},
    ),
    Case(
        "DELETE",
        "/organisations/me/join-requests/{request_id}",
        organisations_join_request,
        auth="account",
    ),
    Case(
        "GET",
        "/organisations/org/members/{membership_id}/issued-grants",
        organisations_membership,
    ),
    # webhooks_out
    Case("DELETE", WE, webhooks_endpoint),
    Case("PATCH", WE, webhooks_endpoint, {"description": "Taken over"}),
    Case("GET", f"{WE}/deliveries", webhooks_endpoint),
    Case("POST", f"{WE}/rotate-secret", webhooks_endpoint),
    Case("POST", f"{WE}/test", webhooks_endpoint),
    # commerce
    Case("GET", "/commerce/org/barcodes/{barcode}", commerce_product),
    Case("GET", CP, commerce_product),
    Case("PATCH", CP, commerce_product, {"zero_rated": True}),
    Case("PUT", f"{CP}/favourite", commerce_product, {"position": 1}),
    Case("DELETE", f"{CP}/favourite", commerce_product),
    Case("GET", f"{CP}/prices", commerce_product),
    Case("POST", f"{CP}/prices", commerce_product, {"amount_minor": 100}),
    Case("GET", f"{CP}/units", commerce_product),
    Case(
        "POST",
        f"{CP}/units",
        commerce_product,
        lambda _: {
            "id": str(uuid.uuid4()),
            "name": "Taken over",
            "units_per_unit": 6,
            "barcode": None,
        },
    ),
    Case("GET", CS, commerce_sale),
    Case(
        "POST",
        f"{CS}/voids",
        commerce_sale,
        lambda _: {"id": str(uuid.uuid4()), "reason": "Matrix probe"},
    ),
    Case("GET", SR, salesbus_run),
    Case("GET", f"{SR}/summary", salesbus_run),
    Case("GET", f"{SR}/visits", salesbus_run),
    Case(
        "POST",
        f"{SR}/visits",
        salesbus_run,
        lambda p: {
            "id": str(uuid.uuid4()),
            "stop_id": p["stop_id"],
            "outcome": "skipped",
            "arrived_at": utc_now().isoformat(),
            "skip_reason": "Matrix probe",
        },
    ),
    # printix (organisers signed in to the Printix app)
    Case("GET", f"{PE}/analytics", printix_event, auth="app-org"),
    Case("POST", f"{PE}/close", printix_event, auth="app-org"),
    Case("GET", f"{PE}/pairings", printix_event, auth="app-org"),
    Case("POST", f"{PE}/pairings", printix_event, {"gate": "Gate 2"}, auth="app-org"),
    Case("GET", f"{PE}/scans", printix_event, auth="app-org"),
    Case("GET", f"{PE}/scans/export", printix_event, auth="app-org"),
    Case("POST", f"{PE}/scans/exports", printix_event, auth="app-org"),
    Case("GET", f"{PE}/scans/exports/{{export_id}}", printix_event, auth="app-org"),
    Case("GET", f"{PE}/summary", printix_event, auth="app-org"),
    Case("GET", f"{PE}/tickets", printix_event, auth="app-org"),
    Case(
        "POST",
        f"{PE}/tickets/import",
        printix_event,
        auth="app-org",
        files={"file": ("tickets.csv", PRINTER_LIST, "text/csv")},
    ),
    Case(
        "POST",
        "/ticketing/org/pairings/{pairing_id}/revoke",
        printix_event,
        auth="app-org",
    ),
    Case(
        "POST",
        "/ticketing/org/tickets/{ticket_id}/unvoid",
        printix_void_ticket,
        auth="app-org",
    ),
    Case(
        "POST", "/ticketing/org/tickets/{ticket_id}/void", printix_event, auth="app-org"
    ),
    # profile_images
    Case("GET", "/profile-images/org/{user_id}", profile_photo, control_status=307),
    Case("DELETE", "/profile-images/org/{user_id}", profile_photo),
    # auth
    Case(
        "DELETE",
        "/auth/users/me/security/sessions/{session_id}",
        auth_session,
        auth="account",
    ),
    # aviationmet
    Case("GET", AW, aviationmet_draft),
    Case("PUT", AW, aviationmet_owned_draft, lambda _params: _warning_body()),
    Case("POST", f"{AW}/check", aviationmet_draft, {"revision": 1}),
    Case("POST", f"{AW}/issue", aviationmet_checked),
    Case("POST", f"{AW}/cancel", aviationmet_issued),
    Case("POST", f"{AW}/amend", aviationmet_issued),
    Case("POST", f"{AW}/discard", aviationmet_owned_draft),
    Case("GET", AT, taf_draft),
    Case("GET", f"{AT}/iwxxm", taf_issued),
    Case("PUT", AT, taf_owned_draft, lambda _params: _taf_body()),
    Case("POST", f"{AT}/check", taf_draft, {"revision": 1}),
    Case("POST", f"{AT}/issue", taf_checked),
    Case("POST", f"{AT}/amend", taf_issued, {"reason": "Matrix amendment"}),
    Case("POST", f"{AT}/cancel", taf_issued, {"reason": "Matrix cancellation"}),
    Case("POST", f"{AT}/discard", taf_owned_draft),
    Case("GET", "/aviationmet/org/briefings/{briefing_id}", aviationmet_briefing),
    Case(
        "GET",
        "/aviationmet/org/sigmet-coordination/{coordination_id}",
        aviationmet_coordination,
    ),
    Case("GET", "/aviationmet/org/handovers/{handover_id}", aviationmet_handover),
    Case(
        "POST",
        "/aviationmet/org/handovers/{handover_id}/accept",
        aviationmet_handover,
        {"seen_removals": 0},
    ),
    Case(
        "POST",
        "/aviationmet/org/handovers/{handover_id}/corrections",
        aviationmet_signed_handover,
        {"text": "Visibility improved", "seen_corrections": 0, "seen_removals": 0},
    ),
    Case(
        "POST",
        "/aviationmet/org/handovers/{handover_id}/removals",
        aviationmet_handover,
        {"words": "Morning", "reason": "mistake"},
    ),
    # work orders
    Case("GET", "/workorders/org/assets/{asset_id}", maintenance),
    Case("GET", "/workorders/org/assets/by-code/{code}", maintenance),
    Case(
        "PATCH", "/workorders/org/assets/{asset_id}", maintenance, {"in_service": False}
    ),
    Case(
        "PATCH",
        "/workorders/org/schedules/{schedule_id}",
        maintenance,
        {"active": False},
    ),
    Case("GET", WO, maintenance),
    Case("PATCH", WO, maintenance, {"version": 1, "team": "Maintenance"}),
    Case("PATCH", f"{WO}/checks/{{check_id}}", maintenance, {"done": True}),
    Case("POST", f"{WO}/comments", maintenance, {"text": "Checked"}),
    Case("POST", f"{WO}/lines", maintenance, {"minutes": 10}),
    Case("POST", f"{WO}/lines/{{line_id}}/hide", maintenance, {"reason": "A name"}),
    Case("PATCH", f"{WO}/details", maintenance, {"version": 1, "title": "Lamp out"}),
    Case(
        "POST",
        f"{WO}/attachments",
        maintenance,
        lambda p: {"file_id": p["file_id"]},
        other_body=lambda p: {"file_id": p["b_file_id"]},
    ),
    Case("POST", f"{WO}/cancel", maintenance, {"version": 1, "reason": "Twice"}),
    Case("POST", f"{WO}/take", maintenance, {"version": 1}),
    Case("POST", f"{WO}/start", work_at(), {"version": 2}),
    Case("POST", f"{WO}/pause", work_at("start"), {"version": 3, "reason": "Rain"}),
    Case("POST", f"{WO}/complete", work_at("start"), {"version": 3}),
    Case("POST", f"{WO}/close", work_at("start", "complete"), {"version": 4}),
    Case(
        "POST",
        f"{WO}/resume",
        work_at("start", "complete"),
        {"version": 4, "reason": "Loose"},
    ),
    Case("POST", f"{WO}/reopen", work_at("start", "complete", "close"), {"version": 5}),
    # Purchase orders. The two desks use separate live Operations sessions.
    Case("GET", PO, purchase_waiting, auth="app-org"),
    Case("GET", f"{PO}/print", purchase_approved, auth="app-org"),
    Case(
        "PUT",
        PO,
        purchase_draft,
        lambda p: {**purchase_terms(p), "version": 1, "supplier": "Another workshop"},
        auth="app-org",
        other_body=lambda p: {
            **purchase_terms(p, "b_"),
            "version": 1,
            "supplier": "Another workshop",
        },
    ),
    Case("POST", f"{PO}/submit", purchase_draft, {"version": 1}, auth="app-org"),
    Case("POST", f"{PO}/withdraw", purchase_waiting, {"version": 2}, auth="app-org"),
    Case("POST", f"{PO}/approve", purchase_vote, FIRST_VOTE, auth="app-org"),
    Case(
        "POST",
        f"{PO}/reject",
        purchase_vote,
        {**FIRST_VOTE, "reason": "No longer needed"},
        auth="app-org",
    ),
    Case(
        "POST",
        f"{PO}/return",
        purchase_vote,
        {**FIRST_VOTE, "reason": "Revise quote"},
        auth="app-org",
    ),
    # carpark
    Case(
        "PUT",
        CARPARK + "/{car_park_id}",
        car_park,
        {**CARPARK_INPUT, "in_use": True, "is_public": True, "revision": 1},
    ),
    Case(
        "POST",
        CARPARK + "/{car_park_id}/fullness",
        car_park,
        {"level": "full", "revision": 1},
    ),
    # tenancies
    Case(
        "PUT",
        PROPERTY + "/units/{unit_id}",
        property_unit,
        {**property_support.UNIT, "code": "K2", "seen": property_support.UNIT},
    ),
    Case("DELETE", PROPERTY + "/units/{unit_id}", property_unit),
    Case(
        "PUT",
        PROPERTY + "/tenants/{tenant_id}",
        property_draft,
        {
            **property_support.TENANT,
            "active": False,
            "seen": property_support.TENANT,
        },
    ),
    Case("GET", PROPERTY + "/tenants/{tenant_id}/contacts", property_draft),
    Case(
        "PUT",
        PROPERTY + "/tenants/{tenant_id}/contacts",
        property_draft,
        {"revision": 1, "contacts": [{"name": "Pat One", "role": "Director"}]},
    ),
    Case("GET", LEASE, property_draft),
    Case("POST", LEASE + "/activate", property_draft),
    Case("POST", LEASE + "/notice", property_active),
    Case("POST", LEASE + "/end", property_ending, {}),
    Case("GET", LEASE + "/attachments", property_draft),
    Case(
        "POST",
        LEASE + "/attachments",
        property_files,
        lambda p: {"kind": "agreement", "file_id": p["file_id"]},
        other_body=lambda p: {"kind": "agreement", "file_id": p["b_file_id"]},
    ),
    Case(
        "POST",
        LEASE + "/attachments/{document_id}/withdraw",
        property_document,
        {"reason": "Wrong file"},
    ),
    Case("GET", LEASE + "/items", property_item),
    Case(
        "POST",
        PROPERTY + "/items/{item_id}/lost",
        property_item,
        {"reason": "Not found"},
    ),
    Case("POST", PROPERTY + "/items/{item_id}/return", property_item),
    Case("GET", LEASE + "/handovers", property_check),
    Case("PUT", CHECK, property_check, READINGS),
    Case(
        "POST",
        CHECK + "/confirm",
        property_check,
        {**property_support.NAMES, "revision": 1},
    ),
    # passes
    Case("GET", PASS_PATH, pass_submitted),
    Case("POST", PASS_PATH + "/approve", pass_submitted, PASS_APPROVAL),
    Case("POST", PASS_PATH + "/reject", pass_submitted, PASS_REVIEW),
    Case("POST", PASS_PATH + "/return", pass_submitted, PASS_REVIEW),
    Case("POST", PASS_PATH + "/resubmit", pass_returned, PASS_FORM),
    Case("POST", PASS_PATH + "/issue", pass_approved, PASS_ISSUE),
    Case("POST", PASS_PATH + "/lost", pass_issued, REASON),
    Case("POST", PASS_PATH + "/revoke", pass_revocable, REASON),
    Case("POST", "/passes/org/cards/{pass_id}/return", pass_issued),
    Case("POST", "/passes/org/visitors/{visitor_id}/return", visitor_out),
    # guarding
    Case(
        "PUT",
        GUARDING + "/setup/staff/{user_id}",
        guard_person,
        {"airports": ["TGPY"], "shown": []},
    ),
    Case(
        "PATCH", GUARDING + "/posts/{post_id}", guard_post, {"revision": 1, "name": "B"}
    ),
    Case(
        "PATCH",
        GUARDING + "/patrols/{patrol_id}",
        guard_patrol,
        {"revision": 1, "name": "B", "points": ["Point"]},
    ),
    Case("POST", GUARDING + "/duties/{duty_id}/leave", guard_duty, {}),
    Case("GET", GUARDING + "/rounds/{round_id}", guard_round),
    Case(
        "POST",
        GUARDING + "/rounds/{round_id}/points/{point_id}",
        guard_round,
        {"result": "ok"},
    ),
    Case(
        "POST",
        GUARDING + "/rounds/{round_id}/finish",
        guard_round,
        {"reason": "Matrix"},
    ),
    Case("GET", GUARDING + "/shifts/{shift_id}", guard_shift),
    Case("POST", GUARDING + "/shifts/{shift_id}/handover", guard_shift, {}),
    Case("POST", GUARDING + "/shifts/{shift_id}/accept", guard_handover, GUARD_ALONE),
    Case("GET", GUARDING + "/reports/{report_id}", guard_report),
    Case(
        "POST",
        GUARDING + "/reports/{report_id}/notes",
        guard_report,
        {"text": "Matrix"},
    ),
    Case(
        "POST",
        GUARDING + "/reports/{report_id}/close",
        guard_report,
        {"outcome": "Matrix", **GUARD_ALONE},
    ),
    Case(
        "PUT",
        GUARDING + "/reports/{report_id}/incident",
        guard_report,
        {"incident_id": "inc_0123456789abcdef"},
        control_ok=False,  # no such incident: 422
    ),
    Case("GET", "/fleet/org/keys/{key_id}", fleet_key),
    Case(
        "PATCH",
        "/fleet/org/keys/{key_id}",
        fleet_key,
        {"note": "Update", "seen": {"note": None}},
    ),
    Case("GET", "/fleet/org/keys/{key_id}/history", fleet_key),
    Case(
        "POST",
        "/fleet/org/keys/{key_id}/sign-out",
        fleet_key,
        fleet_phone(holder_name="Visitor", holder_company="Example"),
    ),
    Case(
        "POST",
        "/fleet/org/keys/{key_id}/hand-over",
        fleet_out,
        lambda p: (
            fleet_loan(p) | {"holder_name": "Visitor", "holder_company": "Example"}
        ),
    ),
    Case("POST", "/fleet/org/keys/{key_id}/accept", fleet_offer, fleet_answer),
    Case("POST", "/fleet/org/keys/{key_id}/decline", fleet_offer, fleet_answer),
    Case("POST", "/fleet/org/keys/{key_id}/withdraw", fleet_outgoing, fleet_answer),
    Case("POST", "/fleet/org/keys/{key_id}/take-back", fleet_out, fleet_take_back),
    Case(
        "POST",
        "/fleet/org/keys/{key_id}/lost",
        fleet_key,
        fleet_phone(custody_id=None, reason="Stop"),
    ),
    Case("POST", "/fleet/org/keys/{key_id}/found", fleet_lost, fleet_loan),
    Case("POST", "/fleet/org/keys/{key_id}/retire", fleet_key, {"reason": "End"}),
    Case("GET", "/fleet/org/vehicles/{vehicle_id}", fleet_vehicle),
    Case(
        "PATCH",
        "/fleet/org/vehicles/{vehicle_id}",
        fleet_vehicle,
        {"licence_until": "2027-01-12", "seen": {"licence_until": None}},
    ),
    Case("GET", "/fleet/org/vehicles/{vehicle_id}/history", fleet_vehicle),
    Case("GET", "/fleet/org/vehicles/{vehicle_id}/check-list", fleet_vehicle),
    Case("GET", "/fleet/org/vehicles/{vehicle_id}/checks", fleet_vehicle),
    Case("POST", "/fleet/org/vehicles/{vehicle_id}/checks", fleet_vehicle, fleet_check),
    Case(
        "POST",
        "/fleet/org/vehicles/{vehicle_id}/block",
        fleet_vehicle,
        fleet_phone(reason="Stop"),
    ),
    Case(
        "POST",
        "/fleet/org/vehicles/{vehicle_id}/release",
        fleet_blocked,
        lambda p: fleet_phone(block_id=p["block_id"]),
    ),
    Case(
        "POST",
        "/fleet/org/vehicles/{vehicle_id}/retire",
        fleet_vehicle,
        {"reason": "End"},
    ),
    Case(
        "POST",
        "/fleet/org/vehicles/{vehicle_id}/defects",
        fleet_vehicle,
        fleet_phone(note="Repair", safety=True),
    ),
    Case(
        "POST", "/fleet/org/defects/{defect_id}/repair", fleet_defect, {"note": "Fixed"}
    ),
    Case("POST", "/fleet/org/defects/{defect_id}/work-order", fleet_defect),
    # incidents
    Case(
        "PATCH",
        "/incidents/org/categories/{category_id}",
        incidents_draft,
        {"name": "Taken over"},
    ),
    Case(
        "POST",
        "/incidents/org/categories/{category_id}/checklist-items",
        incidents_draft,
        {"label": "Taken over"},
    ),
    Case(
        "PATCH",
        "/incidents/org/checklist-items/{item_id}",
        incidents_draft,
        {"label": "Taken over"},
    ),
    Case("GET", IN, incidents_open),
    Case("PATCH", IN, incidents_open, {"title": "Taken over"}),
    Case(
        "POST",
        f"{IN}/attachments",
        incidents_open,
        lambda p: {"file_id": p["file_id"]},
        other_body=lambda p: {"file_id": p["b_file_id"]},
    ),
    Case("PATCH", f"{IN}/checks/{{check_id}}", incidents_open, {"done": True}),
    Case("POST", f"{IN}/close", incidents_open),
    Case("POST", f"{IN}/damage", incidents_open, {"description": "Matrix probe"}),
    Case("POST", f"{IN}/notes", incidents_open, {"text": "Matrix probe"}),
    Case("POST", f"{IN}/open", incidents_draft),
    Case(
        "POST",
        f"{IN}/parties",
        incidents_open,
        {"kind": "involved", "name": "Matrix person"},
    ),
    Case(
        "PATCH",
        f"{IN}/parties/{{party_id}}",
        incidents_open,
        {"name": "Taken over"},
    ),
    Case("POST", f"{IN}/reopen", incidents_closed, REASON),
    Case("POST", f"{IN}/resources", incidents_open, {"name": "Matrix tender"}),
    Case("POST", f"{IN}/timeline", incidents_open, {"text": "Matrix probe"}),
    Case(
        "PUT",
        f"{IN}/weather",
        incidents_open,
        # A typed report, so the route never looks one up.
        {"station": "TGPY", "report": "TGPY 261400Z 09012KT CAVOK 30/24 Q1013"},
    ),
    # opslog
    Case(
        "PATCH",
        "/opslog/org/categories/{category_id}",
        opslog_entry,
        {"name": "Taken over"},
    ),
    Case("GET", "/opslog/org/categories/{category_id}/follow", opslog_entry),
    Case(
        "PUT",
        "/opslog/org/categories/{category_id}/follow",
        opslog_entry,
        {"following": True},
    ),
    Case("GET", OE, opslog_entry),
    Case("PATCH", OE, opslog_entry, {"text": "Taken over"}),
    Case(
        "POST",
        f"{OE}/attachments",
        opslog_entry,
        lambda p: {"file_id": p["file_id"]},
        other_body=lambda p: {"file_id": p["b_file_id"]},
    ),
    Case("POST", f"{OE}/comments", opslog_entry, {"text": "Matrix probe"}),
    Case("PATCH", OL, opslog_entry, {"description": "Taken over"}),
    Case("GET", f"{OL}/categories", opslog_entry),
    Case("POST", f"{OL}/categories", opslog_entry, {"name": "Taken over"}),
    Case("GET", f"{OL}/entries", opslog_entry),
    Case("PUT", f"{OE}/follow-up", opslog_entry, {"open": True}),
    Case("GET", f"{OL}/handovers", opslog_handover),
    Case(
        "POST",
        f"{OL}/handovers",
        opslog_handover,
        # The next shift: the factory already handed the first one over.
        {"period_from": "2026-11-25T08:00:00Z", "period_to": "2026-11-25T16:00:00Z"},
    ),
    Case("GET", "/opslog/org/handovers/{handover_id}", opslog_handover),
    Case("GET", "/opslog/org/handovers/{handover_id}/pdf", opslog_handover),
    Case("POST", "/opslog/org/handovers/{handover_id}/take-back", opslog_handover),
    # A's owner made it, so A's own call is a 409: someone else acknowledges.
    Case(
        "POST",
        "/opslog/org/handovers/{handover_id}/acknowledge",
        opslog_handover,
        control_ok=False,
    ),
    Case("POST", f"{OL}/entries", opslog_entry, {"text": "Matrix probe"}),
    Case("POST", f"{OL}/actions", opslog_entry, {"text": "Taken over"}),
    Case("PATCH", OA, opslog_action, {"team": "Taken over"}),
    Case("POST", f"{OA}/start", opslog_action),
    Case("POST", f"{OA}/drop", opslog_action, REASON),
    Case("PATCH", OP, opslog_project, {"name": "Taken over"}),
    Case(
        "POST",
        f"{OP}/notes",
        opslog_project,
        {"state": "on_track", "percent": 5, "next_step": "Taken over"},
    ),
    Case("GET", OR, opslog_daily_report),
    Case("GET", f"{OR}/draft", opslog_daily_report),
    Case("GET", f"{OR}/pdf", opslog_daily_report),
    Case(
        "PATCH",
        OR,
        opslog_daily_report,
        lambda p: {"revision": int(p["revision"]), "remark": "Taken over"},
    ),
    Case(
        "POST",
        f"{OR}/submit",
        opslog_daily_report,
        lambda p: {"revision": int(p["revision"]), **REASON},
    ),
    Case("GET", f"{OL}/summary-subscription", opslog_entry),
    Case("PUT", f"{OL}/summary-subscription", opslog_entry, {"subscribed": True}),
    # cases (the safety programme)
    Case("GET", SC, cases_reported),
    Case("PATCH", SC, cases_reported, {"title": "Taken over"}),
    Case(
        "POST",
        f"{SC}/actions",
        cases_assessed,
        lambda p: {
            "title": "Taken over",
            "owner_user_id": p["member_id"],
            "due_date": DUE,
        },
        other_body=lambda p: {
            "title": "Taken over",
            "owner_user_id": p["b_member_id"],
            "due_date": DUE,
        },
    ),
    Case(
        "PATCH",
        f"{SC}/actions/{{action_id}}",
        cases_assessed,
        {"progress_note": "Taken over"},
    ),
    Case(
        "POST",
        f"{SC}/actions/{{action_id}}/status",
        cases_assessed,
        {"status": "done"},
    ),
    Case(
        "POST",
        f"{SC}/actions/{{action_id}}/owner-corrections",
        cases_handed_on,
        lambda p: {"user_id": p["earlier_owner_id"], **REASON},
    ),
    Case("GET", f"{SC}/investigation", cases_drafted),
    Case(
        "PATCH",
        f"{SC}/investigation",
        cases_drafted,
        {"unsafe_acts": "Taken over"},
    ),
    Case("POST", f"{SC}/investigation/approve", cases_submitted),
    Case("POST", f"{SC}/investigation/return", cases_submitted, REASON),
    Case("POST", f"{SC}/investigation/submit", cases_drafted),
    Case("POST", f"{SC}/investigation/waiver", cases_investigating, REASON),
    Case(
        "POST",
        f"{SC}/risk-assessments",
        cases_assessed,
        {"kind": "initial", "likelihood": 4, "severity": "B"},
    ),
    Case(
        "POST",
        f"{SC}/risk-assessments/{{assessment_id}}/acceptance",
        cases_assessed,
        {"note": "Repaired; inspections doubled for a month"},
    ),
    Case("POST", f"{SC}/status", cases_reported, {"status": "assessing"}),
    Case(
        "PATCH",
        "/cases/org/{programme}/contributing-factors/{factor_id}",
        cases_factor,
        {"name": "Taken over"},
    ),
    # the hazard register
    Case("GET", HZ, hazards_open),
    Case("PATCH", HZ, hazards_open, {"title": "Taken over"}),
    Case(
        "POST",
        f"{HZ}/cases",
        hazards_with_case,
        lambda p: {"case_id": p["case_id"]},
    ),
    Case(
        "POST",
        f"{HZ}/controls",
        hazards_open,
        lambda p: {
            "description": "Taken over",
            "owner_user_id": p["owner_id"],
            "next_check_date": _in_days(10),
        },
        other_body=lambda p: {
            "description": "Taken over",
            "owner_user_id": p["b_owner_id"],
            "next_check_date": _in_days(10),
        },
    ),
    Case(
        "PATCH",
        f"{HZ}/controls/{{control_id}}",
        hazards_control,
        {"description": "Taken over"},
    ),
    Case(
        "POST",
        f"{HZ}/controls/{{control_id}}/checks",
        hazards_control,
        {"effective": True, "next_check_date": _in_days(20)},
    ),
    Case("POST", f"{HZ}/controls/{{control_id}}/end", hazards_control, REASON),
    Case("POST", f"{HZ}/reopen", hazards_retired, REASON),
    Case("POST", f"{HZ}/retire", hazards_open, REASON),
    Case(
        "POST",
        f"{HZ}/reviews",
        hazards_open,
        {
            "next_review_date": _in_days(60),
            "remark": "Matrix probe",
            "risk": {"likelihood": 3, "severity": "C"},
        },
    ),
    Case(
        "PATCH",
        "/cases/org/{programme}/hazard-classes/{class_id}",
        hazards_class,
        {"name": "Taken over"},
    ),
    # reports sent without sign-in
    Case(
        "PATCH",
        "/cases/org/{programme}/report-places/{place_id}",
        reports_waiting,
        {"name": "Taken over"},
    ),
    Case(
        "POST",
        "/cases/org/{programme}/report-places/{place_id}/new-code",
        reports_waiting,
    ),
    Case("GET", RP, reports_waiting),
    Case("POST", f"{RP}/erase", reports_waiting, {"reason": "Matrix probe"}),
    Case(
        "POST",
        f"{RP}/sort",
        reports_waiting,
        {"outcome": "close", "reason": "Matrix probe"},
    ),
    # the two comments of an incident report (a safety-office and a department)
    Case("POST", f"{IN}/department/comments", incidents_open, {"text": "Matrix probe"}),
    Case("POST", f"{IN}/safety/comments", incidents_open, {"text": "Matrix probe"}),
    # inspections
    Case("GET", IT, inspections_template),
    Case("PUT", f"{IT}/draft", inspections_template, {"sections": INSPECTION_SECTIONS}),
    Case(
        "POST",
        f"{IT}/publish",
        inspections_template,
        {"version": 2, "revision": 1},
    ),
    Case(
        "PATCH",
        "/inspections/org/plans/{plan_id}",
        inspections_template,
        {"name": "Taken over"},
    ),
    Case("GET", II, inspections_running),
    Case("POST", f"{II}/answers", inspections_running, INSPECTION_ANSWER),
    Case("PUT", f"{II}/paused", inspections_running, {"paused": True}),
    # A's inspection has no answer yet, so A's own finish is a 409.
    Case(
        "POST",
        f"{II}/finish",
        inspections_running,
        {"signature_name": "Matrix", "answer_keys": []},
        control_ok=False,
    ),
    Case(
        "POST",
        f"{II}/corrections",
        inspections_finished,
        {"client_key": "matrix-correction", "text": "Matrix probe"},
    ),
    Case("GET", IF, inspections_finding),
    Case("PATCH", IF, inspections_finding, {"title": "Taken over"}),
    Case("POST", f"{IF}/work-order", inspections_finding),
    Case("POST", f"{IF}/solve", inspections_finding, {"note": "Matrix probe"}),
    Case("POST", f"{IF}/accept", inspections_finding_of_another, REASON),
    # A's finding has no order, so A's own "not solved" is a 409.
    Case(
        "POST",
        f"{IF}/not-solved",
        inspections_finding,
        {"note": "Matrix probe"},
        control_ok=False,
    ),
]


# --- the inventory ---------------------------------------------------------------------


def _segments(path: str) -> list[str]:
    return [segment for segment in path.split("/") if segment]


def _in_scope(path: str) -> bool:
    """``/api/v1/<domain>/.../{me|org}/...{param}`` outside ``PENDING_DOMAINS``."""
    if not path.startswith(f"{API}/") or "{" not in path:
        return False
    segments = _segments(path.removeprefix(API))
    return segments[0] not in PENDING_DOMAINS and any(s in ZONES for s in segments[1:])


def _api_paths() -> set[tuple[str, str]]:
    """Every (method, path) of the API, the path relative to the API prefix."""
    found = set()
    for context in iter_route_contexts(app.routes):
        path = context.path_format
        if not isinstance(context.original_route, APIRoute) or path is None:
            continue
        if not path.startswith(f"{API}/") or path.startswith(f"{API}/printix/"):
            # Hidden /printix aliases share their live route's handler (#2851).
            continue
        found.update(
            (method, path.removeprefix(API))
            for method in context.methods or set()
            if method not in {"HEAD", "OPTIONS"}
        )
    return found


def _routes() -> set[tuple[str, str]]:
    return {(m, p) for m, p in _api_paths() if _in_scope(API + p)}


def test_every_route_is_covered() -> None:
    routes = _routes()
    assert len(routes) > 50, "the walk found too few routes"
    covered = {(case.method, case.path) for case in CASES}
    assert len(covered) == len(CASES), "a route has two cases"
    missing = sorted(routes - covered - set(ALLOWED))
    stale = sorted((covered | set(ALLOWED)) - routes)
    both = sorted(covered & set(ALLOWED))
    assert missing == [], f"routes with no case and no allowlist entry: {missing}"
    assert stale == [], f"cases or allowlist entries for missing routes: {stale}"
    assert both == [], f"routes both generated and allowlisted: {both}"
    assert all(reason.strip() for reason in ALLOWED.values())


def test_no_domain_is_exempt() -> None:
    """No domain is left out of the walk (#2381). The pinned set here changes only
    together with ``PENDING_DOMAINS``; an exempt domain cites an issue, still has
    routes and has no cases. Every domain found has a case or an allowance."""
    assert frozenset(PENDING_DOMAINS) == frozenset()
    uncited = [d for d, why in PENDING_DOMAINS.items() if "#" not in why]
    assert uncited == [], f"pending reasons must cite an issue (#N): {uncited}"
    domains = {
        _segments(path)[0]
        for _, path in _api_paths()
        if "{" in path and any(s in ZONES for s in _segments(path)[1:])
    }
    assert sorted(set(PENDING_DOMAINS) - domains) == []
    cased = {_segments(c.path)[0] for c in CASES}
    assert sorted(cased & set(PENDING_DOMAINS)) == []
    allowed = {_segments(path)[0] for _, path in ALLOWED}
    assert sorted(domains - cased - allowed) == []
    assert sorted(set(STATE_TABLES) - cased) == []
    assert all(STATE_TABLES.values()), "a domain's state tables were not found"


# --- the probe -------------------------------------------------------------------------


@pytest.fixture
def world_setup(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(limiter, "enabled", False)
    monkeypatch.setattr(
        events_settings, "SCAN_SIGNING_KEY", SecretStr("matrix-scan-signing-key-01")
    )
    flags.clear_cache()
    yield monkeypatch
    flags.clear_cache()


def _url(case: Case, params: Params) -> str:
    return API + case.path.format(**params)


def _query(case: Case, params: Params) -> dict[str, str] | None:
    return case.query(params) if case.query else None


def _body(case: Case, params: Params) -> dict[str, Any] | None:
    return case.body(params) if callable(case.body) else case.body


async def _state(case: Case) -> dict[str, list[str]]:
    """Every row of the case's domain tables, read on a connection of its own."""
    tables = STATE_TABLES.get(_segments(case.path)[0], ())
    async with async_session_factory() as session:
        return {
            table.fullname: sorted(
                repr(tuple(row)) for row in await session.execute(select(table))
            )
            for table in tables
        }


@pytest.mark.parametrize(
    "case",
    [
        pytest.param(case, marks=pytest.mark.real_step_up)
        if case.path.startswith(PO)
        else case
        for case in CASES
    ],
    ids=[f"{case.method} {case.path}" for case in CASES],
)
async def test_another_tenant_is_refused(
    case: Case,
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    events_db: SessionFactory,
    world_setup: pytest.MonkeyPatch,
) -> None:
    world = World(
        db=db_async,
        client=async_client,
        events=events_db,
        monkeypatch=world_setup,
        a=await _tenant(db_async, "Tenant A"),
        b=await _tenant(db_async, "Tenant B"),
    )
    params = await case.make(world)
    url, body = _url(case, params), _body(case, params)
    query = _query(case, params)
    own_body = case.other_body(params) if case.other_body else body

    before = await _state(case)
    probes = [("as B", _headers(world.b, case.auth), own_body)]
    if case.auth in {"org", "app-org"}:
        naming_a = _headers(world.b, case.auth, world.a.org_id)
        probes.append(("as B naming A", naming_a, body))
    for label, headers, sent in probes:
        response = await async_client.request(
            case.method,
            url,
            headers=headers,
            json=sent,
            files=case.files,
            params=query,
        )
        assert response.status_code in REFUSED, (
            f"LEAK? {case.method} {case.path} {label}: "
            f"{response.status_code} {response.text[:300]}"
        )
        if case.path.startswith(PO) and label == "as B":
            assert response.status_code == 404
            assert response.json()["detail"] == "Purchase order not found"
    assert await _state(case) == before, (
        f"LEAK? a refused {case.method} {case.path} changed stored rows"
    )

    if case.path.startswith(PO):
        # The same caller and body must work when only the order ID changes.
        control = await async_client.request(
            case.method,
            _url(case, {**params, "order_id": params["b_order_id"]}),
            headers=_headers(world.b, case.auth),
            json=own_body,
        )
        assert control.status_code == 200, control.text[:300]

    own = await async_client.request(
        case.method,
        url,
        headers=_headers(world.a, case.auth),
        json=body,
        files=case.files,
        params=query,
    )
    assert own.status_code not in {401, 403, 404}, (
        f"control: A cannot reach its own record through {case.method} "
        f"{case.path}: {own.status_code} {own.text[:300]}"
    )
    assert own.status_code < 500, own.text[:300]
    if case.control_status is not None:
        assert own.status_code == case.control_status, own.text[:300]
    elif case.control_ok:
        assert own.status_code < 300, (
            f"control: A's own {case.method} {case.path} did not succeed: "
            f"{own.status_code} {own.text[:300]}"
        )


async def test_rewards_summary_reads_only_the_callers_points(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    events_db: SessionFactory,
    world_setup: pytest.MonkeyPatch,
) -> None:
    """``GET /rewards/me/summary`` has no path parameter, so the matrix above does
    not generate it. This case pins the same rule: A's check-in is invisible to B."""
    w = World(
        db=db_async,
        client=async_client,
        events=events_db,
        monkeypatch=world_setup,
        a=await _tenant(db_async, "Tenant A"),
        b=await _tenant(db_async, "Tenant B"),
    )
    venue = await _venue(w)
    db_async.add(
        CheckIn(
            user_id=w.a.person.id,
            venue_id=venue.id,
            local_date=date(2026, 10, 20),
        )
    )
    await db_async.commit()

    url = f"{API}/rewards/me/summary"
    theirs = await async_client.get(url, headers=_headers(w.b, "account"))
    assert theirs.status_code == 200, theirs.text
    assert theirs.json()["points"] == 0
    assert theirs.json()["recent"] == []

    mine = await async_client.get(url, headers=_headers(w.a, "account"))
    assert mine.status_code == 200, mine.text
    assert mine.json()["points"] == 5


async def test_climate_bulletin_season_summary_is_only_for_gaa_authors(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    superuser_token_headers_async: dict[str, str],
) -> None:
    from src.eregister import database

    other = await _tenant(db_async, "Other airport")
    role, _ = await make_role_with_permission(db_async, "wxproducts.products.draft")
    owner = await db_async.get(User, other.owner.id)
    assert owner is not None
    await assign_role(db_async, user=owner, role=role, scope=RoleAssignmentScope.ALL)

    monkeypatch.setattr(database, "create_session", lambda: None)
    url = f"{API}/eregister/org/season-summary?month=2024-02"
    assert (await async_client.get(url)).status_code == 401
    denied = await async_client.get(url, headers=_headers(other, "org"))
    assert denied.status_code == 403, denied.text
    spoofed = await async_client.get(url, headers=_headers(other, "org", "gaa"))
    assert spoofed.status_code == 403, spoofed.text
    wrong_org = await async_client.get(
        url,
        headers=superuser_token_headers_async
        | {"X-Barrels-Organisation": other.org_id},
    )
    assert wrong_org.status_code == 404, wrong_org.text
    outage = await async_client.get(
        url, headers=superuser_token_headers_async | {"X-Barrels-Organisation": "gaa"}
    )
    assert outage.status_code == 503, outage.text
