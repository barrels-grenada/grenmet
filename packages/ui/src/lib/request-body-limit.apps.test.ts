import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Every web app that deploys as a Worker must start from an entry that caps
// request bodies (#2351), in every environment. Reads each app's
// wrangler.jsonc from the repository root.
const ROOT = resolve(
  fileURLToPath(new URL(".", import.meta.url)),
  "../../../.."
);
const WEB = join(ROOT, "apps/web");
const OPENNEXT_WORKER = ".open-next/worker.js";
const LEADING_DOT_SLASH = /^\.\//u;
const SHARED_ENTRY_IMPORT =
  /^\s*import\s[^;]*["']\.\/body-limit-worker\.mjs["']/mu;
const CONSTANT_OVERRIDES: Record<string, { constant: string; module: string }> =
  {
    // HR's cap depends on the page; the app's own body-limit.test.ts holds the values.
    hr: { constant: "bodyLimitFor", module: "body-limit" },
    ops: { constant: "PROXY_BODY_LIMIT_BYTES", module: "proxy-body-limit" },
  };

/** Removes // and block comments outside strings, then trailing commas. */
function stripJsonc(source: string): string {
  let out = "";
  // The quote that opened the current string (", ' or `), or "" outside one.
  let quote = "";
  for (let i = 0; i < source.length; i += 1) {
    const char = source.charAt(i);
    const next = source.charAt(i + 1);
    if (quote) {
      out += char;
      if (char === "\\") {
        out += next;
        i += 1;
      } else if (char === quote) quote = "";
    } else if (char === '"' || char === "'" || char === "`") {
      quote = char;
      out += char;
    } else if (char === "/" && next === "/") {
      while (i < source.length && source.charAt(i) !== "\n") i += 1;
      out += "\n";
    } else if (char === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      // An unclosed block comment runs to the end of the file.
      if (end === -1) break;
      i = end + 1;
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

/** True when the entry source calls the limiter with the app's own cap. */
function appliesCap(rawSource: string, app: string): boolean {
  const source = stripJsonc(rawSource);
  if (SHARED_ENTRY_IMPORT.test(source)) return true;
  const { constant, module } = CONSTANT_OVERRIDES[app] ?? {
    constant: `${app.toUpperCase().replaceAll("-", "_")}_BODY_LIMIT_BYTES`,
    module: "body-limit",
  };
  const imported = new RegExp(
    `import\\s*\\{[^}]*\\b${constant}(?:\\s+as\\s+(\\w+))?[^}]*\\}\\s*from\\s*["']\\./src/lib/${module}(?:\\.ts)?["']`,
    "u"
  ).exec(source);
  if (!imported) return false;
  const alias = imported[1] ?? constant;
  return new RegExp(
    `withRequestBodyLimit\\([\\s\\S]*?\\b${alias}\\b`,
    "u"
  ).test(source);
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
    expect(appliesCap(readFileSync(path, "utf8"), app)).toBe(true);
  });

  it("does not count a comment-only mention of the cap", () => {
    const source = [
      "// uses body-limit-worker and withRequestBodyLimit(handler, LIMIT)",
      '/* import { GMS_BODY_LIMIT_BYTES } from "./src/lib/body-limit.ts"; */',
      'import worker from "./.open-next/worker.js";',
      "export default { fetch: (r, e, c) => worker.fetch(r, e, c) };",
    ].join("\n");
    expect(appliesCap(source, "gms")).toBe(false);
  });

  it("counts the app's own constant passed to the limiter", () => {
    const source = [
      'import { withRequestBodyLimit } from "@barrelsgd/ui/lib/request-body-limit";',
      'import { GMS_BODY_LIMIT_BYTES as LIMIT } from "./src/lib/body-limit.ts";',
      "export default { fetch: withRequestBodyLimit(h, LIMIT) };",
    ].join("\n");
    expect(appliesCap(source, "gms")).toBe(true);
    expect(appliesCap(source, "hr")).toBe(false);
  });

  it("strips comments but keeps // inside strings", () => {
    const parsed = JSON.parse(
      stripJsonc('{ // c\n "a": "https://x.test", /* b */ "b": [1,], }')
    );
    expect(parsed).toEqual({ a: "https://x.test", b: [1] });
  });

  it("keeps comment markers inside single-quoted and template strings", () => {
    expect(stripJsonc("const a = 'x // y'; // gone")).toBe(
      "const a = 'x // y'; \n"
    );
    expect(stripJsonc("const b = `p /* q */`;")).toBe("const b = `p /* q */`;");
    // The // after the escaped quote is still inside the string.
    expect(stripJsonc("const c = 'it\\'s // x'; /* gone */ d")).toBe(
      "const c = 'it\\'s // x';  d"
    );
  });

  it("stops at an unclosed block comment instead of looping", () => {
    expect(stripJsonc('{ "a": 1 } /* never closed')).toBe('{ "a": 1 } ');
  });
});
