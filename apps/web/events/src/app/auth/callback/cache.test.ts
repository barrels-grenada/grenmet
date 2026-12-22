// @vitest-environment node
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/env", () => ({ env: {}, getEnv: () => ({}) }));
vi.mock("@/lib/auth-config", () => ({
  authConfig: {},
  getAuthConfig: () => ({}),
}));

import { GET } from "./route";

describe("GET /auth/callback", () => {
  it("is not stored when single sign-on is not configured", async () => {
    const response = await GET(
      new NextRequest(
        "https://events.barrels.test/auth/callback?code=c&state=s"
      )
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
});
