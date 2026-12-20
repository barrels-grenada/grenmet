"""Request bodies must bound their text and carry no open maps (#2345, #2341).

Static: builds the OpenAPI document in memory (no database, no network), walks
every JSON/form request body down through ``$ref``, ``anyOf``, ``items`` and
properties, and reports:

1. ``string`` fields with no ``maxLength``, other than enums, constants,
   patterns and fixed-format values (date, time, uuid, ip address).
2. Open maps or untyped values (``dict[str, Any]``, ``Any``, bare ``dict``):
   an object without ``properties``, an object with ``additionalProperties``
   beside its properties (``extra="allow"``; the extra values are walked too,
   under ``X{}``), or a schema with no type at all.
3. Binary files (``format: binary``: raw uploads, rewritten to the named
   ``BinaryFile`` component): a schema cannot carry a size cap, so every one
   is listed. Multipart ``UploadFile`` fields carry no ``format: binary`` here
   and land under rule 1.

A violation at the root of a shared schema (``JsonValue``, ``BinaryFile``) is
keyed by where it is used (``POST /x>BinaryFile``, ``Model.x>JsonValue``), so an
allowlist entry never covers a second use.

A bounded ``dict[str, str]`` is still reported: its keys and values need
bounds too, and a typed model is the fix.

Today's violations are in ``tests/snapshots/request_field_bounds_allowlist.json``.
The list may only shrink: a new violation fails, and so does an entry that no
longer happens (delete it). ``REQUEST_FIELD_BOUNDS_UPDATE=1`` rewrites the list
with stale entries removed and never adds one.

Decision on ``extra="forbid"`` (#2345): not required. Pydantic ignores unknown
keys by default, which cannot widen what a handler reads, and forbidding them
would turn a harmless extra key from an older client into a 422. Revisit per
schema where a body is passed through whole (the open-map allowlist entries).
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from src.main import app

ALLOWLIST = (
    Path(__file__).resolve().parent
    / "snapshots"
    / "request_field_bounds_allowlist.json"
)

# String formats whose value space is already fixed in size.
FIXED_FORMATS = {
    "date",
    "date-time",
    "time",
    "duration",
    "uuid",
    "ipv4",
    "ipv6",
}
BODY_METHODS = {"post", "put", "patch", "delete"}

UNBOUNDED_STRING = "unbounded string"
OPEN_MAP = "open map or untyped value"
UNBOUNDED_BINARY = "unbounded binary upload"


def _resolve(
    spec: dict[str, Any], node: dict[str, Any]
) -> tuple[str | None, dict[str, Any]]:
    ref = node.get("$ref")
    if ref is None:
        return None, node
    name = ref.rsplit("/", 1)[-1]
    return name, spec["components"]["schemas"][name]


def _walk(
    spec: dict[str, Any],
    node: dict[str, Any],
    path: str,
    seen: frozenset[str],
    out: dict[str, set[str]],
) -> None:
    name, node = _resolve(spec, node)
    if name is not None:
        if name in seen:
            return
        seen = seen | {name}
        # A shared leaf schema keeps the referring path in the key.
        path = name if "properties" in node or not path else f"{path}>{name}"
    for key in ("anyOf", "oneOf", "allOf"):
        for branch in node.get(key, []):
            _walk(spec, branch, path, seen, out)
    if any(key in node for key in ("anyOf", "oneOf", "allOf")):
        return
    kind = node.get("type")
    if kind == "string" and node.get("format") == "binary":
        # A raw file body: the schema cannot carry a size cap, so every upload
        # is listed until a size limit is proven elsewhere.
        out[UNBOUNDED_BINARY].add(path)
    elif kind == "string":
        bounded = (
            "maxLength" in node
            or "enum" in node
            or "const" in node
            or "pattern" in node
            or node.get("format") in FIXED_FORMATS
        )
        if not bounded:
            out[UNBOUNDED_STRING].add(path)
    elif kind == "array":
        _walk(spec, node.get("items", {}), f"{path}[]", seen, out)
    elif kind == "object" or "properties" in node:
        props = node.get("properties")
        extra = node.get("additionalProperties")
        if not props or extra not in (None, False):
            # No declared fields, or ``extra="allow"`` / ``dict[str, X]`` beside them.
            out[OPEN_MAP].add(path)
        if isinstance(extra, dict):
            _walk(spec, extra, f"{path}{{}}", seen, out)
        for prop, sub in (props or {}).items():
            _walk(spec, sub, f"{path}.{prop}", seen, out)
    elif kind is None and not {"enum", "const"} & node.keys():
        # ``{}`` or ``{"title": ...}``: Any.
        out[OPEN_MAP].add(path)


def _violations(spec: dict[str, Any]) -> dict[str, list[str]]:
    out: dict[str, set[str]] = {
        UNBOUNDED_STRING: set(),
        OPEN_MAP: set(),
        UNBOUNDED_BINARY: set(),
    }
    for url, operations in spec["paths"].items():
        for method, operation in operations.items():
            if method not in BODY_METHODS:
                continue
            # Inline bodies are keyed by operation, so one allowlist entry
            # never covers another route's body.
            root = f"{method.upper()} {url}"
            for media in operation.get("requestBody", {}).get("content", {}).values():
                _walk(spec, media.get("schema", {}), root, frozenset(), out)
    return {rule: sorted(entries) for rule, entries in out.items() if entries}


def test_binary_bodies_are_reported_per_route() -> None:
    from fastapi import FastAPI
    from fastapi.openapi.utils import get_openapi

    from src.main import _name_binary_bodies

    raw = {
        "requestBody": {
            "content": {
                "application/octet-stream": {
                    "schema": {"type": "string", "format": "binary"}
                }
            }
        }
    }
    tiny = FastAPI()
    for route in ("/one", "/two"):
        tiny.post(route, openapi_extra=raw)(lambda: None)
    spec = get_openapi(title="t", version="1", routes=tiny.routes)
    _name_binary_bodies(spec)
    assert spec["components"]["schemas"]["BinaryFile"]["format"] == "binary"
    assert _violations(spec) == {
        UNBOUNDED_BINARY: ["POST /one>BinaryFile", "POST /two>BinaryFile"]
    }


def test_checker_reports_each_kind_of_violation() -> None:
    spec: dict[str, Any] = {
        "components": {
            "schemas": {
                "Named": {
                    "type": "object",
                    "properties": {
                        "note": {"type": "string"},
                        "ok": {"type": "string", "maxLength": 5},
                    },
                    "additionalProperties": True,
                }
            }
        },
        "paths": {
            "/a": {
                "post": {
                    "requestBody": {
                        "content": {
                            "application/json": {
                                "schema": {"$ref": "#/components/schemas/Named"}
                            }
                        }
                    }
                }
            },
            "/b": {
                "put": {
                    "requestBody": {
                        "content": {"application/json": {"schema": {"type": "object"}}}
                    }
                }
            },
            "/c": {
                "post": {
                    "requestBody": {
                        "content": {
                            "application/octet-stream": {
                                "schema": {"type": "string", "format": "binary"}
                            }
                        }
                    }
                }
            },
        },
    }
    assert _violations(spec) == {
        UNBOUNDED_STRING: ["Named.note"],
        OPEN_MAP: ["Named", "PUT /b"],
        UNBOUNDED_BINARY: ["POST /c"],
    }


def test_request_fields_are_bounded_only_shrink() -> None:
    current = _violations(app.openapi())
    allowed: dict[str, list[str]] = json.loads(ALLOWLIST.read_text(encoding="utf-8"))
    if os.environ.get("REQUEST_FIELD_BOUNDS_UPDATE") == "1":
        allowed = {
            rule: [e for e in entries if e in set(allowed.get(rule, []))]
            for rule, entries in current.items()
        }
        allowed = {rule: e for rule, e in allowed.items() if e}
        ALLOWLIST.write_text(json.dumps(allowed, indent=2) + "\n", encoding="utf-8")
    new = {
        rule: sorted(set(entries) - set(allowed.get(rule, [])))
        for rule, entries in current.items()
    }
    new = {rule: entries for rule, entries in new.items() if entries}
    gone = {
        rule: sorted(set(entries) - set(current.get(rule, [])))
        for rule, entries in allowed.items()
    }
    gone = {rule: entries for rule, entries in gone.items() if entries}
    assert not new, (
        "request fields need a bound: add max_length (or a Literal/enum/pattern) "
        "to the string, or type the open map as a model: "
        f"{json.dumps(new, indent=2)}"
    )
    assert not gone, (
        "these request fields are now bounded; delete them from "
        f"tests/snapshots/request_field_bounds_allowlist.json: {json.dumps(gone, indent=2)}"
    )
