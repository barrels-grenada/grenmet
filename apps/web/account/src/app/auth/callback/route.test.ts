import type * as AuthServer from "@barrelsgd/auth/server";
import { NextRequest, NextResponse } from "next/server";
import { describe, expect, it, vi } from "vitest";

const completeAppSignIn = vi.hoisted(() => vi.fn());
vi.mock("@/env", () => ({
  env: { ACCOUNT_SSO_CLIENT_SECRET: "test-only-".repeat(4) },
}));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@barrelsgd/auth/server", async (importOriginal) => ({
  completeAppSignIn,
  getRequestOrigin: (await importOriginal<typeof AuthServer>())
    .getRequestOrigin,
}));

import { GET } from "./route";

describe("GET /auth/callback", () => {
  it("marks a completed sign-in when the server's address is not the public one", async () => {
    completeAppSignIn.mockResolvedValue(
      NextResponse.redirect("https://account.barrels.test/security")
    );
    const response = await GET(
      new NextRequest("https://0.0.0.0:3018/auth/callback?code=c&state=s", {
        headers: { host: "account.barrels.test" },
      })
    );
    expect(response.headers.get("location")).toBe(
      "https://account.barrels.test/security#sign-in-completed"
    );
  });
});
