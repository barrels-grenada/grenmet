import type { Endpoint, SanitizedConfig } from "payload";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const OPEN = ["get /", "get /:id", "get /count"];
const FILE = "get /file/:filename";
const SESSION = ["get /init", "get /me"];

describe("what a signed-out request may ask for", () => {
  let config: SanitizedConfig;
  beforeAll(async () => {
    vi.stubEnv("PAYLOAD_SECRET", "signed-out-test-only-secret-at-least-32");
    vi.stubEnv("DATABASE_URL", "postgresql://localhost/unused");
    config = await (await import("../payload.config")).default;
  }, 60_000);
  afterAll(() => vi.unstubAllEnvs());

  /** The endpoints that do more than refuse. None of them is run to its end. */
  async function open(endpoints: Endpoint[], refused = [401]) {
    const found: string[] = [];
    for (const { handler, method, path } of endpoints) {
      const answer = await Promise.resolve()
        .then(() => handler({ user: null } as never))
        .catch(() => null);
      if (!(answer && refused.includes(answer.status)))
        found.push(`${method} ${path}`);
    }
    return found.sort();
  }

  it("covers each collection, Payload's own included", async () => {
    const slugs = config.collections.map(({ slug }) => slug);
    expect(slugs).toEqual(
      expect.arrayContaining([
        "stories",
        "publication-log",
        "payload-locked-documents",
        "payload-preferences",
      ])
    );
    for (const { endpoints, slug } of config.collections) {
      // Payload keeps its list of migrations out of the API altogether.
      if (slug === "payload-migrations") {
        expect(endpoints || []).toEqual([]);
        continue;
      }
      const expected = [
        ...OPEN,
        ...(slug === "media" ? [FILE] : []),
        ...(slug === "users" ? SESSION : []),
      ].sort();
      expect([slug, await open(endpoints || [])]).toEqual([slug, expected]);
    }
  });

  it("covers each global", async () => {
    for (const { endpoints, slug } of config.globals)
      expect([slug, await open(endpoints || [])]).toEqual([slug, ["get /"]]);
  });

  // The gate leaves these alone: each checks the user itself, and Payload's own answers
  // with the access rules, never with a record.
  it("covers the endpoints of the app itself", async () => {
    const paths = config.endpoints.map(({ path }) => path);
    expect(paths).toEqual(
      expect.arrayContaining(["/social-attachment", "/broken-links"])
    );
    expect(await open(config.endpoints, [401, 403])).toEqual(["get /access"]);
  });

  it("hands staff to Payload's own endpoint", async () => {
    const stories = config.collections.find(({ slug }) => slug === "stories");
    const restore = (stories?.endpoints || []).find(
      ({ method, path }) => method === "post" && path === "/versions/:id"
    );
    // Payload's endpoint asks for more than this test gives it.
    await expect(
      Promise.resolve().then(() =>
        restore?.handler({ user: { id: 1 } } as never)
      )
    ).rejects.toThrow();
  });
});
