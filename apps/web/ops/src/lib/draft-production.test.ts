import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: { NODE_ENV: "production" } }));

import { DRAFT_COOKIES, DRAFT_PATH_COOKIE } from "./draft";

describe("deployed draft cookie names", () => {
  it("carry the browser-enforced prefixes", () => {
    expect(DRAFT_COOKIES).toEqual([
      "__Secure-ops_draft0",
      "__Secure-ops_draft1",
      "__Secure-ops_draft2",
    ]);
    expect(DRAFT_PATH_COOKIE).toBe("__Host-ops_draft_at");
  });
});
