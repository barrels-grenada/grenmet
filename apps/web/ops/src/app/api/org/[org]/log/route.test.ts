import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { draftFor } from "@/lib/draft";
import { request, stubFastApi } from "@/test/plain-post";
import { POST } from "./route";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({ getSession }));

const fields = { name: "First watch", edit_rule: "append_only" };
const log = {
  ...fields,
  id: "olg_first",
  description: null,
  edit_window_minutes: null,
  automatic_entries: true,
  archived_at: null,
  created_at: "2026-12-31T12:00:00Z",
  updated_at: "2026-12-31T12:00:00Z",
};
const params = Promise.resolve({ org: "gaa" });

function sendPlain(extra: Record<string, string> = {}) {
  return POST(request("log", { ...fields, ...extra }), { params });
}

function sendJson() {
  return POST(
    new Request("https://ops.barrels.gd/api/org/gaa/log", {
      method: "POST",
      headers: {
        host: "ops.barrels.gd",
        origin: "https://ops.barrels.gd",
        "content-type": "application/json",
      },
      body: JSON.stringify({ ...fields, writer: "u-me" }),
    }),
    { params }
  );
}

beforeEach(() => {
  getSession.mockResolvedValue({ accessToken: "token", userId: "u-me" });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("starting the first ops log", () => {
  it("creates for the address and session, and redirects a plain post to the log", async () => {
    const writes = stubFastApi(() => Response.json(log, { status: 201 }), {
      data: [],
      can_manage: true,
    });
    const fetch = vi.spyOn(globalThis, "fetch");
    const response = await sendPlain({ organisation_id: "org-other" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://ops.barrels.gd/gaa/log?log=olg_first"
    );
    expect(response.cookies.get("ops_flash")?.value).toBe("ok.log-start");
    expect(writes).toEqual([{ call: "POST /opslog/org/logs", body: fields }]);
    const headers = new Headers(fetch.mock.lastCall?.[1]?.headers);
    expect(headers.get("authorization")).toBe("Bearer token");
    expect(headers.get("x-barrels-organisation")).toBe("org-1");
  });

  it("refuses a direct post by a reader without creating anything", async () => {
    const writes = stubFastApi(undefined, { data: [], can_manage: false });
    expect((await sendJson()).status).toBe(403);
    expect(writes).toHaveLength(0);
  });

  it("returns the same log when an identical post is repeated after the answer was lost", async () => {
    const writes = stubFastApi(undefined, { data: [log], can_manage: true });
    const response = await sendJson();
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      to: "/gaa/log?log=olg_first",
    });
    expect(writes).toHaveLength(0);
  });

  it("keeps a lost reply retry safe even after the first write committed", async () => {
    const list = { data: [] as (typeof log)[], can_manage: true };
    const writes = stubFastApi(() => {
      list.data.push(log);
      return Response.json({}, { status: 500 });
    }, list);

    const first = await sendPlain();
    expect(first.cookies.get("ops_flash")?.value).toBe("unsure.log-start");
    const second = await sendPlain();
    expect(second.headers.get("location")).toBe(
      "https://ops.barrels.gd/gaa/log?log=olg_first"
    );
    expect(writes).toHaveLength(1);
  });

  it("refuses a stale form for a different log after the first log opened", async () => {
    const writes = stubFastApi(undefined, {
      data: [{ ...log, name: "Another watch" }],
      can_manage: true,
    });
    expect((await sendJson()).status).toBe(409);
    expect(writes).toHaveLength(0);
  });

  it("keeps the writer's original fields when a plain post is refused", async () => {
    stubFastApi(() => Response.json({}, { status: 403 }), {
      data: [],
      can_manage: true,
    });
    const response = await sendPlain();
    expect(response.status).toBe(303);
    expect(response.cookies.get("ops_flash")?.value).toBe(
      "forbidden.log-start"
    );
    const read = (name: string) => response.cookies.get(name)?.value;
    expect(
      draftFor(read, { about: "gaa/log", by: "u-me" })?.fields
    ).toMatchObject(fields);
    expect(draftFor(read, { about: "gaa/log", by: "someone-else" })).toBeNull();
  });

  it("returns to the log page through sign-in if the session ends", async () => {
    getSession.mockResolvedValue(null);
    const response = await sendPlain();
    const target = new URL(response.headers.get("location") ?? "");
    expect(target.pathname).toBe("/signin");
    expect(target.searchParams.get("returnTo")).toBe("/gaa/log");
    expect(response.cookies.get("ops_lost.gaa.log")?.value).toBe(
      "signed-out.post"
    );
  });
});
