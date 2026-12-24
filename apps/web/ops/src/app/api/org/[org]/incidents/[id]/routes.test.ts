import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
const recordIncidentAction = vi.hoisted(() => vi.fn());
const setIncidentWeather = vi.hoisted(() => vi.fn());
const closeIncidentById = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("@/lib/actions", () => ({
  addIncidentNote: vi.fn(),
  closeIncidentById,
  recordIncidentAction,
  reopenIncidentById: vi.fn(),
  setIncidentCheck: vi.fn(),
  setIncidentWeather,
}));

import { POST as action } from "./action/route";
import { POST as check } from "./check/route";
import { POST as close } from "./close/route";
import { POST as note } from "./note/route";
import { POST as reopen } from "./reopen/route";
import { POST as weather } from "./weather/route";

const params = Promise.resolve({ org: "gaa", id: "inc 1" });
const json = {
  "content-type": "application/json",
  origin: "https://ops.barrels.gd",
};

function post(
  path: string,
  body: BodyInit,
  headers: Record<string, string>,
  id = "inc%201"
) {
  return new Request(`${json.origin}/api/org/gaa/incidents/${id}/${path}`, {
    body,
    headers: { host: new URL(json.origin).host, ...headers },
    method: "POST",
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  getSession.mockResolvedValue({ accessToken: "tok" });
});

describe.each([
  { path: "action", route: action },
  { path: "check", route: check },
  { path: "close", route: close },
  { path: "note", route: note },
  { path: "reopen", route: reopen },
  { path: "weather", route: weather },
])("POST .../incidents/<id>/$path", ({ path, route }) => {
  it.each(["form", "json"])(
    "refuses a cross-origin %s before checking the session",
    async (type) => {
      const origin = `${json.origin}:8443`;
      const request =
        type === "json"
          ? post(path, "{}", { ...json, origin })
          : post(path, new URLSearchParams(), { origin });
      const response = await route(request, { params });
      expect(response.status).toBe(403);
      expect(getSession).not.toHaveBeenCalled();
    }
  );

  it("answers JSON with 401 without a session", async () => {
    getSession.mockResolvedValue(null);
    const response = await route(post(path, "{}", json), { params });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "signed-out" });
  });

  it("returns a signed-out form to its incident through sign-in", async () => {
    getSession.mockResolvedValue(null);
    const body = new URLSearchParams({ returnTo: "//elsewhere", text: "x" });
    const request = post(path, body, { origin: json.origin }, "inc_1");
    const response = await route(request, {
      params: Promise.resolve({ org: "gaa", id: "inc_1" }),
    });
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.origin).toBe(json.origin);
    expect(location.pathname).toBe("/signin");
    expect(location.searchParams.get("returnTo")).toBe("/gaa/incidents/inc_1");
    expect(request.bodyUsed).toBe(false);
    expect(response.cookies.get("ops_lost.gaa.incidents.inc_1")).toMatchObject({
      value: "signed-out.post",
      path: "/",
      maxAge: 600,
      httpOnly: true,
    });
  });
});

describe("POST .../incidents/<id>/weather", () => {
  const send = (body: Record<string, string>) =>
    weather(
      post("weather", new URLSearchParams(body), { origin: json.origin }),
      {
        params,
      }
    );

  it("looks the report up, and says so when there is none", async () => {
    setIncidentWeather.mockResolvedValue({ kind: "not-found" });
    const response = await send({ how: "find", station: "TGPY" });
    expect(setIncidentWeather).toHaveBeenCalledWith("tok", "gaa", "inc 1", {
      how: "find",
      station: "TGPY",
    });
    expect(response.cookies.get("ops_flash")?.value).toBe("not-found.weather");
  });

  it("refuses a typed report without the time it was observed", async () => {
    const typed = { how: "type", report: "METAR TGPY", station: "TGPY" };
    const response = await send({ ...typed, observed_at: "" });
    expect(response.cookies.get("ops_flash")?.value).toBe("invalid.weather");
    expect(setIncidentWeather).not.toHaveBeenCalled();
    setIncidentWeather.mockResolvedValue({ kind: "ok", message: "ok" });
    await send({ ...typed, observed_at: "2026-12-01T08:00" });
    expect(setIncidentWeather).toHaveBeenCalledWith("tok", "gaa", "inc 1", {
      ...typed,
      observed_at: "2026-12-01T12:00:00.000Z",
    });
  });
});

describe("POST .../incidents/<id>/action", () => {
  it("rejects empty text with 422", async () => {
    const response = await action(
      post("action", JSON.stringify({ text: " " }), json),
      { params }
    );
    expect(response.status).toBe(422);
    expect(recordIncidentAction).not.toHaveBeenCalled();
  });

  it("records the action on the incident in the path", async () => {
    recordIncidentAction.mockResolvedValue({
      kind: "ok",
      message: "Action recorded.",
    });
    const response = await action(
      post("action", JSON.stringify({ text: "Fire crew sent" }), json),
      { params }
    );
    expect(response.status).toBe(201);
    expect(recordIncidentAction).toHaveBeenCalledWith("tok", "gaa", "inc 1", {
      text: "Fire crew sent",
    });
  });

  it("sends a plain form post back to the incident page with a fixed code", async () => {
    recordIncidentAction.mockResolvedValue({ kind: "ok", message: "x" });
    const response = await action(
      post("action", new URLSearchParams({ text: "Fire crew sent" }), {
        origin: "https://ops.barrels.gd",
        "x-forwarded-proto": "https",
      }),
      { params }
    );
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/gaa/incidents/inc%201");
    expect(location.search).toBe("");
    expect(response.cookies.get("ops_flash")?.value).toBe("ok.action");
    expect(response.cookies.get("ops_flash")?.path).toBe(
      "/gaa/incidents/inc%201"
    );
  });

  it("refuses an oversized body with 413", async () => {
    const response = await action(
      post("action", JSON.stringify({ text: "y".repeat(70_000) }), json),
      { params }
    );
    expect(response.status).toBe(413);
    expect(recordIncidentAction).not.toHaveBeenCalled();
  });
});

describe("POST .../incidents/<id>/close", () => {
  it("passes a checklist conflict on as 409", async () => {
    closeIncidentById.mockResolvedValue({ kind: "conflict", message: "no" });
    const response = await close(post("close", JSON.stringify({}), json), {
      params,
    });
    expect(response.status).toBe(409);
  });

  it("passes a refusal on as 403", async () => {
    closeIncidentById.mockResolvedValue({ kind: "forbidden", message: "no" });
    expect(
      (await close(post("close", JSON.stringify({}), json), { params })).status
    ).toBe(403);
  });

  it("closes from a plain form post and flashes a fixed code", async () => {
    closeIncidentById.mockResolvedValue({
      kind: "ok",
      message: "INC-1 is closed.",
    });
    const response = await close(
      post("close", new URLSearchParams(), {
        origin: "https://ops.barrels.gd",
      }),
      { params }
    );
    expect(response.status).toBe(303);
    expect(closeIncidentById).toHaveBeenCalledWith("tok", "gaa", "inc 1");
    expect(response.cookies.get("ops_flash")?.value).toBe("ok.close");
  });

  it("shows a conflict on a plain form post as a conflict code", async () => {
    closeIncidentById.mockResolvedValue({ kind: "conflict", message: "no" });
    const response = await close(
      post("close", new URLSearchParams(), {
        origin: "https://ops.barrels.gd",
      }),
      { params }
    );
    expect(response.cookies.get("ops_flash")?.value).toBe("conflict.close");
  });
});
