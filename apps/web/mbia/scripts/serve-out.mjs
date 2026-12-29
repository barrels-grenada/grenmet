// `pnpm start`: serves the static export (out/) for local checks. Cloudflare Pages
// serves the real site (docs/deployment.md); the server's container is retired.
// Node built-ins only. Applies the response headers from out/_headers and the
// redirects from out/_redirects.

import { readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { publicEnvScript } from "./runtime-env.mjs";
import { assertNodeRuntime } from "./static-export.mjs";

// Fails loudly on Node below 24.2 rather than silently serving nothing.
assertNodeRuntime(process.versions.node, typeof import.meta.main === "boolean");

const LEADING_SLASHES = /^\/+/u;
// Tried only where a run of slashes starts, so a long run in an address costs no time.
const TRAILING_SLASHES = /(?<!\/)\/+$/u;
const WHITESPACE = /\s+/u;
const ONE_LEADING_SLASH = /^\/(?![/\\])/u;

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

/** `/old /new 301` lines of `_redirects`, by old path. */
export function redirectEntries(text) {
  return new Map(
    text
      .split("\n")
      .filter((line) => line.startsWith("/"))
      .map((line) => {
        const [from, to] = line.trim().split(WHITESPACE);
        return [from, to];
      })
  );
}

/** Where an old address forwards to, with its query, or null. Like Pages does. */
export function redirectFor(redirects, url) {
  const address = url ?? "/";
  const mark = address.indexOf("?");
  const pathname = mark < 0 ? address : address.slice(0, mark);
  const query = mark < 0 ? "" : address.slice(mark + 1);
  const to = redirects.get(pathname.replace(TRAILING_SLASHES, ""));
  if (!to) return null;
  return query ? `${to}?${query}` : to;
}

/** Whether `to` is a path of this site: browsers read `//name` as another host. */
export function staysOnSite(to) {
  return ONE_LEADING_SLASH.test(to ?? "");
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

/** `/runtime-env.js`, with or without a query string. */
export function isRuntimeEnvRequest(url) {
  return (url ?? "").split("?")[0] === "/runtime-env.js";
}

/**
 * The port to listen on: `--port <n>` (npm start passes it, as the ports check
 * expects), else `PORT` (the container sets it), else 3005.
 */
export function listenPort(argv, env) {
  const flag = argv.indexOf("--port");
  const raw = flag >= 0 ? argv[flag + 1] : (env.PORT ?? "3005");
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
  const textOf = (name) => {
    try {
      return readFileSync(path.join(root, name), "utf8");
    } catch {
      return "";
    }
  };
  const extra = containerHeaderEntries(headerEntries(textOf("_headers")));
  const redirects = redirectEntries(textOf("_redirects"));

  // The container's own environment, read once at start-up (one image serves
  // staging and production). Overrides any runtime-env.js in out/.
  const runtimeEnv = publicEnvScript(process.env);

  const server = createServer((request, response) => {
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
    const moved = redirectFor(redirects, request.url);
    if (moved) {
      for (const [key, value] of extra) {
        response.setHeader(key, value);
      }
      response.writeHead(301, { Location: moved });
      response.end();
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
  });
  server.listen(port, hostname);
  // Node runs as process 1 in the container, where an unhandled stop signal is
  // ignored: every deploy then waited 30 seconds and killed the server. close()
  // finishes open requests, drops idle connections and lets the process exit.
  process.once("SIGTERM", () => server.close());
}
