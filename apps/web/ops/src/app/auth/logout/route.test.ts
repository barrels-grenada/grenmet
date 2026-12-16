import { describe, expect, it, vi } from "vitest";

const logoutSession = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/auth/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/auth/server")>()),
  logoutSession,
  readSessionCookie: () => Promise.resolve("token"),
}));

import { POST } from "./route";

function post(headers: Record<string, string>) {
  return new Request("https://ops.barrels.gd/auth/logout", {
    headers: { host: "ops.barrels.gd", ...headers },
    method: "POST",
  });
}

describe("POST /auth/logout", () => {
  it("refuses a post from another origin and keeps the session", async () => {
    const response = await POST(post({ origin: "https://cap.barrels.gd" }));
    expect(response.status).toBe(403);
    expect(logoutSession).not.toHaveBeenCalled();
  });

  it("refuses a post with no Origin header", async () => {
    expect((await POST(post({}))).status).toBe(403);
  });

  it("signs out a same-origin post", async () => {
    const response = await POST(post({ origin: "https://ops.barrels.gd" }));
    expect(response.status).toBe(303);
    expect(logoutSession).toHaveBeenCalledOnce();
  });
});
