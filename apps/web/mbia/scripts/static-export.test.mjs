// Guards the static export: the API origin rule, and a source tree with no
// server-only code (route handlers, server actions, cookies, sign-in, runtime env).

import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  apiBaseUrl,
  inlinedApiProblem,
  loadBuildEnv,
  PRODUCTION_API_URL,
  STAGING_API_URL,
} from "./static-export.mjs";

const SOURCE_FILE = /\.(?:ts|tsx|mdx)$/u;
const ROUTE_FILE = /\/route\.tsx?$/u;
const FORCE_STATIC = /force-static/u;
const FORCE_DYNAMIC = /force-dynamic/u;
const TEST_FILE = /\.test\.tsx?$/u;
const OUTPUT_EXPORT = /output: "export"/u;
const STANDALONE = /standalone/u;
const HEADERS_FUNCTION = /headers\s*\(/u;
const OUTPUT_TRACING = /outputFileTracing/u;
const SERVER_ACTION = /["']use server["']/u;
const NEXT_HEADERS_IMPORT = /from ["']next\/headers["']/u;
const SERVER_ONLY_IMPORT = /from ["']server-only["']/u;
const COOKIES_CALL = /\bcookies\(\)/u;
const AUTH_PACKAGE = /@barrelsgd\/auth/u;
const AUTH_PATH = /\/auth\//u;
const CONTACT_PROXY = /\/api\/contact/u;
const PROCESS_ENV = /process\.env/u;
const SENTRY_DSN_READ = /process\.env\.NEXT_PUBLIC_SENTRY_DSN/u;
const API_ORIGIN_CALL = /baseURL: apiUrl|apiUrl: string/u;
const FORM_API_ORIGIN = /env\.NEXT_PUBLIC_API_URL/u;
const LOCAL_FETCH = /fetch\("\/api/u;
const RUNTIME_FIRST = [
  /readPublicEnv\("NEXT_PUBLIC_API_URL"\)\s*\?\?\s*process\.env\.NEXT_PUBLIC_API_URL/u,
  /readPublicEnv\("NEXT_PUBLIC_TURNSTILE_SITE_KEY"\)\s*\?\?\s*process\.env\.NEXT_PUBLIC_TURNSTILE_SITE_KEY/u,
  /readPublicEnv\("NEXT_PUBLIC_SENTRY_DSN"\)\s*\?\?\s*process\.env\.NEXT_PUBLIC_SENTRY_DSN/u,
];
const PUBLIC_ENV_SCRIPT = /<PublicEnvScript \/>/u;
const RUNTIME_ENV_SERVED = /isRuntimeEnvRequest/u;
const NO_STORE = /"Cache-Control": "no-store"/u;
const COPY_RUNTIME_ENV = /scripts\/runtime-env\.mjs/u;
const SEARCH_PARAMS_PROP = /searchParams\s*:\s*Promise/u;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const FORBIDDEN_IN_SOURCE = [
  SERVER_ACTION,
  NEXT_HEADERS_IMPORT,
  SERVER_ONLY_IMPORT,
  COOKIES_CALL,
  AUTH_PACKAGE,
  AUTH_PATH,
  CONTACT_PROXY,
  LOCAL_FETCH,
  SEARCH_PARAMS_PROP,
];

function files(dir, pattern) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return files(full, pattern);
    return pattern.test(full) ? [full] : [];
  });
}

const sourceFiles = files(path.join(root, "src"), SOURCE_FILE);
const appFiles = sourceFiles.filter((file) => !TEST_FILE.test(file));
const read = (file) => readFileSync(file, "utf8");
const rel = (file) => path.relative(root, file).replaceAll("\\", "/");

test("the Cloudflare production branch builds against the production API", () => {
  assert.equal(apiBaseUrl({ CF_PAGES_BRANCH: "main" }), PRODUCTION_API_URL);
  assert.equal(PRODUCTION_API_URL, "https://api.barrels.gd");
});

test("every other build (previews, local) builds against the staging API", () => {
  assert.equal(apiBaseUrl({ CF_PAGES_BRANCH: "dev" }), STAGING_API_URL);
  assert.equal(apiBaseUrl({ CF_PAGES_BRANCH: "feature/x" }), STAGING_API_URL);
  assert.equal(apiBaseUrl({}), STAGING_API_URL);
  assert.equal(STAGING_API_URL, "https://api.staging.barrels.gd");
});

test("an explicit NEXT_PUBLIC_API_URL wins, without a trailing slash", () => {
  assert.equal(
    apiBaseUrl({
      CF_PAGES_BRANCH: "main",
      NEXT_PUBLIC_API_URL: "http://localhost:8000/",
    }),
    "http://localhost:8000"
  );
  assert.equal(apiBaseUrl({ NEXT_PUBLIC_API_URL: "  " }), STAGING_API_URL);
});

test("next.config is a static export with no server output or headers()", () => {
  const config = read(path.join(root, "next.config.ts"));
  assert.match(config, OUTPUT_EXPORT);
  assert.doesNotMatch(config, STANDALONE);
  assert.doesNotMatch(config, HEADERS_FUNCTION);
  assert.doesNotMatch(config, OUTPUT_TRACING);
});

test("no route handlers remain except the prerendered llms.txt", () => {
  const routes = files(path.join(root, "src", "app"), ROUTE_FILE).map(rel);
  assert.deepEqual(routes, ["src/app/llms.txt/route.ts"]);
  assert.match(
    read(path.join(root, "src/app/llms.txt/route.ts")),
    FORCE_STATIC
  );
});

test("robots, sitemap and llms.txt are prerendered, never dynamic", () => {
  for (const file of [
    "src/app/robots.ts",
    "src/app/sitemap.ts",
    "src/app/llms.txt/route.ts",
  ]) {
    const text = read(path.join(root, file));
    assert.match(text, FORCE_STATIC, file);
    assert.doesNotMatch(text, FORCE_DYNAMIC, file);
  }
});

test("no API, sign-in or runtime-env route directories remain", () => {
  for (const dir of ["api", "auth", "runtime-env.js"]) {
    assert.equal(existsSync(path.join(root, "src/app", dir)), false, dir);
  }
  for (const file of [
    "instrumentation.ts",
    "sentry.server.config.ts",
    "sentry.edge.config.ts",
    "src/lib/auth-config.ts",
    "src/lib/visitor-headers.ts",
  ]) {
    assert.equal(existsSync(path.join(root, file)), false, file);
  }
});

test("no server actions, cookies, headers(), sign-in or server-only code in the source", () => {
  for (const file of appFiles) {
    const text = read(file);
    for (const pattern of FORBIDDEN_IN_SOURCE) {
      assert.doesNotMatch(text, pattern, `${rel(file)} matches ${pattern}`);
    }
  }
});

test("only the env module and client Sentry read process.env in app code", () => {
  for (const file of appFiles) {
    const name = rel(file);
    if (name === "src/lib/env.ts") continue;
    assert.doesNotMatch(read(file), PROCESS_ENV, name);
  }
  assert.match(
    read(path.join(root, "instrumentation-client.ts")),
    SENTRY_DSN_READ
  );
});

test("the contact form and the flight board call the build-time API origin from the browser", () => {
  assert.match(
    read(path.join(root, "src/lib/contact-api.ts")),
    API_ORIGIN_CALL
  );
  assert.match(
    read(path.join(root, "src/components/contact-form.tsx")),
    FORM_API_ORIGIN
  );
  assert.match(
    read(path.join(root, "src/lib/use-flight-data.ts")),
    FORM_API_ORIGIN
  );
});

test("public/_headers and the container health document exist", () => {
  assert.ok(existsSync(path.join(root, "public/_headers")));
  assert.deepEqual(JSON.parse(read(path.join(root, "public/api/health"))), {
    service: "web-mbia",
    status: "ok",
  });
});

test("the page reads run-time settings first and falls back to the build-time value", () => {
  const env = read(path.join(root, "src/lib/env.ts"));
  for (const pattern of RUNTIME_FIRST) {
    assert.match(env, pattern, String(pattern));
  }
  assert.match(read(path.join(root, "src/app/layout.tsx")), PUBLIC_ENV_SCRIPT);
});

test("the container serves /runtime-env.js and the image needs no API build argument", () => {
  const serve = read(path.join(root, "scripts/serve-out.mjs"));
  assert.match(serve, RUNTIME_ENV_SERVED);
  assert.match(serve, NO_STORE);
  const dockerfile = read(path.join(root, "Dockerfile"));
  assert.match(dockerfile, COPY_RUNTIME_ENV);
});

const STAGING_PROBLEM = /staging/u;
const chunk = (origin) =>
  `x={NEXT_PUBLIC_API_URL:(0,K.c)("NEXT_PUBLIC_API_URL")??"${origin}",Y:1}`;

test("a production Pages build must inline exactly the production API origin", () => {
  const env = { CF_PAGES_BRANCH: "main" };
  assert.equal(inlinedApiProblem([chunk(PRODUCTION_API_URL)], env), null);
  assert.match(
    inlinedApiProblem([chunk(STAGING_API_URL)], env),
    STAGING_PROBLEM
  );
  // An explicit staging value cannot make a production build pass.
  assert.ok(
    inlinedApiProblem([chunk(STAGING_API_URL)], {
      ...env,
      NEXT_PUBLIC_API_URL: STAGING_API_URL,
    })
  );
  assert.ok(
    inlinedApiProblem([chunk("http://localhost:8000")], {
      ...env,
      NEXT_PUBLIC_API_URL: "http://localhost:8000",
    })
  );
});

test("other builds must inline the origin the build chose", () => {
  assert.equal(inlinedApiProblem([chunk(STAGING_API_URL)], {}), null);
  assert.ok(inlinedApiProblem([chunk(PRODUCTION_API_URL)], {}));
});

test("origins named elsewhere in the chunks are not the API client's", () => {
  const catalogue = `["${PRODUCTION_API_URL}","${STAGING_API_URL}"]`;
  assert.equal(
    inlinedApiProblem([catalogue, chunk(PRODUCTION_API_URL)], {
      CF_PAGES_BRANCH: "main",
    }),
    null
  );
  assert.ok(inlinedApiProblem([catalogue], { CF_PAGES_BRANCH: "main" }));
});

test("loadBuildEnv reads Next's env files in order and keeps variables already set", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "build-env-"));
  try {
    writeFileSync(
      path.join(dir, ".env.local"),
      "NEXT_PUBLIC_API_URL=http://localhost:8000\nFROM_LOCAL=local\n"
    );
    writeFileSync(
      path.join(dir, ".env"),
      "FROM_LOCAL=base\nFROM_BASE=base\nSHELL_WINS=file\n"
    );
    const env = { SHELL_WINS: "shell" };
    loadBuildEnv(dir, env);
    assert.equal(env.NEXT_PUBLIC_API_URL, "http://localhost:8000");
    assert.equal(env.FROM_LOCAL, "local");
    assert.equal(env.FROM_BASE, "base");
    assert.equal(env.SHELL_WINS, "shell");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
