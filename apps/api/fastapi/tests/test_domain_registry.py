"""Self-registering API domains (ADR-0031): the shared list stays complete.

``openapi.json`` byte identity (CI regenerates it) proves the route and tag
order. These tests cover what it cannot: a gap or duplicate in ``MOUNT_ORDER``,
and a table or outbox topic silently lost while registrations move into
manifests. The floor file lists what existed when the migration started;
additions need no edit, a deliberate removal does.
"""

import ast
import json
import sys
from importlib import import_module
from importlib.machinery import ModuleSpec
from importlib.util import find_spec
from pathlib import Path
from types import ModuleType

import pytest
from fastapi import APIRouter

from src import database, outbox
from src.audit import registry
from src.contacts.models import Contact, ContactConsent
from src.domain_manifest import Domain, Mount, WorkerJob, resolve_router
from src.domains import (
    DOMAINS,
    MOUNT_ORDER,
    NOTIFICATION_CATALOGUE_ORDER,
    ProductPackagesError,
    check_products,
    job_schedule,
    ordered_mounts,
    run_registrations,
    tracked_schemas,
    worker_jobs,
    worker_modules,
)
from src.integration_events import EventCatalogue, EventCatalogueError
from src.model_registry import TRACKED_SCHEMAS
from src.module_layers import PRODUCT_MODULES
from src.notifications import events
from src.orm import Base

# The worker imports the outbox handler modules, which register their topics.
import_module("src.worker.main")

FLOOR = json.loads(
    (Path(__file__).parent / "snapshots" / "domain_registry_floor.json").read_text()
)


def test_every_router_has_one_slot_in_mount_order() -> None:
    mounts = ordered_mounts()
    assert [mount.key for mount in mounts] == list(MOUNT_ORDER)
    routers = {id(resolve_router(mount.router)) for mount in mounts}
    assert len(routers) == len(mounts)


def test_only_cap_public_feeds_mount_outside_the_versioned_prefix() -> None:
    unversioned = [m.key for m in ordered_mounts() if not m.versioned]
    assert unversioned == ["cap.public"]


def test_main_mounts_no_router_by_hand() -> None:
    """Every router comes from a manifest (#2873): main.py calls include_router only
    inside ``_mount_routers``, plus the optional local-only private router."""
    tree = ast.parse((Path(__file__).parents[1] / "src" / "main.py").read_text())
    calls: list[tuple[str | None, str]] = []

    def visit(node: ast.AST, function: str | None) -> None:
        for child in ast.iter_child_nodes(node):
            inside = (
                child.name
                if isinstance(child, ast.FunctionDef | ast.AsyncFunctionDef)
                else function
            )
            if (
                isinstance(child, ast.Call)
                and isinstance(child.func, ast.Attribute)
                and child.func.attr == "include_router"
            ):
                first = child.args[0] if child.args else None
                name = (
                    first.id
                    if isinstance(first, ast.Name)
                    else ast.dump(first or child)
                )
                calls.append((function, name))
            visit(child, inside)

    visit(tree, None)
    assert ("_mount_routers", "router") in calls
    hand_wired = [
        call
        for call in calls
        if call[0] != "_mount_routers" and call != (None, "private_router")
    ]
    assert hand_wired == []


def test_a_router_missing_from_mount_order_fails() -> None:
    extra = Domain("extra", (Mount("extra.extra", APIRouter()),))
    with pytest.raises(ValueError, match="not in MOUNT_ORDER"):
        ordered_mounts((*DOMAINS, extra))


def test_a_mount_order_key_with_no_router_fails() -> None:
    with pytest.raises(ValueError, match="no router for"):
        # auth's routers stay in MOUNT_ORDER, but its manifest is left out.
        ordered_mounts(tuple(d for d in DOMAINS if d.name != "auth"))


def test_a_product_named_as_removed_is_passed_over(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("src.domains.REMOVED_PRODUCTS", frozenset({"hr"}))
    mounts = ordered_mounts(tuple(d for d in DOMAINS if d.name != "hr"))
    assert [m.key for m in mounts] == [
        key for key in MOUNT_ORDER if not key.startswith("hr.")
    ]


def test_a_typo_in_mount_order_still_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("src.domains.MOUNT_ORDER", (*MOUNT_ORDER, "htr.profile"))
    with pytest.raises(ValueError, match="no router for"):
        ordered_mounts()


def test_a_missing_product_is_refused_until_it_is_named(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    check_products()
    monkeypatch.setitem(sys.modules, "src.hr", None)
    with pytest.raises(ProductPackagesError, match=r"missing: \['hr'\]"):
        check_products()
    monkeypatch.setattr("src.domains.REMOVED_PRODUCTS", frozenset({"hr"}))
    check_products()


def test_an_event_of_a_removed_product_is_not_an_unknown_event(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    left = tuple(d for d in DOMAINS if d.name != "janitorial")
    with pytest.raises(EventCatalogueError, match=r"janitorial\.problem_reported"):
        EventCatalogue.from_domains(left)
    monkeypatch.setattr(
        "src.integration_events.REMOVED_PRODUCTS", frozenset({"janitorial"})
    )
    routes = EventCatalogue.from_domains(left).routes
    assert routes
    assert not [r for r in routes if r.event.startswith("janitorial.")]


def test_a_product_folder_left_without_code_is_missing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    empty = ModuleSpec("src.hr", None, is_package=True)
    monkeypatch.setattr(
        "src.domains.find_spec",
        lambda name: empty if name == "src.hr" else find_spec(name),
    )
    with pytest.raises(ProductPackagesError, match=r"missing: \['hr'\]"):
        check_products()


def test_a_removed_name_must_match_the_folders(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("src.domains.REMOVED_PRODUCTS", frozenset({"hr", "auth"}))
    with pytest.raises(ProductPackagesError) as caught:
        check_products()
    assert "names no product module: ['auth']" in str(caught.value)
    assert "still there: ['hr']" in str(caught.value)


def test_a_mount_must_carry_its_domain_name() -> None:
    wrong = Domain("extra", (Mount("other.extra", APIRouter()),))
    with pytest.raises(ValueError, match="must start with"):
        ordered_mounts((*DOMAINS, wrong))


def test_a_domain_registered_twice_fails() -> None:
    with pytest.raises(ValueError, match="registered twice"):
        ordered_mounts((*DOMAINS, DOMAINS[0]))


def test_a_mount_listed_twice_fails() -> None:
    first = DOMAINS[0]
    doubled = Domain(first.name, (*first.mounts, first.mounts[0]))
    with pytest.raises(ValueError, match=r"mount .* is registered twice"):
        ordered_mounts((doubled, *DOMAINS[1:]))


def test_no_table_is_lost() -> None:
    missing = sorted(set(FLOOR["tables"]) - set(Base.metadata.tables))
    assert missing == [], "tables no longer registered with Base.metadata"


def test_no_outbox_topic_is_lost() -> None:
    missing = sorted(set(FLOOR["outbox_topics"]) - set(outbox._HANDLERS))
    assert missing == [], "outbox topics no longer registered by the worker"


def _imported_modules(path: Path) -> set[str]:
    tree = ast.parse(path.read_text())
    found: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module:
            found.add(node.module)
        elif isinstance(node, ast.Import):
            found.update(alias.name for alias in node.names)
    return found


def test_the_shared_list_imports_no_domain_code() -> None:
    """``src.database`` reads ``src.domains``; importing a router there would loop.

    ``src/domains.py`` may import only the manifests, and a manifest only the
    manifest types.
    """
    src = Path(__file__).parents[1] / "src"
    # Product manifests are loaded by name (``_product``), so only platform ones
    # are import statements.
    manifests = {
        f"src.{domain.name}.register"
        for domain in DOMAINS
        if domain.name not in PRODUCT_MODULES
    }
    shared = _imported_modules(src / "domains.py")
    assert {m for m in shared if m.startswith("src.")} == {
        "src.domain_manifest",
        "src.module_layers",
        *manifests,
    }
    for domain in DOMAINS:
        imported = _imported_modules(src / domain.name / "register.py")
        assert {m for m in imported if m.startswith("src.")} == {
            "src.domain_manifest"
        }, domain.name


def test_manifest_routers_are_import_paths() -> None:
    for domain in DOMAINS:
        for mount in domain.mounts:
            assert isinstance(mount.router, str), mount.key


def test_a_bad_router_path_fails() -> None:
    with pytest.raises(ValueError, match="module:attribute"):
        resolve_router("src.contacts.router")
    with pytest.raises(TypeError, match="not an APIRouter"):
        resolve_router("src.contacts.models:Contact")


def test_every_manifest_table_lives_in_a_tracked_schema() -> None:
    """Alembic autogenerate silently drops a table in an untracked schema."""
    declared = tracked_schemas()
    for domain in DOMAINS:
        modules = set(domain.model_modules)
        if not modules:
            continue
        tables = [
            table
            for table in Base.metadata.tables.values()
            if any(
                getattr(mapper.class_, "__module__", "") in modules
                for mapper in Base.registry.mappers
                if mapper.local_table is table
            )
        ]
        assert tables, f"{domain.name} declares model modules with no tables"
        for table in tables:
            assert table.schema in declared, (domain.name, table.fullname)
            assert table.schema in domain.schemas, (domain.name, table.fullname)


def test_manifest_registrations_ran_once_on_database_import(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert database.engine is not None
    for model in (Contact, ContactConsent):
        assert registry.tracked(model) is not None
    webhook_models = import_module("src.webhooks_out.models")
    assert registry.tracked(webhook_models.WebhookEndpoint) is not None
    calls: list[type] = []
    monkeypatch.setattr(registry, "track", lambda model, **_: calls.append(model))
    run_registrations()
    assert calls == [], "a second call must not track anything again"


def test_the_catalogue_order_names_declared_registrations() -> None:
    declared = {module for domain in DOMAINS for module in domain.registrations}
    assert set(NOTIFICATION_CATALOGUE_ORDER) <= declared
    listed = [event.key for event in events.all_events()]
    # One event of each listed module, in the order the API has always listed them.
    first = [
        "workflow.step_awaiting",
        "nhc.pull_failed",
        "gms.forecast_overdue",
        "notifications.notice",
        "events.listing_published",
        "stores.requisition_submitted",
    ]
    assert listed[0] == first[0]
    assert sorted(first, key=listed.index) == first


def test_alembic_tracks_the_manifest_schemas() -> None:
    """env.py runs migrations on import, so check its code instead of loading it."""
    tree = ast.parse((Path(__file__).parents[1] / "alembic" / "env.py").read_text())
    called = {
        node.func.id
        for node in ast.walk(tree)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
    }
    assert {"import_all_models", "object_filter"} <= called
    assert tracked_schemas() <= TRACKED_SCHEMAS


def _worker() -> ModuleType:
    return import_module("src.worker.main")


def test_manifest_jobs_are_worker_functions_with_one_schedule() -> None:
    settings = _worker().WorkerSettings
    jobs = worker_jobs()
    assert jobs, "no domain contributes a worker job yet"
    for function, job in jobs:
        assert function in settings.functions
        scheduled = [c for c in settings.cron_jobs if c.coroutine is function]
        assert len(scheduled) == (1 if job.cron is not None else 0)


def test_poll_flights_keeps_its_schedule_and_its_worker_name() -> None:
    worker = _worker()
    from src.flights.jobs import poll_flights

    assert worker.poll_flights is poll_flights
    (schedule,) = [
        c for c in worker.WorkerSettings.cron_jobs if c.coroutine is poll_flights
    ]
    assert schedule.minute == {5, 35}
    assert schedule.name == "cron:poll_flights"
    assert not schedule.run_at_startup


def test_an_unknown_worker_attribute_still_fails() -> None:
    assert not hasattr(_worker(), "no_such_job")


def test_worker_modules_load_the_webhook_handler() -> None:
    assert "src.webhooks_out.delivery" in worker_modules()
    assert "webhook.deliver" in outbox._HANDLERS


def test_a_job_outside_its_domain_fails() -> None:
    stray = Domain("extra", jobs=(WorkerJob("src.flights.jobs:poll_flights"),))
    with pytest.raises(ValueError, match=r"must live in src\.extra"):
        worker_jobs((stray,))


def test_a_job_name_used_twice_fails() -> None:
    flights = next(domain for domain in DOMAINS if domain.name == "flights")
    with pytest.raises(ValueError, match="registered twice"):
        worker_jobs((*DOMAINS, Domain("flights", jobs=flights.jobs)))


def test_a_manifest_job_may_not_reuse_a_built_in_job_name() -> None:
    worker = _worker()
    functions = [*worker.WorkerSettings.functions, worker.purge_expired_data]
    with pytest.raises(ValueError, match="purge_expired_data"):
        worker._check_unique_job_names(functions)
    worker._check_unique_job_names(worker.WorkerSettings.functions)


# --- upload references (#2873 slice 5: storage imports no product) -----------------------


def test_upload_references_come_from_every_manifest_on_disk() -> None:
    """The sweep keeps files a switched-off module still names, so it reads every
    manifest on disk, not only the registered ones."""
    from src.domains import declared_domains, upload_reference_columns

    expected = [
        path for domain in declared_domains() for path in domain.upload_references
    ]
    found = [
        f"{column.class_.__module__}:{column.class_.__name__}.{column.key}"
        for column in upload_reference_columns()
    ]
    assert found == expected
    assert {"bookings", "events", "incidents", "opslog"} <= {
        domain.name for domain in declared_domains() if domain.upload_references
    }


def test_an_upload_reference_outside_its_module_fails() -> None:
    from src.domains import upload_reference_columns

    stray = Domain(
        "extra", upload_references=("src.bookings.models:GalleryPhoto.file_id",)
    )
    with pytest.raises(ValueError, match=r"src\.extra\.models"):
        upload_reference_columns((stray,))


def test_an_upload_reference_that_is_not_a_column_fails() -> None:
    from src.domains import upload_reference_columns

    bad = Domain("bookings", upload_references=("src.bookings.models:GalleryPhoto",))
    with pytest.raises(TypeError, match="not a mapped column"):
        upload_reference_columns((bad,))


def test_an_upload_reference_that_names_a_relationship_fails() -> None:
    from src.domains import upload_reference_columns

    bad = Domain("auth", upload_references=("src.auth.models:User.user_image",))
    with pytest.raises(TypeError, match="not a mapped column"):
        upload_reference_columns((bad,))


def test_cap_and_guidance_jobs_come_from_their_manifests() -> None:
    worker = _worker()
    from src.cap import jobs as cap_jobs
    from src.models_guidance import jobs as guidance_jobs

    schedules = {c.coroutine: c for c in worker.WorkerSettings.cron_jobs}
    for function in (cap_jobs.expire_cap_alerts, cap_jobs.ingest_cap_feeds):
        assert schedules[function].minute == set(range(0, 60, 5))
        assert not schedules[function].run_at_startup
    backfill = schedules[cap_jobs.backfill_cap_webhook_secrets]
    assert backfill.minute == set(range(3, 60, 10))
    assert worker.fetch_model_guidance is guidance_jobs.fetch_model_guidance
    guidance = schedules[guidance_jobs.fetch_model_guidance]
    assert not guidance.run_at_startup
    assert guidance.timeout_s == 3600


def test_a_schedule_path_reads_settings_when_the_worker_starts(monkeypatch) -> None:
    from src.models_guidance.config import guidance_settings

    (job,) = next(d for d in DOMAINS if d.name == "models_guidance").jobs
    monkeypatch.setattr(guidance_settings, "POLL_MINUTE", 41)
    assert job_schedule(job) == {
        "minute": {41},
        "run_at_startup": False,
        "timeout": 3600,
    }


def test_a_schedule_outside_its_domain_fails() -> None:
    stray = Domain(
        "cap",
        jobs=(
            WorkerJob(
                "src.cap.jobs:expire_cap_alerts",
                cron="src.models_guidance.jobs:fetch_model_guidance_schedule",
            ),
        ),
    )
    with pytest.raises(ValueError, match=r"must live in src\.cap"):
        worker_jobs((stray,))


def test_a_schedule_that_is_not_a_mapping_fails() -> None:
    job = WorkerJob("src.cap.jobs:expire_cap_alerts", cron="builtins:list")
    with pytest.raises(TypeError, match="must return a mapping"):
        job_schedule(job)


def test_product_outbox_handlers_and_startup_imports_come_from_manifests() -> None:
    """The worker imports these through ``worker_modules()`` (#2873): dropping a
    manifest line would leave payment rows pending with no handler."""
    modules = worker_modules()
    for module in (
        "src.bookings.outbox_handlers",
        "src.bookings.reminders",
        "src.events.outbox",
        "src.events.payment_handlers",
        "src.eregister.publisher",
    ):
        assert module in modules


def test_gms_notification_sweeps_come_from_the_product_manifests() -> None:
    from src.cap import gms_sweeps as cap_sweeps
    from src.domains import notification_sweeps
    from src.eregister import gms_sweeps as eregister_sweeps
    from src.wxproducts import gms_sweeps as wxproducts_sweeps
    from src.wxwatch import gms_sweeps as wxwatch_sweeps

    sweeps = notification_sweeps()
    for module in (cap_sweeps, eregister_sweeps, wxproducts_sweeps, wxwatch_sweeps):
        assert sweeps.count(module.run) == 1


def test_a_sweep_outside_its_domain_fails() -> None:
    from src.domains import notification_sweeps

    stray = Domain("cap", notification_sweeps=("src.wxwatch.gms_sweeps:run",))
    with pytest.raises(ValueError, match=r"must live in src\.cap"):
        notification_sweeps((stray,))


def test_account_deletion_steps_come_from_the_product_manifests() -> None:
    from src.analytics import erasure as analytics_erasure
    from src.bookings import owner_leaves
    from src.domains import account_deletion_steps
    from src.events import account_deletion as events_deletion
    from src.fleet import account_deletion as fleet_deletion
    from src.guarding import account_deletion as guarding_deletion
    from src.hr import account_deletion as hr_deletion
    from src.inspections import account_deletion as inspections_deletion
    from src.opslog import account_deletion as opslog_deletion
    from src.passes import account_deletion as passes_deletion
    from src.requests import privacy as requests_privacy
    from src.rewards_social import account_deletion as rewards_social_deletion
    from src.stores import account_deletion as stores_deletion
    from src.tenancies import privacy as tenancies_privacy
    from src.ticketing import account_deletion as ticketing_deletion
    from src.transport import account_deletion as transport_deletion
    from src.workorders import account_deletion as workorders_deletion
    from src.wxproducts import account_deletion as wxproducts_deletion

    steps = account_deletion_steps()
    # Ticketing notes access holders before Bookings closes a business and before
    # HR clears details after access ends: the order delete_user always used.
    assert steps == [
        ticketing_deletion.on_account_deleted,
        opslog_deletion.on_account_deleted,
        analytics_erasure.on_account_deleted,
        workorders_deletion.on_account_deleted,
        inspections_deletion.on_account_deleted,
        tenancies_privacy.on_account_deleted,
        owner_leaves.on_account_deleted,
        events_deletion.on_account_deleted,
        hr_deletion.on_account_deleted,
        fleet_deletion.on_account_deleted,
        guarding_deletion.on_account_deleted,
        passes_deletion.on_account_deleted,
        rewards_social_deletion.on_account_deleted,
        stores_deletion.on_account_deleted,
        transport_deletion.on_account_deleted,
        wxproducts_deletion.on_account_deleted,
        requests_privacy.on_account_deleted,
    ]


def test_an_account_deletion_step_outside_its_domain_fails() -> None:
    from src.domains import account_deletion_steps

    stray = Domain(
        "hr", account_deletion=("src.bookings.owner_leaves:on_account_deleted",)
    )
    with pytest.raises(ValueError, match=r"must live in src\.hr"):
        account_deletion_steps((stray,))
