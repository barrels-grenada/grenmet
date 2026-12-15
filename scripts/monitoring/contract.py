#!/usr/bin/env python3
"""Live, signed-in API contract checks (#2927). Standard library only.

Signs in as a dedicated test account, calls read-only GET operations on the
live API and checks each status code and JSON response shape against
``apps/api/fastapi/openapi.json``. Two modes share one checker:

- ``sweep`` (nightly on staging, GitHub Actions): every GET operation that needs
  no parameters, once anonymously and once per configured role account.
- ``subset`` (every five minutes from the probe runner, staging and production):
  the small list in ``contract-checks.json``; ``probe.py`` turns each check into
  one availability target, so an alert needs repeated failures.

Nothing here prints a credential, a token or a response value. Problems name
the endpoint, the JSON path and the expected type only. Credentials are read
from ``CONTRACT_<ROLE>_EMAIL`` / ``CONTRACT_<ROLE>_PASSWORD`` (optional
``CONTRACT_<ROLE>_ORGANISATION``) and are only ever sent to an allowlisted
Barrels API origin, without following redirects.
"""

import argparse
import http.client
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CONTRACT = ROOT / "apps/api/fastapi/openapi.json"
CHECKS = Path(__file__).with_name("contract-checks.json")

ORIGINS = {
    "staging": "https://api.staging.barrels.gd",
    "production": "https://api.barrels.gd",
}
USER_AGENT = "Barrels-Contract-Check/1"
CLIENT_TYPE = "contract-check"
SIGN_IN_PATH = "/api/v1/auth/sessions"
APP_SIGN_IN_PATH = "/api/v1/auth/apps/{app}/login"
SIGN_OUT_PATH = "/api/v1/auth/sessions/logout"
REFRESH_PATH = "/api/v1/auth/sessions/access-token"
# Session access tokens live 15 minutes; a long sweep swaps an app token at 10.
REFRESH_SECONDS = 600
# Staff routes accept an account session only within 10 minutes of its sign-in
# (#3842), and a refresh keeps the sign-in time: the account session signs in again
# at 9 minutes instead.
SIGN_IN_AGAIN_SECONDS = 540
ORGANISATION_HEADER = "X-Barrels-Organisation"
BEARER_SCHEMES = {"OAuth2PasswordBearer", "HTTPBearer"}
AUTH_REFUSALS = {401, 403}
REQUEST_TIMEOUT = 10
MAX_BODY = 5_000_000
MAX_PROBLEMS = 5
MAX_DEPTH = 64
RETRY_AFTER_CAP = 30
MAX_UNREACHABLE = 3
# Contract paths are data from the commit under test. Only plain API paths are
# ever called: no "@", "\\", "#", "?", "%", ":", whitespace or control characters,
# so a crafted path can never move the request (and its token) to another host.
SAFE_PATH = re.compile(r"/api/[A-Za-z0-9._~{}/-]*")
CONTROL = re.compile(r"[\x00-\x1f\x7f\u2028\u2029]")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


@dataclass
class Reply:
    status: int
    content_type: str
    body: bytes
    latency_ms: int
    retry_after: str = ""


class TransportError(Exception):
    """The request never produced an HTTP status (DNS, TLS, timeout)."""


def urllib_transport(method, url, headers, data=None):
    opener = urllib.request.build_opener(NoRedirect())
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    started = time.monotonic()
    try:
        with opener.open(request, timeout=REQUEST_TIMEOUT) as response:
            body = response.read(MAX_BODY + 1)
            status, response_headers = response.status, response.headers
    except urllib.error.HTTPError as error:
        body = error.read(MAX_BODY + 1) if error.fp else b""
        status, response_headers = error.code, error.headers
    except (OSError, ValueError, http.client.HTTPException) as error:
        raise TransportError(type(error).__name__) from None
    return Reply(
        status=status,
        content_type=(response_headers.get("Content-Type") or "")
        if response_headers
        else "",
        body=body,
        latency_ms=round((time.monotonic() - started) * 1000),
        retry_after=(response_headers.get("Retry-After") or "")
        if response_headers
        else "",
    )


# --- Schema validation (the OpenAPI 3.1 / JSON Schema subset FastAPI emits) ---


def resolve(schema, spec):
    hops = 0
    while isinstance(schema, dict) and "$ref" in schema:
        ref = schema["$ref"]
        if not ref.startswith("#/") or hops > MAX_DEPTH:
            raise ValueError("Unsupported schema reference")
        node = spec
        for part in ref[2:].split("/"):
            node = node[part.replace("~1", "/").replace("~0", "~")]
        schema, hops = node, hops + 1
    return schema


def json_type(value):
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, int):
        return "integer"
    if isinstance(value, float):
        return "number"
    if isinstance(value, str):
        return "string"
    if isinstance(value, list):
        return "array"
    return "object"


def type_matches(value, name):
    actual = json_type(value)
    return actual == name or (name == "number" and actual == "integer")


def declared_types(schema):
    declared = schema.get("type")
    if declared is None:
        if "properties" in schema or "additionalProperties" in schema:
            return ["object"]
        if "items" in schema:
            return ["array"]
        return []
    return declared if isinstance(declared, list) else [declared]


def format_problem(value, fmt):
    if not isinstance(value, str):
        return False
    try:
        if fmt == "date-time":
            # Python 3.11+ reads a trailing Z; a bare date is not a date-time.
            datetime.fromisoformat(value)
            return "T" not in value.upper()
        if fmt == "date":
            date.fromisoformat(value)
        elif fmt == "uuid":
            uuid.UUID(value)
    except ValueError:
        return True
    return False


def compatible(value, option, spec):
    option = resolve(option, spec)
    if not isinstance(option, dict):
        return True
    types = declared_types(option)
    if not types:
        return True
    return any(type_matches(value, name) for name in types)


def validate(value, schema, spec, where="$", depth=0):
    """Return a list of problems; never includes the response's own values."""
    if depth > MAX_DEPTH:
        return []
    schema = resolve(schema, spec)
    if schema is True or schema == {} or not isinstance(schema, dict):
        return [] if schema is not False else [f"{where}: not allowed"]
    if value is None and schema.get("nullable") is True:
        return []
    problems = []
    for sub in schema.get("allOf", []):
        problems += validate(value, sub, spec, where, depth + 1)
    for keyword in ("anyOf", "oneOf"):
        options = schema.get(keyword)
        if not options:
            continue
        outcomes = [
            validate(value, option, spec, where, depth + 1) for option in options
        ]
        if any(not outcome for outcome in outcomes):
            continue
        near = [
            outcome
            for option, outcome in zip(options, outcomes)
            if compatible(value, option, spec)
        ]
        if len(near) == 1:
            problems += near[0]
        else:
            problems.append(
                f"{where}: {json_type(value)} matches none of the {len(options)} allowed shapes"
            )
    if "const" in schema and value != schema["const"]:
        problems.append(
            f"{where}: expected the fixed value {json.dumps(schema['const'])}"
        )
    if "enum" in schema and value not in schema["enum"]:
        allowed = ", ".join(json.dumps(item) for item in schema["enum"][:8])
        problems.append(f"{where}: not one of the allowed values ({allowed})")
    types = declared_types(schema)
    if types and not any(type_matches(value, name) for name in types):
        return problems + [
            f"{where}: expected {' or '.join(types)}, got {json_type(value)}"
        ]
    fmt = schema.get("format")
    if fmt in {"date-time", "date", "uuid"} and format_problem(value, fmt):
        problems.append(f"{where}: not a valid {fmt}")
    if isinstance(value, dict):
        properties = schema.get("properties", {})
        for name in schema.get("required", []):
            if name not in value:
                problems.append(f"{where}: missing required field '{name}'")
        for name, sub in properties.items():
            if name in value:
                problems += validate(
                    value[name], sub, spec, f"{where}.{name}", depth + 1
                )
        extra = schema.get("additionalProperties", True)
        unknown = [name for name in value if name not in properties]
        if extra is False and unknown:
            # Response keys can be data; report a count, never the names.
            problems.append(f"{where}: {len(unknown)} field(s) not in the contract")
        elif isinstance(extra, dict):
            for name in unknown:
                problems += validate(value[name], extra, spec, f"{where}[*]", depth + 1)
                if len(problems) >= MAX_PROBLEMS:
                    break
    if isinstance(value, list) and "items" in schema:
        for index, item in enumerate(value):
            problems += validate(
                item, schema["items"], spec, f"{where}[{index}]", depth + 1
            )
            if len(problems) >= MAX_PROBLEMS:
                break
    return problems[:MAX_PROBLEMS]


# --- Response judgement ---


def response_entry(operation, status):
    responses = operation.get("responses", {})
    return (
        responses.get(str(status))
        or responses.get(f"{status // 100}XX")
        or responses.get("default")
    )


def uses_bearer(operation):
    security = operation.get("security")
    return bool(security) and any(set(item) & BEARER_SCHEMES for item in security)


def judge(spec, operation, reply, *, signed_in, expect=None):
    """Return (problems, gaps) for one reply: status, content type and JSON shape.

    Problems fail the run. A gap is an auth refusal (401/403) from a
    bearer-protected route whose contract does not list that status: the route
    refuses as designed and only its contract under-documents it, so it is
    reported without failing the run.
    """
    problems = []
    if expect and reply.status not in expect:
        problems.append(
            f"status {reply.status}, expected {'/'.join(str(code) for code in expect)}"
        )
    if signed_in and reply.status == 401 and uses_bearer(operation):
        problems.append("the signed-in request was refused (401)")
    entry = response_entry(operation, reply.status)
    if entry is None:
        if reply.status in AUTH_REFUSALS and uses_bearer(operation):
            return problems, [f"status {reply.status} is not listed in the contract"]
        return problems + [f"status {reply.status} is not in the contract"], []
    content = entry.get("content") or {}
    if not content:
        return problems, []
    media = reply.content_type.split(";")[0].strip().lower()
    if media not in content:
        return problems + [f"content type {media or 'none'} is not in the contract"], []
    if not (media == "application/json" or media.endswith("+json")):
        return problems, []
    schema = content[media].get("schema")
    if len(reply.body) > MAX_BODY:
        return problems, []  # Too large to parse here; status and type still count.
    try:
        value = json.loads(reply.body)
    except ValueError:
        return problems + ["body is not JSON"], []
    if schema:
        problems += validate(value, schema, spec)
    return problems[:MAX_PROBLEMS], []


# --- Accounts and sessions ---


def account(role, environ=None):
    environ = os.environ if environ is None else environ
    prefix = f"CONTRACT_{role.upper()}_"
    email, password = (
        environ.get(prefix + "EMAIL", ""),
        environ.get(prefix + "PASSWORD", ""),
    )
    if not (email and password):
        return None
    return {
        "email": email,
        "password": password,
        "organisation": environ.get(prefix + "ORGANISATION", ""),
    }


def checked_origin(origin):
    parsed = urllib.parse.urlsplit(origin)
    clean = f"{parsed.scheme}://{parsed.hostname}" if parsed.hostname else ""
    if (
        clean not in ORIGINS.values()
        or parsed.port
        or parsed.username
        or parsed.path not in {"", "/"}
        or parsed.query
    ):
        raise ValueError("Refused: not an allowlisted Barrels API origin")
    return clean


def base_headers(token="", organisation=""):
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if organisation:
        headers[ORGANISATION_HEADER] = organisation
    return headers


@dataclass
class Session:
    token: str = ""
    secret: str = ""
    problems: list = field(default_factory=list)
    status: int | None = None
    latency_ms: int | None = None


def sign_in(spec, origin, creds, transport, app=""):
    """Sign in with an account, or with an app session when ``app`` is a key.

    An app session (POST /auth/apps/{app}/login) is a token for that app only
    (ADR-0016): the account token is refused by app routes on purpose.
    """
    path = APP_SIGN_IN_PATH.format(app=app) if app else SIGN_IN_PATH
    fields = {"email": creds["email"], "password": creds["password"]}
    if not app:
        fields["client_type"] = CLIENT_TYPE
    body = json.dumps(fields).encode()
    headers = dict(base_headers(), **{"Content-Type": "application/json"})
    try:
        reply = transport("POST", origin + path, headers, body)
    except TransportError as error:
        return Session(problems=[f"request failed: {error}"])
    session = Session(status=reply.status, latency_ms=reply.latency_ms)
    # Keep the session token from any 200 before judging, so a reply that fails
    # the contract (or a contract without this path) is still signed out.
    payload = {}
    if reply.status == 200:
        try:
            payload = json.loads(reply.body)
        except (ValueError, TypeError):
            payload = {}
        if isinstance(payload, dict) and isinstance(
            payload.get("session_token"), str
        ):
            session.secret = payload["session_token"]
    operation = spec["paths"].get(APP_SIGN_IN_PATH if app else SIGN_IN_PATH, {}).get(
        "post"
    )
    if operation is None:
        session.problems = ["the contract has no sign-in operation"]
        return session
    session.problems, _gaps = judge(
        spec, operation, reply, signed_in=False, expect=[200]
    )
    if not session.problems:
        token = payload.get("access_token") if isinstance(payload, dict) else None
        if not isinstance(token, str) or not token:
            session.problems = ["sign-in reply has no access_token"]
            return session
        session.token = token
    return session


def refresh(origin, session, transport):
    """Swap an ageing access token through the same session. False on failure."""
    body = json.dumps({"session_token": session.secret}).encode()
    headers = dict(base_headers(), **{"Content-Type": "application/json"})
    try:
        reply = transport("POST", origin + REFRESH_PATH, headers, body)
        session.token = (
            json.loads(reply.body)["access_token"] if reply.status == 200 else ""
        )
    except (TransportError, ValueError, KeyError, TypeError):
        session.token = ""
    return bool(session.token)


def sign_in_again(spec, origin, creds, held, transport):
    """Replace an ageing account session with a new sign-in. False on failure.

    On success the old session is signed out at once; on failure it stays in
    ``held`` and the sweep's ``finally`` signs it out, so a run leaves none behind."""
    fresh = sign_in(spec, origin, creds, transport)
    if fresh.problems:
        sign_out(origin, fresh, transport)
        return False
    sign_out(origin, held[0], transport)
    held[0] = fresh
    return True


def sign_out(origin, session, transport):
    """Revoke the session so scheduled runs never pile up sessions. Best effort."""
    if not session.secret:
        return
    body = json.dumps({"session_token": session.secret}).encode()
    headers = dict(base_headers(), **{"Content-Type": "application/json"})
    try:
        transport("POST", origin + SIGN_OUT_PATH, headers, body)
    except TransportError:
        return


# --- Planning ---


def get_operation(spec, path):
    item = spec["paths"].get(path)
    if not item or "get" not in item:
        raise KeyError(f"GET {path} is not in the contract")
    return item["get"]


def streams(operation):
    for entry in operation.get("responses", {}).values():
        if "text/event-stream" in (entry.get("content") or {}):
            return True
    return False


def path_problem(path):
    """Why a contract path must not be called, or None when it is a plain API path."""
    if not isinstance(path, str) or not SAFE_PATH.fullmatch(path):
        return "not a plain /api/ path"
    if ".." in path or "//" in path:
        return "has a '..' or '//' segment"
    return None


def sweep_plan(spec, config):
    """Return (planned, left_out, refused) for the nightly sweep.

    Only reviewed paths are called: a parameterless GET that is not in
    ``sweep.approved`` is left out until someone checks it has no side effect
    and adds it (test_contract.py fails when the repository contract gains one).
    A path that is not a plain API path is refused and reported as a problem.
    """
    sweep = config.get("sweep", {})
    skip = {entry["path"]: entry["reason"] for entry in sweep.get("skip", [])}
    approved = set(sweep.get("approved", []))
    supplied = sweep.get("params", {})
    planned, left_out, refused = [], [], []
    for path in sorted(spec["paths"]):
        operation = spec["paths"][path].get("get")
        if not operation:
            continue
        problem = path_problem(path)
        if problem:
            refused.append({"path": path, "reason": f"path refused: {problem}"})
            continue
        reason = skip.get(path)
        security = operation.get("security")
        if reason is None and streams(operation):
            reason = "streams events"
        if reason is None and security and not uses_bearer(operation):
            reason = "uses another credential"
        values = supplied.get(path, {})
        missing = [
            parameter["name"]
            for parameter in operation.get("parameters", [])
            if parameter.get("required")
            and parameter.get("in") in {"path", "query"}
            and parameter["name"] not in values.get(parameter["in"], {})
        ]
        if reason is None and missing:
            reason = "needs " + ", ".join(missing)
        if reason is None and path not in approved:
            reason = (
                "not reviewed yet (add it to sweep.approved once it is safe to call)"
            )
        if reason:
            left_out.append({"path": path, "reason": reason})
            continue
        planned.append(
            {
                "id": operation.get("operationId", path),
                "path": path,
                "pathParams": values.get("path", {}),
                "query": values.get("query", {}),
            }
        )
    return planned, left_out, refused


def role_checks(planned, config, role):
    """A role listed in sweep.roleScope only calls its own allowlist."""
    scope = config.get("sweep", {}).get("roleScope", {}).get(role)
    if scope is None:
        return planned
    allowed = set(scope)
    return [check for check in planned if check["path"] in allowed]


def app_session_routes(config):
    """{path: (app key, expected statuses)} from sweep.appSessions."""
    routes = {}
    for app, entry in config.get("sweep", {}).get("appSessions", {}).items():
        for path, expect in entry.get("paths", {}).items():
            routes[path] = (app, expect)
    return routes


def refused_path(config, app):
    """The one route per app that is also called with the account token."""
    return config["sweep"]["appSessions"].get(app, {}).get("accountTokenRefused")


def app_session_roles(config, app):
    return config["sweep"]["appSessions"][app].get("roles", [])


def build_url(origin, check):
    """The request URL, or ValueError when it would leave the allowlisted origin."""
    problem = path_problem(check["path"])
    if problem:
        raise ValueError(f"path refused: {problem}")
    path = check["path"]
    for name, value in check.get("pathParams", {}).items():
        path = path.replace("{" + name + "}", urllib.parse.quote(str(value), safe=""))
    query = urllib.parse.urlencode(check.get("query", {}), doseq=True)
    url = origin + path + (f"?{query}" if query else "")
    parsed = urllib.parse.urlsplit(url)
    if (
        f"{parsed.scheme}://{parsed.hostname}" != origin
        or parsed.port is not None
        or parsed.username is not None
        or parsed.password is not None
        or parsed.fragment
        or not parsed.path.startswith("/api/")
        or not url.startswith(origin + "/api/")
    ):
        raise ValueError("path refused: the URL leaves the API origin")
    return url


def call(
    spec,
    origin,
    check,
    transport,
    *,
    token="",
    organisation="",
    pause=0.0,
    sleep=None,
):
    """One GET; returns a result dict. Retries once on 429 after Retry-After."""
    sleep = sleep or time.sleep
    result = {
        "id": check["id"],
        "path": check["path"],
        "ok": False,
        "status": None,
        "latencyMs": None,
        "problems": [],
        "gaps": [],
        "network": False,
    }
    try:
        url = build_url(checked_origin(origin), check)
    except ValueError as error:
        # Refused before any request: the token never leaves this process.
        result["problems"] = [str(error)]
        return result
    operation = get_operation(spec, check["path"])
    headers = base_headers(token, organisation)
    try:
        reply = transport("GET", url, headers)
        if reply.status == 429:
            try:
                wait = min(float(reply.retry_after or 5), RETRY_AFTER_CAP)
            except ValueError:
                wait = 5
            sleep(wait)
            reply = transport("GET", url, headers)
    except TransportError as error:
        result.update(problems=[f"request failed: {error}"], network=True)
        return result
    finally:
        if pause:
            sleep(pause)
    result["status"], result["latencyMs"] = reply.status, reply.latency_ms
    result["problems"], result["gaps"] = judge(
        spec,
        operation,
        reply,
        signed_in=bool(token) and not check.get("expectRefusal"),
        expect=check.get("expectStatus"),
    )
    result["ok"] = not result["problems"]
    return result


# --- Runs ---


def production_scope(config):
    """The production allowlist (sweep.production): {"roles": [...], "paths": [...]}."""
    scope = config.get("sweep", {}).get("production")
    if not scope or not scope.get("paths"):
        raise ValueError("sweep.production lists no paths")
    roles = list(scope.get("roles", []))
    if roles != ["member"]:
        raise ValueError("sweep.production may only list the member role")
    return {"roles": roles, "paths": list(scope["paths"])}


def run_sweep(
    spec,
    config,
    origin,
    transport=urllib_transport,
    environ=None,
    sleep=None,
    clock=time.monotonic,
    scope=None,
):
    """Return {roles, leftOut, refused, planned}. Never raises on a bad reply.

    ``scope`` (production) limits the run to its paths and roles and turns app
    sessions off: nothing outside the list is called, and no sign-in has a
    side effect beyond the session itself.
    """
    origin = checked_origin(origin)
    warnings = []
    planned, left_out, refused = sweep_plan(spec, config)
    if scope is not None:
        wanted = set(scope["paths"])
        left_out += [
            {"path": c["path"], "reason": "not on the production list"}
            for c in planned
            if c["path"] not in wanted
        ]
        planned = [c for c in planned if c["path"] in wanted]
        known = {c["path"] for c in planned}
        absent = sorted(
            path
            for path in wanted
            if path not in known and path not in {i["path"] for i in left_out}
        )
        warnings = [
            f"{path} is on the production list but not in the contract" for path in absent
        ]
    pause = config.get("sweep", {}).get("pauseSeconds", 0.1)
    roles = [{"role": "anonymous", "configured": True, "signIn": None, "results": []}]
    roles += [
        {"role": role, "configured": False, "signIn": None, "results": []}
        for role in config.get("roles", {})
        if scope is None or role in scope["roles"]
    ]
    routes = {} if scope is not None else app_session_routes(config)
    for entry in roles:
        organisation, session, held = "", None, {}
        if entry["role"] != "anonymous":
            creds = account(entry["role"], environ)
            if creds is None:
                continue
            entry["configured"] = True
            session = sign_in(spec, origin, creds, transport)
            entry["signIn"] = session.problems
            if session.problems:
                # A 200 that failed the contract still opened a session.
                sign_out(origin, session, transport)
                continue
            organisation = creds["organisation"]
            held[""] = [session, clock()]
            entry["appSignIn"] = {}
        try:
            if session:
                # Inside the try so a failing app sign-in still revokes every session.
                for app in sorted({app for app, _ in routes.values()}):
                    if entry["role"] not in app_session_roles(config, app):
                        continue
                    app_session = sign_in(spec, origin, creds, transport, app=app)
                    entry["appSignIn"][app] = app_session.problems
                    if app_session.problems:
                        sign_out(origin, app_session, transport)
                    else:
                        held[app] = [app_session, clock()]
            unreachable = 0
            checks = []
            for check in role_checks(planned, config, entry["role"]):
                checks.append((check, False))
                app = routes.get(check["path"], ("", None))[0]
                if (
                    session
                    and app
                    and entry["role"] in app_session_roles(config, app)
                    and check["path"] == refused_path(config, app)
                ):
                    # ADR-0016: the account token must still be refused by the app.
                    checks.append((check, True))
            for check, account_token in checks:
                app, expect = routes.get(check["path"], ("", None))
                if account_token:
                    check = dict(check, expectStatus=[401], expectRefusal=True)
                    app = ""
                elif session and app:
                    # Only the app's own session can call an app route; without
                    # one (not configured or its sign-in failed) it is not run.
                    if app not in held:
                        continue
                    check = dict(check, expectStatus=expect)
                key = app if session else ""
                renew_after = REFRESH_SECONDS if key else SIGN_IN_AGAIN_SECONDS
                if session and clock() - held[key][1] > renew_after:
                    renewed = (
                        refresh(origin, held[key][0], transport)
                        if key
                        else sign_in_again(spec, origin, creds, held[key], transport)
                    )
                    if not renewed:
                        entry["stopped"] = "the access token could not be renewed"
                        break
                    held[key][1] = clock()
                result = call(
                    spec,
                    origin,
                    check,
                    transport,
                    token=held[key][0].token if session else "",
                    organisation=organisation,
                    pause=pause,
                    sleep=sleep,
                )
                result["accountToken"] = account_token
                entry["results"].append(result)
                unreachable = unreachable + 1 if result["network"] else 0
                if unreachable >= MAX_UNREACHABLE:
                    entry["stopped"] = (
                        f"stopped after {MAX_UNREACHABLE} requests in a row got no answer"
                    )
                    break
        finally:
            for held_session, _ in held.values():
                sign_out(origin, held_session, transport)
    return {
        "roles": roles,
        "leftOut": left_out,
        "refused": refused,
        "planned": len(planned),
        "warnings": warnings,
    }


def run_subset(
    spec, config, origin, transport=urllib_transport, environ=None, sleep=None
):
    """The scheduled set. Returns [] when the account is not configured.

    The first result is the sign-in itself. After a sign-in failure or a request
    that never got an HTTP answer, the remaining checks are reported as not run
    (status None), so one outage costs one timeout, not one per check.
    """
    origin = checked_origin(origin)
    subset = config.get("subset", {})
    creds = account(subset.get("role", "member"), environ)
    if creds is None:
        return []
    session = sign_in(spec, origin, creds, transport)
    results = [
        {
            "id": "sign-in",
            "path": SIGN_IN_PATH,
            "ok": not session.problems,
            "status": session.status,
            "latencyMs": session.latency_ms,
            "problems": session.problems,
            "gaps": [],
            "network": session.status is None,
        }
    ]
    halted = bool(session.problems)
    app_sessions = {}
    try:
        for check in subset.get("checks", []):
            app = check.get("appSession", "")
            if app and not halted and app not in app_sessions:
                app_sessions[app] = sign_in(spec, origin, creds, transport, app=app)
                if app_sessions[app].problems:
                    results.append(
                        {
                            "id": f"sign-in-{app}",
                            "path": APP_SIGN_IN_PATH.format(app=app),
                            "ok": False,
                            "status": app_sessions[app].status,
                            "latencyMs": app_sessions[app].latency_ms,
                            "problems": app_sessions[app].problems,
                            "gaps": [],
                            "network": app_sessions[app].status is None,
                        }
                    )
            if halted or (app and app_sessions[app].problems):
                results.append(
                    {
                        "id": check["id"],
                        "path": check["path"],
                        "ok": None,
                        "status": None,
                        "latencyMs": None,
                        "problems": ["not run"],
                        "gaps": [],
                        "network": False,
                    }
                )
                continue
            result = call(
                spec,
                origin,
                dict(check, expectStatus=check.get("expectStatus", [200])),
                transport,
                token=(app_sessions[app] if app else session).token,
                organisation=creds["organisation"],
                sleep=sleep,
            )
            halted = result["network"]
            results.append(result)
    finally:
        for opened in (session, *app_sessions.values()):
            sign_out(origin, opened, transport)
    return results


def probe_results(origin, environment, transport=urllib_transport, environ=None):
    """Probe-runner targets, one per subset check. Never raises; [] when off."""
    try:
        spec = json.loads(CONTRACT.read_text())
        config = json.loads(CHECKS.read_text())
        results = run_subset(spec, config, origin, transport, environ)
    except (OSError, ValueError, KeyError, TypeError):
        return []
    stamp = datetime.now(UTC).isoformat()
    rows = []
    for result in results:
        if result["ok"] is None:
            status = "unknown"
        else:
            status = "up" if result["ok"] else "down"
        rows.append(
            {
                "app": f"api-contract-{result['id']}",
                "owner": "barrels",
                "environment": environment,
                "timestamp": stamp,
                "source": "scheduled-probe",
                "status": status,
                "httpStatus": result["status"],
                "latencyMs": result["latencyMs"],
            }
        )
    return rows


# --- Reporting ---


def endpoint(result):
    return (
        f"GET {result['path']}"
        if result["path"] != SIGN_IN_PATH
        else f"POST {SIGN_IN_PATH}"
    )


def sweep_failures(report):
    failures = [
        ("contract", f"GET {item['path']}", [item["reason"]])
        for item in report.get("refused", [])
    ]
    for entry in report["roles"]:
        if entry["signIn"]:
            failures.append((entry["role"], f"POST {SIGN_IN_PATH}", entry["signIn"]))
        for app, problems in entry.get("appSignIn", {}).items():
            if problems:
                failures.append(
                    (
                        entry["role"],
                        f"POST {APP_SIGN_IN_PATH.format(app=app)}",
                        problems,
                    )
                )
        if entry.get("stopped"):
            failures.append((entry["role"], "the API", [entry["stopped"]]))
        for result in entry["results"]:
            if not result["ok"]:
                failures.append((entry["role"], endpoint(result), result["problems"]))
    return failures


def cell(text):
    """Contract text as an inert code span for the summary and the public issue.

    Paths, parameter names and enum values come from the contract under test.
    Inside a code span Markdown and HTML do not render; backticks are replaced
    so the span cannot be closed early, "@" gets a zero-width space so nobody is
    mentioned, and "|" is escaped for the table.
    """
    text = CONTROL.sub(" ", str(text)).replace("`", "'").replace("@", "@\u200b")
    text = text.replace("|", "\\|").strip()
    return f"`{text}`" if text else ""


def render_sweep(report, *, environment, contract_sha="", run_date=""):
    failures = sweep_failures(report)
    lines = [
        f"## Live API contract ({environment}): {'FAILED' if failures else 'passed'}",
        "",
        " ".join(
            part
            for part in (
                run_date,
                f"contract {cell(re.sub('[^0-9a-f]', '', contract_sha)[:9])}"
                if contract_sha
                else "",
            )
            if part
        ),
        "",
        "| Role | Signed in | Requests | Failed | Slowest |",
        "| --- | --- | --- | --- | --- |",
    ]
    for entry in report["roles"]:
        if not entry["configured"]:
            lines.append(f"| {cell(entry['role'])} | not configured | 0 | 0 | |")
            continue
        results = entry["results"]
        bad = sum(not result["ok"] for result in results)
        timed = [result for result in results if result["latencyMs"] is not None]
        slowest = max(timed, key=lambda result: result["latencyMs"], default=None)
        signed = (
            "no account"
            if entry["role"] == "anonymous"
            else ("FAILED" if entry["signIn"] else "yes")
        )
        slow = f"{cell(endpoint(slowest))} {slowest['latencyMs']} ms" if slowest else ""
        lines.append(
            f"| {cell(entry['role'])} | {signed} | {len(results)} | {bad} | {slow} |"
        )
    if failures:
        lines += ["", "| Role | Endpoint | Problem |", "| --- | --- | --- |"]
        for role, name, problems in failures:
            lines.append(
                f"| {cell(role)} | {cell(name)} | {cell('; '.join(problems))} |"
            )
    gaps = sorted(
        {
            (endpoint(result), "; ".join(result["gaps"]))
            for entry in report["roles"]
            for result in entry["results"]
            if result["gaps"]
        }
    )
    if gaps:
        lines += [
            "",
            f"<details><summary>{len(gaps)} contract gaps (reported, not failing): "
            "an auth refusal the route's contract does not list</summary>",
            "",
        ]
        lines += [f"- {cell(name)}: {cell(detail)}" for name, detail in gaps]
        lines += ["", "</details>"]
    missing = [entry["role"] for entry in report["roles"] if not entry["configured"]]
    if missing:
        lines += [
            "",
            "Role accounts not configured (skipped, not failed): "
            + ", ".join(cell(role) for role in missing)
            + ". See docs/operations/live-contract-checks.md.",
        ]
    if report.get("warnings"):
        lines += [
            "",
            "Warning (not failing): "
            + "; ".join(cell(warning) for warning in report["warnings"])
            + ".",
        ]
    lines += [
        "",
        f"<details><summary>{len(report['leftOut'])} GET operations not called</summary>",
        "",
    ]
    lines += [
        f"- {cell(item['path'])}: {cell(item['reason'])}" for item in report["leftOut"]
    ]
    lines += ["", "</details>"]
    return "\n".join(lines)


def render_subset(results, *, environment, targets=None):
    targets = targets or {}
    failed = [result for result in results if result["ok"] is False]
    lines = [
        f"## Live API contract subset ({environment}): {'FAILED' if failed else 'passed'}",
        "",
        "| Check | Endpoint | Result | Latency | Detail |",
        "| --- | --- | --- | --- | --- |",
    ]
    for result in results:
        mark = {True: "pass", False: "FAIL", None: "not run"}[result["ok"]]
        budget = targets.get(result["id"], {}).get("latencyMs")
        latency = "" if result["latencyMs"] is None else f"{result['latencyMs']} ms"
        if budget and result["latencyMs"] and result["latencyMs"] > budget:
            latency += f" (over {budget} ms)"
        lines.append(
            f"| {cell(result['id'])} | {cell(endpoint(result))} | {mark} | {latency} | "
            f"{cell('; '.join(result['problems']))} |"
        )
    if not results:
        lines += ["", "The subset account is not configured; nothing was checked."]
    return "\n".join(lines)


def unconfigured_required(report, required):
    """Roles that must hold an account for this run but do not (fail closed)."""
    held = {entry["role"] for entry in report["roles"] if entry["configured"]}
    return [role for role in required if role not in held]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--environment", choices=sorted(ORIGINS), required=True)
    parser.add_argument("--mode", choices=["sweep", "subset"], default="sweep")
    parser.add_argument("--contract", type=Path, default=CONTRACT)
    parser.add_argument("--checks", type=Path, default=CHECKS)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--contract-sha", default="")
    parser.add_argument(
        "--require-roles",
        default="",
        help="comma-separated roles that must have an account; an unset one fails",
    )
    args = parser.parse_args(argv)
    spec = json.loads(args.contract.read_text())
    config = json.loads(args.checks.read_text())
    origin = ORIGINS[args.environment]
    if args.mode == "sweep":
        scope = (
            production_scope(config) if args.environment == "production" else None
        )
        report = run_sweep(
            spec, config, origin, transport=urllib_transport, scope=scope
        )
        summary = render_sweep(
            report,
            environment=args.environment,
            contract_sha=args.contract_sha,
            run_date=datetime.now(UTC).date().isoformat(),
        )
        failed = bool(sweep_failures(report))
        required = [r for r in args.require_roles.split(",") if r]
        absent = unconfigured_required(report, required)
        if absent:
            failed = True
            summary += (
                "\n\nRequired role accounts are not configured (failed): "
                + ", ".join(absent)
                + f". Check the {args.environment}-contract environment."
            )
    else:
        results = run_subset(spec, config, origin, transport=urllib_transport)
        summary = render_subset(
            results, environment=args.environment, targets=config.get("targets", {})
        )
        failed = any(result["ok"] is False for result in results)
    print(summary)
    if args.out:
        args.out.write_text(summary + "\n")
    return 1 if failed else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, KeyError) as error:
        raise SystemExit(
            f"Contract check could not run: {type(error).__name__}"
        ) from None
