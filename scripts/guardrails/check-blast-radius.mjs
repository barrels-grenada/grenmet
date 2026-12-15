#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { contractDocReasons } from "./contract-doc-reasons.mjs";

const usage =
  "Usage: node scripts/guardrails/check-blast-radius.mjs --staged [--message-file <path>] | --base <sha> --head <sha>";

const fail = (message) => {
  console.error(`Blast-radius check could not run: ${message}\n${usage}`);
  process.exitCode = 2;
};

const parseArguments = (args) => {
  if (args.length === 1 && args[0] === "--staged") {
    return { mode: "staged" };
  }
  // The commit-msg hook re-runs the staged check with the drafted message, so
  // the "API-Contract: unchanged" trailer can be honoured before CI sees it.
  if (
    args.length === 3 &&
    args[0] === "--staged" &&
    args[1] === "--message-file" &&
    args[2]
  ) {
    return { messageFile: args[2], mode: "staged" };
  }
  if (
    args.length === 4 &&
    args[0] === "--base" &&
    args[1] &&
    args[2] === "--head" &&
    args[3]
  ) {
    return { base: args[1], head: args[3], mode: "range" };
  }
};

const parseChanges = (output) => {
  const tokens = output.split("\0");
  const changes = [];

  for (let index = 0; index < tokens.length - 1; ) {
    const status = tokens[index++];
    const firstPath = tokens[index++];
    if (!(status && firstPath)) {
      throw new Error("Git returned an invalid name-status record.");
    }

    if (status.startsWith("R") || status.startsWith("C")) {
      const secondPath = tokens[index++];
      if (!secondPath) {
        throw new Error("Git returned an incomplete rename or copy record.");
      }
      changes.push({ paths: [firstPath, secondPath], status });
    } else {
      changes.push({ paths: [firstPath], status });
    }
  }

  return changes;
};

const fastApiContractFilePattern =
  /^apps\/api\/fastapi\/src\/(?:.+\/)?(?:router|routes|schemas?)\.py$/u;
const fastApiContractDirectoryFilePattern =
  /^apps\/api\/fastapi\/src\/(?:.+\/)?(?:routers|schemas?)\/.*\.py$/u;

const isFastApiContractFile = (file) =>
  file === "apps/api/fastapi/src/main.py" ||
  fastApiContractFilePattern.test(file) ||
  fastApiContractDirectoryFilePattern.test(file);

const collectChanges = (comparison) => {
  const range =
    comparison.mode === "staged"
      ? ["--cached"]
      : [comparison.base, comparison.head];
  const result = spawnSync(
    "git",
    ["diff", "--name-status", "-z", "--find-renames", ...range, "--"],
    { encoding: "utf8" }
  );

  if (result.error || result.status !== 0) {
    const detail =
      result.error?.message ?? result.stderr.trim() ?? "unknown error";
    throw new Error(
      `Git could not compare the requested changes (${detail}). Fetch the base and head commits, then retry the command.`
    );
  }

  return parseChanges(result.stdout);
};

// This exact startup substitution cannot alter the OpenAPI contract. Any other
// main.py change (including a route added alongside it) keeps the companion gate.
const telemetryOnlyStartupChange = (comparison) => {
  const file = "apps/api/fastapi/src/main.py";
  const refs =
    comparison.mode === "staged"
      ? [`HEAD:${file}`, `:${file}`]
      : [`${comparison.base}:${file}`, `${comparison.head}:${file}`];
  const versions = refs.map((ref) =>
    spawnSync("git", ["show", ref], { encoding: "utf8" })
  );
  if (versions.some((result) => result.error || result.status !== 0))
    return false;
  const before = versions[0].stdout;
  const after = versions[1].stdout;
  const expected = before
    .replace(
      "from src.utils.router import router as utils_router",
      "from src.telemetry import sentry_options\nfrom src.utils.router import router as utils_router"
    )
    .replace("        enable_tracing=True,", "        **sentry_options(),");
  const middlewareExpected = before
    .replace(
      "from src.audit.router",
      "from src import operational_metrics\nfrom src.audit.router"
    )
    .replace(
      `async def request_logging_middleware(request: Request, call_next: Any) -> Any:
    start = time.perf_counter()
    response = await call_next(request)
    duration_s = time.perf_counter() - start
    logger.info(
        "%s %s %s %.3fs origin=%s cors_allow_origin=%s requested_headers=%s",
        request.method,
        request.url.path,
        response.status_code,
        duration_s,
        request.headers.get("origin", "-"),
        response.headers.get("access-control-allow-origin", "-"),
        request.headers.get("access-control-request-headers", "-"),
    )
    return response`,
      `async def request_logging_middleware(request: Request, call_next: Any) -> Any:
    start = time.perf_counter()
    status = 500
    try:
        response = await call_next(request)
        status = response.status_code
    finally:
        duration_s = time.perf_counter() - start
        route = getattr(request.scope.get("route"), "path", "unmatched")
        logger.info(
            "request route=%s status=%s duration=%.3fs", route, status, duration_s
        )
        await operational_metrics.record_request(route, status, duration_s)
    return response`
    );
  return (
    before !== after && (expected === after || middlewareExpected === after)
  );
};

// Request-ID correlation (src/request_context.py) changes the request logging
// middleware, its import and the CORS exposed headers. No route, schema or
// response model changes, so the OpenAPI contract is unaffected. Only this exact
// edit is exempt; anything else in main.py keeps the companion gate.
const requestIdMiddlewareChange = (comparison) => {
  const file = "apps/api/fastapi/src/main.py";
  const refs =
    comparison.mode === "staged"
      ? [`HEAD:${file}`, `:${file}`]
      : [`${comparison.base}:${file}`, `${comparison.head}:${file}`];
  const versions = refs.map((ref) =>
    spawnSync("git", ["show", ref], { encoding: "utf8" })
  );
  if (versions.some((result) => result.error || result.status !== 0))
    return false;
  const before = versions[0].stdout;
  const after = versions[1].stdout;
  const expected = before
    .replace(
      "from src.rate_limit import limiter\n",
      "from src.rate_limit import limiter\nfrom src.request_context import (\n    REQUEST_ID_HEADER,\n    bind_request_id,\n    reset_request_id,\n    resolve_request_id,\n)\n"
    )
    .replace(
      `    start = time.perf_counter()
    status = 500
    try:
        response = await call_next(request)
        status = response.status_code
    finally:
        duration_s = time.perf_counter() - start
        route = getattr(request.scope.get("route"), "path", "unmatched")
        logger.info(
            "request route=%s status=%s duration=%.3fs", route, status, duration_s
        )
        await operational_metrics.record_request(route, status, duration_s)
    return response`,
      `    start = time.perf_counter()
    status = 500
    request_id = resolve_request_id(request.headers.get(REQUEST_ID_HEADER))
    token = bind_request_id(request_id)
    sentry_sdk.set_tag("request_id", request_id)
    try:
        response = await call_next(request)
        status = response.status_code
        response.headers[REQUEST_ID_HEADER] = request_id
    finally:
        duration_s = time.perf_counter() - start
        route = getattr(request.scope.get("route"), "path", "unmatched")
        logger.info(
            "request route=%s status=%s duration=%.3fs request_id=%s",
            route,
            status,
            duration_s,
            request_id,
        )
        await operational_metrics.record_request(route, status, duration_s)
        reset_request_id(token)
    return response`
    )
    .replace(
      '        allow_headers=["Authorization", "Content-Type"],\n    )',
      '        allow_headers=["Authorization", "Content-Type"],\n        expose_headers=[REQUEST_ID_HEADER],\n    )'
    );
  return before !== after && expected === after;
};

// This exact query fix includes areas without a section in the existing
// response model; it does not change the OpenAPI contract.
const janitorialUnsectionedAreaChange = (comparison) => {
  const file = "apps/api/fastapi/src/janitorial/router.py";
  const refs =
    comparison.mode === "staged"
      ? [`HEAD:${file}`, `:${file}`]
      : [`${comparison.base}:${file}`, `${comparison.head}:${file}`];
  const versions = refs.map((ref) =>
    spawnSync("git", ["show", ref], { encoding: "utf8" })
  );
  if (versions.some((result) => result.error || result.status !== 0))
    return false;
  const before = versions[0].stdout;
  const after = versions[1].stdout;
  const expected = before.replace(
    "        LEFT JOIN sections s ON s.building_id=b.id",
    `        LEFT JOIN (
            SELECT id, building_id, name, sort_order FROM sections
            UNION ALL
            -- Areas without a section form their own group, even in buildings
            -- that also have sections.
            SELECT DISTINCT NULL::integer, building_id, NULL::text, NULL::integer
            FROM areas WHERE section_id IS NULL
        ) s ON s.building_id=b.id`
  );
  return before !== after && expected === after;
};

// Only isolate the existing CAP advisory session. Route declarations, request
// fields and response types must remain identical for this exception to apply.
// Sign-in sessions record the visitor behind Cloudflare's proxy (#859): the
// legacy login router takes the session address from src.rate_limit.request_ip
// instead of request.client.host. Session metadata is never part of a request
// or response model, so the OpenAPI contract is unaffected. Only this exact
// edit is exempt; anything else in login.py keeps the companion gate.
const loginRequestIpChange = (comparison) => {
  const file = "apps/api/fastapi/src/auth/routers/login.py";
  const refs =
    comparison.mode === "staged"
      ? [`HEAD:${file}`, `:${file}`]
      : [`${comparison.base}:${file}`, `${comparison.head}:${file}`];
  const versions = refs.map((ref) =>
    spawnSync("git", ["show", ref], { encoding: "utf8" })
  );
  if (versions.some((result) => result.error || result.status !== 0))
    return false;
  const before = versions[0].stdout;
  const after = versions[1].stdout;
  const expected = before
    .replace(
      "from src.rate_limit import limiter\n",
      "from src.rate_limit import limiter, request_ip\n"
    )
    .replace(
      "    ip_address = request.client.host if request.client else None\n",
      "    ip_address = request_ip(request)\n"
    );
  return before !== after && expected === after;
};

const wxproductsAdvisorySessionChange = (comparison) => {
  const file = "apps/api/fastapi/src/wxproducts/router.py";
  const refs =
    comparison.mode === "staged"
      ? [`HEAD:${file}`, `:${file}`]
      : [`${comparison.base}:${file}`, `${comparison.head}:${file}`];
  const versions = refs.map((ref) =>
    spawnSync("git", ["show", ref], { encoding: "utf8" })
  );
  if (versions.some((result) => result.error || result.status !== 0))
    return false;
  const before = versions[0].stdout;
  const after = versions[1].stdout;
  const expected = before
    .replace("from src.dependencies import SessionDep\n\n", "")
    .replace(
      "from .dependencies import AuthorDep, AuthoringSessionDep, WxProductsSessionDep",
      "from .dependencies import (\n    AdvisorySessionDep,\n    AuthorDep,\n    AuthoringSessionDep,\n    WxProductsSessionDep,\n)"
    )
    .replaceAll("cap_session: SessionDep,", "cap_session: AdvisorySessionDep,");
  return before !== after && expected === after;
};

const OPENAPI_MAX_BYTES = 64 * 1024 * 1024;

// Descriptive info text does not affect Kubb output; regeneration can
// legitimately be clean. Compare the whole document after copying only these
// fields across, failing closed.
const OPENAPI_INFO_TEXT = ["title", "description", "contact"];
const openApiInfoTextOnlyChange = (comparison) => {
  const file = "apps/api/fastapi/openapi.json";
  const refs =
    comparison.mode === "staged"
      ? [`HEAD:${file}`, `:${file}`]
      : [`${comparison.base}:${file}`, `${comparison.head}:${file}`];
  try {
    const versions = refs.map((ref) => {
      // The schema is over 1 MB, spawnSync's default output limit.
      const result = spawnSync("git", ["show", ref], {
        encoding: "utf8",
        maxBuffer: OPENAPI_MAX_BYTES,
      });
      if (result.error || result.status !== 0)
        throw new Error("Missing schema");
      return JSON.parse(result.stdout);
    });
    const [before, after] = versions;
    if (
      typeof before.info !== "object" ||
      before.info === null ||
      typeof after.info !== "object" ||
      after.info === null
    )
      return false;
    const changed = OPENAPI_INFO_TEXT.some(
      (key) =>
        JSON.stringify(before.info[key]) !== JSON.stringify(after.info[key])
    );
    if (!changed) return false;
    for (const key of OPENAPI_INFO_TEXT) {
      if (key in after.info) before.info[key] = after.info[key];
      else delete before.info[key];
    }
    return JSON.stringify(before) === JSON.stringify(after);
  } catch {
    return false;
  }
};

// Response header documentation does not affect Kubb output either (the client
// reads bodies only). Strip `headers` from every response object, then require
// the rest of the document to be identical, failing closed.
const isRecord = (value) => typeof value === "object" && value !== null;
const dropHeaders = (responses) =>
  isRecord(responses)
    ? Object.fromEntries(
        Object.entries(responses).map(([status, response]) => {
          if (!isRecord(response)) return [status, response];
          const { headers: _headers, ...rest } = response;
          return [status, rest];
        })
      )
    : responses;
const withoutResponseHeaders = (schema) => ({
  ...schema,
  paths: Object.fromEntries(
    Object.entries(schema.paths ?? {}).map(([path, operations]) => [
      path,
      isRecord(operations)
        ? Object.fromEntries(
            Object.entries(operations).map(([method, operation]) => [
              method,
              isRecord(operation) && "responses" in operation
                ? { ...operation, responses: dropHeaders(operation.responses) }
                : operation,
            ])
          )
        : operations,
    ])
  ),
  components:
    isRecord(schema.components) && "responses" in schema.components
      ? {
          ...schema.components,
          responses: dropHeaders(schema.components.responses),
        }
      : schema.components,
});
const openApiResponseHeaderDocsOnlyChange = (comparison) => {
  const file = "apps/api/fastapi/openapi.json";
  const refs =
    comparison.mode === "staged"
      ? [`HEAD:${file}`, `:${file}`]
      : [`${comparison.base}:${file}`, `${comparison.head}:${file}`];
  try {
    const [before, after] = refs.map((ref) => {
      const result = spawnSync("git", ["show", ref], {
        encoding: "utf8",
        maxBuffer: OPENAPI_MAX_BYTES,
      });
      if (result.error || result.status !== 0)
        throw new Error("Missing schema");
      return JSON.parse(result.stdout);
    });
    if (JSON.stringify(before) === JSON.stringify(after)) return false;
    return (
      JSON.stringify(withoutResponseHeaders(before)) ===
      JSON.stringify(withoutResponseHeaders(after))
    );
  } catch {
    return false;
  }
};

// Moving a route between modules can change only where its path sits in the
// document (#2989). Kubb output does not depend on object key order, so a
// document that equals the base once object keys are sorted needs no client
// regeneration. Array order still counts; an unreadable document fails closed.
const sortedKeys = (value) => {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortedKeys(value[key])])
  );
};
const openApiKeyOrderOnlyChange = (comparison) => {
  const file = "apps/api/fastapi/openapi.json";
  const refs =
    comparison.mode === "staged"
      ? [`HEAD:${file}`, `:${file}`]
      : [`${comparison.base}:${file}`, `${comparison.head}:${file}`];
  try {
    const [before, after] = refs.map((ref) => {
      const result = spawnSync("git", ["show", ref], {
        encoding: "utf8",
        maxBuffer: OPENAPI_MAX_BYTES,
      });
      if (result.error || result.status !== 0)
        throw new Error("Missing schema");
      return JSON.parse(result.stdout);
    });
    return (
      JSON.stringify(sortedKeys(before)) === JSON.stringify(sortedKeys(after))
    );
  } catch {
    return false;
  }
};

// The API's descriptive metadata in main.py's module-level `app_configs`
// (`description`, `contact`) only feeds OpenAPI info text. Permit edits to
// those two values when both stay plain literals; anything else in main.py,
// including other keys, remains subject to the companion gate.
const apiDescriptionOnlyStartupChange = (comparison) => {
  const file = "apps/api/fastapi/src/main.py";
  const refs =
    comparison.mode === "staged"
      ? [`HEAD:${file}`, `:${file}`]
      : [`${comparison.base}:${file}`, `${comparison.head}:${file}`];
  const versions = refs.map((ref) =>
    spawnSync("git", ["show", ref], { encoding: "utf8" })
  );
  if (versions.some((result) => result.error || result.status !== 0))
    return false;
  const result = spawnSync(
    "python3",
    [
      "-c",
      `
import ast, json, sys
def contract(source):
    tree = ast.parse(source)
    found = 0
    for node in tree.body:
        target = node.targets[0] if isinstance(node, ast.Assign) and len(node.targets) == 1 else getattr(node, "target", None)
        if isinstance(target, ast.Name) and target.id == "app_configs" and isinstance(node.value, ast.Dict):
            for index, key in enumerate(node.value.keys):
                if isinstance(key, ast.Constant) and key.value in ("description", "contact"):
                    ast.literal_eval(node.value.values[index])
                    node.value.values[index] = ast.Constant(None)
                    found += 1
    assert found == 2
    return ast.dump(tree)
before, after = json.load(sys.stdin)
sys.exit(0 if before != after and contract(before) == contract(after) else 1)
`,
    ],
    {
      input: JSON.stringify(versions.map((version) => version.stdout)),
      encoding: "utf8",
    }
  );
  return !result.error && result.status === 0;
};

// This provider callback is deliberately excluded from OpenAPI. Permit changes
// inside its two existing functions only; imports, route metadata, signatures,
// additional functions and registration remain subject to the companion gate.
const hiddenWebhookImplementationChange = (comparison) => {
  const file = "apps/api/fastapi/src/webhooks/router.py";
  const refs =
    comparison.mode === "staged"
      ? [`HEAD:${file}`, `:${file}`]
      : [`${comparison.base}:${file}`, `${comparison.head}:${file}`];
  const versions = refs.map((ref) =>
    spawnSync("git", ["show", ref], { encoding: "utf8" })
  );
  if (versions.some((result) => result.error || result.status !== 0))
    return false;
  const result = spawnSync(
    "python3",
    [
      "-c",
      `
import ast, json, sys
def contract(source):
    # The API formatter targets 3.14; guardrail hosts may run Python 3.11.
    for exceptions in ("binascii.Error, ValueError", "json.JSONDecodeError, UnicodeDecodeError"):
        source = source.replace("except " + exceptions + ":", "except (" + exceptions + "):")
    tree = ast.parse(source)
    found = set()
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name in {"_verify_svix_signature", "resend_webhook"}:
            if node.name == "resend_webhook":
                assert any(isinstance(d, ast.Call) and any(k.arg == "include_in_schema" and isinstance(k.value, ast.Constant) and k.value.value is False for k in d.keywords) for d in node.decorator_list)
            found.add(node.name)
            node.body = [ast.Pass()]
    assert len(found) == 2
    tree.body = [node for node in tree.body if not (isinstance(node, ast.Import) and len(node.names) == 1 and node.names[0].name == "binascii" and node.names[0].asname is None)]
    return ast.dump(tree)
before, after = json.load(sys.stdin)
sys.exit(0 if before != after and contract(before) == contract(after) else 1)
`,
    ],
    {
      input: JSON.stringify(versions.map((version) => version.stdout)),
      encoding: "utf8",
    }
  );
  return !result.error && result.status === 0;
};

// Startup plumbing in main.py never reaches the OpenAPI document, which is
// generated from routes without running the lifespan or any middleware. Permit
// edits confined to imports, the `lifespan` function, middleware and exception
// handler definitions (named by `app.add_middleware` / `app.add_exception_handler`)
// and top-level `app.add_middleware(...)` lines. Exception handler registrations
// (`app.add_exception_handler(name, name)`, plain names only) are covered too.
// Every other statement, including router registration, app metadata and OpenAPI
// customisation, keeps the gate.
const runtimeOnlyStartupChange = (comparison) => {
  const file = "apps/api/fastapi/src/main.py";
  const refs =
    comparison.mode === "staged"
      ? [`HEAD:${file}`, `:${file}`]
      : [`${comparison.base}:${file}`, `${comparison.head}:${file}`];
  const versions = refs.map((ref) =>
    spawnSync("git", ["show", ref], { encoding: "utf8" })
  );
  if (versions.some((result) => result.error || result.status !== 0))
    return false;
  const result = spawnSync(
    "python3",
    [
      "-c",
      `
import ast, json, sys
def is_app_call(node, method):
    return (
        isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr == method
        and isinstance(node.func.value, ast.Name)
        and node.func.value.id == "app"
    )
def registration_refs(tree):
    # Names handed to the app only as middleware, exception handlers or the
    # lifespan, from top-level statements (nested blocks never widen the set).
    refs = set()
    for node in tree.body:
        call = node.value if isinstance(node, (ast.Expr, ast.Assign)) else None
        if not isinstance(call, ast.Call):
            continue
        if is_app_call(call, "add_middleware") and call.args and isinstance(call.args[0], ast.Name):
            refs.add(call.args[0])
            refs.update(k.value for k in call.keywords if k.arg == "dispatch" and isinstance(k.value, ast.Name))
        if is_app_call(call, "add_exception_handler") and len(call.args) > 1 and isinstance(call.args[1], ast.Name):
            refs.add(call.args[1])
        refs.update(k.value for k in call.keywords if k.arg == "lifespan" and isinstance(k.value, ast.Name))
    return refs
def plain_wrapper(decorator):
    # A lifespan is written with @asynccontextmanager; no other decorator (a
    # route, an OpenAPI hook) may ride along on an exempt definition.
    if isinstance(decorator, ast.Name):
        return decorator.id in ("asynccontextmanager", "contextmanager")
    return (
        isinstance(decorator, ast.Attribute)
        and decorator.attr in ("asynccontextmanager", "contextmanager")
        and isinstance(decorator.value, ast.Name)
        and decorator.value.id == "contextlib"
    )
def exempt_names(tree):
    refs = registration_refs(tree)
    names = {ref.id for ref in refs}
    ref_ids = {id(ref) for ref in refs}
    defs = {node.name: node for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))}
    exempt = set()
    for name in names:
        node = defs.get(name)
        if node is None or not all(plain_wrapper(d) for d in node.decorator_list):
            continue
        # Any other use (a route dependency, an OpenAPI hook) keeps it in the gate.
        others = [
            n for stmt in tree.body if stmt is not node
            for n in ast.walk(stmt)
            if isinstance(n, ast.Name) and n.id == name and id(n) not in ref_ids
        ]
        if not others:
            exempt.add(name)
    return exempt
def is_plain_handler_registration(node):
    # Both arguments must be plain names or attributes: a lambda or a call
    # (for example cast(...)) could hide a change, so it keeps the gate.
    return (
        is_app_call(node, "add_exception_handler")
        and len(node.args) == 2
        and not node.keywords
        and all(isinstance(arg, (ast.Name, ast.Attribute)) for arg in node.args)
    )
def contract(tree, exempt):
    kept = []
    imports = []
    for node in tree.body:
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            imports.append(node)
            continue
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.name in exempt:
            continue
        if isinstance(node, ast.Expr) and is_app_call(node.value, "add_middleware"):
            continue
        if isinstance(node, ast.Expr) and is_plain_handler_registration(node.value):
            continue
        kept.append(node)
    used = {n.id for stmt in kept for n in ast.walk(stmt) if isinstance(n, ast.Name)}
    # Imports count only for names the compared statements use, keyed by what
    # they bind, so repointing an alias such as a router is still a change.
    bound = sorted(
        (alias.asname or alias.name.split(".")[0], getattr(node, "module", None) or "", alias.name, getattr(node, "level", 0))
        for node in imports for alias in node.names
        if (alias.asname or alias.name.split(".")[0]) in used
    )
    tree.body = kept
    return json.dumps(bound) + ast.dump(tree)
before, after = json.load(sys.stdin)
trees = [ast.parse(before), ast.parse(after)]
names_before, names_after = exempt_names(trees[0]), exempt_names(trees[1])
# A name exempt on one side only must not be a def on the other side.
exempt = (names_before | names_after) - {
    n.name for t, own in ((trees[0], names_before), (trees[1], names_after))
    for n in t.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and n.name not in own
}
sys.exit(0 if before != after and contract(trees[0], exempt) == contract(trees[1], exempt) else 1)
`,
    ],
    {
      input: JSON.stringify(versions.map((version) => version.stdout)),
      encoding: "utf8",
    }
  );
  return !result.error && result.status === 0;
};

// A pure refactor of routes (same paths, schemas and responses) has nothing to
// regenerate. Every non-merge commit in the range that touches a triggering
// file must declare that with the trailer "API-Contract: unchanged"; CI's
// OpenAPI regeneration check (ci-api.yml, which fails on any diff in
// openapi.json) still proves it. A staged commit has no message at pre-commit
// time, so pre-commit defers this one rule and the commit-msg hook re-runs the
// staged check with the drafted message (--message-file). A change that edits
// openapi.json gets no exemption. The trailer
// covers the OpenAPI contract only: behaviour documented in
// docs/api/contracts.md (permissions, status meanings) needs that file updated.
const contractUnchangedTrailer = /^API-Contract: unchanged$/mu;
const declaredContractUnchanged = (comparison, triggers) => {
  if (triggers.length === 0) return false;
  if (comparison.mode === "staged") {
    if (!comparison.messageFile) return false;
    try {
      return contractUnchangedTrailer.test(
        readFileSync(comparison.messageFile, "utf8")
      );
    } catch {
      return false;
    }
  }
  if (comparison.mode !== "range") return false;
  const log = spawnSync(
    "git",
    [
      "log",
      "--no-merges",
      "--format=%B%x1e",
      `${comparison.base}..${comparison.head}`,
      "--",
      ...triggers,
    ],
    { encoding: "utf8" }
  );
  if (log.error || log.status !== 0) return false;
  const messages = log.stdout
    .split("\x1e")
    .map((message) => message.trim())
    .filter(Boolean);
  return (
    messages.length > 0 &&
    messages.every((message) => contractUnchangedTrailer.test(message))
  );
};

const readAtRef = (ref, maxBuffer = OPENAPI_MAX_BYTES) => {
  const result = spawnSync("git", ["show", ref], {
    encoding: "utf8",
    maxBuffer,
  });
  if (result.error || result.status !== 0) throw new Error(`Missing ${ref}`);
  return result.stdout;
};

const contractDocumentReasons = (comparison) => {
  const spec = "apps/api/fastapi/openapi.json";
  const doc = "docs/api/contracts.md";
  const [beforeRef, afterRef, docRef] =
    comparison.mode === "staged"
      ? [`HEAD:${spec}`, `:${spec}`, `HEAD:${doc}`]
      : [
          `${comparison.base}:${spec}`,
          `${comparison.head}:${spec}`,
          `${comparison.base}:${doc}`,
        ];
  try {
    const before = JSON.parse(readAtRef(beforeRef));
    const after = JSON.parse(readAtRef(afterRef));
    let contractsText = "";
    try {
      contractsText = readAtRef(docRef);
    } catch {
      contractsText = "";
    }
    return contractDocReasons(before, after, contractsText);
  } catch (error) {
    return [
      `the OpenAPI document could not be read at both ends of the change (${error instanceof Error ? error.message : "unknown error"})`,
    ];
  }
};

const evaluateChanges = (changes, comparison) => {
  const files = new Set(changes.flatMap((change) => change.paths));
  const triggers = [...files]
    .filter(
      (file) =>
        isFastApiContractFile(file) &&
        !(
          (file === "apps/api/fastapi/src/main.py" &&
            (telemetryOnlyStartupChange(comparison) ||
              apiDescriptionOnlyStartupChange(comparison) ||
              requestIdMiddlewareChange(comparison) ||
              runtimeOnlyStartupChange(comparison))) ||
          (file === "apps/api/fastapi/src/janitorial/router.py" &&
            janitorialUnsectionedAreaChange(comparison)) ||
          (file === "apps/api/fastapi/src/wxproducts/router.py" &&
            wxproductsAdvisorySessionChange(comparison)) ||
          (file === "apps/api/fastapi/src/auth/routers/login.py" &&
            loginRequestIpChange(comparison)) ||
          (file === "apps/api/fastapi/src/webhooks/router.py" &&
            hiddenWebhookImplementationChange(comparison))
        )
    )
    .sort();
  if (
    triggers.length > 0 &&
    !files.has("apps/api/fastapi/openapi.json") &&
    declaredContractUnchanged(comparison, triggers)
  ) {
    triggers.length = 0;
  }
  const violations = [];
  const generatedClientChanged = [...files].some((file) =>
    file.startsWith("packages/api-client/src/gen/")
  );
  const missingContractCompanions = [];

  if (triggers.length > 0 && !files.has("apps/api/fastapi/openapi.json")) {
    missingContractCompanions.push("apps/api/fastapi/openapi.json");
  }
  const headerDocsOnly =
    files.has("apps/api/fastapi/openapi.json") &&
    openApiResponseHeaderDocsOnlyChange(comparison);
  const keyOrderOnly =
    files.has("apps/api/fastapi/openapi.json") &&
    openApiKeyOrderOnlyChange(comparison);
  if (
    triggers.length > 0 &&
    !generatedClientChanged &&
    !headerDocsOnly &&
    !keyOrderOnly
  ) {
    missingContractCompanions.push("packages/api-client/src/gen/");
  }
  // The route list is generated (docs/api/routes.md); the contract document is
  // required only for removed, public or re-secured routes, breaking changes,
  // and routes it already describes. Unreadable specs fail closed.
  const docReasons =
    triggers.length > 0 && !files.has("docs/api/contracts.md")
      ? contractDocumentReasons(comparison)
      : [];
  if (docReasons.length > 0) {
    missingContractCompanions.push("docs/api/contracts.md");
  }
  if (missingContractCompanions.length > 0) {
    violations.push({
      missing: missingContractCompanions,
      resolution: docReasons.length
        ? `Regenerate the committed OpenAPI document, run pnpm generate:api-client, and update docs/api/contracts.md because: ${docReasons.slice(0, 5).join("; ")}.`
        : "Regenerate the committed OpenAPI document and run pnpm generate:api-client.",
      rule: "FastAPI contract companions",
      triggers,
    });
  }

  if (
    triggers.length === 0 &&
    files.has("apps/api/fastapi/openapi.json") &&
    !generatedClientChanged &&
    !headerDocsOnly &&
    !keyOrderOnly &&
    !openApiInfoTextOnlyChange(comparison)
  ) {
    violations.push({
      missing: ["packages/api-client/src/gen/"],
      resolution:
        "Run pnpm generate:api-client and commit the generated files.",
      rule: "OpenAPI-to-client sync",
      triggers: ["apps/api/fastapi/openapi.json"],
    });
  }

  return violations;
};

const reportConsumerValidation = (changes) => {
  const files = new Set(changes.flatMap((change) => change.paths));
  const ciGates = "pnpm type-check, pnpm test, and pnpm build";

  if ([...files].some((file) => file.startsWith("packages/auth/"))) {
    console.log(
      `Auth consumer validation required: validate every app that depends on @barrelsgd/auth (grep -l '"@barrelsgd/auth"' apps/*/*/package.json). CI enforces ${ciGates}.`
    );
  }

  if ([...files].some((file) => file.startsWith("packages/ui/"))) {
    console.log(
      `Shared UI consumer validation required: validate every importing app. CI enforces ${ciGates}.`
    );
  }

  if (
    [...files].some((file) =>
      file.startsWith("apps/web/gaa-admin/src/app/(admin)/")
    )
  ) {
    console.log(
      `Admin route validation required: validate cap, hr, wxwatch, wxproducts, and salesbus. CI enforces ${ciGates}.`
    );
  }
};

const reportViolations = (violations) => {
  console.error("Blast-radius check failed.");
  for (const violation of violations) {
    console.error(`\nRule: ${violation.rule}`);
    console.error("Triggering files:");
    for (const file of violation.triggers) {
      console.error(`  - ${file}`);
    }
    console.error("Missing companion changes:");
    for (const file of violation.missing) {
      console.error(`  - ${file}`);
    }
    console.error(`Resolve: ${violation.resolution}`);
  }
};

const comparison = parseArguments(process.argv.slice(2));
if (!comparison) {
  fail("choose exactly one comparison mode and provide every required value.");
} else if (
  comparison.mode === "staged" &&
  process.env.SKIP_BLAST_RADIUS === "1"
) {
  console.log("Local staged blast-radius check skipped (SKIP_BLAST_RADIUS=1).");
} else {
  try {
    const changes = collectChanges(comparison);
    reportConsumerValidation(changes);
    let violations = evaluateChanges(changes, comparison);
    // Pre-commit has no message yet: defer the regenerate-the-contract rule to
    // the commit-msg hook, which can read an "API-Contract: unchanged" trailer.
    // A missing docs/api/contracts.md edit is never deferred.
    if (comparison.mode === "staged" && !comparison.messageFile) {
      const deferred = violations.filter(
        (violation) =>
          violation.rule === "FastAPI contract companions" &&
          // Only when openapi.json is untouched: the trailer never applies to
          // a change that edits the committed document.
          violation.missing.includes("apps/api/fastapi/openapi.json") &&
          !violation.missing.includes("docs/api/contracts.md")
      );
      if (deferred.length > 0) {
        violations = violations.filter(
          (violation) => !deferred.includes(violation)
        );
        console.log(
          'FastAPI contract companions: checked again with the commit message (regenerate openapi.json and the client, or add the trailer "API-Contract: unchanged" when the regenerated document is identical).'
        );
      }
    }
    if (violations.length > 0) {
      reportViolations(violations);
      process.exitCode = 1;
    } else {
      console.log("Blast-radius check passed.");
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}
