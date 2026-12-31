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
from importlib.util import find_spec
from pathlib import Path
from typing import TYPE_CHECKING, Any

from src.analytics.register import DOMAIN as ANALYTICS
from src.approvals.register import DOMAIN as APPROVALS
from src.audit.register import DOMAIN as AUDIT
from src.auth.register import DOMAIN as AUTH
from src.baseline.register import DOMAIN as BASELINE
from src.billing.register import DOMAIN as BILLING
from src.cases.register import DOMAIN as CASES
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
from src.feature_flags.register import DOMAIN as FEATURE_FLAGS
from src.feedback.register import DOMAIN as FEEDBACK
from src.flights.register import DOMAIN as FLIGHTS
from src.hazard_library.register import DOMAIN as HAZARD_LIBRARY
from src.module_layers import PRODUCT_MODULES, REMOVED_PRODUCTS
from src.monitoring.register import DOMAIN as MONITORING
from src.notifications.register import DOMAIN as NOTIFICATIONS
from src.operations.register import DOMAIN as OPERATIONS
from src.opspicture.register import DOMAIN as OPSPICTURE
from src.organisations.register import DOMAIN as ORGANISATIONS
from src.payments.register import DOMAIN as PAYMENTS
from src.profile_images.register import DOMAIN as PROFILE_IMAGES
from src.push.register import DOMAIN as PUSH
from src.rewards.register import DOMAIN as REWARDS
from src.rewards_gamification.register import DOMAIN as REWARDS_GAMIFICATION
from src.rewards_social.register import DOMAIN as REWARDS_SOCIAL
from src.storage.register import DOMAIN as STORAGE
from src.subscriptions.register import DOMAIN as SUBSCRIPTIONS
from src.webhooks.register import DOMAIN as WEBHOOKS
from src.webhooks_out.register import DOMAIN as WEBHOOKS_OUT


class ProductPackagesError(RuntimeError):
    """The product folders and ``REMOVED_PRODUCTS`` disagree."""


def installed(module: str) -> bool:
    """False only for a product named in ``REMOVED_PRODUCTS`` (#2873)."""
    return module not in REMOVED_PRODUCTS


def _has_package(product: str) -> bool:
    """Whether the product's code is there; a folder left with no code is not."""
    spec = find_spec(f"src.{product}")
    return spec is not None and spec.origin is not None


def check_products() -> None:
    """Refuse to start when a product is missing and nobody named its removal.

    Runs in every environment, so a bad image fails before production. A name
    whose folder is still there fails too: left behind, it would hide the day
    that folder goes missing by accident.
    """
    problems: list[str] = []
    unknown = sorted(REMOVED_PRODUCTS - PRODUCT_MODULES)
    if unknown:
        problems.append(f"REMOVED_PRODUCTS names no product module: {unknown}")
    missing = sorted(
        name for name in PRODUCT_MODULES - REMOVED_PRODUCTS if not _has_package(name)
    )
    if missing:
        problems.append(f"product folders are missing: {missing}")
    present = sorted(
        name for name in REMOVED_PRODUCTS & PRODUCT_MODULES if _has_package(name)
    )
    if present:
        problems.append(f"named in REMOVED_PRODUCTS but still there: {present}")
    if problems:
        raise ProductPackagesError(
            "Refusing to start: "
            + "; ".join(problems)
            + ". A product is taken out by deleting its folder and naming it in "
            "REMOVED_PRODUCTS (src/module_layers.py) in the same change."
        )


# Before any manifest loads: the API, the workers and Alembic all import this file.
check_products()


def _product(manifest: str) -> tuple[Domain, ...]:
    """A product's manifest, or nothing when the product was taken out.

    A platform module is imported above and must be there; a product that is
    there but broken still fails here. The path is written in full because
    ``tests/test_deploy_compose_env.py`` follows it to find what a worker loads.
    """
    name = manifest.split(".")[1]
    if name not in PRODUCT_MODULES:
        raise ValueError(f"{name!r} is not a product module (src/module_layers.py)")
    if not installed(name):
        return ()
    return (import_module(manifest).DOMAIN,)


# Registered manifests, one line per domain. Leaving a line out drops everything
# that manifest declares, its permission keys included; a domain with mounts must
# also leave MOUNT_ORDER.
DOMAINS: tuple[Domain, ...] = (
    WEBHOOKS_OUT,
    CONTACTS,
    FLIGHTS,
    PROFILE_IMAGES,
    *_product("src.ticketing.register"),
    MONITORING,
    *_product("src.opslog.register"),
    ANALYTICS,
    *_product("src.incidents.register"),
    *_product("src.workorders.register"),
    *_product("src.inspections.register"),
    *_product("src.tenancies.register"),
    *_product("src.aviationmet.register"),
    *_product("src.aviation_reports.register"),
    *_product("src.climate_bulletins.register"),
    *_product("src.tropical_systems.register"),
    *_product("src.forecasts.register"),
    *_product("src.forecast_verification.register"),
    OPSPICTURE,
    APPROVALS,
    CASES,
    COMMERCE,
    *_product("src.salesbus.register"),
    ORGANISATIONS,
    OPERATIONS,
    STORAGE,
    WEBHOOKS,
    PUSH,
    CONTACT_FORMS,
    FEEDBACK,
    CONTENT_DISTRIBUTION,
    ENVIRONMENTAL,
    *_product("src.almanac.register"),
    *_product("src.wxwatch.register"),
    *_product("src.nhc.register"),
    AUTH,
    AUDIT,
    BASELINE,
    BILLING,
    *_product("src.bookings.register"),
    *_product("src.cap.register"),
    HAZARD_LIBRARY,
    *_product("src.eregister.register"),
    *_product("src.events.register"),
    FEATURE_FLAGS,
    *_product("src.hr.register"),
    *_product("src.fleet.register"),
    *_product("src.janitorial.register"),
    *_product("src.models_guidance.register"),
    NOTIFICATIONS,
    *_product("src.guarding.register"),
    *_product("src.passes.register"),
    PAYMENTS,
    REWARDS,
    REWARDS_GAMIFICATION,
    REWARDS_SOCIAL,
    *_product("src.stores.register"),
    SUBSCRIPTIONS,
    *_product("src.app_waitlists.register"),
    *_product("src.transport.register"),
    *_product("src.wxproducts.register"),
    *_product("src.requests.register"),
    *_product("src.carpark.register"),
    *_product("src.staff_tickets.register"),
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
    "hr.read_sign",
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
    "organisations.join_requests",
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
    "auth.session_lock",
    "auth.closed_accounts",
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
    "baseline.job_roles",
    "ticketing.admin",
    "ticketing.scanner",
    "ticketing.org",
    "ticketing.me",
    "monitoring.admin",
    "opslog.org",
    "opslog.reports_org",
    "analytics.org",
    "fleet.org",
    "incidents.org",
    "workorders.org",
    "tenancies.org",
    "passes.org",
    "guarding.org",
    "cases.org",
    "cases.public",
    "commerce.org",
    "commerce.me",
    "salesbus.org",
    "aviationmet.org",
    "forecast_verification.org",
    "aviationmet.briefing_org",
    "aviationmet.handover_org",
    "aviationmet.sent_org",
    "opspicture.org",
    "approvals.org",
    "inspections.org",
    "requests.requests",
    "carpark.me",
    "carpark.org",
    "carpark.public",
    "carpark.admin",
    "staff_tickets.staff_tickets",
)


def ordered_mounts(domains: Iterable[Domain] = DOMAINS) -> list[Mount]:
    """Every mount in ``MOUNT_ORDER``; fails on a gap, a duplicate or a stray key.

    The keys of a product that was taken out are passed over.
    """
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
    order = [key for key in MOUNT_ORDER if installed(key.partition(".")[0])]
    missing = sorted(set(by_key) - set(order))
    unknown = sorted(set(order) - set(by_key))
    if missing or unknown:
        raise ValueError(
            f"MOUNT_ORDER and the mounts disagree: not in MOUNT_ORDER {missing}, "
            f"no router for {unknown}"
        )
    return [by_key[key] for key in order]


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


def account_closure_steps(
    domains: Iterable[Domain] = DOMAINS,
) -> dict[str, tuple[Callable[..., Any], Callable[..., Any]]]:
    """Each registered module's pause and resume for a closed account, by module name."""
    steps: dict[str, tuple[Callable[..., Any], Callable[..., Any]]] = {}
    for domain in domains:
        if domain.account_closure is None:
            continue
        for path in domain.account_closure:
            if not path.startswith(f"src.{domain.name}."):
                raise ValueError(
                    f"account closure step {path!r} must live in src.{domain.name}"
                )
        pause, resume = domain.account_closure
        steps[domain.name] = (resolve_function(pause), resolve_function(resume))
    return steps


def personal_data_functions(
    domains: Iterable[Domain] = DOMAINS,
) -> list[tuple[str, Callable[..., Any]]]:
    """Each domain's ``about`` function for the personal export, as
    ``(domain name, function)`` in module order."""
    found: list[tuple[str, Callable[..., Any]]] = []
    for domain in domains:
        if domain.personal_data is None:
            continue
        if not domain.personal_data.startswith(f"src.{domain.name}."):
            raise ValueError(
                f"personal data function {domain.personal_data!r} must live in "
                f"src.{domain.name}"
            )
        found.append((domain.name, resolve_function(domain.personal_data)))
    return found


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
        if not installed(name):
            continue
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
            module = path.partition(":")[0]
            own = module == f"src.{domain.name}.models" or (
                module.startswith(f"src.{domain.name}.")
                and module.count(".") == 2
                and module.endswith("_models")
            )
            if not own:
                raise ValueError(
                    f"{domain.name} declares upload reference {path!r}; it must "
                    f"name a column in src.{domain.name}.models (or a *_models "
                    f"module beside it)"
                )
            column = resolve_attribute(path)
            if not (
                isinstance(column, InstrumentedAttribute)
                and isinstance(column.property, ColumnProperty)
            ):
                raise TypeError(f"upload reference {path!r} is not a mapped column")
            columns.append(column)
    return tuple(columns)
