import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: () => undefined }),
  headers: () => Promise.resolve(new Headers()),
}));

import { switchedOn } from "../switched-on";

const config = {
  appName: "test",
  authApiBaseUrl: "http://auth.test",
  authApiPrefix: "/api/v1",
  authAppUrl: "http://app.test",
  sessionCookieName: "grenmet_session",
};

function answer(body: unknown, status = 200) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(() =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        headers: { "content-type": "application/json" },
        status,
      })
    )
  );
}

afterEach(() => vi.restoreAllMocks());

describe("switchedOn", () => {
  it("gives the keys that are on; off and unknown ones are left out", async () => {
    const fetched = answer({ flags: { "shift-page": true, other: false } });
    const report = vi.fn();
    const on = await switchedOn(
      config,
      ["shift-page", "other", "unknown", "shift-page"],
      report
    );
    expect([...on]).toEqual(["shift-page"]);
    const url = new URL(String(fetched.mock.calls[0]?.[0]));
    expect(url.pathname).toBe("/api/v1/feature-flags/public/evaluate");
    expect(url.searchParams.get("keys")).toBe("shift-page,other,unknown");
    expect(report).not.toHaveBeenCalled();
  });

  it("asks nothing without a key", async () => {
    const fetched = answer({ flags: {} });
    expect((await switchedOn(config, [], vi.fn())).size).toBe(0);
    expect(fetched).not.toHaveBeenCalled();
  });

  it.each([
    ["an error", { detail: "busy" }, 429],
    ["an answer of another shape", { flags: { "shift-page": "yes" } }, 200],
  ])("reads %s as off, and reports it", async (_case, body, status) => {
    answer(body, status);
    const report = vi.fn();
    expect((await switchedOn(config, ["shift-page"], report)).size).toBe(0);
    expect(report).toHaveBeenCalledOnce();
  });

  it("reads no answer at all as off", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("no route"));
    const report = vi.fn();
    expect((await switchedOn(config, ["shift-page"], report)).size).toBe(0);
    expect(report).toHaveBeenCalledOnce();
  });
});
