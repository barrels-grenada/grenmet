"""Manifest types for self-registering API domains (ADR-0031).

Kept apart from ``src/domains.py`` so a domain's ``register.py`` can import
them without importing the shared list, which imports every manifest.

Manifests name code by import path (``"src.x.router:router"``, ``"src.x.models"``)
instead of importing it. ``src/database.py`` and ``alembic/env.py`` read the
shared list, and routers import ``src.database``, so a manifest that imported
its router would be a circular import.
"""

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from importlib import import_module
from typing import Any, Literal

from fastapi import APIRouter


def resolve_router(target: APIRouter | str) -> APIRouter:
    """The router itself, or the one a ``"module:attribute"`` path names."""
    if isinstance(target, APIRouter):
        return target
    module_name, _, attribute = target.partition(":")
    if not module_name or not attribute:
        raise ValueError(f"router path {target!r} must be 'module:attribute'")
    router = getattr(import_module(module_name), attribute)
    if not isinstance(router, APIRouter):
        raise TypeError(f"{target!r} is not an APIRouter")
    return router


def resolve_function(target: str) -> Callable[..., Any]:
    """The callable a ``"module:attribute"`` path names (worker jobs)."""
    module_name, _, attribute = target.partition(":")
    if not module_name or not attribute:
        raise ValueError(f"job path {target!r} must be 'module:attribute'")
    found: object = getattr(import_module(module_name), attribute)
    if not callable(found):
        raise TypeError(f"{target!r} is not callable")
    return found


def resolve_attribute(target: str) -> object:
    """The object a ``"module:Name.attribute"`` path names (a mapped column of
    a model, for ``Domain.upload_references``)."""
    module_name, _, dotted = target.partition(":")
    if not module_name or not dotted:
        raise ValueError(f"path {target!r} must be 'module:Name.attribute'")
    found: object = import_module(module_name)
    for part in dotted.split("."):
        found = getattr(found, part)
    return found


@dataclass(frozen=True)
class PermissionDef:
    """One permission key, declared by the module that owns it (#2883).

    ``binding`` says where the key can be held (ADR-0044): ``global`` keys are
    granted to staff through roles; ``organisation`` keys only mean something
    inside one organisation and never appear in the staff role editor.
    Organisation keys are resolved only through OrgContext and the organisation
    resolver, never through ``has_permission`` / ``require_permission``, which
    deny them (a superuser bypass or a staff role must not grant them).
    ``src/auth/permissions.py`` collects every manifest's keys into the catalogue.

    Four declared fields (ADR-0080 decision 3, S1); nothing is inferred from the
    key's spelling except the entitlement default:

    * ``entitlement``: the product an organisation key needs switched on (ADR-0078).
      ``None`` means the key's first segment (``entitlement_key``). Every
      organisation key names it explicitly (a ratchet test holds this).
    * ``risk``: ``elevated`` keys need two-step sign-in from their holders;
      ``privileged`` keys are ``elevated`` and, from slice S6, also need a step-up
      at the moment of use. ``auth.privileged_mfa`` derives its list from this.
    * ``grant_only``: never part of the implicit owner/admin set (ADR-0069). A named
      grant is required even when the organisation holds the entitlement.
    * ``audit_reads``: each read through the key writes an audit row (slice S7);
      only ``hr.staff.read`` sets it so far (#3899), written by its routes, not generically.
    """

    key: str
    description: str
    binding: Literal["global", "organisation"] = "global"
    entitlement: str | None = None
    risk: Literal["standard", "elevated", "privileged"] = "standard"
    grant_only: bool = False
    audit_reads: bool = False

    @property
    def entitlement_key(self) -> str:
        """The declared entitlement, else the key's first segment."""
        return self.entitlement or self.key.partition(".")[0]


@dataclass(frozen=True)
class WorkerJob:
    """One arq job of the main worker (``src.worker.main.WorkerSettings``).

    ``function`` is the job's ``"module:attribute"`` path; keep that module light
    (import task dependencies inside the function), because the worker health
    probe loads ``WorkerSettings`` without them. ``cron`` holds the keyword
    arguments of ``arq.cron`` (for example ``{"minute": {5, 35}}``); without it
    the job is only enqueued on demand. A schedule read from settings is the
    ``"module:function"`` path of a function, in the job's own domain, that takes
    no arguments and returns those keyword arguments (``src.domains.job_schedule``
    calls it when the worker starts).
    """

    function: str
    cron: Mapping[str, Any] | str | None = None


@dataclass(frozen=True)
class EventDef:
    """One integration event a module publishes (#2886, ADR-0078, ADR-0079).

    ``name`` is ``<domain>.<what_happened>`` in snake case, past tense
    (``wxwatch.warning_issued``); it starts with the publishing domain's name.
    ``schema`` is the ``"module:Model"`` path of the ``src.models.BaseModel``
    that every payload must satisfy. ``version`` goes up when a change would
    break a consumer; add a new event instead of changing a published one.
    ``src/integration_events.py`` refuses to publish an event no manifest
    declares.
    """

    name: str
    schema: str
    version: int = 1


@dataclass(frozen=True)
class EventConsumer:
    """One module's handler for another module's integration event.

    ``event`` is the declared event's name; ``handler`` is the
    ``"module:function"`` path of an ``async`` function taking the session and
    an ``IntegrationEvent``. The handler runs in the worker, in the same
    transaction that records the event as received, so writes to the main
    database happen once even when the event arrives again. A handler that
    reaches anything else (mail, a provider) must tolerate a repeat.
    """

    event: str
    handler: str
    warning_priority: bool = False


@dataclass(frozen=True)
class Mount:
    """One router and the slot it fills in ``MOUNT_ORDER``.

    ``key`` is ``<domain>.<part>``. ``router`` is the router or, in a manifest,
    its ``"module:attribute"`` path. ``versioned`` routers are mounted under
    ``settings.API_V1_STR``; the others (CAP's public feeds) at the root.
    """

    key: str
    router: APIRouter | str
    versioned: bool = True


@dataclass(frozen=True)
class Domain:
    """What one API domain adds to the app.

    ``schemas``: Postgres schemas its tables live in; Alembic autogenerate tracks
    them. ``model_modules``: modules that put its tables on ``Base.metadata``.
    ``registrations``: modules whose ``register()`` runs once, before any session
    exists (audit tracking, notification events), in the order given.
    ``worker_modules``: modules the main worker imports at startup and before each
    outbox drain (outbox handlers register on import). ``jobs``: its arq jobs.
    ``permissions``: the permission keys it owns; each key is declared by exactly
    one module, and a module left out of ``DOMAINS`` takes its keys with it.
    ``events``: the integration events it publishes; ``consumes``: its handlers
    for other modules' events (``src/integration_events.py``).
    ``upload_references``: every column of its own tables that holds a
    ``storage.org_upload`` id, as ``"src.<domain>.models:Model.column"``;
    storage's upload sweep keeps any upload one of them points at and deletes
    the rest (``src/storage/sweep.py``), so a column left out loses its files.
    ``notification_sweeps``: ``"src.<domain>.<module>:<function>"`` paths of its
    time-based GMS notification sweeps, each ``async (session, now) -> int``;
    the worker job ``run_gms_notification_sweeps`` runs them every five minutes
    (``src/notifications/gms_sweeps.py``).
    ``account_deletion``: ``"src.<domain>.<module>:<function>"`` paths of its
    steps in account deletion (``src/auth/account_deletion.py``): each clears or
    releases the module's own data about the person, so a module that keeps
    personal data and leaves this out keeps it after the account is deleted.
    ``account_closure``: the ``"src.<domain>.<module>:<function>"`` paths of its pause
    and its resume, for a product that must stop something while an account is closed
    but can still be restored (``src/auth/account_deletion.py``).
    ``personal_data``: the ``"src.<domain>.personal_data:about"`` path of its part of
    "Download your data" (``src/auth/personal_export.py``, ADR-0072 section 6):
    ``async (session, person) -> list[Section]``, with explicit field lists and
    queries that filter by the account id. A domain that holds nothing about a person
    leaves it out.
    """

    name: str
    mounts: tuple[Mount, ...] = ()
    schemas: tuple[str, ...] = ()
    model_modules: tuple[str, ...] = ()
    registrations: tuple[str, ...] = ()
    worker_modules: tuple[str, ...] = ()
    jobs: tuple[WorkerJob, ...] = ()
    permissions: tuple[PermissionDef, ...] = ()
    events: tuple[EventDef, ...] = ()
    consumes: tuple[EventConsumer, ...] = ()
    upload_references: tuple[str, ...] = ()
    notification_sweeps: tuple[str, ...] = ()
    account_deletion: tuple[str, ...] = ()
    account_closure: tuple[str, str] | None = None
    personal_data: str | None = None
