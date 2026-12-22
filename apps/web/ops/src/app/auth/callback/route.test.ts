import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@barrelsgd/auth/server", () => ({ completeAppSignIn: vi.fn() }));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { OPS_SSO_CLIENT_SECRET: undefined } }));

import { GET } from "./route";

describe("GET /auth/callback", () => {
  it("answers 503 with a private no-store header when sign-on is not configured", async () => {
    const response = await GET(
      new NextRequest("https://ops.barrels.gd/auth/callback")
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
});
