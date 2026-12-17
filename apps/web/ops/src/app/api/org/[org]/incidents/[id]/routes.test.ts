import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
const recordIncidentAction = vi.hoisted(() => vi.fn());
const closeIncidentById = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("@/lib/actions", () => ({ recordIncidentAction, closeIncidentById }));

import { POST as action } from "./action/route";
import { POST as close } from "./close/route";

const params = Promise.resolve({ org: "gaa", id: "inc 1" });
const json = {
  "content-type": "application/json",
  origin: "https://ops.barrels.gd",
};

function post(path: string, body: BodyInit, headers: Record<string, string>) {
  return new Request(
    `https://ops.barrels.gd/api/org/gaa/incidents/inc%201/${path}`,
    {
      body,
      headers: { host: "ops.barrels.gd", ...headers },
      method: "POST",
    }
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  getSession.mockResolvedValue({ accessToken: "tok" });
});

describe("POST .../incidents/<id>/action", () => {
  it("refuses another origin and calls nothing", async () => {
    const response = await action(
      post("action", "{}", { ...json, origin: "https://cap.barrels.gd" }),
      { params }
    );
    expect(response.status).toBe(403);
    expect(recordIncidentAction).not.toHaveBeenCalled();
  });

  it("answers 401 without a session", async () => {
    getSession.mockResolvedValue(null);
    expect((await action(post("action", "{}", json), { params })).status).toBe(
      401
    );
  });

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
