import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { STAFF_ID } from "@/test/desk-gate.fixture";

const auth = vi.hoisted(() => ({
  clearSessionCookieOnResponse: vi.fn(),
  exchangeSessionForAccessToken: vi.fn(),
  isLockedAnswer: () => Promise.resolve(false),
  isSessionLocked: () => false,
  readSessionCookie: vi.fn(),
  refuseSignOutOfOther: vi.fn(),
  getRequestOrigin: (headers: Headers) => `https://${headers.get("host")}`,
}));
vi.mock("@barrelsgd/auth/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/auth/server")>()),
  ...auth,
}));
vi.mock("next/headers", () => ({
  cookies: () => ({ get: () => ({ value: "session" }) }),
  headers: () => new Headers(),
}));
vi.mock("@barrelsgd/auth", () => ({
  isAuthApiError: (error: unknown) =>
    error instanceof Error && "status" in error,
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

import { reportError } from "@/lib/report-error";
import { POST as logout } from "../auth/logout/route";
import { GET as proxyGet, POST as proxyPost } from "./api/[...path]/route";

const ID = "11111111-2222-4333-8444-555555555555";
const HOST = { host: "cap.barrels.gd", origin: "https://cap.barrels.gd" };

function proxyRequest(body: BodyInit, headers: Record<string, string> = {}) {
  return new NextRequest(
    `https://cap.barrels.gd/desk/api/v1/cap/alerts/${ID}/cancel`,
    {
      body,
      headers: { ...HOST, "x-page-account": STAFF_ID, ...headers },
      method: "POST",
    }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  auth.readSessionCookie.mockResolvedValue("session");
  auth.exchangeSessionForAccessToken.mockResolvedValue({
    access_token: "t",
    user: {
      email: "f@example.test",
      full_name: "Ana Forecaster",
      id: STAFF_ID,
    },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 }))
  );
});

describe("POST /auth/logout", () => {
  it("refuses a request from another origin and keeps the session", async () => {
    const response = await logout(
      new Request("https://cap.barrels.gd/auth/logout", {
        headers: {
          host: "cap.barrels.gd",
          origin: "https://events.barrels.gd",
        },
        method: "POST",
      })
    );
    expect(response.status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("warns the person and clears the desk cookies after an unconfirmed sign-out", async () => {
    const error = new Error("offline");
    vi.mocked(fetch).mockRejectedValue(error);
    const response = await logout(
      new Request("https://cap.barrels.gd/auth/logout", {
        headers: HOST,
        method: "POST",
      })
    );
    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/signed-out?app=cap&done=not-ended"
    );
    expect(response.headers.get("set-cookie")).toContain("cap_desk_session=;");
    expect(response.headers.get("set-cookie")).toContain(
      "__Host-cap_desk_not_done=;"
    );
    expect(reportError).toHaveBeenCalledWith(error, "cap-logout");
  });

  it("signs out a same-origin request", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({ message: "Signed out" })
    );
    const response = await logout(
      new Request("https://cap.barrels.gd/auth/logout", {
        headers: HOST,
        method: "POST",
      })
    );
    expect(response.status).toBe(303);
    expect(fetch).toHaveBeenCalled();
    const cleared = response.headers.get("set-cookie");
    expect(cleared).toContain("__Host-cap_desk_not_done=; ");
    expect(cleared).toContain("Secure");
  });

  it("ends nothing for a page that was opened for another account", async () => {
    auth.refuseSignOutOfOther.mockResolvedValueOnce(
      new Response("Nobody was signed out", { status: 409 })
    );
    const response = await logout(
      new Request("https://cap.barrels.gd/auth/logout", {
        headers: HOST,
        method: "POST",
      })
    );
    expect(response.status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("POST /desk/api", () => {
  it("answers 413 for a body over the limit and never calls FastAPI", async () => {
    const response = await proxyPost(proxyRequest(new Uint8Array(1_000_001)));
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({
      detail: "The request is too large.",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("answers 413 when Content-Length already says it is too large", async () => {
    const response = await proxyPost(
      proxyRequest("{}", { "content-length": "5000000" })
    );
    expect(response.status).toBe(413);
  });

  it("still forwards a normal body", async () => {
    const response = await proxyPost(
      proxyRequest(JSON.stringify({ note: "Issued in error" }))
    );
    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledOnce();
  });

  describe("when the session gives no token", () => {
    async function refused(status: number, detail: string) {
      auth.exchangeSessionForAccessToken.mockRejectedValue(
        Object.assign(new Error(detail), { detail, status })
      );
      return await proxyPost(proxyRequest("{}"));
    }

    it.each([
      "Sign in again with your authenticator or recovery code before using privileged staff tools",
      "Set up two-step verification and save recovery codes in account security before using privileged staff tools (mfa_enrolment_required)",
    ])("says that two-step sign-in is missing: %s", async (detail) => {
      const response = await refused(403, detail);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ detail });
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      // Nothing was sent on, the person stays signed in, and it is no fault of ours.
      expect(fetch).not.toHaveBeenCalled();
      expect(auth.clearSessionCookieOnResponse).not.toHaveBeenCalled();
      expect(reportError).not.toHaveBeenCalled();
    });

    it.each([
      [403, "Something else"],
      [500, "Sign in again with your authenticator"],
      [429, "Too many requests"],
    ])("keeps any other failure a 503: %i %s", async (status, detail) => {
      expect((await refused(status, detail)).status).toBe(503);
      expect(reportError).toHaveBeenCalledOnce();
    });

    it("ends a session that is over", async () => {
      expect((await refused(401, "Invalid session")).status).toBe(401);
      expect(auth.clearSessionCookieOnResponse).toHaveBeenCalledOnce();
    });
  });

  it("answers 412 with the name of who is signed in when another account's page asks", async () => {
    const response = await proxyPost(
      proxyRequest("{}", { "x-page-account": ID })
    );
    expect(response.status).toBe(412);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toMatchObject({
      code: "account_changed",
      signed_in: "Ana Forecaster",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("answers 422 and asks for a reload when the page names no account", async () => {
    const response = await proxyPost(
      proxyRequest("{}", { "x-page-account": "" })
    );
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "page_out_of_date" });
    expect(fetch).not.toHaveBeenCalled();
  });

  describe("the note for the page that loads after it", () => {
    const OTHER_ID = "0b000000-0000-4000-8000-00000000000b";
    const call = (action: string, account: string, cookie = "", id = ID) =>
      proxyPost(
        new NextRequest(
          `https://cap.barrels.gd/desk/api/v1/cap/alerts/${id}/${action}`,
          {
            body: "{}",
            headers: { ...HOST, cookie, "x-page-account": account },
            method: "POST",
          }
        )
      );
    const note = (response: Response) => response.headers.get("set-cookie");

    it("is left when a page from before the last update asks for a change", async () => {
      const left = note(await call("emergency-publish", ""));
      expect(left).toContain("__Host-cap_desk_not_done=emergency.");
      expect(left).toContain("Path=/;");
      expect(left).toContain("HttpOnly");
    });

    it("is not left for the page's own check, or for another account", async () => {
      expect(note(await call("validate", ""))).toBeNull();
      expect(note(await call("publish", ID))).toBeNull();
    });

    it.each(["submit", "approve", "publish", "expire"])(
      "stays after a refused %s until a step on a warning was sent on",
      async (step) => {
        const left = note(await call(step, "")) ?? "";
        expect(left).toContain(`__Host-cap_desk_not_done=${step}.`);
        const kept = left.split(";")[0];
        expect(note(await call("reviews", STAFF_ID, kept))).toBeNull();
        expect(note(await call("submit", STAFF_ID, kept))).toContain(
          "__Host-cap_desk_not_done=; "
        );
      }
    );

    it("names its warning, and a step on another warning leaves it", async () => {
      const left = note(await call("publish", "")) ?? "";
      const kept = left.split(";")[0] ?? "";
      expect(kept).toContain(`.${ID}`);
      expect(note(await call("publish", STAFF_ID, kept, OTHER_ID))).toBeNull();
      const both = note(await call("cancel", "", kept, OTHER_ID)) ?? "";
      expect(both).toContain(`.${ID}`);
      expect(both).toContain(`.${OTHER_ID}`);
    });

    it("is not replaced by a refused save while it is fresh", async () => {
      const at = (ms: number) =>
        `__Host-cap_desk_not_done=publish.${Date.now() - ms}.${ID}`;
      expect(note(await call("reviews", "", at(1000)))).toBeNull();
      expect(note(await call("cancel", "", at(1000)))).toContain("=cancel.");
      expect(note(await call("reviews", "", at(121_000)))).toContain("=other.");
    });

    it("goes when the next change was sent on, whatever came of it", async () => {
      const kept = "__Host-cap_desk_not_done=emergency.1";
      expect(note(await call("validate", STAFF_ID, kept))).toBeNull();
      expect(note(await call("emergency-publish", STAFF_ID, kept))).toContain(
        "__Host-cap_desk_not_done=; "
      );
      vi.mocked(fetch).mockResolvedValueOnce(
        new Response("{}", { status: 422 })
      );
      expect(note(await call("emergency-publish", STAFF_ID, kept))).toContain(
        "__Host-cap_desk_not_done=; "
      );
      vi.mocked(fetch).mockRejectedValueOnce(new TypeError("fetch failed"));
      const unanswered = await call("emergency-publish", STAFF_ID, kept);
      expect(unanswered.status).toBe(502);
      expect(note(unanswered)).toContain("__Host-cap_desk_not_done=; ");
    });
  });

  it("does not pass the account of the page on to FastAPI", async () => {
    await proxyPost(proxyRequest("{}"));
    const sent = new Headers(vi.mocked(fetch).mock.calls[0]?.[1]?.headers);
    expect(sent.get("authorization")).toBe("Bearer t");
    expect(sent.has("x-page-account")).toBe(false);
  });

  it("compares the account of the read before a step", async () => {
    const read = (path: string, account: string) =>
      proxyGet(
        new NextRequest(`https://cap.barrels.gd/desk/api/v1/cap/${path}`, {
          headers: { ...HOST, "x-page-account": account },
        })
      );
    const refused = await read(`alerts/${ID}`, ID);
    expect(refused.status).toBe(412);
    expect(await refused.json()).toMatchObject({ code: "account_changed" });
    expect(refused.headers.get("set-cookie")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect((await read(`alerts/${ID}`, STAFF_ID)).status).toBe(200);
    expect((await read("areas/predefined", ID)).status).toBe(200);
  });

  it("lets a page read without naming its account", async () => {
    const response = await proxyGet(
      new NextRequest(`https://cap.barrels.gd/desk/api/v1/cap/alerts/${ID}`, {
        headers: HOST,
      })
    );
    expect(response.status).toBe(200);
  });
});
