import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

const COMMENT = /^\s*#/u;
const BUILD_ENDS_WITH_HEADERS =
  /next build && pwa-kit-pages-headers && pwa-kit-staging-gate && pwa-kit-service-worker$/u;

/** The `Name: value` lines under one path of a `_headers` file. */
function rule(headers: string, pattern: string): Map<string, string> {
  const lines = headers.split("\n").filter((line) => !COMMENT.test(line));
  const start = lines.indexOf(pattern);
  expect(start, `${pattern} has no rule`).not.toBe(-1);
  const found = new Map<string, string>();
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("  ")) {
      break;
    }
    const split = line.indexOf(":");
    found.set(line.slice(0, split).trim(), line.slice(split + 1).trim());
  }
  return found;
}

// Cloudflare Pages serves `public/_headers` with the static export (ADR-0073).
describe("Cloudflare Pages files", () => {
  const headers = read("public/_headers");

  it("sends the security headers on every path", () => {
    const all = rule(headers, "/*");
    expect(all.get("X-Content-Type-Options")).toBe("nosniff");
    expect(all.get("X-Frame-Options")).toBe("DENY");
    expect(all.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(all.get("Strict-Transport-Security")).toBe("max-age=31536000");
    // The camera is for this site only, to scan area labels (#2893).
    expect(all.get("Permissions-Policy")).toBe(
      "camera=(self), microphone=(), geolocation=()"
    );
  });

  it("enforces a policy that allows the production API and the photo object store, and no other origin", () => {
    const policy = rule(headers, "/*").get("Content-Security-Policy") ?? "";
    const directives = policy.split(";").map((part) => part.trim());
    expect(directives).toContain("default-src 'self'");
    expect(directives).toContain("worker-src 'self'");
    expect(directives).toContain(
      "connect-src 'self' https://api.barrels.gd https://nyc3.digitaloceanspaces.com"
    );
    expect(directives).toContain("object-src 'none'");
    expect(directives).toContain("base-uri 'self'");
    expect(directives).toContain("frame-ancestors 'none'");
    expect(directives).toContain("form-action 'self'");
    // The committed file never sends a staging origin: the build writes that.
    const sent = headers.split("\n").filter((line) => !COMMENT.test(line));
    expect(sent.join("\n")).not.toContain("staging");
    expect(policy.match(/https?:\/\/[^\s;]+/gu)).toEqual([
      "https://api.barrels.gd",
      "https://nyc3.digitaloceanspaces.com",
    ]);
  });

  it("keeps hashed files and rechecks the manifest and worker", () => {
    expect(rule(headers, "/_next/static/*").get("Cache-Control")).toBe(
      "public, max-age=31536000, immutable"
    );
    expect(rule(headers, "/manifest.webmanifest").get("Cache-Control")).toBe(
      "no-cache"
    );
    expect(rule(headers, "/sw.js").get("Cache-Control")).toBe("no-cache");
    // The page itself gets no long cache from this file.
    expect(rule(headers, "/*").has("Cache-Control")).toBe(false);
  });

  it("finishes every build by writing the build's API into out/_headers", () => {
    const scripts = JSON.parse(read("package.json")).scripts;
    expect(scripts.build).toMatch(BUILD_ENDS_WITH_HEADERS);
  });

  it("answers an unknown address with the app's own page, not a redirect file", () => {
    expect(existsSync(path.join(root, "src/app/not-found.tsx"))).toBe(true);
    // A `/* /index.html 200` rule is ignored by Pages as a loop.
    expect(existsSync(path.join(root, "public/_redirects"))).toBe(false);
  });
});
