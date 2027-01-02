"""Typed integration events between modules (#2886; ADR-0078, ADR-0079 decision 6).

A module tells other modules that something happened by publishing an event its
manifest declares (``Domain.events``); a module reacts by declaring a consumer
(``Domain.consumes``). Neither imports the other: weather reaches operations as
``wxwatch.warning_issued``, not as a call into ``src.wxwatch``.

Publishing::

    await integration_events.publish(
        session,
        publisher="wxwatch",
        event="wxwatch.warning_issued",
        data=WarningIssued(...),
        key=f"{warning.id}:{warning.revision}",
    )

``publish`` refuses an event the publisher's manifest does not declare
(``UndeclaredEvent``) and validates the payload against the declared schema
(pydantic raises ``ValidationError``). It writes one outbox row per consumer in
the caller's transaction, so the event commits or rolls back with the change.
``key`` names the occurrence: the event id is derived from the event name and
the key, and publishing the same occurrence again adds nothing.

Consuming: the worker drains each consumer's rows (topic
``event:<consumer>:<event>``), records ``(consumer, event id)`` in
``platform.integration_event_receipt`` and runs the handler, in one transaction.
An event that arrives again finds its receipt and is skipped, so a handler that
only writes to the main database changes nothing the second time. A handler
that reaches anything else (mail, a provider) must tolerate a repeat itself.

A handler never commits or ends the transaction (no ``commit()``, no
``end_transaction``): the receipt is in the same transaction, so a handler that
commits and then fails would leave a receipt and the retry would skip it. Work
that needs its own transaction, such as a provider call, goes on its own outbox
topic: the handler enqueues it, and the outbox delivers it after the commit.

Payloads follow the outbox rules: they may hold personal data, the outbox clears
a delivered row's payload, and nothing here logs them. Receipts hold only the
consumer, the event name and its id.
"""

import json
import re
import uuid
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from functools import cache
from importlib import import_module
from typing import Any

from pydantic import BaseModel as PydanticBaseModel
from sqlalchemy import String, literal
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from src import outbox
from src.domain_manifest import Domain, resolve_function
from src.module_layers import REMOVED_PRODUCTS
from src.orm import Base
from src.utils.datetime import utc_now

TOPIC_PREFIX = "event:"
_EVENT_NAME = re.compile(r"^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$")
# Event ids are uuid5(name:key) in this namespace, so one occurrence has one id
# however many times it is published.
_NAMESPACE = uuid.UUID("6f1c2d4e-8b0a-4c55-9a8e-2886e2886e28")


class UndeclaredEvent(Exception):
    """The event is not declared in the publishing module's manifest."""


class EventCatalogueError(ValueError):
    """The manifests declare events or consumers that do not fit together."""


class EventReceipt(Base):
    """One event one consumer has handled: the inbox that makes repeats no-ops."""

    __tablename__ = "integration_event_receipt"
    __table_args__ = ({"schema": "platform"},)

    consumer: Mapped[str] = mapped_column(String(80), primary_key=True)
    event_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    event: Mapped[str] = mapped_column(String(120))
    received_at: Mapped[datetime] = mapped_column(default=utc_now)


@dataclass(frozen=True)
class IntegrationEvent:
    """What a consumer's handler receives. Treat ``data`` as personal data."""

    id: uuid.UUID
    name: str
    version: int
    publisher: str
    organisation_id: str | None
    occurred_at: datetime
    data: PydanticBaseModel


@dataclass(frozen=True)
class DeclaredEvent:
    publisher: str
    name: str
    schema: str
    version: int


@dataclass(frozen=True)
class Route:
    """One consumer of one event: its outbox topic and its handler."""

    consumer: str
    event: str
    handler: str
    warning_priority: bool = False

    @property
    def topic(self) -> str:
        return f"{TOPIC_PREFIX}{self.consumer}:{self.event}"


def resolve_schema(target: str) -> type[PydanticBaseModel]:
    """The pydantic model a ``"module:Model"`` path names."""
    module_name, _, attribute = target.partition(":")
    if not module_name or not attribute:
        raise EventCatalogueError(f"schema path {target!r} must be 'module:Model'")
    found: object = getattr(import_module(module_name), attribute)
    if not (isinstance(found, type) and issubclass(found, PydanticBaseModel)):
        raise EventCatalogueError(f"{target!r} is not a pydantic model")
    return found


@dataclass(frozen=True)
class EventCatalogue:
    """Every declared event and every consumer route, checked against each other."""

    events: Mapping[str, DeclaredEvent]
    routes: tuple[Route, ...]

    @classmethod
    def from_domains(cls, domains: Iterable[Domain]) -> EventCatalogue:
        domains = tuple(domains)
        events: dict[str, DeclaredEvent] = {}
        for domain in domains:
            for definition in domain.events:
                name = definition.name
                if not _EVENT_NAME.match(name):
                    raise EventCatalogueError(
                        f"event {name!r} must be '<domain>.<what_happened>' in lower snake case"
                    )
                if name.split(".", 1)[0] != domain.name:
                    raise EventCatalogueError(
                        f"{domain.name} declares {name!r}; its events start "
                        f"with '{domain.name}.'"
                    )
                if name in events:
                    raise EventCatalogueError(f"event {name!r} is declared twice")
                if definition.version < 1:
                    raise EventCatalogueError(f"event {name!r} needs a version of 1+")
                events[name] = DeclaredEvent(
                    domain.name, name, definition.schema, definition.version
                )
        routes: list[Route] = []
        for domain in domains:
            for consumer in domain.consumes:
                declared = events.get(consumer.event)
                if declared is None:
                    # A product taken out on purpose publishes nothing (#2873).
                    if consumer.event.split(".", 1)[0] in REMOVED_PRODUCTS:
                        continue
                    raise EventCatalogueError(
                        f"{domain.name} consumes {consumer.event!r}, which no "
                        "module declares"
                    )
                if declared.publisher == domain.name:
                    raise EventCatalogueError(
                        f"{domain.name} consumes its own event {consumer.event!r}"
                    )
                route = Route(
                    domain.name,
                    consumer.event,
                    consumer.handler,
                    consumer.warning_priority,
                )
                if any(existing.topic == route.topic for existing in routes):
                    raise EventCatalogueError(
                        f"{domain.name} consumes {consumer.event!r} twice"
                    )
                if len(route.topic) > 80:
                    raise EventCatalogueError(f"topic {route.topic!r} is too long")
                routes.append(route)
        return cls(events=events, routes=tuple(routes))

    def routes_for(self, event: str) -> tuple[Route, ...]:
        return tuple(route for route in self.routes if route.event == event)


@cache
def catalogue() -> EventCatalogue:
    """The catalogue of ``src.domains.DOMAINS`` (imported here, not at module
    load, because ``src.domains`` is read by ``src.database``)."""
    from src.domains import DOMAINS

    return EventCatalogue.from_domains(DOMAINS)


def event_id(event: str, key: str) -> uuid.UUID:
    """The id of one occurrence: the same event and key always give the same id."""
    return uuid.uuid5(_NAMESPACE, f"{event}:{key}")


async def publish(
    session: AsyncSession,
    *,
    publisher: str,
    event: str,
    data: PydanticBaseModel | Mapping[str, Any],
    key: str,
    organisation_id: str | None = None,
    occurred_at: datetime | None = None,
    events: EventCatalogue | None = None,
) -> uuid.UUID:
    """Publish ``event`` in the caller's transaction (no commit); returns its id.

    ``publisher`` is the publishing module's manifest name. ``data`` is an
    instance of the declared schema or a mapping it validates. ``events`` exists
    for tests."""
    found = events or catalogue()
    declared = found.events.get(event)
    if declared is None or declared.publisher != publisher:
        raise UndeclaredEvent(f"{publisher} does not declare the event {event!r}")
    schema = resolve_schema(declared.schema)
    if isinstance(data, PydanticBaseModel):
        if not isinstance(data, schema):
            raise TypeError(
                f"{event!r} takes {schema.__name__}, not {type(data).__name__}"
            )
        model = data
    else:
        model = schema.model_validate(dict(data))
    identifier = event_id(event, key)
    moment = occurred_at or utc_now()
    if moment.tzinfo is not None:
        moment = moment.astimezone(UTC).replace(tzinfo=None)
    envelope = {
        "id": str(identifier),
        "name": event,
        "version": declared.version,
        "publisher": publisher,
        "occurred_at": moment.isoformat(),
        "data": model.model_dump(mode="json"),
    }
    for route in found.routes_for(event):
        await outbox.enqueue(
            session,
            topic=route.topic,
            payload=envelope,
            dedupe_key=str(identifier),
            organisation_id=organisation_id,
        )
    return identifier


@dataclass(frozen=True)
class _Installed:
    route: Route
    schema: str


_INSTALLED: dict[str, _Installed] = {}


def install(events: EventCatalogue | None = None) -> None:
    """Register an outbox handler for every consumer route. Safe to call again.

    The worker calls it before it drains the outbox; ``events`` exists for
    tests. Handler and schema paths are resolved here, so a broken manifest
    stops the worker at startup instead of failing each delivery."""
    found = events or catalogue()
    for route in found.routes:
        declared = found.events[route.event]
        resolve_schema(declared.schema)
        resolve_function(route.handler)
        _INSTALLED[route.topic] = _Installed(route, declared.schema)
        priority = literal(outbox.WARNING) if route.warning_priority else None
        outbox.handler(route.topic, priority=priority)(_deliver)


async def _deliver(session: AsyncSession, message: outbox.OutboxMessage) -> None:
    """Run one consumer's handler once per event (the outbox handler of every
    ``event:`` topic). The receipt and the handler's writes commit together, so
    the handler must not commit (see the module docstring)."""
    installed = _INSTALLED[message.topic]
    envelope = message.payload
    try:
        event = IntegrationEvent(
            id=uuid.UUID(envelope["id"]),
            name=envelope["name"],
            version=int(envelope["version"]),
            publisher=envelope["publisher"],
            organisation_id=message.organisation_id,
            occurred_at=datetime.fromisoformat(envelope["occurred_at"]),
            # publish stored the payload with model_dump(mode="json"), so it is
            # read back in JSON mode: a strict schema's dates and UUIDs still fit.
            data=resolve_schema(installed.schema).model_validate_json(
                json.dumps(envelope["data"])
            ),
        )
    except (KeyError, TypeError, ValueError) as exc:
        # An erased payload or one that no longer fits its schema
        # (ValidationError is a ValueError): no retry can fix it. The outbox
        # logs failures with their traceback, and a ValidationError quotes the
        # payload's values, so only the error's class travels: ``from None``
        # drops the chain (ADR-0037, no personal data in logs).
        raise outbox.TerminalFailure(
            f"{installed.route.event} payload is missing or no longer fits"
            f" ({type(exc).__name__})"
        ) from None
    claimed = await session.execute(
        pg_insert(EventReceipt)
        .values(
            consumer=installed.route.consumer,
            event_id=event.id,
            event=event.name,
            received_at=utc_now(),
        )
        .on_conflict_do_nothing(index_elements=["consumer", "event_id"])
    )
    if not getattr(claimed, "rowcount", 0):
        return
    await resolve_function(installed.route.handler)(session, event)
