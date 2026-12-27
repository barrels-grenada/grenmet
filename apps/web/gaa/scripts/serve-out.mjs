// `pnpm start`: serves the finished site (out/) on this machine, with the
// headers of out/_headers. A static export has no `next start`. Cloudflare
// Pages serves it in production.
import { readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (typeof import.meta.main !== "boolean") {
  throw new Error(
    `Requires Node.js 24.2 or later; found ${process.version}. Pages builds set NODE_VERSION=24.`
  );
}

const EDGE_SLASHES = /^\/+|\/+$/gu;
const CONTENT_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".txt": "text/plain; charset=utf-8",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8",
};

/** False also for a name that no file can have (a NUL, or far too long). */
function isFile(file) {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** The file in `root` that answers an address, or null; never one outside it. */
export function resolveFile(root, address) {
  let name;
  try {
    name = decodeURIComponent(address.split("?")[0]).replace(EDGE_SLASHES, "");
  } catch {
    return null;
  }
  const base = path.resolve(root);
  const candidates = name ? [name, `${name}.html`] : ["index.html"];
  for (const candidate of candidates) {
    const file = path.resolve(base, candidate);
    if (file.startsWith(base + path.sep) && isFile(file)) {
      return file;
    }
  }
  return null;
}

/** The indented `Name: value` lines of a `_headers` file. */
export function headerEntries(text) {
  return text
    .split("\n")
    .filter((line) => line.startsWith("  ") && line.includes(": "))
    .map((line) => {
      const at = line.indexOf(": ");
      return [line.slice(2, at), line.slice(at + 2)];
    });
}

export function createSiteServer(root) {
  const headers = headerEntries(
    readFileSync(path.join(root, "_headers"), "utf8")
  );
  return createServer((request, response) => {
    const found = resolveFile(root, request.url ?? "/");
    const file = found ?? path.join(root, "404.html");
    for (const [name, value] of headers) {
      response.setHeader(name, value);
    }
    response.writeHead(found ? 200 : 404, {
      "Content-Type":
        CONTENT_TYPES[path.extname(file)] ?? "application/octet-stream",
    });
    response.end(readFileSync(file));
  });
}

if (import.meta.main) {
  const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
  const root = fileURLToPath(new URL("../out", import.meta.url));
  createSiteServer(root).listen(port, "127.0.0.1", () => {
    console.log(`GAA corporate site: http://localhost:${port}`);
  });
}
