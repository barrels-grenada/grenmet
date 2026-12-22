import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", async (importOriginal) => {
  const { env } = await importOriginal<typeof import("@/lib/env")>();
  return {
    env: new Proxy(env, {
      get: (target, key, receiver) =>
        key === "NODE_ENV" ? "production" : Reflect.get(target, key, receiver),
    }),
  };
});
vi.mock("@barrelsgd/auth/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/auth/server")>()),
  logoutSession: vi.fn(),
  readSessionCookie: () => Promise.resolve("token"),
}));

import { POST } from "./route";

describe("POST /auth/logout, deployed", () => {
  it("clears the prefixed draft cookies, as Secure", async () => {
    const response = await POST(
      new Request("https://ops.barrels.gd/auth/logout", {
        headers: {
          cookie: "__Host-ops_draft_at=%2Fgaa%2Flog%2Fhandovers",
          host: "ops.barrels.gd",
          origin: "https://ops.barrels.gd",
        },
        method: "POST",
      })
    );
    for (const i of [0, 1, 2]) {
      expect(response.cookies.get(`__Secure-ops_draft${i}`)).toMatchObject({
        maxAge: 0,
        path: "/gaa/log/handovers",
        secure: true,
        value: "",
      });
    }
    expect(response.cookies.get("__Host-ops_draft_at")).toMatchObject({
      maxAge: 0,
      path: "/",
      secure: true,
    });
  });
});
