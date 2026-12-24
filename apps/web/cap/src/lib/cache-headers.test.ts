// @vitest-environment node
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

interface Rule {
  headers: { key: string; value: string }[];
  source: string;
}

/** The Cache-Control and robots values Next would send for a path. */
async function headersFor(path: string) {
  const rules = (await nextConfig.headers?.()) as Rule[];
  const found = new Map<string, string>();
  for (const rule of rules) {
    // The rules use path-to-regexp syntax; these sources are plain regex plus
    // `:path*`, so translate only the latter.
    const pattern = rule.source.replace("/:path*", "(?:/.*)?");
    if (new RegExp(`^${pattern}$`, "u").test(path)) {
      for (const { key, value } of rule.headers) found.set(key, value);
    }
  }
  return found;
}

describe("cache headers on the shared cap host", () => {
  it("leaves /runtime-env.js to its own short cache", async () => {
    const headers = await headersFor("/runtime-env.js");
    expect(headers.has("Cache-Control")).toBe(false);
  });

  it.each(["/", "/map", "/history", "/alerts/abc", "/feeds", "/about"])(
    "public page %s is asked for again on every visit",
    async (path) => {
      const headers = await headersFor(path);
      expect(headers.get("Cache-Control")).toBe("public, no-cache");
      expect(headers.has("X-Robots-Tag")).toBe(false);
    }
  );

  it.each([
    "/desk",
    "/desk/",
    "/desk/signin",
    "/desk/alerts/abc/edit",
    "/auth/start",
    "/auth/callback",
  ])("staff path %s is never stored and not indexed", async (path) => {
    const headers = await headersFor(path);
    expect(headers.get("Cache-Control")).toBe(
      "private, no-store, no-transform"
    );
    expect(headers.get("X-Robots-Tag")).toContain("noindex");
  });

  // Cloudflare's Email Address Obfuscation rewrites addresses in the HTML;
  // React then finds different text and refuses to hydrate the desk (#1327).
  // `no-transform` is the documented way to switch it off per response.
  it.each(["/desk/new", "/desk/alerts/abc", "/desk/settings"])(
    "staff page %s forbids the edge from rewriting its HTML",
    async (path) => {
      const headers = await headersFor(path);
      expect(headers.get("Cache-Control")).toContain("no-transform");
    }
  );

  it("public pages still allow edge transforms", async () => {
    const headers = await headersFor("/about");
    expect(headers.get("Cache-Control")).not.toContain("no-transform");
  });
});
