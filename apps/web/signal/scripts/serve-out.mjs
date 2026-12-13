// Serves the static export (out/) for the DigitalOcean container until the Pages
// project takes over (docs/deployment.md). Node built-ins only: the runner image
// has no node_modules. Applies the response headers from out/_headers.

import { readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { publicEnvScript } from "./runtime-env.mjs";
import { assertNodeRuntime } from "./static-export.mjs";

// Fails loudly on Node below 24.2 rather than silently serving nothing.
assertNodeRuntime(process.versions.node, typeof import.meta.main === "boolean");

const LEADING_SLASHES = /^\/+/u;
const TRAILING_SLASHES = /\/+$/u;

const CONTENT_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8",
};

/**
 * The file in `root` that answers `urlPath`, or null. `/x` tries `x.html`
 * (Next.js export layout) before `x/index.html`. Paths that leave `root` are
 * refused.
 */
export function resolveStaticFile(root, urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split("?")[0] ?? "/");
  } catch {
    return null;
  }
  // `/quickstart/` and `/quickstart` name the same page: drop the trailing slash
  // before trying `quickstart.html` and `quickstart/index.html`.
  const relative = decoded
    .replace(LEADING_SLASHES, "")
    .replace(TRAILING_SLASHES, "");
  const candidates =
    relative === ""
      ? ["index.html"]
      : [relative, `${relative}.html`, path.posix.join(relative, "index.html")];
  for (const candidate of candidates) {
    const full = path.resolve(root, candidate);
    if (!full.startsWith(path.resolve(root) + path.sep)) {
      return null;
    }
    try {
      if (statSync(full).isFile()) {
        return full;
      }
    } catch {
      // Not there: try the next candidate.
    }
  }
  return null;
}

/** `Key: value` lines of `_headers` (the indented lines under `/*`). */
export function headerEntries(text) {
  return text
    .split("\n")
    .filter((line) => line.startsWith("  ") && line.includes(": "))
    .map((line) => {
      const index = line.indexOf(": ");
      return [line.slice(2, index), line.slice(index + 2)];
    });
}

/**
 * Headers Traefik's `secure-headers` middleware already sets on every response
 * of the websecure entrypoint (infra/docker/docker-compose.deploy.yml). The
 * container leaves them to Traefik so each appears once; Pages sends all of
 * `_headers`. Only the report-only CSP stays with the container.
 */
const SET_BY_TRAEFIK = new Set([
  "strict-transport-security",
  "x-frame-options",
  "x-content-type-options",
  "referrer-policy",
  "permissions-policy",
]);

export function containerHeaderEntries(entries) {
  return entries.filter(([key]) => !SET_BY_TRAEFIK.has(key.toLowerCase()));
}

const PROJECT_ID = /^\d+$/u;
const REPORTING_ENDPOINT = /^csp-endpoint="([^"]+)"$/u;

/**
 * The Sentry CSP report URL for a DSN (`https://<key>@<host>/<project>`), as
 * packages/ui `sentryReporting` builds it (this runner has no node_modules).
 * Null for a missing or malformed DSN.
 */
export function reportUrlFromDsn(dsn, environment) {
  let url;
  try {
    url = new URL(dsn ?? "");
  } catch {
    return null;
  }
  const segments = url.pathname.split("/").filter(Boolean);
  const projectId = segments.at(-1);
  if (
    url.protocol !== "https:" ||
    !url.username ||
    !projectId ||
    !PROJECT_ID.test(projectId)
  ) {
    return null;
  }
  const prefix = segments
    .slice(0, -1)
    .map((segment) => `/${segment}`)
    .join("");
  const params = new URLSearchParams({ sentry_key: url.username });
  if (environment) {
    params.set("sentry_environment", environment);
  }
  return `${url.origin}${prefix}/api/${projectId}/security/?${params.toString()}`;
}

/**
 * Points the baked CSP report endpoint at the container's own Sentry project.
 * The image is built once with the production DSN, so `_headers` names the
 * production project; staging must report to its own (#3372). Without a runtime
 * DSN the report directives and the Reporting-Endpoints header are dropped.
 */
export function withRuntimeReporting(entries, env) {
  const baked = entries
    .map(([key, value]) =>
      key.toLowerCase() === "reporting-endpoints"
        ? REPORTING_ENDPOINT.exec(value)?.[1]
        : undefined
    )
    .find(Boolean);
  if (!baked) {
    return entries;
  }
  const runtime = reportUrlFromDsn(
    env.NEXT_PUBLIC_SENTRY_DSN,
    env.NEXT_PUBLIC_SENTRY_ENVIRONMENT
  );
  const bakedOrigin = new URL(baked).origin;
  return entries
    .filter(
      ([key]) => runtime !== null || key.toLowerCase() !== "reporting-endpoints"
    )
    .map(([key, value]) => {
      if (key.toLowerCase() === "reporting-endpoints") {
        return [key, `csp-endpoint="${runtime}"`];
      }
      if (!key.toLowerCase().startsWith("content-security-policy")) {
        return [key, value];
      }
      if (runtime === null) {
        return [key, withoutReportDirectives(value)];
      }
      return [
        key,
        value
          .replaceAll(baked, () => runtime)
          .replaceAll(bakedOrigin, () => new URL(runtime).origin),
      ];
    });
}

function withoutReportDirectives(policy) {
  return policy
    .split(";")
    .filter((directive) => {
      const name = directive.trim().split(" ")[0];
      return name !== "report-uri" && name !== "report-to";
    })
    .join(";");
}

/** `/runtime-env.js`, with or without a query string. */
export function isRuntimeEnvRequest(url) {
  return (url ?? "").split("?")[0] === "/runtime-env.js";
}

/**
 * The port to listen on: `--port <n>` (npm start passes it, as the ports check
 * expects), else `PORT` (the container sets it), else 3004.
 */
export function listenPort(argv, env) {
  const flag = argv.indexOf("--port");
  const raw = flag >= 0 ? argv[flag + 1] : (env.PORT ?? "3004");
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`Invalid port: ${raw}`);
  }
  return port;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "out");

if (import.meta.main) {
  const port = listenPort(process.argv, process.env);
  const hostname = process.env.HOSTNAME ?? "0.0.0.0";
  const headersText = (() => {
    try {
      return readFileSync(path.join(root, "_headers"), "utf8");
    } catch {
      return "";
    }
  })();
  const extra = withRuntimeReporting(
    containerHeaderEntries(headerEntries(headersText)),
    process.env
  );

  // The container's own environment, read once at start-up (one image serves
  // staging and production). Overrides any runtime-env.js in out/.
  const runtimeEnv = publicEnvScript(process.env);

  createServer((request, response) => {
    if (isRuntimeEnvRequest(request.url)) {
      for (const [key, value] of extra) {
        response.setHeader(key, value);
      }
      response.writeHead(200, {
        "Cache-Control": "no-store",
        "Content-Type": "application/javascript; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(runtimeEnv);
      return;
    }
    const file = resolveStaticFile(root, request.url ?? "/");
    const notFound = resolveStaticFile(root, "/404.html");
    const target = file ?? notFound;
    for (const [key, value] of extra) {
      response.setHeader(key, value);
    }
    if (!target) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }
    // The health document has no extension (public/api/health).
    const type = target.endsWith(path.join("api", "health"))
      ? "application/json; charset=utf-8"
      : (CONTENT_TYPES[path.extname(target)] ?? "application/octet-stream");
    response.writeHead(file ? 200 : 404, { "Content-Type": type });
    response.end(readFileSync(target));
  }).listen(port, hostname);
}
