// Serves the built pages (out/) on this machine, for `pnpm start`: `next start`
// refuses a static export. Only for looking at a build; Cloudflare Pages serves
// the real site and applies out/_headers, which this does not.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const TRAILING_SLASHES = /\/+$/u;
const CONTENT_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8",
};

const root = fileURLToPath(new URL("../out/", import.meta.url));
const { values } = parseArgs({ options: { port: { type: "string" } } });

/** `/math-lab` is `math-lab.html`; the URL parser keeps the path inside out/. */
async function find(url) {
  const { pathname } = new URL(url, "http://localhost");
  const name = decodeURIComponent(pathname).replace(TRAILING_SLASHES, "");
  for (const candidate of name ? [name, `${name}.html`] : ["/index.html"]) {
    const file = path.join(root, candidate);
    if (file.startsWith(root)) {
      const body = await readFile(file).catch(() => null);
      if (body) {
        return { body, status: 200, type: path.extname(file) };
      }
    }
  }
  const body = await readFile(path.join(root, "404.html"));
  return { body, status: 404, type: ".html" };
}

createServer(async (request, response) => {
  try {
    const { body, status, type } = await find(request.url ?? "/");
    response.writeHead(status, {
      "Content-Type": CONTENT_TYPES[type] ?? "application/octet-stream",
    });
    response.end(body);
  } catch {
    response.writeHead(400).end("Bad request, or no build in out/");
  }
}).listen(Number(values.port), "127.0.0.1");
