import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  listMyMemberships: () =>
    Promise.resolve([
      { status: "active", organisation: { id: "org-1", slug: "gaa" } },
    ]),
}));

import { POST as summary } from "./[logId]/summary/route";
import { POST as follow } from "./categories/[categoryId]/follow/route";

const ORIGIN = "https://ops.barrels.gd";
const params = Promise.resolve({ org: "gaa", categoryId: "olc_1" });
const logParams = Promise.resolve({ org: "gaa", logId: "olg_2" });
const fetchMock = vi.fn();

function post(path: string, body: URLSearchParams | string, origin = ORIGIN) {
  const headers = new Headers({ host: "ops.barrels.gd", origin });
  if (typeof body === "string") headers.set("content-type", "application/json");
  return new Request(`${ORIGIN}/api/org/gaa/log/${path}`, {
    body,
    headers,
    method: "POST",
  });
}

const category = (body: URLSearchParams | string, origin?: string) =>
  follow(post("categories/olc_1/follow?log=olg_2", body, origin), { params });

beforeEach(() => {
  vi.resetAllMocks();
  getSession.mockResolvedValue({ accessToken: "tok" });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("log notification choices", () => {
  it("follows and unfollows a category", async () => {
    for (const following of [true, true, false]) {
      fetchMock.mockResolvedValueOnce(Response.json({ following }));
      const response = await category(
        new URLSearchParams({ following: String(following) })
      );
      expect(fetchMock).toHaveBeenLastCalledWith(
        expect.stringContaining("/opslog/org/categories/olc_1/follow"),
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({ following }),
        })
      );
      expect(response.cookies.get("ops_flash")?.value).toBe(
        following ? "ok.follow" : "ok.unfollow"
      );
    }
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("works as a plain form post", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ following: true }));
    const response = await category(new URLSearchParams({ following: "true" }));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      `${ORIGIN}/gaa/log/following?log=olg_2`
    );
    expect(response.cookies.get("ops_flash")).toMatchObject({
      path: "/gaa/log/following",
      httpOnly: true,
      value: "ok.follow",
    });
  });

  it("stops the summary for the log in the path", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ subscribed: false }));
    const response = await summary(
      post("olg_2/summary", new URLSearchParams({ subscribed: "false" })),
      { params: logParams }
    );
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/opslog/org/logs/olg_2/summary-subscription"),
      expect.objectContaining({ method: "PUT", body: '{"subscribed":false}' })
    );
    expect(response.cookies.get("ops_flash")?.value).toBe("ok.unsubscribe");
  });

  it("refuses another origin and a signed-out person", async () => {
    expect((await category("{}", "https://cap.barrels.gd")).status).toBe(403);
    getSession.mockResolvedValue(null);
    expect((await category("{}")).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a toggle or a missing choice before writing", async () => {
    expect((await category('{"following":"toggle"}')).status).toBe(422);
    expect(
      (await summary(post("olg_2/summary", "{}"), { params: logParams })).status
    ).toBe(422);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([401, 403])("passes on an API refusal of %i", async (status) => {
    fetchMock.mockResolvedValueOnce(new Response("{}", { status }));
    expect((await category('{"following":true}')).status).toBe(status);
  });

  it("returns a plain 404 for an unknown category", async () => {
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 404 }));
    const response = await category('{"following":true}');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      kind: "not-found",
      message: "Not found.",
    });
  });

  it("refuses an unknown organisation or an invalid category id before the PUT", async () => {
    for (const target of [
      { org: "other", categoryId: "olc_1" },
      { org: "gaa", categoryId: ".." },
    ]) {
      const response = await follow(
        post("categories/x/follow", '{"following":true}'),
        {
          params: Promise.resolve(target),
        }
      );
      expect(response.status).toBe(404);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
