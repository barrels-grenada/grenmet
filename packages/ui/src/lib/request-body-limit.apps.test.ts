import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Every web app that deploys as a Worker must start from an entry that caps
// request bodies (#2351), in every environment. Reads each app's
// wrangler.jsonc from the repository root.
const ROOT = resolve(import.meta.dirname, "../../../..");
const WEB = join(ROOT, "apps/web");
const OPENNEXT_WORKER = ".open-next/worker.js";
const LEADING_DOT_SLASH = /^\.\//u;
const USES_LIMIT = /withRequestBodyLimit|body-limit-worker/u;

/** Removes // and block comments outside strings, then trailing commas. */
function stripJsonc(source: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < source.length; i += 1) {
    const char = source.charAt(i);
    const next = source.charAt(i + 1);
    if (inString) {
      out += char;
      if (char === "\\") {
        out += next;
        i += 1;
      } else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      out += char;
    } else if (char === "/" && next === "/") {
      while (i < source.length && source.charAt(i) !== "\n") i += 1;
      out += "\n";
    } else if (char === "/" && next === "*") {
      i = source.indexOf("*/", i + 2) + 1;
    } else out += char;
  }
  return out.replace(/,(\s*[}\]])/gu, "$1");
}

interface Entry {
  app: string;
  environment: string;
  main: string | undefined;
}

function entries(): Entry[] {
  const found: Entry[] = [];
  for (const app of readdirSync(WEB).sort()) {
    const file = join(WEB, app, "wrangler.jsonc");
    if (!existsSync(file)) continue;
    const config = JSON.parse(stripJsonc(readFileSync(file, "utf8"))) as {
      main?: string;
      env?: Record<string, { main?: string }>;
    };
    found.push({ app, environment: "production", main: config.main });
    for (const [name, env] of Object.entries(config.env ?? {})) {
      // An environment without its own `main` inherits the top-level one.
      found.push({ app, environment: name, main: env.main ?? config.main });
    }
  }
  return found;
}

const normalise = (main: string) => main.replace(LEADING_DOT_SLASH, "");

describe("Worker entries cap request bodies", () => {
  const all = entries();

  it("finds the Worker apps", () => {
    const apps = new Set(all.map((entry) => entry.app));
    for (const app of [
      "account",
      "admin",
      "bookings",
      "events",
      "gaa-admin",
      "gms",
      "gmsdash",
      "hr",
      "ops",
    ]) {
      expect(apps.has(app)).toBe(true);
    }
  });

  it.each(all)(
    "$app $environment does not run the OpenNext Worker directly",
    ({ main }) => {
      expect(main).toBeDefined();
      expect(normalise(main ?? "")).not.toBe(OPENNEXT_WORKER);
    }
  );

  it.each(all)("$app $environment entry applies the cap", ({ app, main }) => {
    const path = join(WEB, app, normalise(main ?? ""));
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf8")).toMatch(USES_LIMIT);
  });

  it("strips comments but keeps // inside strings", () => {
    const parsed = JSON.parse(
      stripJsonc('{ // c\n "a": "https://x.test", /* b */ "b": [1,], }')
    );
    expect(parsed).toEqual({ a: "https://x.test", b: [1] });
  });
});
