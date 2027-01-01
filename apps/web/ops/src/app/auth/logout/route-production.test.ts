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
vi.mock("next/headers", () => ({
  cookies: () => ({ get: () => undefined }),
}));

import { POST } from "./route";

describe("POST /auth/logout, deployed", () => {
  it("clears the prefixed draft cookies, as Secure", async () => {
    const response = await POST(
      new Request("https://ops.barrels.gd/auth/logout", {
        headers: {
          cookie:
            "__Host-ops_draft_at=%2Fgaa%2Flog%2Fhandovers; __Host-ops_log_draft_at=%2Fgaa%2Flog",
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
    expect(response.cookies.get("__Secure-ops_log_draft0")).toMatchObject({
      maxAge: 0,
      path: "/gaa/log",
      secure: true,
      value: "",
    });
    expect(response.cookies.get("__Host-ops_log_draft_at")).toMatchObject({
      maxAge: 0,
      path: "/",
      secure: true,
    });
    expect(response.cookies.get("__Host-ops_draft_at")).toMatchObject({
      maxAge: 0,
      path: "/",
      secure: true,
    });
  });
});
