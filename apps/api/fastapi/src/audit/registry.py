"""Opt-in registry of audited models and the read check for each history subject."""

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from sqlalchemy import Connection
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User

ReadCheck = Callable[[AsyncSession, User, str], Awaitable[bool]]
#: Finds the organisation a changed row belongs to, on the flush's own connection.
OrganisationOf = Callable[[Connection, Any], str | None]

# Bookkeeping columns every model carries; their churn is noise in a history.
DEFAULT_EXCLUDE = frozenset({"created_at", "updated_at"})


@dataclass(frozen=True)
class TrackedModel:
    record_type: str
    entity_type: str
    entity_id_attr: str
    exclude: frozenset[str]
    sensitive: frozenset[str]
    label: str
    #: False: a new row is not recorded, only later changes (for a model whose
    #: creation says nothing about the tracked fields, e.g. a user row).
    record_create: bool
    #: For a model with no ``organisation_id`` of its own; None reads that column.
    organisation_of: OrganisationOf | None = None
    #: Fields whose value is never stored in the trail: a present value is written
    #: as the redaction word, so the history says that it changed, not what it said.
    without_values: frozenset[str] = frozenset()
    skip: Callable[[Any], bool] | None = None


_models: dict[type, TrackedModel] = {}
_read_checks: dict[str, ReadCheck] = {}
_mfa_entities: set[str] = set()
_labels: dict[str, str] = {}
# record_type -> union of the sensitive fields of every model tracked under it.
# Rebuilt by track(); read once per change when history is listed.
_sensitive_by_record_type: dict[str, frozenset[str]] = {}


def track(
    model: type,
    *,
    record_type: str,
    entity_type: str | None = None,
    entity_id_attr: str = "id",
    exclude: tuple[str, ...] = (),
    sensitive: tuple[str, ...] = (),
    label: str | None = None,
    record_create: bool = True,
    organisation_of: OrganisationOf | None = None,
    without_values: tuple[str, ...] = (),
    skip: Callable[[Any], bool] | None = None,
) -> None:
    """Audit every insert/update/delete of ``model``.

    ``skip(row)`` omits the entire entry when true. Use a stable row attribute
    available during flush, such as an immutable kind.

    ``without_values`` names fields (health data, for example) whose values must not
    outlive the record: the trail stores the redaction word in place of each value
    that is there and nothing where there was none, so a change is still recorded.

    ``entity_type`` groups the row under a history subject (defaults to its own
    ``record_type``), read via ``entity_id_attr``. ``sensitive`` values are
    stored but masked for readers without ``audit.view_sensitive``. Pass
    ``record_create=False`` to skip the insert row (see ``TrackedModel``). Pass
    ``organisation_of`` when the row has no ``organisation_id`` but belongs to one.
    """
    _models[model] = TrackedModel(
        record_type=record_type,
        entity_type=entity_type or record_type,
        entity_id_attr=entity_id_attr,
        exclude=DEFAULT_EXCLUDE | frozenset(exclude),
        sensitive=frozenset(sensitive),
        label=label or record_type.replace("_", " ").capitalize(),
        record_create=record_create,
        organisation_of=organisation_of,
        without_values=frozenset(without_values),
        skip=skip,
    )
    _labels[record_type] = label or record_type.replace("_", " ").capitalize()
    _rebuild_sensitive_index()


def _rebuild_sensitive_index() -> None:
    """Recompute the index from ``_models``, so a re-tracked model leaves its old type."""
    _sensitive_by_record_type.clear()
    for tracked_model in _models.values():
        _sensitive_by_record_type[tracked_model.record_type] = (
            _sensitive_by_record_type.get(tracked_model.record_type, frozenset())
            | tracked_model.sensitive
        )


def register_entity(
    entity_type: str, read_check: ReadCheck, *, require_mfa: bool = False
) -> None:
    """Declare who may read the history of ``entity_type`` subjects.

    The check must answer exactly as the owning module's own read access would,
    so history is never visible to someone who cannot see the record.
    """
    existing = _read_checks.get(entity_type)
    if existing is not None and existing is not read_check:
        # Two modules claiming one subject would silently swap who may read it.
        msg = f"History subject {entity_type!r} is already registered"
        raise ValueError(msg)
    _read_checks[entity_type] = read_check
    if require_mfa:
        _mfa_entities.add(entity_type)


def requires_mfa(entity_type: str) -> bool:
    """Whether a non-superuser reader needs a two-step session for this history."""
    return entity_type in _mfa_entities


def tracked(model: type) -> TrackedModel | None:
    return _models.get(model)


def read_check(entity_type: str) -> ReadCheck | None:
    return _read_checks.get(entity_type)


def record_label(record_type: str) -> str:
    return _labels.get(record_type, record_type)


def sensitive_fields(record_type: str) -> frozenset[str]:
    """Fields the registry marks sensitive for ``record_type`` today.

    Read at read time, so a field marked sensitive later also masks rows written
    before the mark (the stored ``sensitive`` flag is only what was true at write).
    """
    return _sensitive_by_record_type.get(record_type, frozenset())


def parse_uuid(value: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(value)
    except ValueError:
        return None
