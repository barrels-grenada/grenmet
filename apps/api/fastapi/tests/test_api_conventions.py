"""API conventions (ADR-0025): every route must follow them.

Existing exceptions are listed here and may only shrink. Never add to an
allowlist to make a new route pass; change the route instead.
"""

import ast
import inspect
import re
import textwrap
from collections.abc import AsyncGenerator, AsyncIterator, Callable, Iterator
from pathlib import Path
from typing import Any, get_args, get_origin, get_type_hints

from fastapi.dependencies.models import Dependant
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.routing import APIRoute, RouteContext, iter_route_contexts
from sqlalchemy.ext.asyncio import AsyncSession

from src.config import settings
from src.main import app
from src.ticketing.export_slots import ScansExport

SPEC = app.openapi()
PATHS = list(SPEC["paths"])

#: Public CAP feeds keep their historical URLs: external feed readers and
#: aggregators poll them (RSS, CAP XML, GeoJSON).
PUBLIC_FEED_PREFIXES = ("/api/cap/",)

#: Audience zones. The segment after the domain names who a route serves.
ZONES = {"public", "me", "org", "admin"}
#: Synonyms that must not be used for new zones.
LEGACY_ZONE_WORDS = {"manage", "studio", "dash", "dashboard", "mine", "backoffice"}
#: Existing routes that use a legacy zone word (migrate, then delete the entry).
LEGACY_ZONE_PREFIXES = {
    "/api/v1/events/manage",
    "/api/v1/organisations/mine",
    "/api/v1/hr/dashboard",
}

VERBS = {
    "get",
    "list",
    "create",
    "update",
    "delete",
    "remove",
    "add",
    "fetch",
    "do",
    "make",
    "set",
}
LITERAL = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+)?$")
PARAMETER = re.compile(r"^\{[a-z][a-z0-9_]*\}(?:\.[a-z0-9]+)?$")


def _segments(path: str) -> list[str]:
    return [segment for segment in path.split("/") if segment]


def test_routes_are_versioned() -> None:
    stray = [
        path
        for path in PATHS
        if not path.startswith(f"{settings.API_V1_STR}/")
        and not path.startswith(PUBLIC_FEED_PREFIXES)
    ]
    assert stray == [], f"Mount routes under {settings.API_V1_STR}: {stray}"


def test_path_segments_are_kebab_case_and_parameters_snake_case() -> None:
    bad = [
        path
        for path in PATHS
        for segment in _segments(path)
        if not (PARAMETER if segment.startswith("{") else LITERAL).match(segment)
    ]
    assert bad == [], f"Use kebab-case segments and {{snake_case}} parameters: {bad}"


def test_paths_name_resources_not_verbs() -> None:
    bad = [
        path
        for path in PATHS
        for segment in _segments(path)
        if not segment.startswith("{") and segment.split("-")[0] in VERBS
    ]
    assert bad == [], f"Use HTTP methods instead of verbs in paths: {bad}"


def test_audience_zones_use_the_standard_words() -> None:
    offenders = set()
    for path in PATHS:
        parts = _segments(path)
        if len(parts) > 3 and parts[3] in LEGACY_ZONE_WORDS:
            prefix = "/" + "/".join(parts[:4])
            if prefix not in LEGACY_ZONE_PREFIXES:
                offenders.add(prefix)
    assert offenders == set(), (
        f"Use one of {sorted(ZONES)} for the audience segment: {sorted(offenders)}"
    )


def test_legacy_zone_allowlist_only_shrinks() -> None:
    used = {
        "/" + "/".join(_segments(path)[:4])
        for path in PATHS
        if len(_segments(path)) > 3 and _segments(path)[3] in LEGACY_ZONE_WORDS
    }
    stale = LEGACY_ZONE_PREFIXES - used
    assert stale == set(), f"Remove migrated entries from LEGACY_ZONE_PREFIXES: {stale}"


def test_schema_names_are_unique_and_unqualified() -> None:
    qualified = [
        name for name in SPEC["components"]["schemas"] if name.startswith("src__")
    ]
    assert qualified == [], (
        "Two schemas share a class name, so OpenAPI qualified them and the "
        f"generated client got module-path names. Rename one: {qualified}"
    )


def test_operation_ids_are_unique() -> None:
    ids = [
        operation["operationId"]
        for item in SPEC["paths"].values()
        for operation in item.values()
        if isinstance(operation, dict) and "operationId" in operation
    ]
    duplicates = sorted({i for i in ids if ids.count(i) > 1})
    assert duplicates == []


def test_routers_mount_with_the_shared_prefix_setting() -> None:
    main = (Path(__file__).parents[1] / "src" / "main.py").read_text()
    assert 'prefix="/api/v1"' not in main, "Use prefix=settings.API_V1_STR"


def test_grenada_zone_comes_from_the_shared_helper() -> None:
    src = Path(__file__).parents[1] / "src"
    offenders = [
        str(path.relative_to(src))
        for path in src.rglob("*.py")
        if path.name != "timezones.py"
        and re.search(r"ZoneInfo\(\s*[\"']America/Grenada", path.read_text())
    ]
    assert offenders == [], (
        f"Import GRENADA or zone() from src.utils.timezones: {offenders}"
    )


#: Raw HTTPException is FastAPI's own type. Application code raises a typed
#: AppException subclass so the body and headers come from one handler. The one
#: exception is a 422 whose ``detail`` is an object, which an AppException
#: message (always a string) cannot carry: it keeps HTTPException on purpose.
#: The files that catch that refusal name HTTPException as well.
RAW_HTTP_EXCEPTION_ALLOWED = {
    "src/eregister/entries.py": 1,  # the SYNOP refusal raise
    "src/eregister/historical.py": 1,  # catches it while importing hours
    "src/eregister/old_hours.py": 1,  # catches it while approving old hours
    "src/eregister/qc.py": 1,  # catches that refusal in transition()
    "src/eregister/sends.py": 1,  # catches it on the send hand-off
}


def test_application_code_raises_typed_app_exceptions() -> None:
    src = Path(__file__).resolve().parents[1] / "src"
    found: dict[str, int] = {}
    for path in sorted(src.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        uses = sum(
            1
            for node in ast.walk(tree)
            if isinstance(node, ast.Name) and node.id == "HTTPException"
        )
        if uses:
            found[path.relative_to(src.parent).as_posix()] = uses
    assert found == RAW_HTTP_EXCEPTION_ALLOWED, (
        "Raise a typed AppException (src/exceptions.py) instead of HTTPException: "
        f"{found}"
    )


# --- Streamed bodies do not hold a database session (#2599) -------------------
#
# A session from a ``yield`` dependency closes only after the whole response is
# sent, so a route that streams a body or sends a file must give every session
# of the request back first: ``await release_before_streaming(...)`` from
# ``src/streaming.py``, naming each session, after its database work.
#
# What this guard checks, by reading each route function: every session the
# request opens is a parameter of the route, is passed to
# ``release_before_streaming``, and is not named again on a later line.
#
# What it does not see (review these by hand; the behaviour tests in
# ``tests/test_stream_releases_session.py`` cover the converted routes):
# - a session reached another way: inside a context object, opened by hand
#   with a session factory, or from a dependency with caching switched off;
# - a helper that keeps a session it was given earlier and reads from it during
#   the body, and helpers two calls away from the route that build the body;
# - order across branches and loops: only line order is compared, so a release
#   in one branch does not excuse a use further down in another, and a use
#   higher up inside a loop is not noticed;
# - sub-applications mounted on the app (only its own API routes are walked);
# - a large ``Response`` built in memory: it is not streamed, but its session is
#   still held while a slow client reads it.

#: Response classes whose body is sent over time, not from memory in one piece.
STREAMED_BODIES = (StreamingResponse, FileResponse)
#: ``ScansExport`` is a ``StreamingResponse`` of its own (the Printix scans export).
STREAMED_BODY_NAMES = {body.__name__ for body in STREAMED_BODIES} | {
    ScansExport.__name__
}
RELEASE = "release_before_streaming"

#: Routes that read from the session while the body is sent, so they keep it for
#: the whole download. Each entry says why, what bounds the time it is held and
#: what does not. Never add a route here to make it pass: finish the database
#: work, release, then stream.
SESSION_HELD_WHILE_STREAMING: dict[tuple[str, str], str] = {}

_SRC = Path(__file__).resolve().parents[1] / "src"


def _called(node: ast.AST) -> set[str]:
    """Names of everything called inside ``node`` (``f()`` and ``module.f()`` alike)."""
    names = set()
    for call in ast.walk(node):
        if isinstance(call, ast.Call):
            if isinstance(call.func, ast.Name):
                names.add(call.func.id)
            elif isinstance(call.func, ast.Attribute):
                names.add(call.func.attr)
    return names


def _functions(tree: ast.AST) -> Iterator[ast.FunctionDef | ast.AsyncFunctionDef]:
    for node in ast.walk(tree):
        if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef):
            yield node


def _takes_session(function: ast.FunctionDef | ast.AsyncFunctionDef) -> bool:
    arguments = function.args
    return any(
        argument.annotation is not None
        and "Session" in ast.unparse(argument.annotation)
        for argument in (
            *arguments.posonlyargs,
            *arguments.args,
            *arguments.kwonlyargs,
        )
    )


def _body_builders() -> dict[tuple[str, str], bool]:
    """Every function in ``src`` that builds a streamed body: (file, name) -> takes a session."""
    found = {}
    for path in sorted(_SRC.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for function in _functions(tree):
            if _called(function) & STREAMED_BODY_NAMES:
                key = (path.relative_to(_SRC.parent).as_posix(), function.name)
                found[key] = _takes_session(function)
    return found


def _endpoint(route: RouteContext) -> Callable[..., Any]:
    assert route.endpoint is not None
    endpoint: Callable[..., Any] = inspect.unwrap(route.endpoint)
    return endpoint


def _endpoint_key(route: RouteContext) -> tuple[str, str]:
    endpoint = _endpoint(route)
    file = Path(inspect.getfile(endpoint)).resolve()
    return file.relative_to(_SRC.parent).as_posix(), endpoint.__name__


def _endpoint_tree(route: RouteContext) -> ast.AST:
    return ast.parse(textwrap.dedent(inspect.getsource(_endpoint(route))))


def _api_routes() -> list[RouteContext]:
    """Every API route of the application whose function lives in ``src``."""
    return [
        route
        for route in iter_route_contexts(app.routes)
        if isinstance(route.original_route, APIRoute)
        and route.endpoint is not None
        and Path(inspect.getfile(_endpoint(route))).resolve().is_relative_to(_SRC)
    ]


def _sends_streamed_body(route: RouteContext, builder_names: set[str]) -> bool:
    endpoint = _endpoint(route)
    declared = route.response_class
    return (
        (isinstance(declared, type) and issubclass(declared, STREAMED_BODIES))
        or route.is_sse_stream
        or route.is_json_stream
        or inspect.isasyncgenfunction(endpoint)
        or inspect.isgeneratorfunction(endpoint)
        or bool(_called(_endpoint_tree(route)) & (STREAMED_BODY_NAMES | builder_names))
    )


def _opens_session(call: Callable[..., Any] | None) -> bool:
    """True for a ``yield`` dependency that hands out a database session."""
    if call is None or not inspect.isasyncgenfunction(inspect.unwrap(call)):
        return False
    returns = get_type_hints(inspect.unwrap(call)).get("return")
    return get_origin(returns) in {AsyncGenerator, AsyncIterator} and any(
        isinstance(yielded, type) and issubclass(yielded, AsyncSession)
        for yielded in get_args(returns)[:1]
    )


def _session_dependencies(dependant: Dependant) -> Iterator[Dependant]:
    for dependency in dependant.dependencies:
        if _opens_session(dependency.call):
            yield dependency
        yield from _session_dependencies(dependency)


def _is_release(node: ast.AST) -> bool:
    if not isinstance(node, ast.Call):
        return False
    function = node.func
    called = (
        function.id
        if isinstance(function, ast.Name)
        else function.attr
        if isinstance(function, ast.Attribute)
        else None
    )
    return called == RELEASE


def _releases(tree: ast.AST) -> dict[str, tuple[int, int]]:
    """Each name passed to ``release_before_streaming`` and where its last such call ends."""
    ends: dict[str, tuple[int, int]] = {}
    for call in ast.walk(tree):
        if not _is_release(call):
            continue
        assert isinstance(call, ast.Call)
        end = (call.end_lineno or call.lineno, call.end_col_offset or 0)
        for argument in call.args:
            if isinstance(argument, ast.Name):
                ends[argument.id] = max(end, ends.get(argument.id, end))
    return ends


def _used_after_release(tree: ast.AST, names: set[str]) -> dict[str, int]:
    """Session names read again after their last release: name -> first such line.

    A statement on a released session takes a new connection and keeps it for
    the body, which is the thing the release was for."""
    ends = _releases(tree)
    late: dict[str, int] = {}
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Name)
            and node.id in names
            and node.id in ends
            and (node.lineno, node.col_offset) > ends[node.id]
        ):
            late[node.id] = min(node.lineno, late.get(node.id, node.lineno))
    return late


def _session_problem(route: RouteContext) -> str | None:
    """Why this streaming route still holds a session during its body, or None."""
    opened = {
        dependency.call
        for dependency in _session_dependencies(route.dependant)
        if dependency.call is not None
    }
    if not opened:
        return None
    #: The route's own session parameters. FastAPI gives one request the same
    #: session wherever a dependency asks for it (unless caching is off).
    own = {
        dependency.call: dependency.name
        for dependency in route.dependant.dependencies
        if dependency.call in opened and dependency.use_cache and dependency.name
    }
    hidden = sorted(call.__name__ for call in opened - set(own))
    if hidden:
        return (
            f"a dependency opens a session the route cannot close ({hidden}): "
            "declare it as a parameter and release it"
        )
    tree = _endpoint_tree(route)
    names = set(own.values())
    unreleased = sorted(names - set(_releases(tree)))
    if unreleased:
        return f"does not pass {unreleased} to {RELEASE}() before the body"
    late = _used_after_release(tree, names)
    if late:
        return (
            f"uses {sorted(late)} after {RELEASE}(), which takes a new connection "
            "for the body: move the release below the last database call"
        )
    return None


def _streaming_route_problems() -> dict[tuple[str, str], str]:
    builder_names = {name for _, name in _body_builders()}
    problems = {}
    for route in _api_routes():
        if not _sends_streamed_body(route, builder_names):
            continue
        problem = _session_problem(route)
        if problem is not None:
            for method in sorted((route.methods or set()) - {"HEAD", "OPTIONS"}):
                problems[(method, route.path_format or "")] = problem
    return problems


def test_streaming_guard_sees_the_known_streaming_routes() -> None:
    """The detector below is only worth something if it finds these."""
    builder_names = {name for _, name in _body_builders()}
    found = {
        route.path_format
        for route in _api_routes()
        if _sends_streamed_body(route, builder_names)
    }
    assert {
        "/api/v1/wxwatch/assets/{asset_id}",
        "/api/v1/wxwatch/images/{storage_path}",
        "/api/v1/wxwatch/public/images/{image_id}",
        "/api/v1/ticketing/org/events/{event_id}/scans/export",
    } <= found


def test_streamed_bodies_release_their_database_sessions_first() -> None:
    """Each route with a streamed body passes every session it opens to
    ``release_before_streaming`` and does not name one again on a later line.

    This reads the route function only. It does not follow a session into
    helpers or context objects, does not understand branches or loops (line
    order only), and sees neither mounted sub-applications nor large in-memory
    ``Response`` bodies; the list is at the top of this section."""
    problems = {
        route: problem
        for route, problem in _streaming_route_problems().items()
        if route not in SESSION_HELD_WHILE_STREAMING
    }
    assert problems == {}, (
        "A streamed or file response keeps its database connection until the "
        "client has the whole body. Finish the database work, then "
        f"`await {RELEASE}(<every session>)` (src/streaming.py) before returning "
        f"the response: {problems}"
    )


def test_streaming_session_allowlist_only_shrinks() -> None:
    stale = set(SESSION_HELD_WHILE_STREAMING) - set(_streaming_route_problems())
    assert stale == set(), (
        f"Remove converted routes from SESSION_HELD_WHILE_STREAMING: {stale}"
    )


def test_helpers_that_build_a_streamed_body_take_no_session() -> None:
    """A helper builds the response after the database work, from plain values,
    so the route can release its sessions between the two steps."""
    endpoints = {_endpoint_key(route) for route in _api_routes()}
    offenders = sorted(
        f"{file}::{name}"
        for (file, name), takes_session in _body_builders().items()
        if takes_session and (file, name) not in endpoints
    )
    assert offenders == [], (
        "Split the database read from the response: read first, let the route "
        f"call {RELEASE}(), then build the body without a session: {offenders}"
    )
