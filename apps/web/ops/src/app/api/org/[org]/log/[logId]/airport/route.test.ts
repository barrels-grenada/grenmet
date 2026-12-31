import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
const setLogAirport = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("@/lib/log-airports", async (load) => ({
  ...(await load<typeof import("@/lib/log-airports")>()),
  setLogAirport,
}));

import { POST } from "./route";

const params = Promise.resolve({ org: "gaa", logId: "olg_1" });

function post(body: BodyInit, headers: Record<string, string> = {}) {
  return new Request("https://ops.barrels.gd/api/org/gaa/log/olg_1/airport", {
    body,
    headers: {
      host: "ops.barrels.gd",
      origin: "https://ops.barrels.gd",
      ...headers,
    },
    method: "POST",
  });
}

const json = { "content-type": "application/json" };
const fields = {
  airport: "TGPZ",
  confirmed: "yes",
  seen: "",
  writer: "user-a",
};

beforeEach(() => {
  vi.resetAllMocks();
  getSession.mockResolvedValue({ accessToken: "tok", userId: "user-a" });
});

describe("POST .../log/<id>/airport", () => {
  it("refuses another origin and a missing session", async () => {
    const other = post(JSON.stringify(fields), {
      ...json,
      origin: "https://cap.barrels.gd",
    });
    expect((await POST(other, { params })).status).toBe(403);
    getSession.mockResolvedValue(null);
    const signedOut = post(JSON.stringify(fields), json);
    expect((await POST(signedOut, { params })).status).toBe(401);
    expect(setLogAirport).not.toHaveBeenCalled();
  });

  it("answers a script with the refusal's own words", async () => {
    setLogAirport.mockResolvedValue({ kind: "conflict", message: "It stays." });
    const response = await POST(post(JSON.stringify(fields), json), { params });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ message: "It stays." });
    expect(setLogAirport).toHaveBeenCalledWith("tok", "gaa", "olg_1", {
      airport: "TGPZ",
      confirmed: "yes",
      seen: null,
    });
  });

  it("saves nothing without the confirmation", async () => {
    const { confirmed: _confirmed, ...rest } = fields;
    const response = await POST(post(JSON.stringify(rest), json), { params });
    expect(response.status).toBe(422);
    expect(setLogAirport).not.toHaveBeenCalled();
  });

  it("sends a scripts-off post back to the page with a fixed code", async () => {
    setLogAirport.mockResolvedValue({ kind: "ok", message: "x" });
    const response = await POST(post(new URLSearchParams(fields)), { params });
    expect(response.status).toBe(303);
    expect(new URL(response.headers.get("location") ?? "").pathname).toBe(
      "/gaa/log/airports"
    );
    expect(response.cookies.get("ops_flash")?.value).toBe("ok.log-airport");
  });
});
