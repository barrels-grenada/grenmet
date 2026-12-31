import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", async (importOriginal) => {
  const { env } = await importOriginal<typeof import("@/lib/env")>();
  return {
    env: new Proxy(env, {
      get: (target, key, receiver) =>
        key === "OPS_SSO_CLIENT_SECRET"
          ? undefined
          : Reflect.get(target, key, receiver),
    }),
  };
});

import { DRAFT_COOKIES, draftCookies, draftFor } from "./draft";

const who = { about: "olg_1", by: "user-a" };

describe("with no signing secret", () => {
  it("writes no draft", () => {
    const cookies = draftCookies({
      ...who,
      reason: "This log is archived",
      fields: { note: "kept" },
    });
    expect(cookies).toEqual(DRAFT_COOKIES.map((name) => [name, ""]));
  });

  it("reads none", () => {
    const value = btoa(
      JSON.stringify({ ...who, reason: "x", fields: {}, at: Date.now() })
    );
    for (const cookie of [value, `${value}.`]) {
      expect(
        draftFor((name) => (name === "ops_draft0" ? cookie : undefined), who)
      ).toBeNull();
    }
  });
});
