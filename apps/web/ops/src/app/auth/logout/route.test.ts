import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const refuseSignOutOfOther = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/auth/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/auth/server")>()),
  refuseSignOutOfOther,
}));
vi.mock("next/headers", () => ({
  cookies: () => ({ get: () => ({ value: "session-token" }) }),
  headers: () => new Headers(),
}));
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ message: "Signed out" }))
  );
});
afterEach(() => vi.unstubAllGlobals());

const reportError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError }));

import { getSignedOutUrl } from "@/lib/auth-config";
import { POST } from "./route";

const SESSION_CLEARED = /ops_session=;/u;

function post(headers: Record<string, string>) {
  return new Request("https://ops.barrels.gd/auth/logout", {
    headers: { host: "ops.barrels.gd", ...headers },
    method: "POST",
  });
}

describe("POST /auth/logout", () => {
  it("warns the person when the browser sign-out was not confirmed", async () => {
    const log = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const error = new Error("offline");
    vi.mocked(fetch).mockRejectedValue(error);
    const response = await POST(post({ origin: "https://ops.barrels.gd" }));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      `${getSignedOutUrl()}&done=not-ended`
    );
    expect(response.headers.get("set-cookie")).toContain("ops_session=;");
    expect(reportError).toHaveBeenCalledWith(error, "ops-logout");
    expect(log).toHaveBeenCalledWith("ops-logout sign-out was not confirmed\n");
    log.mockRestore();
  });
  it("refuses a post from another origin and keeps the session", async () => {
    const response = await POST(post({ origin: "https://cap.barrels.gd" }));
    expect(response.status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("ends nothing for a page that was opened for another account", async () => {
    refuseSignOutOfOther.mockResolvedValueOnce(
      new Response("Nobody was signed out", { status: 409 })
    );
    const response = await POST(post({ origin: "https://ops.barrels.gd" }));
    expect(response.status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a post with no Origin header", async () => {
    expect((await POST(post({}))).status).toBe(403);
  });

  it("clears a refused form's kept text for the next person", async () => {
    const response = await POST(
      post({
        cookie:
          "ops_draft_at=%2Fgaa%2Flog%2Fhandovers; ops_log_draft_at=%2Fgaa%2Flog",
        origin: "https://ops.barrels.gd",
      })
    );
    for (const name of ["ops_draft0", "ops_draft1", "ops_draft2"]) {
      expect(response.cookies.get(name)).toMatchObject({
        maxAge: 0,
        path: "/gaa/log/handovers",
        value: "",
      });
    }
    for (const name of ["ops_log_draft0", "ops_log_draft1", "ops_log_draft2"]) {
      expect(response.cookies.get(name)).toMatchObject({
        maxAge: 0,
        path: "/gaa/log",
        value: "",
      });
    }
    expect(response.cookies.get("ops_log_draft_at")?.maxAge).toBe(0);
  });

  it.each([
    ["a malformed value", "ops_draft_at=%E0%A4%A"],
    ["a path outside the handover page", "ops_draft_at=%2Fauth%3Bx"],
    ["no draft cookie", ""],
  ])("still signs out with %s", async (_, cookie) => {
    const response = await POST(
      post({ cookie, origin: "https://ops.barrels.gd" })
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(getSignedOutUrl());
    expect(response.headers.get("set-cookie")).toMatch(SESSION_CLEARED);
    expect(response.cookies.get("ops_draft0")).toBeUndefined();
  });

  it("signs out a same-origin post", async () => {
    const response = await POST(post({ origin: "https://ops.barrels.gd" }));
    expect(response.status).toBe(303);
    expect(fetch).toHaveBeenCalledOnce();
  });
});
