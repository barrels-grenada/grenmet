"""Self-registering API domains (ADR-0031).

A domain describes what it adds to the app in ``src/<domain>/register.py`` as
a ``Domain`` manifest, and this module holds the one shared, ordered list.
``src/main.py`` mounts routers in ``MOUNT_ORDER``; the order is part of the
public OpenAPI contract (path order in ``openapi.json``), so it is written out
here rather than discovered from the filesystem.

Every router is mounted and every ``register()`` hook runs from a manifest
(#2873). Some models (``src/model_registry.py``) and the per-module database
engines (``src/main.py``) are still listed by hand while those modules migrate
(ADR-0031). ``permission_catalogue()`` collects every
manifest's permission keys for ``src/auth/permissions.py``, and
``upload_reference_columns()`` every manifest's upload-id columns for the
storage sweep.

This module imports no domain code at import time (manifests hold import
paths; ``worker_jobs()`` imports job modules when called), so
``src.database`` and ``alembic/env.py`` can read it without a circular import.
"""

from collections.abc import Callable, Iterable, Mapping
from importlib import import_module
from pathlib import Path
from typing import TYPE_CHECKING, Any

from src.almanac.register import DOMAIN as ALMANAC
from src.analytics.register import DOMAIN as ANALYTICS
from src.app_waitlists.register import DOMAIN as APP_WAITLISTS
from src.approvals.register import DOMAIN as APPROVALS
from src.audit.register import DOMAIN as AUDIT
from src.auth.register import DOMAIN as AUTH
from src.aviation_reports.register import DOMAIN as AVIATION_REPORTS
from src.aviationmet.register import DOMAIN as AVIATIONMET
from src.baseline.register import DOMAIN as BASELINE
from src.billing.register import DOMAIN as BILLING
from src.bookings.register import DOMAIN as BOOKINGS
from src.cap.register import DOMAIN as CAP
from src.cases.register import DOMAIN as CASES
from src.climate_bulletins.register import DOMAIN as CLIMATE_BULLETINS
from src.commerce.register import DOMAIN as COMMERCE
from src.contact_forms.register import DOMAIN as CONTACT_FORMS
from src.contacts.register import DOMAIN as CONTACTS
from src.content_distribution.register import DOMAIN as CONTENT_DISTRIBUTION
from src.domain_manifest import (
    Domain,
    Mount,
    PermissionDef,
    WorkerJob,
    resolve_attribute,
    resolve_function,
)
from src.environmental.register import DOMAIN as ENVIRONMENTAL
from src.eregister.register import DOMAIN as EREGISTER
from src.events.register import DOMAIN as EVENTS
from src.feature_flags.register import DOMAIN as FEATURE_FLAGS
from src.feedback.register import DOMAIN as FEEDBACK
from src.flights.register import DOMAIN as FLIGHTS
from src.forecast_verification.register import DOMAIN as FORECAST_VERIFICATION
from src.forecasts.register import DOMAIN as FORECASTS
from src.hazard_library.register import DOMAIN as HAZARD_LIBRARY
from src.hr.register import DOMAIN as HR
from src.incidents.register import DOMAIN as INCIDENTS
from src.janitorial.register import DOMAIN as JANITORIAL
from src.models_guidance.register import DOMAIN as MODELS_GUIDANCE
from src.monitoring.register import DOMAIN as MONITORING
from src.nhc.register import DOMAIN as NHC
from src.notifications.register import DOMAIN as NOTIFICATIONS
from src.operations.register import DOMAIN as OPERATIONS
from src.opslog.register import DOMAIN as OPSLOG
from src.opspicture.register import DOMAIN as OPSPICTURE
from src.organisations.register import DOMAIN as ORGANISATIONS
from src.payments.register import DOMAIN as PAYMENTS
from src.profile_images.register import DOMAIN as PROFILE_IMAGES
from src.push.register import DOMAIN as PUSH
from src.rewards.register import DOMAIN as REWARDS
from src.rewards_gamification.register import DOMAIN as REWARDS_GAMIFICATION
from src.rewards_social.register import DOMAIN as REWARDS_SOCIAL
from src.salesbus.register import DOMAIN as SALESBUS
from src.storage.register import DOMAIN as STORAGE
from src.stores.register import DOMAIN as STORES
from src.subscriptions.register import DOMAIN as SUBSCRIPTIONS
from src.ticketing.register import DOMAIN as TICKETING
from src.transport.register import DOMAIN as TRANSPORT
from src.tropical_systems.register import DOMAIN as TROPICAL_SYSTEMS
from src.webhooks.register import DOMAIN as WEBHOOKS
from src.webhooks_out.register import DOMAIN as WEBHOOKS_OUT
from src.wxproducts.register import DOMAIN as WXPRODUCTS
from src.wxwatch.register import DOMAIN as WXWATCH

# Registered manifests, one line per domain. Leaving a line out drops everything
# that manifest declares, its permission keys included; a domain with mounts must
# also leave MOUNT_ORDER.
DOMAINS: tuple[Domain, ...] = (
    WEBHOOKS_OUT,
    CONTACTS,
    FLIGHTS,
    PROFILE_IMAGES,
    TICKETING,
    MONITORING,
    OPSLOG,
    ANALYTICS,
    INCIDENTS,
    AVIATIONMET,
    AVIATION_REPORTS,
    CLIMATE_BULLETINS,
    TROPICAL_SYSTEMS,
    FORECASTS,
    FORECAST_VERIFICATION,
    OPSPICTURE,
    APPROVALS,
    CASES,
    COMMERCE,
    SALESBUS,
    ORGANISATIONS,
    OPERATIONS,
    STORAGE,
    WEBHOOKS,
    PUSH,
    CONTACT_FORMS,
    FEEDBACK,
    CONTENT_DISTRIBUTION,
    ENVIRONMENTAL,
    ALMANAC,
    WXWATCH,
    NHC,
    AUTH,
    AUDIT,
    BASELINE,
    BILLING,
    BOOKINGS,
    CAP,
    HAZARD_LIBRARY,
    EREGISTER,
    EVENTS,
    FEATURE_FLAGS,
    HR,
    JANITORIAL,
    MODELS_GUIDANCE,
    NOTIFICATIONS,
    PAYMENTS,
    REWARDS,
    REWARDS_GAMIFICATION,
    REWARDS_SOCIAL,
    STORES,
    SUBSCRIPTIONS,
    APP_WAITLISTS,
    TRANSPORT,
    WXPRODUCTS,
)

if TYPE_CHECKING:
    from sqlalchemy.orm import InstrumentedAttribute

# Every router of the app, in mount order.
MOUNT_ORDER: tuple[str, ...] = (
    "auth.login",
    "auth.users",
    "auth.twofa",
    "auth.roles",
    "auth.org_roles",
    "auth.permissions",
    "auth.role_assignments",
    "auth.admin",
    "billing.billing",
    "billing.invoices",
    "rewards_gamification.gamification",
    "rewards.rewards",
    "rewards_social.social",
    "events.account_tickets",
    "rewards.programs",
    "payments.payments",
    "bookings.bookings",
    "bookings.settings",
    "hr.profile",
    "hr.workflow",
    "hr.roster",
    "hr.calendar",
    "hr.timesheet",
    "hr.clock",
    "hr.attendance",
    "hr.terminal",
    "hr.payroll",
    "hr.training",
    "hr.signatures",
    "hr.leave",
    "hr.absentee",
    "hr.exchange",
    "hr.dailystatus",
    "hr.parking",
    "hr.documents",
    "audit.audit",
    "stores.stores",
    "notifications.notifications",
    "organisations.organisations",
    "organisations.push_agents",
    "feature_flags.feature_flags",
    "contacts.contacts",
    "hazard_library.profiles",
    "cap.cap",
    "cap.public",
    "operations.utils",
    "wxwatch.weather_images",
    "storage.uploads",
    "webhooks.webhooks",
    "webhooks_out.webhooks_out",
    "profile_images.profile_images",
    "subscriptions.subscriptions",
    "app_waitlists.app_waitlists",
    "push.push",
    "contact_forms.contact_forms",
    "feedback.feedback",
    "content_distribution.content_distribution",
    "flights.flights",
    "environmental.environmental",
    "almanac.almanac",
    "models_guidance.models_guidance",
    "aviation_reports.observations",
    "wxproducts.wxproducts",
    "forecasts.forecasts",
    "wxproducts.wxproducts_drafts",
    "aviation_reports.validation",
    "wxproducts.wxproducts_tail",
    "tropical_systems.tropical_systems",
    "wxproducts.wxproducts_end",
    "eregister.eregister",
    "wxwatch.wxwatch",
    "wxwatch.public",
    "nhc.nhc",
    "wxwatch.ingestion",
    "wxwatch.receiver_alerts",
    "auth.browser",
    "janitorial.janitorial",
    "transport.transport",
    "events.events",
    "events.moderation",
    "events.org",
    "events.staff",
    "events.scan",
    "events.scan_volunteer",
    "auth.onboarding",
    "auth.modern",
    "auth.passkeys",
    "auth.app",
    "auth.account_apps",
    "baseline.staff_setup",
    "hr.staff_balances",
    "baseline.organisation_setup",
    "auth.role_configuration",
    "baseline.registration_setup",
    "hr.dashboard",
    "auth.governance",
    "baseline.governance",
    "hr.workflow_setup",
    "baseline.governance_catalogue",
    "ticketing.admin",
    "ticketing.scanner",
    "ticketing.org",
    "ticketing.me",
    "monitoring.admin",
    "opslog.org",
    "analytics.org",
    "incidents.org",
    "cases.org",
    "commerce.org",
    "commerce.me",
    "salesbus.org",
    "aviationmet.org",
    "forecast_verification.org",
    "aviationmet.briefing_org",
    "opspicture.org",
    "approvals.org",
)


def ordered_mounts(domains: Iterable[Domain] = DOMAINS) -> list[Mount]:
    """Every mount in ``MOUNT_ORDER``; fails on a gap, a duplicate or a stray key."""
    by_key: dict[str, Mount] = {}
    names: set[str] = set()
    for domain in domains:
        if domain.name in names:
            raise ValueError(f"API domain {domain.name!r} is registered twice")
        names.add(domain.name)
        for mount in domain.mounts:
            if not mount.key.startswith(f"{domain.name}."):
                raise ValueError(
                    f"mount {mount.key!r} must start with {domain.name + '.'!r}"
                )
            if mount.key in by_key:
                raise ValueError(f"mount {mount.key!r} is registered twice")
            by_key[mount.key] = mount
    if len(set(MOUNT_ORDER)) != len(MOUNT_ORDER):
        raise ValueError("MOUNT_ORDER lists a mount twice")
    missing = sorted(set(by_key) - set(MOUNT_ORDER))
    unknown = sorted(set(MOUNT_ORDER) - set(by_key))
    if missing or unknown:
        raise ValueError(
            f"MOUNT_ORDER and the mounts disagree: not in MOUNT_ORDER {missing}, "
            f"no router for {unknown}"
        )
    return [by_key[key] for key in MOUNT_ORDER]


def tracked_schemas(domains: Iterable[Domain] = DOMAINS) -> set[str]:
    """Postgres schemas the registered domains keep tables in."""
    return {schema for domain in domains for schema in domain.schemas}


def import_models(domains: Iterable[Domain] = DOMAINS) -> None:
    """Put every registered domain's tables on ``Base.metadata``."""
    for domain in domains:
        for module in domain.model_modules:
            import_module(module)


# The notification catalogue keeps registration order and the API lists it, so
# these run first, in this order (tests/test_domain_registry.py).
NOTIFICATION_CATALOGUE_ORDER: tuple[str, ...] = (
    "src.hr.notifications",
    "src.wxwatch.alerts",
    "src.notifications.gms",
    "src.notifications.notices",
    "src.events.notifications",
    "src.stores.notifications",
)

_registered: set[str] = set()


def run_registrations(domains: Iterable[Domain] = DOMAINS) -> None:
    """Call each registered domain's ``register()`` hooks once, in list order.

    ``src.database`` calls this at import time, before any session exists. A
    module already registered in this process is skipped, so a retry after a
    failure does not run the earlier hooks twice. Registrations fill lookup
    tables, so order matters only for ``NOTIFICATION_CATALOGUE_ORDER``.
    """
    declared = [module for domain in domains for module in domain.registrations]
    rank = {module: place for place, module in enumerate(NOTIFICATION_CATALOGUE_ORDER)}
    for module in sorted(declared, key=lambda module: rank.get(module, len(rank))):
        if module in _registered:
            continue
        import_module(module).register()
        _registered.add(module)


def worker_modules(domains: Iterable[Domain] = DOMAINS) -> tuple[str, ...]:
    """Modules the main worker imports at startup and before each outbox drain."""
    return tuple(module for domain in domains for module in domain.worker_modules)


def notification_sweeps(
    domains: Iterable[Domain] = DOMAINS,
) -> list[Callable[..., Any]]:
    """Each registered module's time-based GMS notification sweep, in module order."""
    sweeps: list[Callable[..., Any]] = []
    for domain in domains:
        for path in domain.notification_sweeps:
            if not path.startswith(f"src.{domain.name}."):
                raise ValueError(f"sweep {path!r} must live in src.{domain.name}")
            sweeps.append(resolve_function(path))
    return sweeps


def account_deletion_steps(
    domains: Iterable[Domain] = DOMAINS,
) -> list[Callable[..., Any]]:
    """Each registered module's account deletion step, in module order."""
    steps: list[Callable[..., Any]] = []
    for domain in domains:
        for path in domain.account_deletion:
            if not path.startswith(f"src.{domain.name}."):
                raise ValueError(
                    f"account deletion step {path!r} must live in src.{domain.name}"
                )
            steps.append(resolve_function(path))
    return steps


def worker_jobs(
    domains: Iterable[Domain] = DOMAINS,
) -> list[tuple[Callable[..., Any], WorkerJob]]:
    """Each registered job's function with its manifest entry; fails on a name
    used twice, because arq looks jobs up by function name."""
    jobs: list[tuple[Callable[..., Any], WorkerJob]] = []
    names: set[str] = set()
    for domain in domains:
        for job in domain.jobs:
            if not job.function.startswith(f"src.{domain.name}."):
                raise ValueError(f"job {job.function!r} must live in src.{domain.name}")
            if isinstance(job.cron, str) and not job.cron.startswith(
                f"src.{domain.name}."
            ):
                raise ValueError(
                    f"schedule {job.cron!r} must live in src.{domain.name}"
                )
            function = resolve_function(job.function)
            if function.__name__ in names:
                raise ValueError(
                    f"worker job {function.__name__!r} is registered twice"
                )
            names.add(function.__name__)
            jobs.append((function, job))
    return jobs


def job_schedule(job: WorkerJob) -> Mapping[str, Any] | None:
    """The ``arq.cron`` keyword arguments of a job: its ``cron`` mapping, or what
    the function its ``cron`` path names returns (a schedule read from settings)."""
    if isinstance(job.cron, str):
        schedule = resolve_function(job.cron)()
        if not isinstance(schedule, Mapping):
            raise TypeError(f"schedule {job.cron!r} must return a mapping")
        return schedule
    return job.cron


def declared_domains() -> tuple[Domain, ...]:
    """Every manifest on disk (``src/*/register.py``), registered in ``DOMAINS``
    or not, in folder order.

    A key's binding must not depend on whether its module is switched on: the
    global checks deny organisation-bound keys, so a switched-off module's
    organisation keys must stay known as such (``ORGANISATION_BOUND_KEYS``).
    Manifests import only ``src.domain_manifest``, so this stays cheap.
    """
    registered = {domain.name: domain for domain in DOMAINS}
    found: list[Domain] = []
    for path in sorted(Path(__file__).resolve().parent.glob("*/register.py")):
        name = path.parent.name
        domain = registered.get(name)
        if domain is None:
            domain = import_module(f"src.{name}.register").DOMAIN
        if not isinstance(domain, Domain) or domain.name != name:
            raise TypeError(
                f"src/{name}/register.py must define DOMAIN = Domain({name!r})"
            )
        found.append(domain)
    return tuple(found)


def permission_catalogue(
    domains: Iterable[Domain] = DOMAINS,
) -> tuple[PermissionDef, ...]:
    """Every registered domain's permission keys, in list order; fails on a key
    declared twice, in one manifest or in two."""
    catalogue: list[PermissionDef] = []
    owners: dict[str, str] = {}
    for domain in domains:
        for permission in domain.permissions:
            owner = owners.get(permission.key)
            if owner is not None:
                raise ValueError(
                    f"permission {permission.key!r} is declared by {owner!r} "
                    f"and {domain.name!r}; one module owns each key"
                )
            owners[permission.key] = domain.name
            catalogue.append(permission)
    return tuple(catalogue)


def upload_reference_columns(
    domains: Iterable[Domain] | None = None,
) -> tuple[InstrumentedAttribute[Any], ...]:
    """Every manifest's ``upload_references``, resolved to mapped columns, in
    folder order (``src/storage/sweep.py``).

    Reads every manifest on disk (``declared_domains()``), not only the
    registered ones: a module switched off in ``DOMAINS`` keeps its tables and
    the uploads they name, and the sweep must not delete those. Fails on a path
    outside the declaring module's own ``models`` or one that is not a mapped
    column, so a typo fails the sweep and the public file route (nothing is
    deleted, the file is not served) instead of letting files be deleted."""
    # Imported here: the worker health probe loads this module and must not
    # load SQLAlchemy (tests/worker/test_health_import.py).
    from sqlalchemy.orm import ColumnProperty, InstrumentedAttribute

    columns: list[InstrumentedAttribute[Any]] = []
    for domain in declared_domains() if domains is None else domains:
        for path in domain.upload_references:
            if not path.startswith(f"src.{domain.name}.models:"):
                raise ValueError(
                    f"{domain.name} declares upload reference {path!r}; it must "
                    f"name a column in src.{domain.name}.models"
                )
            column = resolve_attribute(path)
            if not (
                isinstance(column, InstrumentedAttribute)
                and isinstance(column.property, ColumnProperty)
            ):
                raise TypeError(f"upload reference {path!r} is not a mapped column")
            columns.append(column)
    return tuple(columns)
